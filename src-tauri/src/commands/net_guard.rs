//! 网络防护：检测代理、系统代理、防火墙和 Anthropic 连通性，
//! 并经 UAC 提权写入「ClaudeDeck 防泄漏」防火墙规则（禁止本程序和 Claude CLI 连接本机以外的地址，
//! 只能经本机代理上网；代理关掉时直接断网，不会用真实 IP 直连）。
//!
//! 防火墙规则按程序路径生效。原生 CLI 用 `claude update` 原地更新，路径不变，规则继续有效；
//! 换了安装位置（下载版、npm 版）时状态页会显示“未拦截”，点一次修复即可。
//! npm 版 CLI 实际由 node.exe 运行，按程序拦截会连带其他 Node 程序，所以只提示不拦截。

use crate::*;
use base64::Engine;

/// 本程序管理的防火墙规则组名（与手动脚本的「Claude 防泄漏」组分开，互不覆盖）
const FW_GROUP: &str = "ClaudeDeck 防泄漏";

/// 状态页里的一个程序
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct GuardProgram {
    pub(crate) path: String,
    /// app（ClaudeDeck 本身）/ cli（Claude CLI）
    pub(crate) kind: &'static str,
    /// 当前是否正在使用（ClaudeDeck 启动会话用的 CLI）
    pub(crate) in_use: bool,
    /// 能否按程序拦截（npm 版 CLI 由 node.exe 运行，不能）
    pub(crate) blockable: bool,
    /// 是否已有启用的出站阻止规则
    pub(crate) covered: bool,
}

/// 经代理访问 Anthropic API 的结果
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ApiProbe {
    pub(crate) status: Option<u16>,
    pub(crate) error: Option<String>,
    pub(crate) millis: u64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct NetGuardStatus {
    pub(crate) proxy_url: Option<String>,
    /// setting / env / probe / none
    pub(crate) proxy_source: &'static str,
    pub(crate) proxy_reachable: bool,
    pub(crate) strict: bool,
    /// Windows 系统代理（Internet 选项），未开启为 None
    pub(crate) system_proxy: Option<String>,
    /// 当前网络配置下 Windows 防火墙是否开启；查询失败为 None
    pub(crate) firewall_enabled: Option<bool>,
    pub(crate) programs: Vec<GuardProgram>,
    /// 没有可用代理时不检测（避免检测本身成为一次直连）
    pub(crate) api: Option<ApiProbe>,
    /// 查询防火墙出错时的说明
    pub(crate) firewall_error: Option<String>,
}

/// 需要保护的程序：ClaudeDeck 自身 + 扫描到的全部 Claude CLI
fn guard_targets() -> Vec<(String, &'static str, bool, bool)> {
    let in_use = find_claude_binary().unwrap_or_default().to_lowercase();
    let mut out: Vec<(String, &'static str, bool, bool)> = Vec::new();
    if let Ok(exe) = std::env::current_exe() {
        out.push((exe.to_string_lossy().to_string(), "app", false, true));
    }
    for c in commands::cli_resolver::scan_all() {
        let lower = c.path.to_lowercase();
        if out.iter().any(|(p, ..)| p.to_lowercase() == lower) {
            continue;
        }
        let blockable = lower.ends_with(".exe");
        out.push((c.path, "cli", lower == in_use, blockable));
    }
    out
}

/// PowerShell 单引号字符串转义
fn ps_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "''"))
}

