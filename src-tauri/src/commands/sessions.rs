//! CLI 会话管理：列表、搜索、加载、删除/隐藏、导出、项目路径编解码、会话元数据（名称/置顶/归档）与标题生成。

use crate::*;

/// 在阻塞线程池里执行同步文件 IO：会话目录很大时，列表/搜索/加载不再占住 tokio 工作线程。
async fn run_blocking<T, F>(f: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, String> + Send + 'static,
{
    tokio::task::spawn_blocking(f)
        .await
        .map_err(|e| format!("blocking task failed: {}", e))?
}

/// 隐藏名单文件名：只记录“回退”产生的被替换旧分支，每行一个会话 ID。
/// 放在 CLI 配置目录下（与改名文件同处），远程客户端经 ssh 读写的也是这个文件，
/// 这样在任何一台电脑上回退，连到这台主机的所有客户端都会隐藏旧分支。
pub(crate) const HIDDEN_SESSIONS_FILE: &str = "tokenicode_hidden_sessions.txt";

/// 隐藏名单：<CLI 配置目录>/tokenicode_hidden_sessions.txt。
/// 会话列表以 CLI 的 projects 目录为准，这里的 ID 仅在列表中不显示，jsonl 文件保留以便恢复。
pub(crate) fn hidden_sessions_path() -> Result<std::path::PathBuf, String> {
    Ok(claude_config_dir()?.join(HIDDEN_SESSIONS_FILE))
}

/// 旧版隐藏名单（<数据目录>/config/hidden_sessions.txt），只存在本机，远程客户端读不到。
/// 仍然读取它，并在新文件不存在时把内容迁移过去。
fn legacy_hidden_sessions_path() -> Result<std::path::PathBuf, String> {
    app_paths::config_path("hidden_sessions.txt")
}

/// 解析隐藏名单文本：每行一个 ID，忽略空行。
fn parse_hidden_ids(content: &str) -> impl Iterator<Item = String> + '_ {
    content
        .lines()
        .map(|l| l.trim())
        .filter(|l| !l.is_empty())
        .map(String::from)
}

/// 读取隐藏名单（新旧两个文件的并集）。文件不存在或读取失败时视为空。
pub(crate) fn load_hidden_sessions() -> std::collections::HashSet<String> {
    let mut hidden = std::collections::HashSet::new();
    let legacy = legacy_hidden_sessions_path()
        .ok()
        .and_then(|p| std::fs::read_to_string(p).ok());
    if let Ok(path) = hidden_sessions_path() {
        match std::fs::read_to_string(&path) {
            Ok(content) => hidden.extend(parse_hidden_ids(&content)),
            // 新文件还不存在：把旧名单迁移过去，让远程客户端也能读到以前隐藏的旧分支
            Err(_) => {
                if let Some(content) = legacy.as_deref() {
                    if !content.trim().is_empty() && path.parent().is_some_and(|d| d.is_dir()) {
                        let _ = std::fs::write(&path, content);
                    }
                }
            }
        }
    }
    if let Some(content) = legacy.as_deref() {
        hidden.extend(parse_hidden_ids(content));
    }
    hidden
}

/// 会话是否应出现在列表中：排除 desk_* 临时 ID 与被回退隐藏的旧分支。
pub(crate) fn is_listable_session(id: &str, hidden: &std::collections::HashSet<String>) -> bool {
    !id.starts_with("desk_") && !hidden.contains(id)
}

/// 从列表中隐藏一个被替换的会话（不删除 JSONL 文件）。回退功能用它替换可见分支。
#[tauri::command]
pub(crate) async fn hide_session(session_id: String) -> Result<(), String> {
    if session_id.is_empty() || load_hidden_sessions().contains(&session_id) {
        return Ok(());
    }
    use std::io::Write;
    let path = hidden_sessions_path()?;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| format!("Failed to create config dir: {}", e))?;
    }
    let mut file = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
        .map_err(|e| format!("Failed to open hidden sessions: {}", e))?;
    writeln!(file, "{}", session_id).map_err(|e| format!("Failed to write hidden session: {}", e))
}

/// 监听 CLI 会话目录（<配置目录>/projects），jsonl 有新增、修改或删除时，
/// 经 250 毫秒防抖向前端发送 `cli-sessions:changed`（附带变化的文件路径），
/// 使会话列表和已打开的会话内容与 CLI 保持同步。
/// projects 目录尚未创建时（CLI 从未运行）每 3 秒重试，不主动创建该目录。
pub(crate) fn start_sessions_watcher(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        use notify::{Event, EventKind, RecursiveMode, Watcher};
        use std::time::Duration;

        let Ok(dir) = claude_projects_dir() else {
            return;
        };
        while !dir.exists() {
            tokio::time::sleep(Duration::from_secs(3)).await;
        }

        // 通道里传递本次事件涉及的 jsonl 路径；删除整个项目文件夹时路径不带 .jsonl 后缀，
        // 此时发送空列表，仅提示前端刷新会话列表
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<Vec<String>>();
        let mut watcher = match notify::recommended_watcher(move |res: Result<Event, notify::Error>| {
            let Ok(event) = res else { return };
            let jsonl_paths: Vec<String> = event
                .paths
                .iter()
                .filter(|p| p.extension().is_some_and(|e| e == "jsonl"))
                .map(|p| p.to_string_lossy().to_string())
                .collect();
            let relevant = match event.kind {
                EventKind::Remove(_) => true,
                EventKind::Create(_) | EventKind::Modify(_) => !jsonl_paths.is_empty(),
                _ => false,
            };
            if relevant {
                let _ = tx.send(jsonl_paths);
            }
        }) {
            Ok(w) => w,
            Err(e) => {
                eprintln!("[ClaudeDeck] Failed to create sessions watcher: {}", e);
                return;
            }
        };
        if let Err(e) = watcher.watch(&dir, RecursiveMode::Recursive) {
            eprintln!("[ClaudeDeck] Failed to watch {:?}: {}", dir, e);
            return;
        }

        // watcher 需在此作用域内保持存活，否则监听会随之停止
        while let Some(first) = rx.recv().await {
            let mut changed: std::collections::HashSet<String> = first.into_iter().collect();
            // 合并 CLI 连续写入的多次事件；前端还有“文件大小没变就跳过”兜底，短一些也不会重复解析
            tokio::time::sleep(Duration::from_millis(250)).await;
            while let Ok(more) = rx.try_recv() {
                changed.extend(more);
            }
            let _ = app.emit(
                "cli-sessions:changed",
                serde_json::json!({ "paths": changed.into_iter().collect::<Vec<_>>() }),
            );
        }
    });
}

/// 会话 JSONL 最后一条带 `entrypoint` 的记录的写入方：终端里的 claude 为 "cli"，
/// 本应用为 "claudedeck"（旧版本为 "sdk-cli"）。只读取文件末尾 256KB，大会话也不必整个读取。
/// 找不到时返回 None。
#[tauri::command]
pub(crate) async fn session_last_entrypoint(path: String) -> Result<Option<String>, String> {
    if !path.ends_with(".jsonl") {
        return Err("not a session file".to_string());
    }
    run_blocking(move || {
        use std::io::{Read, Seek, SeekFrom};
        const TAIL: u64 = 256 * 1024;
        let mut file = std::fs::File::open(&path).map_err(|e| format!("Cannot open session: {}", e))?;
        let len = file.metadata().map_err(|e| e.to_string())?.len();
        let start = len.saturating_sub(TAIL);
        file.seek(SeekFrom::Start(start)).map_err(|e| e.to_string())?;
        let mut buf = Vec::new();
        file.read_to_end(&mut buf).map_err(|e| e.to_string())?;
        let text = String::from_utf8_lossy(&buf);
        // 从后往前找；从文件中间开始读时第一行可能不完整，解析失败会被跳过
        for line in text.lines().rev() {
            let Ok(value) = serde_json::from_str::<Value>(line) else { continue };
            if let Some(entry) = value.get("entrypoint").and_then(|v| v.as_str()) {
                return Ok(Some(entry.to_string()));
            }
        }
        Ok(None)
    })
    .await
}

/// 按 PID 与进程创建时间（FILETIME，与 CLI 写入的 procStart 同一单位）判断进程是否仍在运行。
/// 比较创建时间是为了排除 PID 被系统回收给其它进程的情况。
fn process_alive(pid: u32, proc_start: Option<u64>) -> bool {
    use windows_sys::Win32::Foundation::{CloseHandle, FILETIME, STILL_ACTIVE};
    use windows_sys::Win32::System::Threading::{
        GetExitCodeProcess, GetProcessTimes, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
    };
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if handle.is_null() {
            return false;
        }
        let mut code = 0u32;
        let running = GetExitCodeProcess(handle, &mut code) != 0 && code == STILL_ACTIVE as u32;
        let empty = FILETIME { dwLowDateTime: 0, dwHighDateTime: 0 };
        let (mut created, mut exited, mut kernel, mut user) = (empty, empty, empty, empty);
        let times_ok = GetProcessTimes(handle, &mut created, &mut exited, &mut kernel, &mut user) != 0;
        CloseHandle(handle);
        if !running {
            return false;
        }
        match proc_start {
            Some(expected) if times_ok => {
                ((created.dwHighDateTime as u64) << 32 | created.dwLowDateTime as u64) == expected
            }
            _ => true,
        }
    }
}

