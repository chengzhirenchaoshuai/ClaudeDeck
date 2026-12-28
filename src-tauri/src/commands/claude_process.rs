use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::Arc;
use tokio::io::AsyncWriteExt;
use tokio::process::{Child, ChildStdin};
use tokio::sync::Mutex;

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct SessionInfo {
    pub session_id: String,
    pub pid: u32,
    pub cli_path: String,
}

#[derive(Debug)]
#[allow(dead_code)]
pub struct ManagedProcess {
    pub child: Child,
    pub session_id: String,
}

#[derive(Debug, Default)]
pub struct ProcessManager {
    processes: Arc<Mutex<HashMap<String, Arc<Mutex<ManagedProcess>>>>>,
}

/// Manages stdin handles for sending user responses to Claude processes
#[derive(Debug, Default, Clone)]
pub struct StdinManager {
    handles: Arc<Mutex<HashMap<String, ChildStdin>>>,
    /// 等待 CLI 回 control_response 的请求：request_id → 接收 response 内容
    pending_responses: Arc<Mutex<HashMap<String, tokio::sync::oneshot::Sender<serde_json::Value>>>>,
}

impl StdinManager {
    pub fn new() -> Self {
        Self::default()
    }

    /// 写入控制请求并等待 CLI 的 control_response（超时返回错误）
    pub async fn request(
        &self,
        id: &str,
        request_id: &str,
        message: &str,
        timeout: std::time::Duration,
    ) -> Result<serde_json::Value, String> {
        let (tx, rx) = tokio::sync::oneshot::channel();
        self.pending_responses.lock().await.insert(request_id.to_string(), tx);
        if let Err(e) = self.send(id, message).await {
            self.pending_responses.lock().await.remove(request_id);
            return Err(e);
        }
        match tokio::time::timeout(timeout, rx).await {
            Ok(Ok(v)) => Ok(v),
            _ => {
                self.pending_responses.lock().await.remove(request_id);
                Err("CLI did not respond to control request".into())
            }
        }
    }

    /// stdout 读到 control_response：交给等待它的请求，返回是否有人在等
    pub async fn resolve_response(&self, request_id: &str, response: serde_json::Value) -> bool {
        match self.pending_responses.lock().await.remove(request_id) {
            Some(tx) => {
                let _ = tx.send(response);
                true
            }
            None => false,
        }
    }

    pub async fn insert(&self, id: String, stdin: ChildStdin) {
        let mut map = self.handles.lock().await;
        map.insert(id, stdin);
    }

    pub async fn send(&self, id: &str, message: &str) -> Result<(), String> {
        let mut map = self.handles.lock().await;
        if let Some(stdin) = map.get_mut(id) {
            // Atomic write: message + newline in one call to prevent interleaving (P1-2 fix)
            let payload = format!("{}\n", message);
            stdin
                .write_all(payload.as_bytes())
                .await
                .map_err(|e| format!("Failed to write to stdin: {}", e))?;
            stdin
                .flush()
                .await
                .map_err(|e| format!("Failed to flush stdin: {}", e))?;
            Ok(())
        } else {
            Err(format!("No stdin handle for session: {}", id))
        }
    }

    pub async fn remove(&self, id: &str) {
        let mut map = self.handles.lock().await;
        map.remove(id);
    }
}