/// 用 Windows PowerShell 5.1 运行脚本（-EncodedCommand，避免中文路径的编码问题），返回标准输出
async fn run_powershell(script: &str) -> Result<String, String> {
    // 输出统一用 UTF-8，便于解析中文路径
    let full = format!("[Console]::OutputEncoding=[Text.Encoding]::UTF8\n{}", script);
    let utf16: Vec<u8> = full.encode_utf16().flat_map(|u| u.to_le_bytes()).collect();
    let encoded = base64::engine::general_purpose::STANDARD.encode(utf16);
    let output = Command::new("powershell.exe")
        .args(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", &encoded])
        .stdin(Stdio::null())
        .creation_flags(0x08000000) // CREATE_NO_WINDOW
        .output()
        .await
        .map_err(|e| err_detail(err_code!("powershell_spawn"), e))?;
    if !output.status.success() {
        let err = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return Err(if err.is_empty() { err_code!("powershell_exit", output.status.code().unwrap_or(-1)) } else { err });
    }
    Ok(String::from_utf8_lossy(&output.stdout).to_string())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct FwQuery {
    enabled: Option<bool>,
    /// 已被出站阻止规则覆盖的程序路径（小写）
    blocked: Option<Vec<String>>,
    system_proxy: Option<String>,
}

/// 免管理员读取：防火墙是否开启、哪些程序被出站阻止、系统代理
async fn query_firewall() -> Result<FwQuery, String> {
    let script = r#"
$p = New-Object -ComObject HNetCfg.FwPolicy2
$cur = $p.CurrentProfileTypes
$en = $true
foreach ($t in 1,2,4) { if ($cur -band $t) { if (-not $p.FirewallEnabled($t)) { $en = $false } } }
# 方向 2 = 出站，动作 0 = 阻止
$blocked = @($p.Rules | Where-Object { $_.Enabled -and $_.Direction -eq 2 -and $_.Action -eq 0 -and $_.ApplicationName } |
    ForEach-Object { $_.ApplicationName.ToLower() } | Sort-Object -Unique)
$is = Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Internet Settings' -ErrorAction SilentlyContinue
$sp = $null
if ($is -and $is.ProxyEnable -eq 1 -and $is.ProxyServer) { $sp = [string]$is.ProxyServer }
[pscustomobject]@{ enabled = $en; blocked = $blocked; systemProxy = $sp } | ConvertTo-Json -Compress
"#;
    let out = run_powershell(script).await?;
    serde_json::from_str(out.trim()).map_err(|e| err_detail(err_code!("fw_parse_failed"), e))
}

/// 经代理访问 Anthropic API：只在代理可用时检测，客户端固定走这个代理，不会直连
async fn probe_api(proxy_url: &str) -> ApiProbe {
    let start = std::time::Instant::now();
    let client = match reqwest::Proxy::all(proxy_url).and_then(|p| {
        reqwest::Client::builder()
            .no_proxy()
            .proxy(p)
            .connect_timeout(std::time::Duration::from_secs(8))
            .timeout(std::time::Duration::from_secs(12))
            .build()
    }) {
        Ok(c) => c,
        Err(e) => {
            return ApiProbe { status: None, error: Some(e.to_string()), millis: 0 };
        }
    };
    // 不带密钥访问模型列表：正常应返回 401；返回 403 多半是出口地区不受支持
    let res = client.get("https://api.anthropic.com/v1/models").send().await;
    let millis = start.elapsed().as_millis() as u64;
    match res {
        Ok(r) => ApiProbe { status: Some(r.status().as_u16()), error: None, millis },
        Err(e) => ApiProbe { status: None, error: Some(e.to_string()), millis },
    }
}

/// 网络与安全状态页的数据
#[tauri::command]
pub(crate) async fn get_net_guard_status() -> Result<NetGuardStatus, String> {
    let resolved = resolve_proxy_with_source();
    let (proxy_url, proxy_source) = match &resolved {
        Some((u, s)) => (Some(u.clone()), *s),
        None => (None, "none"),
    };
    let proxy_reachable = match &proxy_url {
        Some(u) => is_proxy_reachable(u).await,
        None => false,
    };

    let targets = guard_targets();
    let (fw, firewall_error) = match query_firewall().await {
        Ok(q) => (Some(q), None),
        Err(e) => (None, Some(e)),
    };
    let blocked: Vec<String> = fw.as_ref().and_then(|q| q.blocked.clone()).unwrap_or_default();
    let programs = targets
        .into_iter()
        .map(|(path, kind, in_use, blockable)| {
            let covered = blocked.iter().any(|b| *b == path.to_lowercase());
            GuardProgram { path, kind, in_use, blockable, covered }
        })
        .collect();

    let api = match (&proxy_url, proxy_reachable) {
        (Some(u), true) => Some(probe_api(u).await),
        _ => None,
    };

    Ok(NetGuardStatus {
        proxy_url,
        proxy_source,
        proxy_reachable,
        strict: proxy_strict(),
        system_proxy: fw.as_ref().and_then(|q| q.system_proxy.clone()),
        firewall_enabled: fw.as_ref().and_then(|q| q.enabled),
        programs,
        api,
        firewall_error,
    })
}

/// 重建「ClaudeDeck 防泄漏」防火墙规则：弹出 UAC，管理员确认后
/// 删除本组旧规则，再为 ClaudeDeck 和每个原生 CLI 加一条“禁止连接本机以外地址”的出站规则。
#[tauri::command]
pub(crate) async fn repair_firewall_rules() -> Result<usize, String> {
    let programs: Vec<String> = guard_targets()
        .into_iter()
        .filter(|(_, _, _, blockable)| *blockable)
        .map(|(p, ..)| p)
        .collect();
    if programs.is_empty() {
        return Err(err_code!("fw_no_programs"));
    }

    let tmp = std::env::temp_dir().join(format!("claudedeck-fw-{}", std::process::id()));
    std::fs::create_dir_all(&tmp).map_err(|e| err_detail(err_code!("temp_dir_failed"), e))?;
    let script_path = tmp.join("repair.ps1");
    let result_path = tmp.join("result.txt");
    let _ = std::fs::remove_file(&result_path);

    let list = programs.iter().map(|p| ps_quote(p)).collect::<Vec<_>>().join(",\n    ");
    let script = format!(
        r#"# ClaudeDeck 生成：重建「{group}」防火墙规则（运行完自动删除）
$ErrorActionPreference = 'Stop'
$result = {result}
try {{
    $group = {group_q}
    # 除本机回环（127.0.0.0/8、::1）以外的全部地址
    $nonLoopback = @('0.0.0.0-126.255.255.255', '128.0.0.0-255.255.255.255', '::2-ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff')
    Get-NetFirewallRule -Group $group -ErrorAction SilentlyContinue | Remove-NetFirewallRule
    $programs = @(
    {list}
    )
    $n = 0
    foreach ($p in $programs) {{
        if (-not (Test-Path -LiteralPath $p)) {{ continue }}
        $n++
        New-NetFirewallRule -DisplayName "$group $n - $(Split-Path $p -Leaf)" -Group $group -Direction Outbound `
            -Action Block -Program $p -RemoteAddress $nonLoopback -Profile Any | Out-Null
    }}
    Set-Content -LiteralPath $result -Value "ok $n" -Encoding UTF8
}} catch {{
    Set-Content -LiteralPath $result -Value ("error " + $_.Exception.Message) -Encoding UTF8
}}
"#,
        group = FW_GROUP,
        group_q = ps_quote(FW_GROUP),
        result = ps_quote(&result_path.to_string_lossy()),
        list = list,
    );
    // Windows PowerShell 5.1 读带中文的脚本需要 UTF-8 BOM
    let mut bytes = vec![0xEF, 0xBB, 0xBF];
    bytes.extend_from_slice(script.as_bytes());
    std::fs::write(&script_path, bytes).map_err(|e| err_detail(err_code!("script_write_failed"), e))?;

    // 经 Start-Process -Verb RunAs 提权；用户在 UAC 里点“否”时 Start-Process 报错
    let launcher = format!(
        "Start-Process powershell.exe -Verb RunAs -Wait -WindowStyle Hidden -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-File',{}",
        ps_quote(&format!("\"{}\"", script_path.to_string_lossy()))
    );
    let launched = run_powershell(&launcher).await;
    let result = std::fs::read_to_string(&result_path).unwrap_or_default();
    let _ = std::fs::remove_dir_all(&tmp);

    if launched.is_err() && result.is_empty() {
        return Err(err_code!("fw_no_admin"));
    }
    let result = result.trim_start_matches('\u{feff}').trim().to_string();
    if let Some(n) = result.strip_prefix("ok ") {
        return n.trim().parse::<usize>().map_err(|_| err_detail(err_code!("fw_bad_result"), &result));
    }
    Err(result
        .strip_prefix("error ")
        .map(|e| err_detail(err_code!("fw_write_failed"), e))
        .unwrap_or_else(|| err_code!("fw_no_result")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ps_quote_escapes_single_quotes() {
        assert_eq!(ps_quote(r"C:\a'b\c.exe"), r"'C:\a''b\c.exe'");
        assert_eq!(ps_quote("D:\\应用\\x.exe"), "'D:\\应用\\x.exe'");
    }
}