/// 从 CLI 的进程状态文件（<配置目录>/sessions/<pid>.json）中取出终端会话的状态。
/// 本应用启动的进程（entrypoint 为 claudedeck，旧版本为 sdk-*）由应用自己跟踪，这里跳过。
pub(crate) fn terminal_session_entry(record: &Value) -> Option<(u32, Option<u64>, Value)> {
    let entrypoint = record["entrypoint"].as_str().unwrap_or("");
    if entrypoint == "claudedeck" || entrypoint.starts_with("sdk") {
        return None;
    }
    let pid = u32::try_from(record["pid"].as_u64()?).ok()?;
    let session_id = record["sessionId"].as_str().filter(|s| !s.is_empty())?;
    // procStart 是字符串形式的 FILETIME
    let proc_start = match &record["procStart"] {
        Value::String(s) => s.parse::<u64>().ok(),
        v => v.as_u64(),
    };
    let status = record["status"].as_str().unwrap_or("idle");
    Some((pid, proc_start, serde_json::json!({ "sessionId": session_id, "status": status })))
}

/// 列出本机终端里正在运行的 claude 会话及其状态（busy：正在回复，idle：等待输入）。
/// 只返回进程仍然存活的条目：进程被强制结束时状态文件可能残留。
#[tauri::command]
pub(crate) async fn list_terminal_sessions() -> Result<Vec<Value>, String> {
    let dir = claude_config_dir()?.join("sessions");
    run_blocking(move || {
        let Ok(entries) = std::fs::read_dir(&dir) else { return Ok(vec![]) };
        let mut result = vec![];
        for entry in entries.flatten() {
            let path = entry.path();
            if path.extension().and_then(|e| e.to_str()) != Some("json") {
                continue;
            }
            let Ok(text) = std::fs::read_to_string(&path) else { continue };
            let Ok(record) = serde_json::from_str::<Value>(&text) else { continue };
            let Some((pid, proc_start, item)) = terminal_session_entry(&record) else { continue };
            if process_alive(pid, proc_start) {
                result.push(item);
            }
        }
        Ok(result)
    })
    .await
}

/// Delete a session: delete the .jsonl file under the CLI projects dir
#[tauri::command]
pub(crate) async fn delete_session(_session_id: String, session_path: String) -> Result<(), String> {
    if session_path.starts_with(commands::remote::REMOTE_SCHEME) {
        return commands::remote::delete_remote_session(&session_path).await;
    }
    // 仅允许删除 CLI projects 目录内的 jsonl（P0-1 fix）
    if !session_path.is_empty() {
        let target = std::path::Path::new(&session_path);
        if target.exists() {
            let canonical = target
                .canonicalize()
                .map_err(|e| format!("Failed to canonicalize path: {}", e))?;
            // 白名单目录也需规范化，否则 Windows 下 \\?\ 前缀会导致 starts_with 误判
            let allowed_dir = claude_projects_dir()?
                .canonicalize()
                .map_err(|e| format!("Failed to canonicalize projects dir: {}", e))?;
            if !canonical.starts_with(&allowed_dir) {
                return Err(format!(
                    "Refusing to delete file outside CLI projects dir: {:?}",
                    canonical
                ));
            }
            std::fs::remove_file(&canonical)
                .map_err(|e| format!("Failed to delete session file: {}", e))?;
        }
    }
    Ok(())
}

/// 是否为用户亲自发出的消息：普通输入、粘贴内容、/命令都算；
/// 工具结果、CLI 注入的提示（isMeta）、压缩摘要、后台任务通知、本地命令的输出不算。
pub(crate) fn is_user_prompt(record: &Value) -> bool {
    if record["type"].as_str() != Some("user")
        || record["isMeta"].as_bool() == Some(true)
        || record["isCompactSummary"].as_bool() == Some(true)
        || record["isSidechain"].as_bool() == Some(true)
    {
        return false;
    }
    // origin 缺失为旧格式（视为用户输入）；有 origin 时只认 human
    if let Some(kind) = record["origin"]["kind"].as_str() {
        if kind != "human" {
            return false;
        }
    }
    let text = match &record["message"]["content"] {
        Value::String(s) => s.as_str(),
        Value::Array(blocks) => {
            // 只有 tool_result 的是工具结果回传
            if !blocks.iter().any(|b| b["type"].as_str() != Some("tool_result")) {
                return false;
            }
            blocks.iter().find_map(|b| b["text"].as_str()).unwrap_or("")
        }
        _ => return false,
    };
    let text = text.trim_start();
    !(text.starts_with("<local-command-stdout") || text.starts_with("<local-command-stderr"))
}