impl ProcessManager {
    pub fn new() -> Self {
        Self {
            processes: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    pub async fn insert(&self, id: String, process: ManagedProcess) {
        let mut map = self.processes.lock().await;
        map.insert(id, Arc::new(Mutex::new(process)));
    }

    pub async fn remove(&self, id: &str) {
        let mut map = self.processes.lock().await;
        if let Some(proc) = map.remove(id) {
            // Actually kill the child process to prevent zombie leaks (P0-2 fix)
            let mut managed = proc.lock().await;
            if let Err(e) = managed.child.kill().await {
                eprintln!(
                    "[ClaudeDeck] Failed to kill process for session {}: {}",
                    id, e
                );
            }
        }
    }

    /// 等待一个进程在 grace 时间内自行退出，超时则强制结束，并从进程表移除。
    /// 调用前应已发出 interrupt 并关闭它的 stdin。
    pub async fn wait_or_kill(&self, id: &str, grace: std::time::Duration) {
        let proc = self.processes.lock().await.remove(id);
        if let Some(proc) = proc {
            let mut managed = proc.lock().await;
            if tokio::time::timeout(grace, managed.child.wait()).await.is_err() {
                if let Err(e) = managed.child.kill().await {
                    eprintln!("[ClaudeDeck] Failed to kill process for session {}: {}", id, e);
                }
            }
        }
    }

    /// 等待所有进程在 grace 时间内自行退出，超时的强制结束，并清空进程表。
    /// 各进程并行等待；用于应用退出时的有序收尾（此前应已关闭各进程的 stdin）。
    pub async fn wait_or_kill_all(&self, grace: std::time::Duration) {
        let procs: Vec<(String, Arc<Mutex<ManagedProcess>>)> = {
            let mut map = self.processes.lock().await;
            map.drain().collect()
        };
        let waits = procs.into_iter().map(|(id, proc)| async move {
            let mut managed = proc.lock().await;
            if tokio::time::timeout(grace, managed.child.wait()).await.is_err() {
                if let Err(e) = managed.child.kill().await {
                    eprintln!("[ClaudeDeck] Failed to kill process for session {}: {}", id, e);
                }
            }
        });
        futures_util::future::join_all(waits).await;
    }

    /// TK-329: List all active stdinIds so the frontend can detect orphaned processes
    /// after a browser refresh (frontend state is wiped but backend keeps processes alive).
    pub async fn active_ids(&self) -> Vec<String> {
        let map = self.processes.lock().await;
        let mut ids = Vec::with_capacity(map.len());
        for (id, proc) in map.iter() {
            // 进程自行退出后表项不会自动移除，这里排除已退出的，只返回仍在运行的进程
            if matches!(proc.lock().await.child.try_wait(), Ok(None)) {
                ids.push(id.clone());
            }
        }
        ids
    }
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct StartSessionParams {
    pub prompt: String,
    pub cwd: String,
    /// 前端发送时所处的环境：`local` 或远程主机 id，必须与 cwd 一致，见 `check_run_env`
    pub run_env: String,
    pub model: Option<String>,
    pub session_id: Option<String>,
    pub allowed_tools: Option<Vec<String>>,
    /// When set, resume an existing Claude CLI session instead of starting a new one.
    /// The value should be the Claude CLI session ID (UUID).
    pub resume_session_id: Option<String>,
    /// Thinking effort level: "off", "low", "medium", "high", or "max".
    pub thinking_level: Option<String>,
    /// Session mode: "ask", "plan", or "auto" (default).
    pub session_mode: Option<String>,
    /// Active provider ID from providers.json.
    /// When set, the provider's env vars are injected into the CLI process.
    pub provider_id: Option<String>,
    /// Declared model context window. Used to override Claude Code auto-compact window.
    pub context_window: Option<u32>,
    /// Permission mode for CLI. Maps from frontend session modes:
    ///   "acceptEdits" (code mode) | "default" (ask mode) | "plan" | "bypassPermissions" (bypass)
    /// When not "bypassPermissions", enables --permission-prompt-tool stdio for structured
    /// permission requests via the SDK control protocol.
    pub permission_mode: Option<String>,
    /// 是否在会话中加载 MCP 服务器（默认 false）。
    /// false 时带 --strict-mcp-config 跳过全部 MCP，启动更快；true 时按 CLI 自身配置加载。
    pub enable_mcp: Option<bool>,
    /// 回退用：续接（resume_session_id）时只保留到该消息（含）之前的历史，并分叉出新会话。
    /// 值为 JSONL 里助手消息记录的 uuid。
    pub resume_session_at: Option<String>,
    /// 跟随 CLI 配置：只保留 App 通信必需的参数，MCP、思考档位、输出上限、代理等全部交给
    /// CLI 自己的 settings.json 与系统环境决定，使行为与终端里直接运行 claude 一致。
    /// 此时 model / thinking_level 为 None 表示“CLI 默认”，不传对应参数。
    pub follow_cli: Option<bool>,
    /// 提示建议：每轮结束后 CLI 预测用户下一句话（prompt_suggestion 消息），输入框里按 Tab 填入。
    /// 用初始化控制请求开启（不用 --prompt-suggestions 参数：老版本 CLI 不认识会直接启动失败）。
    pub prompt_suggestions: Option<bool>,
}