/// 把 JSONL 里的 ISO 8601 UTC 时间（如 2026-10-21T14:12:54.123Z）转成 Unix 毫秒
pub(crate) fn parse_iso_millis(ts: &str) -> Option<u64> {
    let b = ts.as_bytes();
    if b.len() < 20 || b[4] != b'-' || b[7] != b'-' || b[10] != b'T' || b[13] != b':' || b[16] != b':' {
        return None;
    }
    let num = |r: std::ops::Range<usize>| ts.get(r)?.parse::<i64>().ok();
    let (y, mo, d) = (num(0..4)?, num(5..7)?, num(8..10)?);
    let (h, mi, s) = (num(11..13)?, num(14..16)?, num(17..19)?);
    let mut ms = 0i64;
    if b[19] == b'.' {
        let frac: String = ts[20..].chars().take_while(|c| c.is_ascii_digit()).collect();
        let digits = format!("{:0<3}", &frac[..frac.len().min(3)]);
        ms = digits.parse().ok()?;
    }
    // 公历日期转天数（Howard Hinnant 的 days_from_civil）
    let y2 = if mo <= 2 { y - 1 } else { y };
    let era = y2.div_euclid(400);
    let yoe = y2 - era * 400;
    let mp = (mo + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146097 + doe - 719468;
    let total = ((days * 24 + h) * 60 + mi) * 60 + s;
    u64::try_from(total * 1000 + ms).ok()
}

/// 一行 JSONL 若是用户亲自发出的消息，返回它的时间（Unix 毫秒）
fn prompt_time_of_line(line: &[u8]) -> Option<u64> {
    // 先做廉价的字节匹配，绝大多数行（助手回复、工具结果）不必解析 JSON
    if !line.windows(6).any(|w| w == b"\"user\"") {
        return None;
    }
    let record: Value = serde_json::from_slice(line).ok()?;
    if !is_user_prompt(&record) {
        return None;
    }
    parse_iso_millis(record["timestamp"].as_str()?)
}

/// 两次发消息间隔达到这个时长（毫秒），算开始新一轮使用。
/// 改这里要同步改前端 sessionStore 的 ACTIVE_GAP_MS 和 remote.rs 里远端脚本的毫秒数。
pub(crate) const ACTIVE_GAP_MS: u64 = 60 * 60 * 1000;

/// 会话里用户亲自发出的消息的时间（Unix 毫秒），用于会话列表排序
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct PromptTimes {
    /// 最后一条用户消息的时间
    pub(crate) last: u64,
    /// 这一轮连续使用开始的时间：往前数，第一条与上一条间隔达到 ACTIVE_GAP_MS 的用户消息。
    /// 列表按它排序，连续使用期间位置不动，隔一段时间再回来才上移
    pub(crate) active_since: u64,
}

impl PromptTimes {
    /// 按时间顺序追加一条新的用户消息
    fn push(prev: Option<PromptTimes>, t: u64) -> PromptTimes {
        match prev {
            Some(p) if t.saturating_sub(p.last) < ACTIVE_GAP_MS => PromptTimes { last: t.max(p.last), active_since: p.active_since },
            _ => PromptTimes { last: t, active_since: t },
        }
    }
}

/// 用户消息时间的缓存：路径 → (已扫描到的位置（最后一个换行之后），结果)。
/// JSONL 只追加写入，文件变大时只需扫描新追加的完整行。
type LastPromptCache = std::sync::Mutex<HashMap<std::path::PathBuf, (u64, Option<PromptTimes>)>>;
static LAST_PROMPT_CACHE: std::sync::LazyLock<LastPromptCache> =
    std::sync::LazyLock::new(|| std::sync::Mutex::new(HashMap::new()));

/// 从后往前最多扫描的字节数：超大会话里找不到时放弃，退回按修改时间排序
const LAST_PROMPT_SCAN_LIMIT: u64 = 32 * 1024 * 1024;

/// 会话里最后一条用户消息的时间和这一轮使用开始的时间：
/// 正在回复的会话会持续写入文件，按修改时间排序会让几个同时运行的会话来回跳动。
pub(crate) fn last_prompt_at(path: &std::path::Path) -> Option<PromptTimes> {
    use std::io::{Read, Seek, SeekFrom};
    let mut file = std::fs::File::open(path).ok()?;
    let len = file.metadata().ok()?.len();
    let cached = LAST_PROMPT_CACHE.lock().ok()?.get(path).copied();

    let (scanned_to, result) = match cached {
        // 文件没有新的完整行
        Some((pos, value)) if pos == len => return value,
        // 增量：按时间顺序处理新追加的部分
        Some((pos, value)) if pos < len => {
            file.seek(SeekFrom::Start(pos)).ok()?;
            let mut buf = Vec::new();
            file.read_to_end(&mut buf).ok()?;
            let Some(last_nl) = buf.iter().rposition(|b| *b == b'\n') else { return value };
            let result = buf[..last_nl]
                .split(|b| *b == b'\n')
                .filter_map(prompt_time_of_line)
                .fold(value, |acc, t| Some(PromptTimes::push(acc, t)));
            (pos + last_nl as u64 + 1, result)
        }
        // 首次或文件被截断：从文件末尾按块往前找，直到遇到间隔达到 ACTIVE_GAP_MS 的两条用户消息
        _ => {
            const CHUNK: u64 = 256 * 1024;
            let mut pos = len;
            let mut carry: Vec<u8> = Vec::new();
            let mut scanned_to = None;
            let mut found: Option<PromptTimes> = None;
            let mut done = false;
            while !done && pos > 0 && len - pos < LAST_PROMPT_SCAN_LIMIT {
                let start = pos.saturating_sub(CHUNK);
                file.seek(SeekFrom::Start(start)).ok()?;
                let mut buf = vec![0u8; (pos - start) as usize];
                file.read_exact(&mut buf).ok()?;
                if scanned_to.is_none() {
                    // 末尾可能是正在写入的半行，缓存位置记在最后一个换行之后
                    if let Some(i) = buf.iter().rposition(|b| *b == b'\n') {
                        scanned_to = Some(start + i as u64 + 1);
                    }
                }
                buf.extend_from_slice(&carry);
                let mut segs: Vec<&[u8]> = buf.split(|b| *b == b'\n').collect();
                // 块开头可能是不完整的行，留到下一块拼接
                let head = if start > 0 { segs.remove(0).to_vec() } else { Vec::new() };
                for t in segs.into_iter().rev().filter_map(prompt_time_of_line) {
                    match found.as_mut() {
                        None => found = Some(PromptTimes { last: t, active_since: t }),
                        Some(p) if p.active_since.saturating_sub(t) < ACTIVE_GAP_MS => p.active_since = p.active_since.min(t),
                        Some(_) => {
                            done = true;
                            break;
                        }
                    }
                }
                carry = head;
                pos = start;
            }
            (scanned_to.unwrap_or(0), found)
        }
    };
    if let Ok(mut cache) = LAST_PROMPT_CACHE.lock() {
        cache.insert(path.to_path_buf(), (scanned_to, result));
    }
    result
}

#[tauri::command]
pub(crate) async fn list_sessions() -> Result<Vec<Value>, String> {
    run_blocking(list_sessions_blocking).await
}

fn list_sessions_blocking() -> Result<Vec<Value>, String> {
    let claude_dir = claude_projects_dir()?;

    if !claude_dir.exists() {
        return Ok(vec![]);
    }

    // 以 CLI 的 projects 目录为准，仅排除临时 ID 与回退隐藏的旧分支
    let hidden = load_hidden_sessions();

    let mut sessions = vec![];
    if let Ok(entries) = std::fs::read_dir(&claude_dir) {
        for entry in entries.flatten() {
            if entry.path().is_dir() {
                if let Ok(files) = std::fs::read_dir(entry.path()) {
                    for file in files.flatten() {
                        let path = file.path();
                        if path.extension().is_some_and(|e| e == "jsonl") {
                            if let Some(name) = path.file_stem() {
                                let id = name.to_string_lossy().to_string();

                                if !is_listable_session(&id, &hidden) {
                                    continue;
                                }

                                // Get file metadata for timestamp
                                let modified = std::fs::metadata(&path)
                                    .and_then(|m| m.modified())
                                    .ok()
                                    .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                                    .map(|d| d.as_millis() as u64)
                                    .unwrap_or(0);

                                // Read the first few lines to extract preview and cwd.
                                // A session must remain visible even when it has no
                                // assistant record yet (for example after an API failure).
                                let (preview, cwd) = extract_session_info(&path);

                                // Use cwd from JSONL if available (authoritative),
                                // otherwise fall back to decoding the directory name.
                                let project_dir = entry.file_name().to_string_lossy().to_string();
                                let project_name = resolve_project_path(&cwd, &project_dir);

                                let prompts = last_prompt_at(&path);
                                sessions.push(serde_json::json!({
                                    "id": id,
                                    "path": path.to_string_lossy(),
                                    "project": project_name,
                                    "projectDir": project_dir,
                                    "modifiedAt": modified,
                                    // 最后一条用户消息的时间、这一轮使用开始的时间（列表按后者排序）；
                                    // 找不到时为 0，前端退回修改时间
                                    "lastPromptAt": prompts.map_or(0, |p| p.last),
                                    "activeSince": prompts.map_or(0, |p| p.active_since),
                                    "preview": preview,
                                }));
                            }
                        }
                    }
                }
            }
        }
    }

    // Sort by modified time, newest first
    sessions.sort_by(|a, b| {
        let ta = a["modifiedAt"].as_u64().unwrap_or(0);
        let tb = b["modifiedAt"].as_u64().unwrap_or(0);
        tb.cmp(&ta)
    });

    Ok(sessions)
}

/// Search across listed session JSONL files for a query string.
/// Returns matching sessions with snippets, sorted by match_count descending (max 50).
#[tauri::command]
pub(crate) async fn search_sessions(query: String) -> Result<Vec<Value>, String> {
    run_blocking(move || search_sessions_blocking(query)).await
}

fn search_sessions_blocking(query: String) -> Result<Vec<Value>, String> {
    if query.len() < 2 {
        return Ok(vec![]);
    }

    let claude_dir = claude_projects_dir()?;

    if !claude_dir.exists() {
        return Ok(vec![]);
    }

    let hidden = load_hidden_sessions();
    let query_lower = query.to_lowercase();

    let mut results: Vec<Value> = Vec::new();

    if let Ok(entries) = std::fs::read_dir(&claude_dir) {
        for entry in entries.flatten() {
            if entry.path().is_dir() {
                if let Ok(files) = std::fs::read_dir(entry.path()) {
                    for file in files.flatten() {
                        let path = file.path();
                        if path.extension().is_some_and(|e| e == "jsonl") {
                            if let Some(name) = path.file_stem() {
                                let id = name.to_string_lossy().to_string();
                                if !is_listable_session(&id, &hidden) {
                                    continue;
                                }
                                if let Some(result) = search_session_file(&path, &query_lower) {
                                    results.push(result);
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    // Sort by match_count descending
    results.sort_by(|a, b| {
        let ca = a["match_count"].as_u64().unwrap_or(0);
        let cb = b["match_count"].as_u64().unwrap_or(0);
        cb.cmp(&ca)
    });

    results.truncate(50);
    Ok(results)
}

/// Search a single session JSONL file for the query string.
/// Returns a JSON value with session_id, snippet, match_count, and match_role if any matches found.
pub(crate) fn search_session_file(path: &std::path::Path, query_lower: &str) -> Option<serde_json::Value> {
    use std::io::BufRead;

    let file = std::fs::File::open(path).ok()?;
    let reader = std::io::BufReader::new(file);

    let session_id = path.file_stem()?.to_string_lossy().to_string();

    let mut match_count: u64 = 0;
    let mut first_snippet = String::new();
    let mut first_role = String::new();
    let mut snippets_collected: usize = 0;

    for line in reader.lines() {
        let line = match line {
            Ok(l) => l,
            Err(_) => continue,
        };

        // Quick rejection: skip lines where the query doesn't appear at all
        let line_lower = line.to_lowercase();
        if !line_lower.contains(query_lower) {
            continue;
        }

        // Skip lines that aren't user or assistant messages (raw string check before JSON parse)
        if !line.contains("\"type\":\"user\"")
            && !line.contains("\"type\":\"human\"")
            && !line.contains("\"type\":\"assistant\"")
            && !line.contains("\"type\": \"user\"")
            && !line.contains("\"type\": \"human\"")
            && !line.contains("\"type\": \"assistant\"")
            && !line.contains("\"role\":\"user\"")
            && !line.contains("\"role\":\"assistant\"")
            && !line.contains("\"role\": \"user\"")
            && !line.contains("\"role\": \"assistant\"")
        {
            continue;
        }

        let obj: Value = match serde_json::from_str(&line) {
            Ok(v) => v,
            Err(_) => continue,
        };

        // Determine role
        let role = if obj["type"].as_str() == Some("human")
            || obj["type"].as_str() == Some("user")
            || obj["message"]["role"].as_str() == Some("user")
        {
            "user"
        } else if obj["type"].as_str() == Some("assistant")
            || obj["message"]["role"].as_str() == Some("assistant")
        {
            "assistant"
        } else {
            continue;
        };

        // Skip meta and sidechain messages
        if obj["isMeta"].as_bool() == Some(true) || obj["isSidechain"].as_bool() == Some(true) {
            continue;
        }

        // Extract text from content blocks
        let content_arr = obj["content"]
            .as_array()
            .or_else(|| obj["message"]["content"].as_array());

        let mut text_parts: Vec<String> = Vec::new();
        if let Some(blocks) = content_arr {
            for block in blocks {
                let block_type = block["type"].as_str().unwrap_or("");
                if block_type == "tool_result"
                    || block_type == "tool_use"
                    || block_type == "thinking"
                    || block_type == "image"
                {
                    continue;
                }
                if block_type == "text" {
                    if let Some(text) = block["text"].as_str() {
                        text_parts.push(text.to_string());
                    }
                }
            }
        }

        let full_text = text_parts.join(" ");
        let full_text_lower = full_text.to_lowercase();

        if !full_text_lower.contains(query_lower) {
            continue;
        }

        match_count += 1;

        if snippets_collected < 3 {
            // Extract snippet using char indices for Unicode safety
            let chars: Vec<char> = full_text_lower.chars().collect();
            if let Some(char_pos) = chars
                .windows(query_lower.chars().count())
                .position(|w| w.iter().collect::<String>() == query_lower)
            {
                let original_chars: Vec<char> = full_text.chars().collect();
                let total_chars = original_chars.len();
                let start = char_pos.saturating_sub(75);
                let end = std::cmp::min(total_chars, char_pos + query_lower.chars().count() + 75);

                let mut snippet: String = original_chars[start..end].iter().collect();
                if start > 0 {
                    snippet = format!("...{}", snippet);
                }
                if end < total_chars {
                    snippet = format!("{}...", snippet);
                }

                if snippets_collected == 0 {
                    first_snippet = snippet;
                    first_role = role.to_string();
                }
                snippets_collected += 1;
            }
        }
    }

    if match_count > 0 {
        Some(serde_json::json!({
            "session_id": session_id,
            "snippet": first_snippet,
            "match_count": match_count,
            "match_role": first_role,
        }))
    } else {
        None
    }
}

/// Extract preview (first user message) and cwd from a session .jsonl file.
/// Returns (preview, cwd) — cwd may be empty if not found.
pub(crate) fn extract_session_info(path: &std::path::Path) -> (String, String) {
    use std::io::BufRead;
    let file = match std::fs::File::open(path) {
        Ok(f) => f,
        Err(_) => return (String::new(), String::new()),
    };
    let reader = std::io::BufReader::new(file);
    let mut cwd = String::new();
    let mut preview = String::new();

    // Scan up to 100 lines to find cwd and the first real user message.
    for line in reader.lines().take(100) {
        let line = match line {
            Ok(l) => l,
            Err(_) => continue,
        };
        let json = match serde_json::from_str::<Value>(&line) {
            Ok(j) => j,
            Err(_) => continue,
        };

        // Extract cwd from the first line that has it
        if cwd.is_empty() {
            if let Some(c) = json["cwd"].as_str() {
                if !c.is_empty() {
                    cwd = c.to_string();
                }
            }
        }

        // Extract preview from first user message
        if preview.is_empty() {
            let is_user = json["type"].as_str() == Some("human")
                || json["type"].as_str() == Some("user")
                || json["role"].as_str() == Some("user")
                || json["message"]["role"].as_str() == Some("user");

            if !is_user {
                continue;
            }
            // isMeta 消息是 CLI 注入的内部提示（比如本地命令的 caveat 包装），
            // 不是用户真正输入的内容，跳过避免把这段提示文字当预览显示出来
            if json["isMeta"].as_bool() == Some(true) {
                continue;
            }

            // Try to extract text from message.content array
            if let Some(content) = json["message"]["content"].as_array() {
                // First pass: look for direct text blocks
                for block in content {
                    if let Some(text) = block["text"].as_str() {
                        let trimmed = text.trim();
                        if !trimmed.is_empty() {
                            preview = trimmed.chars().take(120).collect();
                            break;
                        }
                    }
                }
                // Second pass: look for text inside nested content
                if preview.is_empty() {
                    for block in content {
                        if let Some(inner) = block["content"].as_array() {
                            for inner_block in inner {
                                if let Some(text) = inner_block["text"].as_str() {
                                    let trimmed = text.trim();
                                    if !trimmed.is_empty() {
                                        preview = trimmed.chars().take(120).collect();
                                        break;
                                    }
                                }
                            }
                            if !preview.is_empty() {
                                break;
                            }
                        }
                        if let Some(text) = block["content"].as_str() {
                            let trimmed = text.trim();
                            if !trimmed.is_empty() {
                                preview = trimmed.chars().take(120).collect();
                                break;
                            }
                        }
                    }
                }
            }
            // Try direct content string
            if preview.is_empty() {
                if let Some(text) = json["message"]["content"].as_str() {
                    let trimmed = text.trim();
                    if !trimmed.is_empty() {
                        preview = trimmed.chars().take(120).collect();
                    }
                }
            }
        }

        // Stop early if we have both
        if !cwd.is_empty() && !preview.is_empty() {
            break;
        }
    }
    (preview, cwd)
}

/// Decode project directory name back to readable path.
///
/// Claude CLI encodes paths by replacing `/` with `-`, e.g.:
///   /Users/tinyzhuang/Desktop/ppt-maker → -Users-tinyzhuang-Desktop-ppt-maker
///
/// Simple `.replace('-', '/')` fails when directory names contain hyphens
/// (e.g. "ppt-maker" becomes "ppt/maker").
///
/// Claude CLI encodes project paths by replacing `/`, `.`, and ` ` (space)
/// with `-`. This is lossy: "a-b" could mean "a/b", "a.b", "a b", or literal
/// "a-b". We resolve ambiguity via greedy filesystem probing.
///
/// Strategy: greedily match real filesystem segments from left to right.
/// At each position, try the longest possible segment first.  For each
/// candidate span of dash-separated parts, try joining them with the
/// original `-`, then ` ` (space), then `.` — whichever produces a path
/// that actually exists on disk wins.
/// CLI 把工作目录编码成 projects 下的目录名：每个不是 ASCII 字母数字的字符（含中文）都换成 '-'。
pub(crate) fn encode_project_dir(path: &str) -> String {
    path.chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .collect()
}

/// 决定一个会话所属项目的真实路径。
/// 会话文件里记录的 cwd 可能已过时：项目从 E:\GaussDB 搬到 F:\AI\mywork\GaussDB 后，
/// 会话文件被放进了新位置对应的目录，但里面记录的仍是旧 cwd。而 CLI 是按“当前目录编码成的目录名”
/// 去找会话文件的，所以：
/// 1. cwd 编码后正好等于所在目录名，说明 cwd 就是它，直接用；
/// 2. 否则用目录名还原出的路径（按磁盘实际存在的目录探测），存在就用它；
/// 3. 都不行才退回记录的 cwd（没有 cwd 则用还原结果），此时提示“目录缺失”是准确的。
pub(crate) fn resolve_project_path(cwd: &str, project_dir: &str) -> String {
    if !cwd.is_empty() && encode_project_dir(cwd) == project_dir {
        return cwd.to_string();
    }
    let mut decoded = decode_project_name(project_dir);
    // 还原出的 Windows 路径可能在盘符后多一个反斜杠（F:\AI），会让项目键和 CLI 编码出的目录名都对不上
    if !decoded.starts_with("\\\\") {
        while decoded.contains("\\\\") {
            decoded = decoded.replace("\\\\", "\\");
        }
    }
    if std::path::Path::new(&decoded).exists() {
        return decoded;
    }
    if cwd.is_empty() {
        decoded
    } else {
        cwd.to_string()
    }
}

pub(crate) fn decode_project_name(encoded: &str) -> String {
    // Detect Windows-style encoded paths: "C-Users-..." (drive letter prefix without leading dash)
    // vs Unix-style: "-Users-..." (leading dash = root /)
    let is_windows_path = encoded.len() >= 2
        && encoded.as_bytes()[0].is_ascii_alphabetic()
        && encoded.as_bytes()[1] == b'-';

    let (trimmed, root, sep) = if is_windows_path {
        // Windows: "C-Users-foo" → root = "C:\", rest = "Users-foo"
        let drive = &encoded[0..1];
        let rest = &encoded[2..]; // skip "C-"
        (rest, format!("{}:\\", drive), "\\")
    } else {
        // Unix: "-Users-foo" → root = "/", rest = "Users-foo"
        let rest = encoded.strip_prefix('-').unwrap_or(encoded);
        (rest, "/".to_string(), "/")
    };

    let parts: Vec<&str> = trimmed.split('-').collect();

    if parts.is_empty() {
        return encoded.to_string();
    }

    let mut decoded_segments: Vec<String> = Vec::new();
    let mut i = 0;

    while i < parts.len() {
        let mut best_len = 1;
        let mut best_segment = parts[i].to_string();

        // Build the parent path for existence checking
        let parent = if decoded_segments.is_empty() {
            root.clone()
        } else {
            format!("{}{}", root, decoded_segments.join(sep))
        };

        // Try combining parts[i..j], longest first.
        // For each candidate length, try multiple join separators.
        let max_j = parts.len().min(i + 10); // limit lookahead
        let mut found = false;
        'outer: for j in (i + 1..=max_j).rev() {
            let slice = &parts[i..j];
            // Separators to try: hyphen (original name), space, dot
            for join_sep in ["-", " ", "."] {
                let candidate = slice.join(join_sep);
                let full_path = format!(
                    "{}{}{}",
                    parent,
                    if parent.ends_with(sep) { "" } else { sep },
                    candidate
                );
                if std::path::Path::new(&full_path).exists() {
                    best_len = j - i;
                    best_segment = candidate;
                    found = true;
                    break 'outer;
                }
            }
        }

        // Handle empty parts from consecutive dashes (e.g. "/." encoded as "--").
        // If we're at an empty part and no filesystem match was found, try
        // prepending a "." to the next segment (hidden dirs like .claude).
        if !found && parts[i].is_empty() {
            // Collect consecutive empty parts (each represents one encoded char)
            let start = i;
            while i < parts.len() && parts[i].is_empty() {
                i += 1;
            }
            let dot_count = i - start; // number of dots/special chars

            if i < parts.len() {
                // Try interpreting as dot-prefixed segment:
                // e.g. empty + "claude-worktrees" → ".claude-worktrees"
                let prefix = ".".repeat(dot_count);
                // Greedy match on the remaining parts after the dots
                let remaining_max = parts.len().min(i + 10);
                let mut dot_found = false;
                for j in (i + 1..=remaining_max).rev() {
                    for join_sep in ["-", " ", "."] {
                        let after = parts[i..j].join(join_sep);
                        let candidate = format!("{}{}", prefix, after);
                        let full_path = format!(
                            "{}{}{}",
                            parent,
                            if parent.ends_with(sep) { "" } else { sep },
                            candidate
                        );
                        if std::path::Path::new(&full_path).exists() {
                            decoded_segments.push(candidate);
                            i = j;
                            dot_found = true;
                            break;
                        }
                    }
                    if dot_found {
                        break;
                    }
                }
                if !dot_found {
                    // Fallback: just use dot + next part as segment
                    let candidate = format!("{}{}", prefix, parts[i]);
                    decoded_segments.push(candidate);
                    i += 1;
                }
            } else {
                // Trailing empty parts — append dots to last segment or ignore
                if let Some(prev) = decoded_segments.last_mut() {
                    prev.push_str(&".".repeat(dot_count));
                }
            }
            continue;
        }

        decoded_segments.push(best_segment);
        i += best_len;
    }

    format!("{}{}", root, decoded_segments.join(sep))
}

/// 去掉会话记录里前端用不到的大块数据，只影响传给前端的副本，不改动磁盘文件：
/// - `toolUseResult`：工具结果的结构化副本（截图时是完整 base64），前端只判断它是否存在，对象/数组替换为 true；
/// - `image` 内容块（含 tool_result 里的截图）：前端提取文字时本就忽略图片。
///
/// 截图多的会话里这两部分可占文件体积的 95% 以上（实测 155MB → 约 4MB），
/// 不瘦身的话每次打开都要经 IPC 传输并在界面主线程上解析，切换会话会明显卡顿。
/// 记录本身一条不删：回退要沿 parentUuid 回溯消息链。
pub(crate) fn slim_session_record(record: &mut Value) {
    let Some(obj) = record.as_object_mut() else { return };
    // 只替换对象/数组（大块数据都在这里）；字符串等原样保留，避免改变前端的真假判断
    if let Some(v) = obj.get_mut("toolUseResult") {
        if v.is_object() || v.is_array() {
            *v = Value::Bool(true);
        }
    }
    let Some(blocks) = obj
        .get_mut("message")
        .and_then(|m| m.get_mut("content"))
        .and_then(|c| c.as_array_mut())
    else {
        return;
    };
    blocks.retain(|b| b["type"].as_str() != Some("image"));
    for block in blocks.iter_mut() {
        if block["type"].as_str() != Some("tool_result") {
            continue;
        }
        if let Some(inner) = block.get_mut("content").and_then(|c| c.as_array_mut()) {
            inner.retain(|b| b["type"].as_str() != Some("image"));
        }
    }
}

#[tauri::command]
pub(crate) async fn load_session(path: String) -> Result<Vec<Value>, String> {
    // 远程会话（ssh:// URI）经 ssh 读取
    if path.starts_with(commands::remote::REMOTE_SCHEME) {
        let mut records = commands::remote::load_remote_session(&path).await?;
        records.iter_mut().for_each(slim_session_record);
        return Ok(records);
    }
    run_blocking(move || {
        let file = std::fs::File::open(&path).map_err(|e| format!("Failed to open session: {}", e))?;
        let reader = std::io::BufReader::new(file);
        let mut messages = vec![];
        for line in jsonl_lines(reader) {
            if let Ok(mut json) = serde_json::from_str::<Value>(&line) {
                slim_session_record(&mut json);
                messages.push(json);
            }
        }
        Ok(messages)
    })
    .await
}

/// 只读远程会话的本地缓存镜像、不连 ssh（打开远程会话时先显示，连接成功后再刷新）。
#[tauri::command]
pub(crate) async fn load_cached_session(path: String) -> Result<Vec<Value>, String> {
    if !path.starts_with(commands::remote::REMOTE_SCHEME) {
        return Err("only remote sessions have a local cache".to_string());
    }
    run_blocking(move || {
        let mut records = commands::remote::load_remote_session_cache(&path)?;
        records.iter_mut().for_each(slim_session_record);
        Ok(records)
    })
    .await
}

/// 增量读取本机会话 JSONL：从字节偏移 offset 开始读到末尾最后一个完整行，返回新记录与新的偏移。
/// offset 为 0、超过文件长度（文件被截断或重写）、或不在行首时，改为从头读取并置 reset=true，
/// 前端据此丢弃缓存的旧记录。末尾尚未写完的半行留到下次再读。
#[tauri::command]
pub(crate) async fn load_session_tail(path: String, offset: u64) -> Result<Value, String> {
    if path.starts_with(commands::remote::REMOTE_SCHEME) {
        return Err("remote sessions do not support incremental loading".to_string());
    }
    run_blocking(move || read_session_tail(&path, offset)).await
}

/// load_session_tail 的同步实现
pub(crate) fn read_session_tail(path: &str, offset: u64) -> Result<Value, String> {
    use std::io::{Read, Seek, SeekFrom};
    let mut file = std::fs::File::open(path).map_err(|e| format!("Failed to open session: {}", e))?;
    let len = file.metadata().map_err(|e| e.to_string())?.len();

    // 偏移仍有效的条件：在文件范围内，且前一个字节是换行（即位于行首）
    let mut start = offset;
    if start > len {
        start = 0;
    } else if start > 0 {
        let mut prev = [0u8; 1];
        file.seek(SeekFrom::Start(start - 1)).map_err(|e| e.to_string())?;
        file.read_exact(&mut prev).map_err(|e| e.to_string())?;
        if prev[0] != b'\n' {
            start = 0;
        }
    }

    file.seek(SeekFrom::Start(start)).map_err(|e| e.to_string())?;
    let mut buf = Vec::new();
    file.read_to_end(&mut buf).map_err(|e| e.to_string())?;
    // 只处理到最后一个换行为止
    let complete = buf.iter().rposition(|b| *b == b'\n').map_or(0, |i| i + 1);

    let mut records = vec![];
    for line in buf[..complete].split(|b| *b == b'\n') {
        if line.is_empty() {
            continue;
        }
        let text = String::from_utf8_lossy(line);
        if let Ok(mut json) = serde_json::from_str::<Value>(text.trim_end_matches('\r')) {
            slim_session_record(&mut json);
            records.push(json);
        }
    }
    Ok(serde_json::json!({
        "records": records,
        "end": start + complete as u64,
        "reset": start == 0,
    }))
}

/// Compute billing totals and the latest occupied-context snapshot from a
/// persisted Claude session JSONL file. Assistant records may be repeated once
/// per content block, so totals are de-duplicated by message id.
pub(crate) fn compute_session_tokens<R: std::io::BufRead>(reader: R) -> Value {
    let mut seen_message_ids = std::collections::HashSet::new();
    let mut total_input_tokens: u64 = 0;
    let mut total_output_tokens: u64 = 0;
    let mut context_input_tokens: u64 = 0;
    let mut context_output_tokens: u64 = 0;
    // 最后一次真实 API 调用的模型，前端据此判断上下文窗口（200K / 1M）
    let mut model = String::new();

    for line in jsonl_lines(reader) {
        let Ok(json) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        // 压缩边界：之后的上下文以压缩后的 token 数为准（磁盘 JSONL 里是驼峰的 compactMetadata）。
        // 否则压缩后还没有新回复的会话会一直显示压缩前的数值。
        if json["type"].as_str() == Some("system") && json["subtype"].as_str() == Some("compact_boundary") {
            context_input_tokens = json["compactMetadata"]["postTokens"].as_u64().unwrap_or(0);
            context_output_tokens = 0;
            continue;
        }
        if json["type"].as_str() != Some("assistant") {
            continue;
        }
        let message = &json["message"];
        let usage = &message["usage"];
        if !usage.is_object() {
            continue;
        }
        // CLI 自己合成的消息（如报错提示）用量全为 0，不是真实的上下文快照
        if message["model"].as_str() == Some("<synthetic>") {
            continue;
        }

        let input = usage["input_tokens"].as_u64().unwrap_or(0);
        let output = usage["output_tokens"].as_u64().unwrap_or(0);
        let cache_read = usage["cache_read_input_tokens"].as_u64().unwrap_or(0);
        let direct_cache_creation = usage["cache_creation_input_tokens"].as_u64().unwrap_or(0);
        let cache_creation = if direct_cache_creation > 0 {
            direct_cache_creation
        } else {
            usage["cache_creation"]["ephemeral_1h_input_tokens"].as_u64().unwrap_or(0)
                + usage["cache_creation"]["ephemeral_5m_input_tokens"].as_u64().unwrap_or(0)
        };

        // The latest assistant API call is the authoritative context snapshot.
        context_input_tokens = input + cache_read + cache_creation;
        context_output_tokens = output;
        if let Some(m) = message["model"].as_str() {
            if !m.is_empty() {
                model = m.to_string();
            }
        }

        let message_id = message["id"].as_str().unwrap_or_default();
        if !message_id.is_empty() && seen_message_ids.insert(message_id.to_string()) {
            total_input_tokens += input;
            total_output_tokens += output;
        }
    }

    serde_json::json!({
        "totalInputTokens": total_input_tokens,
        "totalOutputTokens": total_output_tokens,
        "contextInputTokens": context_input_tokens,
        "contextOutputTokens": context_output_tokens,
        "model": model,
    })
}

#[tauri::command]
pub(crate) async fn get_session_tokens(session_id: String) -> Result<Value, String> {
    run_blocking(move || get_session_tokens_blocking(session_id)).await
}

fn get_session_tokens_blocking(session_id: String) -> Result<Value, String> {
    // Find the JSONL file: <CLI 配置目录>/projects/<any-project>/<session_id>.jsonl
    let projects_dir = claude_projects_dir()?;
    let mut jsonl_path = None;

    if projects_dir.exists() {
        if let Ok(entries) = std::fs::read_dir(&projects_dir) {
            for entry in entries.flatten() {
                if !entry.path().is_dir() {
                    continue;
                }
                let candidate = entry.path().join(format!("{}.jsonl", session_id));
                if candidate.exists() {
                    jsonl_path = Some(candidate);
                    break;
                }
            }
        }
    }

    let path = jsonl_path.ok_or_else(|| format!("Session JSONL not found for: {}", session_id))?;

    let file = std::fs::File::open(&path)
        .map_err(|e| format!("Failed to open session JSONL: {}", e))?;
    Ok(compute_session_tokens(std::io::BufReader::new(file)))
}
#[tauri::command]
pub(crate) async fn export_session_markdown(path: String, output_path: String) -> Result<(), String> {
    use std::io::Write;
    // 远程会话（ssh:// URI）经 ssh 读取，和 load_session 保持一致
    let records: Vec<Value> = if path.starts_with(commands::remote::REMOTE_SCHEME) {
        commands::remote::load_remote_session(&path).await?
    } else {
        let file = std::fs::File::open(&path).map_err(|e| format!("Failed to open session: {}", e))?;
        jsonl_lines(std::io::BufReader::new(file))
            .filter_map(|line| serde_json::from_str::<Value>(&line).ok())
            .collect()
    };

    let mut md = String::from("# Claude Code Session\n\n");
    md.push_str(&format!("*Exported from: {}*\n\n---\n\n", path));

    for json in &records {
        let msg_type = json["type"].as_str().unwrap_or("");
        match msg_type {
            "user" | "human" => {
                let mut text_buf = String::new();
                let content = &json["message"]["content"];
                if let Some(text) = content.as_str() {
                    text_buf.push_str(text);
                    text_buf.push_str("\n\n");
                } else if let Some(arr) = content.as_array() {
                    for block in arr {
                        if let Some(text) = block["text"].as_str() {
                            text_buf.push_str(text);
                            text_buf.push_str("\n\n");
                        }
                    }
                }
                md.push_str("## User\n\n");
                md.push_str(&text_buf);
            }
            "assistant" => {
                let mut text_buf = String::new();
                if let Some(content) = json["message"]["content"].as_array() {
                    for block in content {
                        if block["type"].as_str() == Some("text") {
                            if let Some(text) = block["text"].as_str() {
                                text_buf.push_str(text);
                                text_buf.push_str("\n\n");
                            }
                        } else if block["type"].as_str() == Some("tool_use") {
                            let name = block["name"].as_str().unwrap_or("Tool");
                            text_buf.push_str(&format!("**Tool: {}**\n\n", name));
                            if let Some(input) = block.get("input") {
                                text_buf.push_str("```json\n");
                                text_buf.push_str(
                                    &serde_json::to_string_pretty(input)
                                        .unwrap_or_default(),
                                );
                                text_buf.push_str("\n```\n\n");
                            }
                        }
                    }
                }
                md.push_str("## Assistant\n\n");
                md.push_str(&text_buf);
            }
            _ => {}
        }
    }

    let mut out = std::fs::File::create(&output_path)
        .map_err(|e| format!("Failed to create output: {}", e))?;
    out.write_all(md.as_bytes())
        .map_err(|e| format!("Failed to write: {}", e))?;
    Ok(())
}

/// List recent projects by scanning ~/.claude/projects/ directory names
#[tauri::command]
pub(crate) async fn list_recent_projects() -> Result<Vec<Value>, String> {
    run_blocking(list_recent_projects_blocking).await
}

fn list_recent_projects_blocking() -> Result<Vec<Value>, String> {
    let projects_dir = claude_projects_dir()?;

    if !projects_dir.exists() {
        return Ok(vec![]);
    }

    let mut projects: HashMap<String, u64> = HashMap::new();

    if let Ok(entries) = std::fs::read_dir(&projects_dir) {
        for entry in entries.flatten() {
            if entry.path().is_dir() {
                let dir_name = entry.file_name().to_string_lossy().to_string();
                let _decoded = decode_project_name(&dir_name);
                // Get the actual path (not the shortened ~/ version)
                let actual_path = dir_name.replace('-', "/");

                // Find the most recent session file in this project
                let mut latest: u64 = 0;
                if let Ok(files) = std::fs::read_dir(entry.path()) {
                    for file in files.flatten() {
                        if let Ok(meta) = file.metadata() {
                            if let Ok(modified) = meta.modified() {
                                if let Ok(dur) = modified.duration_since(std::time::UNIX_EPOCH) {
                                    latest = latest.max(dur.as_millis() as u64);
                                }
                            }
                        }
                    }
                }

                // Only include if the actual directory exists
                if std::path::Path::new(&actual_path).exists() {
                    projects.insert(actual_path.clone(), latest);
                }
            }
        }
    }

    let mut result: Vec<Value> = projects
        .into_iter()
        .map(|(path, ts)| {
            let name = std::path::Path::new(&path)
                .file_name()
                .map(|n| n.to_string_lossy().to_string())
                .unwrap_or_else(|| path.clone());
            let short_path = {
                if let Some(home) = dirs::home_dir() {
                    let home_str = home.to_string_lossy().to_string();
                    if path.starts_with(&home_str) {
                        format!("~{}", &path[home_str.len()..])
                    } else {
                        path.clone()
                    }
                } else {
                    path.clone()
                }
            };
            serde_json::json!({
                "name": name,
                "path": path,
                "shortPath": short_path,
                "lastUsed": ts,
            })
        })
        .collect();

    result.sort_by(|a, b| {
        let ta = a["lastUsed"].as_u64().unwrap_or(0);
        let tb = b["lastUsed"].as_u64().unwrap_or(0);
        tb.cmp(&ta)
    });

    // TK-321: Keep only the 4 most recent projects
    result.truncate(4);

    Ok(result)
}

/// 项目备注文件名：<CLI 配置目录>/claudedeck_project_notes.json，内容为「项目路径键 → 备注」。
/// 放在 CLI 配置目录而不是应用数据目录：远程客户端经 ssh 读写远端的同名文件，
/// 远程主机就是本机时，本机项目和远程项目自然共用同一份备注。
/// 路径键由前端统一换算（斜杠统一为 /、去掉末尾斜杠、转小写），后端只存取。
pub(crate) const PROJECT_NOTES_FILE: &str = "claudedeck_project_notes.json";

/// 本机的项目备注改动串行执行，避免两个窗口同时「读 → 合并 → 写」互相覆盖
static PROJECT_NOTES_LOCK: std::sync::LazyLock<std::sync::Mutex<()>> =
    std::sync::LazyLock::new(|| std::sync::Mutex::new(()));

fn read_project_notes(path: &std::path::Path) -> serde_json::Map<String, Value> {
    std::fs::read_to_string(path)
        .ok()
        .and_then(|s| serde_json::from_str::<Value>(&s).ok())
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default()
}

/// 读取本机的项目备注；文件不存在时返回空对象。
#[tauri::command]
pub(crate) async fn load_project_notes() -> Result<Value, String> {
    let path = claude_config_dir()?.join(PROJECT_NOTES_FILE);
    Ok(Value::Object(read_project_notes(&path)))
}

/// 把改动并进本机的项目备注文件（patch：路径键 → 备注，空字符串表示删除）。
/// 只合并改动项，不整份覆盖：另一个窗口或远程客户端刚写入的备注不会被抹掉。
#[tauri::command]
pub(crate) async fn merge_project_notes(patch: HashMap<String, String>) -> Result<(), String> {
    let dir = claude_config_dir()?;
    std::fs::create_dir_all(&dir).map_err(|e| err_detail(err_code!("config_dir_failed"), e))?;
    let path = dir.join(PROJECT_NOTES_FILE);
    let _guard = PROJECT_NOTES_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut map = read_project_notes(&path);
    apply_project_notes_patch(&mut map, patch);
    let content = serde_json::to_string_pretty(&Value::Object(map))
        .map_err(|e| err_detail(err_code!("local_serialize_failed", "notes"), e))?;
    std::fs::write(&path, content).map_err(|e| err_detail(err_code!("local_write_failed", "notes"), e))
}

fn apply_project_notes_patch(map: &mut serde_json::Map<String, Value>, patch: HashMap<String, String>) {
    for (key, note) in patch {
        let note = note.trim();
        if note.is_empty() {
            map.remove(&key);
        } else {
            map.insert(key, Value::String(note.to_string()));
        }
    }
}

/// Path to the session-names metadata file (<CLI 配置目录>/tokenicode_session_names.json).
pub(crate) fn session_names_path() -> Result<std::path::PathBuf, String> {
    Ok(claude_config_dir()?.join("tokenicode_session_names.json"))
}

/// Load custom session display names from disk.
#[tauri::command]
pub(crate) async fn load_custom_previews() -> Result<Value, String> {
    let path = session_names_path()?;
    if !path.exists() {
        return Ok(serde_json::json!({}));
    }
    let content = std::fs::read_to_string(&path)
        .map_err(|e| format!("Failed to read session names: {}", e))?;
    serde_json::from_str(&content).map_err(|e| format!("Failed to parse session names: {}", e))
}

/// Save custom session display names to disk.
#[tauri::command]
pub(crate) async fn save_custom_previews(data: Value) -> Result<(), String> {
    let path = session_names_path()?;
    let content = serde_json::to_string_pretty(&data)
        .map_err(|e| format!("Failed to serialize session names: {}", e))?;
    std::fs::write(&path, content).map_err(|e| format!("Failed to write session names: {}", e))
}

/// Load pinned session IDs from disk.
#[tauri::command]
pub(crate) async fn load_pinned_sessions() -> Result<Value, String> {
    let path = app_paths::config_path("pinned.json")?;
    // 文件不存在时返回 null（区别于“存在但为空”），前端据此决定是否保留本地缓存
    if !path.exists() {
        return Ok(Value::Null);
    }
    let content = std::fs::read_to_string(&path)
        .map_err(|e| format!("Failed to read pinned sessions: {}", e))?;
    serde_json::from_str(&content).map_err(|e| format!("Failed to parse pinned sessions: {}", e))
}

/// Save pinned session IDs to disk.
#[tauri::command]
pub(crate) async fn save_pinned_sessions(data: Value) -> Result<(), String> {
    let path = app_paths::config_path("pinned.json")?;
    let content = serde_json::to_string_pretty(&data)
        .map_err(|e| format!("Failed to serialize pinned sessions: {}", e))?;
    std::fs::write(&path, content).map_err(|e| format!("Failed to write pinned sessions: {}", e))
}

/// Load archived session IDs from disk.
#[tauri::command]
pub(crate) async fn load_archived_sessions() -> Result<Value, String> {
    let path = app_paths::config_path("archived.json")?;
    // 文件不存在时返回 null（区别于“存在但为空”），前端据此决定是否保留本地缓存
    if !path.exists() {
        return Ok(Value::Null);
    }
    let content = std::fs::read_to_string(&path)
        .map_err(|e| format!("Failed to read archived sessions: {}", e))?;
    serde_json::from_str(&content).map_err(|e| format!("Failed to parse archived sessions: {}", e))
}

/// Save archived session IDs to disk.
#[tauri::command]
pub(crate) async fn save_archived_sessions(data: Value) -> Result<(), String> {
    let path = app_paths::config_path("archived.json")?;
    let content = serde_json::to_string_pretty(&data)
        .map_err(|e| format!("Failed to serialize archived sessions: {}", e))?;
    std::fs::write(&path, content).map_err(|e| format!("Failed to write archived sessions: {}", e))
}

/// 读取本机隐藏的项目列表（项目分组键）。只存在本客户端，不同步到远程主机。
#[tauri::command]
pub(crate) async fn load_hidden_projects() -> Result<Value, String> {
    let path = app_paths::config_path("hidden_projects.json")?;
    // 文件不存在时返回 null（区别于“存在但为空”），前端据此决定是否保留本地缓存
    if !path.exists() {
        return Ok(Value::Null);
    }
    let content = std::fs::read_to_string(&path)
        .map_err(|e| err_detail(err_code!("local_read_failed", "hidden_projects"), e))?;
    serde_json::from_str(&content).map_err(|e| err_detail(err_code!("local_parse_failed", "hidden_projects"), e))
}

/// 保存本机隐藏的项目列表。
#[tauri::command]
pub(crate) async fn save_hidden_projects(data: Value) -> Result<(), String> {
    let path = app_paths::config_path("hidden_projects.json")?;
    let content = serde_json::to_string_pretty(&data)
        .map_err(|e| err_detail(err_code!("local_serialize_failed", "hidden_projects"), e))?;
    std::fs::write(&path, content).map_err(|e| err_detail(err_code!("local_write_failed", "hidden_projects"), e))
}

pub(crate) fn normalize_deepseek_model_name(model: &str) -> String {
    let trimmed = model.trim();
    let lower = trimmed.to_lowercase();
    let compact: String = lower
        .chars()
        .filter(|c| !matches!(c, ' ' | '_' | '.' | '(' | ')' | '[' | ']' | '-'))
        .collect();

    if compact.contains("deepseekv4pro") {
        return "deepseek-v4-pro".to_string();
    }
    if compact.contains("deepseekv4flash") {
        return "deepseek-v4-flash".to_string();
    }
    if lower.contains("fable") || lower.contains("opus") || compact.contains("claudeopus") {
        return "deepseek-v4-pro".to_string();
    }
    if lower.contains("sonnet") || lower.contains("haiku") || compact.contains("claudesonnet") || compact.contains("claudehaiku") {
        return "deepseek-v4-flash".to_string();
    }

    trimmed.to_string()
}

/// Generate a short AI title for a session by spawning a separate Claude CLI process.
/// Uses deepseek-v4-flash for fast title generation. Completely isolated from the
/// main conversation channel — spawns a new process that exits after one response.
#[tauri::command]
pub(crate) async fn generate_session_title(
    user_message: String,
    assistant_message: String,
    provider_id: Option<String>,
    cwd: Option<String>,
) -> Result<String, String> {
    // Safe UTF-8 truncation (don't slice mid-character)
    fn safe_truncate(s: &str, max_bytes: usize) -> &str {
        if s.len() <= max_bytes {
            return s;
        }
        let mut end = max_bytes;
        while end > 0 && !s.is_char_boundary(end) {
            end -= 1;
        }
        &s[..end]
    }

    let user_msg = safe_truncate(&user_message, 500);
    let asst_msg = safe_truncate(&assistant_message, 500);

    let prompt = format!(
        "Generate a very short title (5-10 words, in the same language as the conversation) for this conversation. Reply with ONLY the title text, no quotes, no extra text, no explanation.\n\nUser: {}\n\nAssistant: {}",
        user_msg, asst_msg
    );

    // Resolve model and env vars for provider
    let (provider_env, provider_keys_to_remove, model_name) = if let Some(ref pid) = provider_id {
        let (env, keys, _args) = resolve_provider_env(Some(pid))?;
        // Find haiku tier mapping from provider
        let providers_file = load_providers()?;
        let provider = providers_file.providers.iter().find(|p| p.id == *pid);
        let haiku_model = provider.and_then(|p| {
            p.model_mappings
                .iter()
                .find(|m| m.tier == "haiku" && !m.provider_model.is_empty())
                .map(|m| m.provider_model.clone())
        });
        match haiku_model {
            Some(m) => (env, keys, normalize_deepseek_model_name(&m)),
            None => return Err("SKIP: no haiku mapping for provider".to_string()),
        }
    } else {
        // 没配置 provider 时走的是真实的 Anthropic 直连账号，deepseek-v4-flash 这个
        // 模型名对这类账号根本不存在，用真实存在的 Haiku 模型兜底
        (
            HashMap::new(),
            vec![],
            "claude-haiku-4-5-20251001".to_string(),
        )
    };

    // Resolve claude binary
    let claude_bin = find_claude_binary().ok_or_else(|| "Claude CLI not found".to_string())?;

    let enriched_path = build_enriched_path();

    // Spawn a one-shot CLI process: -p for single prompt, --output-format json for structured output.
    // --no-session-persistence：这只是问一句要标题，不该在磁盘上留下一个真实会话——
    // 不加这个的话，就算 cwd 指对了项目，claude CLI 还是会把这次一次性调用当成
    // 一次完整会话记下来，项目会话列表里就会莫名多出一条内容是这段 prompt 拼接文本
    // 的"对话"。
    let args = vec![
        "-p".to_string(),
        prompt,
        "--model".to_string(),
        model_name,
        "--output-format".to_string(),
        "json".to_string(),
        "--max-turns".to_string(),
        "1".to_string(),
        "--dangerously-skip-permissions".to_string(),
        "--no-session-persistence".to_string(),
    ];

    let mut cmd = tokio::process::Command::new(&claude_bin);
    cmd.args(&args)
        .env("PATH", &enriched_path)
        .env_remove("CLAUDECODE") // Allow nested CLI launch
        .env_remove("CLAUDE_CODE_ENTRY") // Remove any other nesting guards
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped());

    // 之前没设置 cwd 时，子进程会继承 ClaudeDeck 自己的进程工作目录（打包后经常是
    // release 目录），导致 claude CLI 把这次一次性标题生成调用记成了一个新项目
    // （比如侧边栏莫名多出一个叫 "release" 的项目）。改成用真实会话所在的项目目录，
    // 目录不存在时退回用户主目录，绝不能再落到 ClaudeDeck 自己的安装目录下。
    let title_gen_cwd = cwd
        .filter(|p| !p.is_empty() && std::path::Path::new(p).is_dir())
        .or_else(|| dirs::home_dir().map(|p| p.display().to_string()));
    if let Some(dir) = title_gen_cwd {
        cmd.current_dir(dir);
    }

    // Disable MSYS2 auto path conversion on Windows (Chinese path fix)
    cmd.env("MSYS_NO_PATHCONV", "1").env("MSYS2_ARG_CONV_EXCL", "*");

    // Inject provider env vars
    for (k, v) in &provider_env {
        cmd.env(k, v);
    }
    for k in &provider_keys_to_remove {
        cmd.env_remove(k);
    }

    // Suppress console window on Windows
    cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW

    let output = cmd
        .spawn()
        .map_err(|e| format!("Failed to spawn claude for title gen: {}", e))?
        .wait_with_output()
        .await
        .map_err(|e| format!("Failed to wait for title gen process: {}", e))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!(
            "Title gen process failed: {}",
            stderr.chars().take(200).collect::<String>()
        ));
    }

    let stdout = String::from_utf8_lossy(&output.stdout);

    // Parse JSON output — Claude CLI --output-format json returns:
    // { "type": "result", "result": "the title text", ... }
    if let Ok(json) = serde_json::from_str::<Value>(stdout.trim()) {
        let title = json
            .get("result")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .trim_matches('"')
            .to_string();
        if title.is_empty() {
            return Err("Empty title generated".to_string());
        }
        return Ok(title);
    }

    // Fallback: if not valid JSON, try to use raw stdout as title
    let raw = stdout.trim().trim_matches('"').to_string();
    if raw.is_empty() || raw.len() > 200 {
        return Err("Could not parse title from CLI output".to_string());
    }
    Ok(raw)
}

#[cfg(test)]
mod tail_tests {
    use super::read_session_tail;

    fn temp_file(name: &str, content: &str) -> std::path::PathBuf {
        let path = std::env::temp_dir().join(format!("claudedeck_tail_{}_{}.jsonl", name, std::process::id()));
        std::fs::write(&path, content).unwrap();
        path
    }

    #[test]
    fn 增量读取只返回新的完整行() {
        let path = temp_file("append", "{\"a\":1}
{\"a\":2}
{\"a\":3");
        let p = path.to_str().unwrap();
        let first = read_session_tail(p, 0).unwrap();
        assert_eq!(first["records"].as_array().unwrap().len(), 2);
        assert_eq!(first["reset"], true);
        let end = first["end"].as_u64().unwrap();

        // 补全半行并追加一行
        std::fs::write(&path, "{\"a\":1}
{\"a\":2}
{\"a\":3}
{\"a\":4}
").unwrap();
        let next = read_session_tail(p, end).unwrap();
        let records = next["records"].as_array().unwrap();
        assert_eq!(records.len(), 2);
        assert_eq!(records[0]["a"], 3);
        assert_eq!(next["reset"], false);
        std::fs::remove_file(&path).ok();
    }

    #[test]
    fn 文件被截断或偏移不在行首时从头读取() {
        let path = temp_file("reset", "{\"a\":1}
");
        let p = path.to_str().unwrap();
        let truncated = read_session_tail(p, 1000).unwrap();
        assert_eq!(truncated["reset"], true);
        assert_eq!(truncated["records"].as_array().unwrap().len(), 1);
        let misaligned = read_session_tail(p, 3).unwrap();
        assert_eq!(misaligned["reset"], true);
        assert_eq!(misaligned["records"].as_array().unwrap().len(), 1);
        std::fs::remove_file(&path).ok();
    }
}

#[cfg(test)]
mod terminal_session_tests {
    use super::{process_alive, terminal_session_entry};

    #[test]
    fn test_terminal_session_entry_filters_sdk_and_parses_proc_start() {
        let cli = serde_json::json!({
            "pid": 24960, "sessionId": "s1", "procStart": "134370654482608522",
            "entrypoint": "cli", "status": "busy"
        });
        let (pid, start, item) = terminal_session_entry(&cli).unwrap();
        assert_eq!(pid, 24960);
        assert_eq!(start, Some(134370654482608522));
        assert_eq!(item, serde_json::json!({ "sessionId": "s1", "status": "busy" }));

        // 本应用启动的进程由应用自己跟踪
        let sdk = serde_json::json!({ "pid": 1, "sessionId": "s2", "entrypoint": "sdk-cli" });
        assert!(terminal_session_entry(&sdk).is_none());
        let app = serde_json::json!({ "pid": 1, "sessionId": "s3", "entrypoint": "claudedeck" });
        assert!(terminal_session_entry(&app).is_none());
        // 缺少 sessionId 的条目无法对应到会话
        assert!(terminal_session_entry(&serde_json::json!({ "pid": 1 })).is_none());
    }

    #[test]
    fn test_process_alive_checks_creation_time() {
        let pid = std::process::id();
        assert!(process_alive(pid, None));
        // 创建时间对不上，视为 PID 已被其它进程复用
        assert!(!process_alive(pid, Some(1)));
    }
}

#[cfg(test)]
mod last_prompt_tests {
    use super::{is_user_prompt, last_prompt_at, parse_iso_millis, ACTIVE_GAP_MS};
    use serde_json::json;
    use std::io::Write;

    #[test]
    fn test_parse_iso_millis() {
        assert_eq!(parse_iso_millis("1970-01-01T00:00:00Z"), Some(0));
        assert_eq!(parse_iso_millis("2026-10-21T14:12:54.123Z"), Some(1792591974123));
        assert_eq!(parse_iso_millis("2000-03-01T00:00:00.5Z"), Some(951868800500));
        assert_eq!(parse_iso_millis("bad"), None);
    }

    #[test]
    fn test_is_user_prompt() {
        assert!(is_user_prompt(&json!({ "type": "user", "message": { "content": "你好" } })));
        assert!(is_user_prompt(&json!({ "type": "user", "origin": { "kind": "human" },
            "message": { "content": [{ "type": "text", "text": "看图" }, { "type": "image" }] } })));
        // 工具结果、注入提示、后台任务通知、本地命令输出都不算
        assert!(!is_user_prompt(&json!({ "type": "user", "message": { "content": [{ "type": "tool_result" }] } })));
        assert!(!is_user_prompt(&json!({ "type": "user", "isMeta": true, "message": { "content": "x" } })));
        assert!(!is_user_prompt(&json!({ "type": "user", "origin": { "kind": "task-notification" },
            "message": { "content": "<task-notification>" } })));
        assert!(!is_user_prompt(&json!({ "type": "user", "message": { "content": "<local-command-stdout>ok</local-command-stdout>" } })));
        assert!(!is_user_prompt(&json!({ "type": "assistant", "message": { "content": "hi" } })));
    }

    fn line(v: serde_json::Value) -> String {
        format!("{}\n", v)
    }

    #[test]
    fn test_last_prompt_at_incremental() {
        let path = std::env::temp_dir().join(format!("claudedeck_prompt_{}.jsonl", std::process::id()));
        let prompt = |ts: &str| line(json!({ "type": "user", "timestamp": ts, "message": { "content": "问" } }));
        let reply = |ts: &str| line(json!({ "type": "assistant", "timestamp": ts, "message": { "content": "答" } }));
        std::fs::write(&path, prompt("1970-01-01T00:00:01Z") + &reply("1970-01-01T00:00:02Z")).unwrap();
        assert_eq!(last_prompt_at(&path).map(|p| p.last), Some(1000));

        // 追加回复和写到一半的行：结果不变
        let mut f = std::fs::OpenOptions::new().append(true).open(&path).unwrap();
        write!(f, "{}{{\"type\":\"user\"", reply("1970-01-01T00:00:03Z")).unwrap();
        assert_eq!(last_prompt_at(&path).map(|p| p.last), Some(1000));

        // 补完那一行，并追加新的用户消息
        write!(f, ",\"timestamp\":\"1970-01-01T00:00:04Z\",\"message\":{{\"content\":\"半行\"}}}}\n").unwrap();
        assert_eq!(last_prompt_at(&path).map(|p| p.last), Some(4000));
        write!(f, "{}", prompt("1970-01-01T00:00:05Z")).unwrap();
        assert_eq!(last_prompt_at(&path).map(|p| p.last), Some(5000));
        drop(f);

        // 文件被截断后从头重新扫描
        std::fs::write(&path, prompt("1970-01-01T00:00:09Z")).unwrap();
        assert_eq!(last_prompt_at(&path).map(|p| p.last), Some(9000));
        std::fs::remove_file(&path).ok();
    }

    #[test]
    fn test_active_since() {
        let path = std::env::temp_dir().join(format!("claudedeck_active_{}.jsonl", std::process::id()));
        // 秒数转成 ISO 时间
        let iso = |secs: u64| {
            let (h, m, s) = (secs / 3600, secs / 60 % 60, secs % 60);
            format!("1970-01-01T{:02}:{:02}:{:02}Z", h, m, s)
        };
        let prompt = |secs: u64| line(json!({ "type": "user", "timestamp": iso(secs), "message": { "content": "问" } }));
        let reply = |secs: u64| line(json!({ "type": "assistant", "timestamp": iso(secs), "message": { "content": "答" } }));
        let gap = ACTIVE_GAP_MS / 1000;

        // 首次扫描：0 秒一轮；隔了 gap 之后 gap+10、gap+20 连续使用，这一轮从 gap+10 开始
        let content = prompt(0) + &prompt(gap + 10) + &reply(gap + 15) + &prompt(gap + 20);
        std::fs::write(&path, &content).unwrap();
        let p = last_prompt_at(&path).unwrap();
        assert_eq!((p.last, p.active_since), ((gap + 20) * 1000, (gap + 10) * 1000));

        // 增量：间隔不到 gap 的新消息不改变 active_since
        let mut f = std::fs::OpenOptions::new().append(true).open(&path).unwrap();
        write!(f, "{}", prompt(2 * gap)).unwrap();
        let p = last_prompt_at(&path).unwrap();
        assert_eq!((p.last, p.active_since), (2 * gap * 1000, (gap + 10) * 1000));

        // 增量：间隔达到 gap 后开始新一轮
        write!(f, "{}", prompt(3 * gap)).unwrap();
        let p = last_prompt_at(&path).unwrap();
        assert_eq!((p.last, p.active_since), (3 * gap * 1000, 3 * gap * 1000));
        drop(f);
        std::fs::remove_file(&path).ok();
    }
}

#[cfg(test)]
mod project_notes_tests {
    use super::apply_project_notes_patch;
    use std::collections::HashMap;

    #[test]
    fn patch_sets_trims_and_removes() {
        let mut map = serde_json::Map::new();
        map.insert("f:/a".into(), "旧".into());
        map.insert("f:/b".into(), "保留".into());
        let patch = HashMap::from([
            ("f:/a".to_string(), "  ".to_string()),
            ("f:/c".to_string(), " 新备注 ".to_string()),
        ]);
        apply_project_notes_patch(&mut map, patch);
        assert!(!map.contains_key("f:/a"));
        assert_eq!(map["f:/b"], "保留");
        assert_eq!(map["f:/c"], "新备注");
    }
}
