//! 远程连接：通过系统自带的 ssh，在远端 Windows 或 Linux 主机上运行 claude。
//!
//! 容器主机还可以改用 docker 直连（`transport` 为 `docker`），运行同一套命令，见 `remote_docker`。
//!
//! 约定：
//! - 远程项目用 URI 表示：`ssh://<主机别名>/<远端路径>`，例如 `ssh://win-pc/C:/Users/me/proj`、
//!   `ssh://goldcage/workspace/code/proj`。这样前端的 cwd、会话分组等逻辑无需感知远程，只需在后端识别该前缀。
//!   URI 里的路径不带开头的 `/`：以盘符开头的是 Windows 路径，否则是 Linux 绝对路径，见 `native_path`。
//! - 远端平台由主机配置的 `platform` 决定（测试连接时自动识别）。下面关于 PowerShell、cmd 的说明
//!   都是 Windows 远端的做法；Linux 远端启动会话直接交给登录 shell 执行 sh 命令（见
//!   `build_posix_claude_command`），其余辅助脚本用 PowerShell 7（`pwsh`）运行同一套脚本。
//! - 认证完全交给系统 ssh（密钥、ssh-agent、~/.ssh/config），本应用不保存任何密码。
//! - 所有远端命令都显式用 `powershell -EncodedCommand <base64>` 调用，不依赖远端账户的默认
//!   shell 是 cmd.exe 还是 PowerShell（Windows OpenSSH Server 的 DefaultShell 配置项两者都可能）。
//! - 启动 claude 那条命令更进一步：用 `cmd /c --% <命令行>` 调用 cmd.exe——`--%`
//!   （stop-parsing symbol）让 PowerShell 把后面的文本原样传给原生命令，不再用自己那套
//!   「原生命令参数传递」逻辑重新加引号，从而保留内嵌双引号（直接用 PowerShell 原生调用语法
//!   转发参数时，内嵌双引号会被弄坏，claude 报 "Invalid JSON provided to --settings"）。
//!   这里刻意不用 System.Diagnostics.Process 手动起子进程：那条路径需要自己管理句柄继承，
//!   在 ssh 的非 pty 通道上不稳定，实际起会话时会抛出异常，而 PowerShell 在没有控制台时
//!   把异常序列化成不可读的 CLIXML。`cmd /c --%` 走的是 PowerShell 原生命令调用那条
//!   已经验证过能正确透传 stdin/stdout 的路径（`test_remote_connection` 用的
//!   `& claude --version` 就是同一条路）。

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::process::Stdio;
use std::time::Duration;
use tokio::process::Command;

use super::remote_docker;
use crate::errors::err_detail;

pub const REMOTE_SCHEME: &str = "ssh://";

// 报错用 err_code! / err_detail 生成错误码，由前端翻译，见 crate::errors

/// 一个远程主机配置。`id` 同时作为 `ssh://<id>/...` 中的主机名。
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteHost {
    pub id: String,
    /// ssh 目标：~/.ssh/config 中的 Host 别名，或 user@host。docker 直连时可以为空
    pub destination: String,
    pub port: Option<u16>,
    pub identity_file: Option<String>,
    /// 主机类型：`"container"`（容器）或 `"remote"`，只影响界面归类。旧配置没有这个字段，按 remote 处理
    #[serde(default)]
    pub kind: Option<String>,
    /// 远端平台：`"windows"` 或 `"linux"`。旧配置没有这个字段，按 Windows 处理
    #[serde(default)]
    pub platform: Option<String>,
    /// 网络方式，见 `NetworkMode`。旧配置没有这个字段，按 `auto` 处理
    #[serde(default)]
    pub network: Option<String>,
    /// `network` 为 `fixed` 时使用的代理地址，如 `http://127.0.0.1:7890`
    #[serde(default)]
    pub proxy_url: Option<String>,
    /// 目录映射：本机目录挂进了远端（如容器的 bind mount），见 `remote_mount`
    #[serde(default)]
    pub mounts: Option<Vec<PathMount>>,
    /// 连接方式：`"ssh"` 或 `"docker"`（见 `remote_docker`）。旧配置没有这个字段，按 ssh 处理
    #[serde(default)]
    pub transport: Option<String>,
    /// docker 直连的容器名。用名字不用 ID，重建容器后仍然有效
    #[serde(default)]
    pub container: Option<String>,
    /// docker 直连时在容器里使用的用户，必填
    #[serde(default)]
    pub container_user: Option<String>,
    /// docker.exe 的完整路径，不填时自动查找
    #[serde(default)]
    pub docker_path: Option<String>,
}

/// 一条目录映射。两边都用正斜杠、不带末尾斜杠，保存时规范化
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PathMount {
    /// 本机目录，如 `F:/AI/mywork`
    pub local: String,
    /// 远端看到的目录，如 `/workspace/code`
    pub remote: String,
    /// `local` 不在这台电脑上（如从另一台电脑连进宿主机的容器）：只用于把会话里的路径换算成
    /// 远端路径，绝不读写本机同名目录
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub link_only: bool,
}

/// 远端怎么上网，决定启动会话时怎样处理代理变量
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NetworkMode {
    /// 在远端找代理（CLI 配置、环境变量、常用端口），探测到的才注入
    Auto,
    /// 透明代理或直连环境（如 GoldCage）：不探测、不注入任何代理变量，严格模式也不拦截
    Transparent,
    /// 使用主机设置里填写的代理地址，不探测
    Fixed,
}

impl RemoteHost {
    pub fn is_linux(&self) -> bool {
        self.platform.as_deref() == Some("linux")
    }

    pub fn is_docker(&self) -> bool {
        self.transport.as_deref() == Some("docker")
    }

    /// 连接程序（ssh / docker）启动失败时的错误码
    pub fn spawn_error(&self) -> String {
        if self.is_docker() { err_code!("docker_spawn") } else { err_code!("ssh_spawn") }
    }

    /// 传文件的程序（scp / docker）启动失败时的错误码
    fn transfer_spawn_error(&self) -> String {
        if self.is_docker() { err_code!("docker_spawn") } else { err_code!("scp_spawn") }
    }

    pub fn network_mode(&self) -> NetworkMode {
        match self.network.as_deref() {
            Some("transparent") => NetworkMode::Transparent,
            // 地址不合法（手改配置文件）时退回 auto，不注入一个坏掉的代理变量
            Some("fixed") if validate_proxy_url(self.fixed_proxy()).is_ok() => NetworkMode::Fixed,
            _ => NetworkMode::Auto,
        }
    }

    /// fixed 模式的代理地址（已在保存时校验过）
    fn fixed_proxy(&self) -> &str {
        self.proxy_url.as_deref().map(str::trim).unwrap_or("")
    }
}

/// 代理地址只允许 `http/https/socks5/socks5h://主机:端口` 这类常见写法，且只含 URL 安全字符：
/// 它会拼进远端脚本（虽然都加了引号），限制字符集是多一道保险。
fn validate_proxy_url(url: &str) -> Result<(), String> {
    let lower = url.to_ascii_lowercase();
    let scheme_ok = ["http://", "https://", "socks5://", "socks5h://"].iter().any(|s| lower.starts_with(s));
    let rest = url.split_once("://").map(|(_, r)| r).unwrap_or("");
    let chars_ok = url.chars().all(|c| c.is_ascii_alphanumeric() || "-._~:/@[]%".contains(c));
    let port_ok = rest
        .rsplit_once(':')
        .is_some_and(|(_, port)| port.trim_end_matches('/').parse::<u16>().is_ok_and(|p| p > 0));
    if scheme_ok && chars_ok && port_ok {
        Ok(())
    } else {
        Err(err_detail(err_code!("proxy_url_invalid"), url))
    }
}

/// URI 里的路径部分 → 远端原生路径。按路径本身判断平台，不查主机配置：
/// 以盘符开头（`C:/...`）的是 Windows 路径，换成反斜杠；否则是 Linux 绝对路径，补回开头的 `/`。
/// 开头多余的 `/` 先去掉，兼容 `ssh://h//abs` 这种双斜杠写法。
pub fn native_path(uri_path: &str) -> String {
    let p = uri_path.trim_start_matches(['/', '\\']);
    if is_drive_path(p) {
        p.replace('/', "\\")
    } else {
        format!("/{}", p.replace('\\', "/"))
    }
}

/// 是否以 Windows 盘符开头（`C:`、`c:/`、`D:\`）
fn is_drive_path(p: &str) -> bool {
    let b = p.as_bytes();
    b.len() >= 2 && b[0].is_ascii_alphabetic() && b[1] == b':' && (b.len() == 2 || matches!(b[2], b'/' | b'\\'))
}

fn hosts_path() -> Result<std::path::PathBuf, String> {
    crate::app_paths::config_path("remote_hosts.json")
}

fn load_hosts() -> Result<Vec<RemoteHost>, String> {
    let path = hosts_path()?;
    if !path.exists() {
        return Ok(vec![]);
    }
    let content = std::fs::read_to_string(&path)
        .map_err(|e| format!("Failed to read remote hosts: {}", e))?;
    serde_json::from_str(&content).map_err(|e| format!("Failed to parse remote hosts: {}", e))
}

fn save_hosts(hosts: &[RemoteHost]) -> Result<(), String> {
    let path = hosts_path()?;
    let content = serde_json::to_string_pretty(hosts)
        .map_err(|e| format!("Failed to serialize remote hosts: {}", e))?;
    // 先写临时文件再重命名，避免中途失败损坏配置
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, content).map_err(|e| format!("Failed to write remote hosts: {}", e))?;
    std::fs::rename(&tmp, &path).map_err(|e| format!("Failed to save remote hosts: {}", e))
}

pub fn find_host(id: &str) -> Result<RemoteHost, String> {
    load_hosts()?
        .into_iter()
        .find(|h| h.id == id)
        .ok_or_else(|| format!("Remote host '{}' not found", id))
}

fn validate_host(host: &RemoteHost) -> Result<(), String> {
    let id_ok = !host.id.is_empty()
        && host.id.len() <= 32
        && host
            .id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'));
    if !id_ok {
        return Err(err_code!("host_name_invalid"));
    }
    // 与本机环境的标识同名会分不清在哪边运行
    if host.id.eq_ignore_ascii_case(super::session_process::LOCAL_ENV) {
        return Err(err_code!("host_name_reserved"));
    }
    let dest = host.destination.trim();
    if host.is_docker() && dest.is_empty() {
        return Ok(());
    }
    // 以 - 开头会被 ssh 当作选项（如 -oProxyCommand=...），必须拒绝
    if dest.is_empty() || dest.starts_with('-') || dest.chars().any(|c| c.is_whitespace()) {
        return Err(err_code!("destination_invalid"));
    }
    Ok(())
}

/// 解析 `ssh://<主机>/<路径>`，返回 (主机 id, 远端路径)。非远程 URI 返回 None。
pub fn parse_remote_uri(uri: &str) -> Option<(String, String)> {
    let rest = uri.strip_prefix(REMOTE_SCHEME)?;
    let (host, path) = rest.split_once('/')?;
    if host.is_empty() || path.is_empty() {
        return None;
    }
    Some((host.to_string(), path.to_string()))
}

/// 构造带公共选项的 ssh 命令（不含远端命令）。
/// BatchMode 禁止交互式询问密码，认证失败会直接报错而不是卡住。
/// accept-new：首次连接自动记住主机指纹，之后指纹变化会拒绝连接。
pub fn ssh_command(host: &RemoteHost) -> Command {
    let mut cmd = Command::new("ssh");
    cmd.arg("-T")
        .arg("-C") // 开启 ssh 压缩：会话列表、用量统计等脚本输出的都是高度可压缩的文本/JSON，
                   // 网速较慢时能明显缩短等待时间，对已经是二进制的部分（如登录握手）影响可忽略
        .args(["-o", "BatchMode=yes"])
        .args(["-o", "ConnectTimeout=15"])
        .args(["-o", "ServerAliveInterval=30"])
        .args(["-o", "StrictHostKeyChecking=accept-new"]);
    if let Some(port) = host.port {
        cmd.arg("-p").arg(port.to_string());
    }
    if let Some(identity) = &host.identity_file {
        if !identity.trim().is_empty() {
            cmd.arg("-i").arg(identity.trim());
        }
    }
    cmd.arg(host.destination.trim());
    cmd.creation_flags(0x08000000);
    cmd
}

/// 在远端执行 `remote_cmd` 的命令，按主机的连接方式走 ssh 或 docker
pub fn exec_command(host: &RemoteHost, remote_cmd: &str) -> Command {
    if host.is_docker() {
        return remote_docker::exec_command(host, remote_cmd);
    }
    let mut cmd = ssh_command(host);
    cmd.arg(remote_cmd);
    cmd
}

/// 把参数按 Windows 标准命令行规则（CommandLineToArgvW / MSVC 运行库）加双引号转义。
/// 含有 cmd 元字符时拒绝——这串命令最终交给 cmd.exe 的 /c 解释执行，& | ^ 等字符
/// 就算被双引号包住，cmd 的分词也不总是能完全豁免它们，保守起见直接拒绝更安全。
fn quote_cmd_arg(arg: &str) -> Result<String, String> {
    if arg.chars().any(|c| matches!(c, '%' | '&' | '|' | '<' | '>' | '^' | '\n' | '\r' | '\0')) {
        return Err(err_detail(err_code!("bad_arg"), arg));
    }
    let mut out = String::from("\"");
    let mut backslashes = 0usize;
    for c in arg.chars() {
        match c {
            '\\' => backslashes += 1,
            '"' => {
                out.push_str(&"\\".repeat(backslashes * 2 + 1));
                out.push('"');
                backslashes = 0;
            }
            _ => {
                out.push_str(&"\\".repeat(backslashes));
                out.push(c);
                backslashes = 0;
            }
        }
    }
    out.push_str(&"\\".repeat(backslashes * 2));
    out.push('"');
    Ok(out)
}

/// 测试代理端口能否连上，`REMOTE_PROXY_DETECT` 和 fixed 模式共用
const PS_TEST_PROXY_PORT: &str = r#"
function Test-ProxyPort($url) {
  $c = New-Object System.Net.Sockets.TcpClient
  try {
    $u = [Uri]$(if ($url -match '://') { $url } else { "http://$url" })
    return ($c.BeginConnect($u.Host, $u.Port, $null, $null).AsyncWaitHandle.WaitOne(1000) -and $c.Connected)
  } catch { return $false } finally { $c.Close() }
}
"#;

/// 在远端机器上找代理（auto 网络方式），启动 claude 和「网络与安全」页的远端检测共用。
/// 结果放在 `$proxy`、`$source`（config/env/probe/none）、`$reachable`。要接在 `PS_TEST_PROXY_PORT` 之后。
///
/// 本机设置里的代理地址对远端没有意义，所以在远端依次取：CLI 配置 settings.json 的 env
/// （CLI 会用它覆盖环境变量，所以优先）、环境变量、常用端口探测。
/// Linux 上环境变量区分大小写，`ps_proxy_detect` 会另外补上大写的变量名。
const REMOTE_PROXY_DETECT: &str = r#"
$names = 'https_proxy', 'all_proxy', 'http_proxy'
$proxy = $null
$source = 'none'
$reachable = $false
try {
  $root = if ($env:CLAUDE_CONFIG_DIR) { $env:CLAUDE_CONFIG_DIR } else { Join-Path $HOME '.claude' }
  $cfg = ([IO.File]::ReadAllText((Join-Path $root 'settings.json')) | ConvertFrom-Json).env
  foreach ($n in $names) { if (-not $proxy -and $cfg.$n) { $proxy = $cfg.$n; $source = 'config' } }
} catch {}
foreach ($n in $names) {
  $v = [Environment]::GetEnvironmentVariable($n)
  if (-not $proxy -and $v) { $proxy = $v; $source = 'env' }
}
if ($proxy) {
  $reachable = Test-ProxyPort $proxy
} else {
  $probes = foreach ($url in 'http://127.0.0.1:7890', 'http://127.0.0.1:7897', 'http://127.0.0.1:6152', 'socks5://127.0.0.1:1080') {
    $c = New-Object System.Net.Sockets.TcpClient
    [pscustomobject]@{ Url = $url; Client = $c; Wait = $c.BeginConnect('127.0.0.1', ([Uri]$url).Port, $null, $null).AsyncWaitHandle }
  }
  foreach ($p in $probes) {
    if (-not $proxy -and $p.Wait.WaitOne(300) -and $p.Client.Connected) { $proxy = $p.Url; $source = 'probe'; $reachable = $true }
    $p.Client.Close()
  }
}
"#;

fn network_name(mode: NetworkMode) -> &'static str {
    match mode {
        NetworkMode::Auto => "auto",
        NetworkMode::Transparent => "transparent",
        NetworkMode::Fixed => "fixed",
    }
}

/// 按主机的网络方式生成 PowerShell 的代理判断部分，结果同样放在 `$proxy`、`$source`、`$reachable`：
/// auto 在远端查找；fixed 用设置里的地址、只测端口；transparent 不找代理（`$source = 'transparent'`）。
fn ps_proxy_detect(host: &RemoteHost) -> String {
    match host.network_mode() {
        NetworkMode::Auto if host.is_linux() => format!(
            "{}{}",
            PS_TEST_PROXY_PORT,
            REMOTE_PROXY_DETECT.replacen("\n$proxy = $null", "\n$names += $names.ToUpper()\n$proxy = $null", 1)
        ),
        NetworkMode::Auto => format!("{}{}", PS_TEST_PROXY_PORT, REMOTE_PROXY_DETECT),
        NetworkMode::Fixed => format!(
            "{}$proxy = {}\n$source = 'fixed'\n$reachable = Test-ProxyPort $proxy\n",
            PS_TEST_PROXY_PORT,
            ps_quote(host.fixed_proxy())
        ),
        NetworkMode::Transparent => "$proxy = $null\n$source = 'transparent'\n$reachable = $false\n".to_string(),
    }
}

fn ps_proxy_apply(host: &RemoteHost, strict_proxy: bool) -> String {
    let fail = if host.network_mode() == NetworkMode::Fixed {
        "'fixed'"
    } else {
        "if ($proxy) { 'configured' } else { 'none' }"
    };
    REMOTE_PROXY_APPLY
        .replace("__STRICT__", if strict_proxy { "$true" } else { "$false" })
        .replace("__FAIL__", fail)
}

/// 远端启动 claude 前的代理处理（接在 `REMOTE_PROXY_DETECT` 之后），与本机
/// `network::child_proxy_env` 的策略对应：CLI 不读 Windows 系统代理，不注入就会直连
/// （被防火墙拦下时会话一直重试，界面没有回应）。
///
/// `__STRICT__` 替换为 `$true`/`$false`：严格模式下没有可用代理就报错退出，不启动 claude。
/// `__FAIL__` 按网络方式替换成原因（fixed / configured / none，见 `ps_proxy_apply`）。
/// 报错只输出 ASCII 错误码 `ERR:proxy_blocked_<原因>`，前端处理 stderr 时按界面语言翻译：
/// 没有控制台时 PowerShell 按系统代码页输出，写中文会乱码，纯 ASCII 也省命令长度。
const REMOTE_PROXY_APPLY: &str = r#"
if (__STRICT__ -and -not $reachable) {
  [Console]::Error.WriteLine('ERR:proxy_blocked_' + $(__FAIL__))
  exit 1
}
if ($source -in 'probe', 'fixed') {
  $env:HTTPS_PROXY = $proxy
  $env:HTTP_PROXY = $proxy
  if ($proxy -like 'socks*') { $env:ALL_PROXY = $proxy }
}
if (-not $env:NO_PROXY) { $env:NO_PROXY = 'localhost,127.0.0.1,::1' }
"#;

/// 「网络与安全」页的远端检测（接在 `REMOTE_PROXY_DETECT` 之后），输出字段与本机的
/// `net_guard::NetGuardStatus` 相同。只读，不改远端防火墙（改规则要在远端桌面上确认 UAC）。
/// 访问 Anthropic 只在代理可用时进行，且固定走该代理：清掉 NO_PROXY 防止被绕过；
/// --ssl-no-revoke 避免系统为查证书吊销另外直连（Linux 版 curl 也接受这个参数，实测不报错）。
/// `__CURL__` / `__NULL__` 按平台替换：Windows 是 `curl.exe` / `NUL`，Linux 是 `curl` / `/dev/null`
/// （Linux 上写 NUL 会在当前目录生成一个叫 NUL 的文件）。
/// 防火墙、注册表系统代理两项只有 Windows 有，Linux 上脚本照样跑，取不到就返回空，由 `platform` 字段告诉前端不适用。
///
/// transparent 直接访问（网络由远端环境接管），其余经找到的代理（-x）。出口 IP 默认不查，见 `REMOTE_EGRESS`。
///
/// auto 模式什么代理都没找到时（`$source -eq 'none'`），再看本机有没有透明代理的迹象：
/// TUN 网卡（如 GoldCage 的 `tun0`，sing-box 跑在共享网络的另一个容器里，进程看不到）或代理程序进程。
/// 只读网卡列表和进程名，不发外网请求；Tailscale、WireGuard 这类 VPN 网卡不算。
const REMOTE_NET_STATUS: &str = r#"
$api = $null
$direct = $source -eq 'transparent'
if ($reachable -or $direct) {
  $env:NO_PROXY = $null
  $px = if ($direct) { @() } else { @('-x', $proxy) }
  $r = [string](& __CURL__ -q -s -o __NULL__ --ssl-no-revoke --connect-timeout 8 --max-time 12 @px -w '%{http_code};%{time_total};%{errormsg}' https://api.anthropic.com/v1/models)
  $f = $r.Split(';', 3)
  $status = $null
  $err = $null
  $ms = 0
  if ($f.Count -ge 2) { $ms = [int](1000 * [double]::Parse($f[1], [Globalization.CultureInfo]::InvariantCulture)) }
  if ($f[0] -match '^[1-9]\d\d$') { $status = [int]$f[0] } else { $err = if ($f.Count -ge 3 -and $f[2]) { $f[2] } else { 'curl: ' + $LASTEXITCODE } }
  $api = [pscustomobject]@{ status = $status; error = $err; millis = $ms }
}
$tunnel = $null
if ($source -eq 'none') {
  $nic = [System.Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces() | Where-Object {
    $_.OperationalStatus -eq 'Up' -and ($_.Name -match '^(u?tun\d*|meta|mihomo|clash|sing-?box)$' -or $_.Description -match 'wintun|sing-box|mihomo|clash|meta tunnel')
  } | Select-Object -First 1
  $proc = Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.ProcessName -match '^(sing-box|clash|mihomo|verge-mihomo|xray|v2ray|tun2socks|hysteria)' } | Select-Object -First 1
  if ($nic -or $proc) {
    $tunnel = [pscustomobject]@{ iface = $(if ($nic) { [string]$nic.Name } else { $null }); process = $(if ($proc) { [string]$proc.ProcessName } else { $null }) }
  }
}
$enabled = $null
$fwError = $null
$blocked = @()
# $IsLinux 只有 PowerShell 7 有，Windows PowerShell 5.1 里为空，照常检测防火墙
if (-not $IsLinux) { try {
  $fw = New-Object -ComObject HNetCfg.FwPolicy2 -ErrorAction Stop
  $enabled = $true
  foreach ($t in 1, 2, 4) { if (($fw.CurrentProfileTypes -band $t) -and -not $fw.FirewallEnabled($t)) { $enabled = $false } }
  # 方向 2 = 出站，动作 0 = 阻止
  $blocked = @($fw.Rules | Where-Object { $_.Enabled -and $_.Direction -eq 2 -and $_.Action -eq 0 -and $_.ApplicationName } | ForEach-Object { $_.ApplicationName })
} catch { $fwError = [string]$_.Exception.Message } }
# 远程会话实际启动的就是 PATH 里的这个 claude
$programs = @()
$cli = Get-Command claude -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
if ($cli) {
  $programs += [pscustomobject]@{ path = $cli.Source; kind = 'cli'; inUse = $true; blockable = ($cli.Source -like '*.exe'); covered = ($blocked -contains $cli.Source) }
}
$is = Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Internet Settings' -ErrorAction SilentlyContinue
$sys = $null
if ($is.ProxyEnable -eq 1 -and $is.ProxyServer) { $sys = [string]$is.ProxyServer }
Out-AsciiJson (ConvertTo-Json -InputObject ([pscustomobject]@{ proxyUrl = $proxy; proxySource = $source; proxyReachable = $reachable; systemProxy = $sys; firewallEnabled = $enabled; firewallError = $fwError; programs = @($programs); api = $api; tunnel = $tunnel }) -Depth 4 -Compress)
"#;

/// 查询远端的出口 IP（接在 `REMOTE_PROXY_DETECT` 之后），只在用户点按钮时运行，检测网络时默认不查。
/// 和访问 Anthropic 走同一条路：transparent 直接访问，其余经找到的代理（-x）；
/// 没有可用代理时不查（`checked = false`），否则就是直连，会暴露真实 IP。
/// 取自 `api.anthropic.com/cdn-cgi/trace`（Cloudflare 返回的 `ip=`、`loc=`），不用 ipinfo.io 这类第三方：
/// 代理多半按域名分流，只有 Anthropic 的域名走专线，查第三方可能按 DIRECT 规则直连出去，
/// 既把真实 IP 暴露给第三方，查到的也不是 claude 实际走的线路。
const REMOTE_EGRESS: &str = r#"
$egress = $null
$direct = $source -eq 'transparent'
$checked = [bool]($reachable -or $direct)
if ($checked) {
  $env:NO_PROXY = $null
  $px = if ($direct) { @() } else { @('-x', $proxy) }
  $tr = [string]((& __CURL__ -q -s --ssl-no-revoke --connect-timeout 8 --max-time 12 @px https://api.anthropic.com/cdn-cgi/trace) -join "`n")
  if ($tr -match '(?m)^ip=(\S+)') {
    $ip = $Matches[1]
    $loc = if ($tr -match '(?m)^loc=(\S+)') { $Matches[1] } else { '' }
    $egress = [pscustomobject]@{ ip = $ip; loc = $loc }
  }
}
Out-AsciiJson (ConvertTo-Json -InputObject ([pscustomobject]@{ checked = $checked; egress = $egress }) -Compress)
"#;

/// 远端的出口 IP：`{ checked, egress: { ip, loc } | null }`，见 `REMOTE_EGRESS`。
#[tauri::command]
pub async fn get_remote_egress(host_id: String) -> Result<Value, String> {
    let host = find_host(&host_id)?;
    let curl = if host.is_linux() { "curl" } else { "curl.exe" };
    let script = format!("{}{}", ps_proxy_detect(&host), REMOTE_EGRESS.replace("__CURL__", curl));
    let (stdout, stderr, code) =
        run_remote(&host, &powershell_command(&host, &script), Duration::from_secs(30)).await?;
    if code != 0 {
        return Err(if stderr.trim().is_empty() {
            err_code!("read_failed", "net_status", code)
        } else {
            stderr.trim().to_string()
        });
    }
    serde_json::from_str(stdout.trim().trim_start_matches('\u{feff}'))
        .map_err(|e| err_detail(err_code!("parse_failed", "net_status"), e))
}

/// 远端的网络与安全状态：代理、经代理访问 Anthropic、防火墙是否拦截远端 CLI。
#[tauri::command]
pub async fn get_remote_net_status(host_id: String) -> Result<Value, String> {
    let host = find_host(&host_id)?;
    let (curl, null) = if host.is_linux() { ("curl", "/dev/null") } else { ("curl.exe", "NUL") };
    let status_script = REMOTE_NET_STATUS.replace("__CURL__", curl).replace("__NULL__", null);
    let script = format!("{}{}", ps_proxy_detect(&host), status_script);
    let (stdout, stderr, code) =
        run_remote(&host, &powershell_command(&host, &script), Duration::from_secs(45)).await?;
    if code != 0 {
        return Err(if stderr.trim().is_empty() {
            err_code!("read_failed", "net_status", code)
        } else {
            stderr.trim().to_string()
        });
    }
    let mut status: Value = serde_json::from_str(stdout.trim().trim_start_matches('\u{feff}'))
        .map_err(|e| err_detail(err_code!("parse_failed", "net_status"), e))?;
    // 是否禁止直连由发起会话的本机决定，见 build_remote_claude_command 的 strict_proxy
    status["strict"] = Value::Bool(crate::proxy_strict());
    status["platform"] = Value::String(if host.is_linux() { "linux" } else { "windows" }.to_string());
    status["network"] = Value::String(network_name(host.network_mode()).to_string());
    Ok(status)
}

/// 构造在远端执行的命令：切换目录、设置环境变量后启动 claude。
/// 远端 claude 使用远端自己的配置（settings.json、MCP、skills 等）。
///
/// 不依赖 ssh 账户登录后的默认 shell（可能是 cmd 也可能是 PowerShell），显式用
/// `powershell -EncodedCommand` 执行一段脚本：
/// 1. 用 PowerShell 自己的 `Set-Location` 切目录、`$env:K = 'V'` 设环境变量；
/// 2. 最后一行 `cmd /c --% claude "--arg" "value"` 启动 claude。经 cmd.exe 是为了认得
///    npm 全局安装的 claude.cmd；`--%`（stop-parsing symbol）让 PowerShell 把后面的文本
///    原样交给 cmd.exe，不再按自己的规则重新加引号，从而保留参数里的内嵌双引号
///    （否则 `--settings '{"alwaysThinkingEnabled":true}'` 的双引号会丢，claude 报
///    “Invalid JSON provided to --settings”）。
///
/// 不能写成 `cmd /c --% cd /d ... && set ... && claude ...`：远端的 Windows PowerShell 5.1
/// 解析脚本时就不认 `&&`（报“&& 不是此版本中的有效语句分隔符”），`--%` 也挡不住，
/// 整段脚本解析失败、claude 根本没启动，用户只看到一串 `#< CLIXML`。
///
/// `strict_proxy`：远端没有可用代理时禁止直连，见 `REMOTE_PROXY_APPLY`。
///
/// Linux 远端不走上面这一套，见 `build_posix_claude_command`。
pub fn build_remote_claude_command(
    host: &RemoteHost,
    remote_path: &str,
    env: &[(&str, &str)],
    args: &[String],
    strict_proxy: bool,
) -> Result<String, String> {
    if remote_path.chars().any(|c| matches!(c, '\n' | '\r' | '\0')) {
        return Err(err_code!("bad_path"));
    }
    check_env_names(env)?;
    if host.is_linux() {
        return build_posix_claude_command(host, remote_path, env, args, strict_proxy);
    }
    let win_path = native_path(remote_path);
    // 关掉进度输出：否则首次加载模块时的进度记录会以 CLIXML 形式写到 stderr，显示成乱码
    let mut script = String::from("$ProgressPreference = 'SilentlyContinue'\n");
    script.push_str(&format!("Set-Location -LiteralPath {} -ErrorAction Stop\n", ps_quote(&win_path)));
    for (key, value) in env {
        script.push_str(&format!("$env:{} = {}\n", key, ps_quote(value)));
    }
    // transparent：网络由远端环境接管，不找代理、不注入任何代理变量（NO_PROXY 也不加），严格模式也不拦
    if host.network_mode() != NetworkMode::Transparent {
        script.push_str(&compact_script(&ps_proxy_detect(host)));
        script.push_str(&compact_script(&ps_proxy_apply(host, strict_proxy)));
    }
    let mut claude = String::from("claude");
    for arg in args {
        claude.push(' ');
        claude.push_str(&quote_cmd_arg(arg)?);
    }
    script.push_str(&format!("cmd /c --% {}\n", claude));
    script.push_str("exit $LASTEXITCODE\n");
    Ok(encode_powershell(false, &script))
}

/// 环境变量名只允许字母、数字、下划线：变量名直接拼进远端脚本，不加引号
fn check_env_names(env: &[(&str, &str)]) -> Result<(), String> {
    for (key, _) in env {
        if key.is_empty() || !key.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
            return Err(err_detail(err_code!("bad_env_name"), key));
        }
    }
    Ok(())
}

/// POSIX sh 单引号字符串字面量：单引号内没有任何转义，`'` 要写成 `'\''`
/// （先结束引号、转义一个单引号、再开始引号）。不能照搬 `ps_quote` 的 `''`：sh 会把 `'it''s'` 拼成 `its`。
fn sh_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', r"'\''"))
}

/// Linux 远端的端口测试函数：`hp <代理地址>` 测试地址里的主机和端口能否连上。用 bash 的 `/dev/tcp`，
/// 远端没有 bash 或 `timeout` 时一律视为连不上，严格模式下宁可拒绝启动也不直连。
const POSIX_TCP: &str = r#"tcp() { timeout 1 bash -c 'exec 3<>"/dev/tcp/$0/$1"' "$1" "$2" 2>/dev/null; }
hp() { x=${1#*://}; x=${x##*@}; x=${x%%/*}; tcp "${x%:*}" "${x##*:}"; }
"#;

/// Linux 远端 `auto` 网络方式的代理查找，语义与 `REMOTE_PROXY_DETECT` 一致：
/// 依次看 CLI 配置 settings.json 的 env、环境变量、常用端口探测，结果放在 `$p`、`$src`、`$ok`。
/// settings.json 只用 grep 看有没有配置代理（sh 里解析 JSON 不现实），有就视为可用。
const POSIX_PROXY_AUTO: &str = r#"p=; src=none; ok=
cfg=${CLAUDE_CONFIG_DIR:-$HOME/.claude}/settings.json
if [ -f "$cfg" ] && grep -qiE '"(https|all|http)_proxy"[[:space:]]*:[[:space:]]*"[^"]' "$cfg"; then src=config; ok=1; fi
if [ $src = none ]; then for v in "$https_proxy" "$HTTPS_PROXY" "$all_proxy" "$ALL_PROXY" "$http_proxy" "$HTTP_PROXY"; do if [ -n "$v" ]; then p=$v; src=env; if hp "$v"; then ok=1; fi; break; fi; done; fi
if [ $src = none ]; then for u in http://127.0.0.1:7890 http://127.0.0.1:7897 http://127.0.0.1:6152 socks5://127.0.0.1:1080; do if hp "$u"; then p=$u; src=probe; ok=1; break; fi; done; fi
"#;

/// Linux 远端启动 claude 前的代理处理，语义与 `REMOTE_PROXY_APPLY` 一致：严格模式下没有可用代理
/// 就报错退出；探测到的（probe）和设置里指定的（fixed）代理注入环境变量。`__STRICT__` 替换为 1 / 0。
const POSIX_PROXY_APPLY: &str = r#"if [ __STRICT__ = 1 ] && [ -z "$ok" ]; then if [ $src = fixed ]; then m=fixed; elif [ -n "$p" ]; then m=configured; else m=none; fi; echo "ERR:proxy_blocked_$m" >&2; exit 1; fi
if [ $src = probe ] || [ $src = fixed ]; then export HTTPS_PROXY="$p" HTTP_PROXY="$p"; case $p in socks*) export ALL_PROXY="$p";; esac; fi
[ -n "$NO_PROXY" ] || export NO_PROXY='localhost,127.0.0.1,::1'
"#;

/// Linux 远端启动 claude 的命令：不经 PowerShell 和 cmd，交给远端登录 shell 一条 sh 命令。
///
/// 脚本里有换行、中文和各种引号，直接放进本机 ssh 的命令行参数会受 Windows 命令行编码影响，
/// 所以和 Windows 分支一样先编码：发过去的是纯 ASCII 的 `exec sh -c 'eval "$(printf %s <base64> | base64 -d)"'`，
/// 由远端 sh 解码后执行。外层整段用单引号，bash、zsh、fish 等登录 shell 都原样交给 sh；
/// 登录 shell 已按非交互方式加载过 `~/.bashrc` 等，PATH 会继承下来。
///
/// 脚本里每个路径、变量值、参数都用 POSIX 单引号括起来，内嵌双引号原样保留（`--settings` 的 JSON 没问题）。
/// 最后用 `exec` 让 claude 替换掉 sh 进程，本机结束 ssh 时信号直接到 claude。
fn build_posix_claude_command(
    host: &RemoteHost,
    remote_path: &str,
    env: &[(&str, &str)],
    args: &[String],
    strict_proxy: bool,
) -> Result<String, String> {
    if args.iter().any(|a| a.contains('\0')) {
        return Err(err_code!("bad_arg"));
    }
    let mut script = format!("cd {} || exit 1\n", sh_quote(&native_path(remote_path)));
    for (key, value) in env {
        script.push_str(&format!("export {}={}\n", key, sh_quote(value)));
    }
    // transparent：不找代理、不注入任何代理变量（NO_PROXY 也不加），严格模式也不拦
    let detect = match host.network_mode() {
        NetworkMode::Auto => Some(POSIX_PROXY_AUTO.to_string()),
        NetworkMode::Fixed => Some(format!(
            "p={}; src=fixed; ok=; if hp \"$p\"; then ok=1; fi\n",
            sh_quote(host.fixed_proxy())
        )),
        NetworkMode::Transparent => None,
    };
    if let Some(detect) = detect {
        script.push_str(POSIX_TCP);
        script.push_str(&detect);
        script.push_str(&POSIX_PROXY_APPLY.replace("__STRICT__", if strict_proxy { "1" } else { "0" }));
    }
    script.push_str("exec claude");
    for arg in args {
        script.push(' ');
        script.push_str(&sh_quote(arg));
    }
    script.push('\n');
    Ok(encode_sh(&script))
}

/// 把 sh 脚本编码成只含 ASCII 的远端命令（见 `build_posix_claude_command`）
fn encode_sh(script: &str) -> String {
    use base64::{engine::general_purpose::STANDARD, Engine as _};
    format!(
        "exec sh -c 'eval \"$(printf %s {} | base64 -d)\"'",
        STANDARD.encode(script.as_bytes())
    )
}

/// 去掉缩进、空行和整行注释，缩短命令：远端默认 shell 是 cmd.exe 时整条命令限 8191 个字符，
/// 而脚本每个字符编码后约占 2.7 个。不能用于含多行字符串的脚本。
fn compact_script(script: &str) -> String {
    script
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty() && !l.starts_with('#'))
        .fold(String::new(), |out, l| out + l + "\n")
}

/// PowerShell 单引号字符串字面量（单引号内只需把 ' 写成 ''）
fn ps_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "''"))
}

/// 在远端执行一条命令并等待结束，返回 (stdout, stderr, 退出码)。
pub async fn run_remote(
    host: &RemoteHost,
    remote_cmd: &str,
    timeout: Duration,
) -> Result<(String, String, i32), String> {
    let mut cmd = exec_command(host, remote_cmd);
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    let child = cmd
        .spawn()
        .map_err(|e| err_detail(host.spawn_error(), e))?;
    // ssh 自己有 ConnectTimeout，连不上会由 ssh 报错；走到这里是连上了但远端命令没在时限内结束。
    // 返回错误码而不是中文，前端 tauri-bridge 按界面语言翻译（见 backend-error.ts）
    let output = tokio::time::timeout(timeout, child.wait_with_output())
        .await
        .map_err(|_| err_code!("remote_timeout", timeout.as_secs()))?
        .map_err(|e| err_detail(err_code!("ssh_wait"), e))?;
    Ok((
        String::from_utf8_lossy(&output.stdout).to_string(),
        String::from_utf8_lossy(&output.stderr).to_string(),
        output.status.code().unwrap_or(-1),
    ))
}

/// 注入到每个远端脚本开头的辅助函数：把 JSON 中的非 ASCII 字符转成 \uXXXX。
/// 经 ssh 运行 PowerShell 时通常没有控制台，脚本里设置 [Console]::OutputEncoding 会静默失败，
/// 输出退回系统 OEM 代码页（中文系统是 GBK），本端按 UTF-8 解码就会全部乱码。
/// 输出纯 ASCII 后，与任何编码设置都无关。
///
/// 开头关掉进度输出：模块分析缓存重建后，第一次用到 Test-Path、Join-Path 这类需要自动加载
/// 模块的 cmdlet 时，PowerShell 会把“准备首次使用模块”的进度记录以 CLIXML 写到 stderr，
/// 本端读到的是一串不可读的 XML；实测出现这种输出时 ssh 会话还常常迟迟不退出。
const PS_ASCII_HELPER: &str = r#"
$ProgressPreference = 'SilentlyContinue'
function Out-AsciiJson($json) {
  [regex]::Replace([string]$json, '[^\x00-\x7F]', [System.Text.RegularExpressions.MatchEvaluator]{ param($m) ('\u{0:x4}' -f [int][char]$m.Value) })
}
"#;

/// 把 PowerShell 脚本编码为 -EncodedCommand 形式的远端命令，避免经 cmd 传递时的引号转义问题。
/// Linux 远端用 PowerShell 7（`pwsh`），同一套脚本两边都能跑。
fn powershell_command(host: &RemoteHost, script: &str) -> String {
    encode_powershell(host.is_linux(), &format!("{}{}", PS_ASCII_HELPER, script))
}

/// 只编码、不带 `PS_ASCII_HELPER`：启动 claude 的脚本用不到它，省下长度（见 `compact_script`）。
/// Linux 上 pwsh 同样接受 `-ExecutionPolicy Bypass`（实测 7.7.1 不报错），两边只换程序名
fn encode_powershell(linux: bool, script: &str) -> String {
    use base64::{engine::general_purpose::STANDARD, Engine as _};
    let bytes: Vec<u8> = script.encode_utf16().flat_map(|u| u.to_le_bytes()).collect();
    format!(
        "{} -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand {}",
        if linux { "pwsh" } else { "powershell" },
        STANDARD.encode(bytes)
    )
}

/// 列出远端 CLI 会话的脚本：遍历 <配置目录>/projects/*/*.jsonl，读取前 100 行提取 cwd 与首条用户消息。
/// 配置目录同样遵循远端的 CLAUDE_CONFIG_DIR。读文件用大缓冲，原因见 `USAGE_SCRIPT`。
const LIST_SESSIONS_SCRIPT: &str = r#"
$ErrorActionPreference = 'SilentlyContinue'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$root = if ($env:CLAUDE_CONFIG_DIR) { $env:CLAUDE_CONFIG_DIR } else { Join-Path $HOME '.claude' }
$proj = Join-Path $root 'projects'
# 远端自己的隐藏名单（回退产生的被替换旧分支，每行一个 ID），与本机 HIDDEN_SESSIONS_FILE 同名
$hidden = @{}
$hiddenFile = Join-Path $root 'tokenicode_hidden_sessions.txt'
if (Test-Path -LiteralPath $hiddenFile) {
  foreach ($h in (Get-Content -LiteralPath $hiddenFile -Encoding UTF8)) { $h = $h.Trim(); if ($h) { $hidden[$h] = $true } }
}
$out = @()
if (Test-Path -LiteralPath $proj) {
  foreach ($d in Get-ChildItem -LiteralPath $proj -Directory) {
    foreach ($f in Get-ChildItem -LiteralPath $d.FullName -Filter *.jsonl -File) {
      if ($hidden.ContainsKey($f.BaseName)) { continue }
      $cwd = ''; $prev = ''
      try { $sr = New-Object IO.StreamReader((New-Object IO.FileStream($f.FullName, 'Open', 'Read', 'ReadWrite', 262144)), [Text.Encoding]::UTF8, $true, 262144) } catch { $sr = $null }
      for ($n = 0; $sr -and $n -lt 100 -and $null -ne ($line = $sr.ReadLine()); $n++) {
        try { $j = $line | ConvertFrom-Json } catch { continue }
        if (-not $cwd -and $j.cwd) { $cwd = [string]$j.cwd }
        if (-not $prev -and -not $j.isMeta -and ($j.type -eq 'user' -or $j.type -eq 'human' -or $j.message.role -eq 'user')) {
          $c = $j.message.content
          if ($c -is [string]) { $t = $c } else { $t = ($c | Where-Object { $_.text } | Select-Object -First 1).text }
          if ($t) { $prev = ([string]$t).Trim() }
        }
        if ($cwd -and $prev) { break }
      }
      if ($sr) { $sr.Dispose() }
      if ($prev.Length -gt 120) { $prev = $prev.Substring(0, 120) }
      $ms = [int64](([DateTimeOffset]$f.LastWriteTimeUtc).ToUnixTimeMilliseconds())
      # 最后一条用户亲自发出的消息的时间（规则同本机 is_user_prompt），只看文件末尾 1MB，找不到为 0。
      # 直接按字节读取末尾：Windows PowerShell 5.1 的 Get-Content -Tail 和 ConvertFrom-Json
      # 遇到几 MB 的工具结果行（截图）都极慢。只用正则匹配原始文本，
      # 键名后紧跟 ": 的模式不会匹配到消息正文里被转义的文字。
      $lastPrompt = [int64]0
      $activeSince = [int64]0
      $tail = @()
      try {
        $fs = [IO.File]::Open($f.FullName, 'Open', 'Read', 'ReadWrite')
        try {
          $n = [int][Math]::Min($fs.Length, 1048576)
          [void]$fs.Seek(-$n, 'End')
          $buf = New-Object byte[] $n
          $read = 0
          while ($read -lt $n) { $r = $fs.Read($buf, $read, $n - $read); if ($r -le 0) { break }; $read += $r }
          $tail = [Text.Encoding]::UTF8.GetString($buf, 0, $read).Split("`n")
          # 从文件中间开始读时，第一段是不完整的行
          if ($n -lt $fs.Length -and $tail.Count -gt 0) { $tail[0] = '' }
        } finally { $fs.Dispose() }
      } catch {}
      for ($i = $tail.Count - 1; $i -ge 0; $i--) {
        $line = $tail[$i]
        # 一律区分大小写（-cmatch）：附件记录里有 "type":"User" 这样的字段
        if ($line -cnotmatch '"type":"user"') { continue }
        if ($line -cmatch '"attachment":\{') { continue }
        if ($line -cmatch '"(isMeta|isCompactSummary|isSidechain)":true') { continue }
        if ($line -cmatch '"(toolUseResult|tool_use_id)":') { continue }
        if ($line -cmatch '"origin":\{"kind":"([^"]*)"' -and $Matches[1] -cne 'human') { continue }
        if ($line -cmatch '"(content|text)":"<local-command-std') { continue }
        if ($line -cnotmatch '"timestamp":"([^"]+)"') { continue }
        try { $t = [DateTimeOffset]::Parse($Matches[1], [Globalization.CultureInfo]::InvariantCulture).ToUnixTimeMilliseconds() } catch { continue }
        # 继续往前找这一轮使用开始的时间：遇到间隔达到 1 小时（与本机 ACTIVE_GAP_MS 一致）的上一条为止
        if ($lastPrompt -eq 0) { $lastPrompt = $t; $activeSince = $t }
        elseif ($activeSince - $t -lt 3600000) { $activeSince = $t }
        else { break }
      }
      $out += [pscustomobject]@{ id = $f.BaseName; path = $f.FullName; projectDir = $d.Name; modifiedAt = $ms; lastPromptAt = $lastPrompt; activeSince = $activeSince; cwd = $cwd; preview = $prev }
    }
  }
}
Out-AsciiJson (ConvertTo-Json -InputObject @($out) -Compress)
"#;

/// 读取远端 Claude 配置的脚本：settings.json、.claude.json 中的 MCP、skills 与自定义命令名称。
const READ_CONFIG_SCRIPT: &str = r#"
$ErrorActionPreference = 'SilentlyContinue'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$root = if ($env:CLAUDE_CONFIG_DIR) { $env:CLAUDE_CONFIG_DIR } else { Join-Path $HOME '.claude' }
$cfgJson = if ($env:CLAUDE_CONFIG_DIR) { Join-Path $root '.claude.json' } else { Join-Path $HOME '.claude.json' }
function ReadJson($p) {
  if (Test-Path -LiteralPath $p) { try { return (Get-Content -LiteralPath $p -Raw -Encoding UTF8 | ConvertFrom-Json) } catch { return $null } }
  return $null
}
$settings = ReadJson (Join-Path $root 'settings.json')
$global = ReadJson $cfgJson
$mcp = @()
if ($global -and $global.mcpServers) {
  foreach ($p in $global.mcpServers.PSObject.Properties) {
    $mcp += [pscustomobject]@{ name = $p.Name; type = [string]$p.Value.type; command = [string]$p.Value.command; url = [string]$p.Value.url }
  }
}
$skills = @(); $sd = Join-Path $root 'skills'
if (Test-Path -LiteralPath $sd) { $skills = @(Get-ChildItem -LiteralPath $sd -Directory | ForEach-Object { $_.Name }) }
$cmds = @(); $cd = Join-Path $root 'commands'
if (Test-Path -LiteralPath $cd) { $cmds = @(Get-ChildItem -LiteralPath $cd -Filter *.md -File | ForEach-Object { $_.BaseName }) }
$result = [pscustomobject]@{ configDir = $root; settings = $settings; mcpServers = @($mcp); skills = @($skills); commands = @($cmds) }
Out-AsciiJson (ConvertTo-Json -InputObject $result -Depth 20 -Compress)
"#;

/// 递归脱敏：键名含 key/token/secret/password/auth 的字符串值不回传，只保留“已设置”标记。
fn mask_secrets(value: &mut Value) {
    match value {
        Value::Object(map) => {
            for (key, v) in map.iter_mut() {
                let lower = key.to_ascii_lowercase();
                let sensitive = ["key", "token", "secret", "password", "auth"]
                    .iter()
                    .any(|w| lower.contains(w));
                if sensitive && v.is_string() {
                    *v = Value::String("***（已设置）".to_string());
                } else {
                    mask_secrets(v);
                }
            }
        }
        Value::Array(items) => items.iter_mut().for_each(mask_secrets),
        _ => {}
    }
}

/// 读取远端 Claude 配置（只读）。密钥脱敏；MCP 只返回名称、类型、命令或去掉查询串的 URL，
/// 不返回 args / env / headers，因为其中常含令牌。
#[tauri::command]
pub async fn read_remote_config(host_id: String) -> Result<Value, String> {
    let host = find_host(&host_id)?;
    let (stdout, stderr, code) =
        run_remote(&host, &powershell_command(&host, READ_CONFIG_SCRIPT), Duration::from_secs(60)).await?;
    if code != 0 {
        return Err(if stderr.trim().is_empty() {
            err_code!("read_failed", "config", code)
        } else {
            stderr.trim().to_string()
        });
    }
    let text = stdout.trim().trim_start_matches('\u{feff}');
    let mut config: Value =
        serde_json::from_str(text).map_err(|e| err_detail(err_code!("parse_failed", "config"), e))?;
    mask_secrets(&mut config["settings"]);
    if let Some(servers) = config["mcpServers"].as_array_mut() {
        for server in servers {
            if let Some(url) = server["url"].as_str() {
                let stripped = url.split('?').next().unwrap_or("").to_string();
                server["url"] = Value::String(stripped);
            }
        }
    }
    Ok(config)
}

/// 远端目录树扫描脚本：一次 ssh 读回整棵树（深度、总节点数都有上限，避免大项目拖垮连接）。
/// 忽略的目录与本机 read_dir_recursive 一致；不进入重解析点（联接 / 符号链接），防止循环。
/// 排序在本机 Rust 里做（目录在前、名称小写比较），与本机文件树顺序一致。
/// `__DIR__` / `__DEPTH__` / `__CAP__` 由调用方替换。
const SCAN_TREE_SCRIPT: &str = r#"
$ErrorActionPreference = 'SilentlyContinue'
$ProgressPreference = 'SilentlyContinue'
$base = __DIR__
$maxDepth = __DEPTH__
$cap = __CAP__
$skip = New-Object 'System.Collections.Generic.HashSet[string]'
foreach ($n in 'node_modules','target','__pycache__','.git','.DS_Store','Thumbs.db','.venv','venv','.env','dist','build','.next','.nuxt','.parcel-cache','coverage','.turbo','.svelte-kit') { [void]$skip.Add($n) }
$script:count = 0
$script:truncated = $false
function Walk($dir, $depth) {
  $infos = @()
  try { $infos = (New-Object System.IO.DirectoryInfo($dir)).GetFileSystemInfos() } catch { }
  foreach ($i in $infos) {
    if ($skip.Contains($i.Name)) { continue }
    if ($script:count -ge $cap) { $script:truncated = $true; break }
    $script:count++
    $isDir = [bool]($i.Attributes -band [System.IO.FileAttributes]::Directory)
    $node = [ordered]@{ name = $i.Name; path = $i.FullName; is_dir = $isDir }
    if ($isDir) {
      $reparse = [bool]($i.Attributes -band [System.IO.FileAttributes]::ReparsePoint)
      if ($depth -lt $maxDepth -and -not $reparse) { $node.children = @(Walk $i.FullName ($depth + 1)) } else { $node.children = @() }
    }
    [pscustomobject]$node
  }
}
if (-not (Test-Path -LiteralPath $base -PathType Container)) {
  Out-AsciiJson (ConvertTo-Json -Compress -InputObject @{ exists = $false })
} else {
  $nodes = @(Walk $base 0)
  Out-AsciiJson (ConvertTo-Json -Compress -Depth 30 -InputObject ([pscustomobject]@{ exists = $true; truncated = $script:truncated; nodes = $nodes }))
}
"#;

/// 递归把节点里的 Windows 路径转成 ssh:// URI
fn uri_tree(host_id: &str, nodes: &mut Value) {
    if let Some(items) = nodes.as_array_mut() {
        for node in items {
            let path = node["path"].as_str().unwrap_or("").to_string();
            node["path"] = Value::String(to_uri(host_id, &path));
            uri_tree(host_id, &mut node["children"]);
        }
    }
}

/// 读取远端目录树（路径已转为 ssh:// URI，节点未排序）。目录不存在时返回 "Directory does not exist"，
/// 与本机 read_file_tree 的报错一致，前端据此判断目录缺失。
pub async fn scan_remote_tree(host_id: &str, remote_path: &str, depth: u32) -> Result<Value, String> {
    check_remote_file_path(remote_path)?;
    let host = find_host(host_id)?;
    scan_tree_on(&host, remote_path, depth).await
}

async fn scan_tree_on(host: &RemoteHost, remote_path: &str, depth: u32) -> Result<Value, String> {
    let host_id = host.id.as_str();
    let script = SCAN_TREE_SCRIPT
        .replace("__DIR__", &ps_quote(&native_path(remote_path)))
        // 与本机一致按前端要求的深度（最多 8 层）；上限 4000 时中型项目就会被截断，
        // 截断是深度优先的，排在后面的目录会整个变空、文件点不到，所以放宽到 20000
        .replace("__DEPTH__", &depth.min(8).to_string())
        .replace("__CAP__", "20000");
    let (stdout, stderr, code) =
        run_remote(host, &powershell_command(host, &script), Duration::from_secs(60)).await?;
    if code != 0 {
        return Err(if stderr.trim().is_empty() {
            err_code!("read_failed", "dir", code)
        } else {
            stderr.trim().to_string()
        });
    }
    let text = stdout.trim().trim_start_matches('\u{feff}');
    let mut data: Value =
        serde_json::from_str(text).map_err(|e| err_detail(err_code!("parse_failed", "dir"), e))?;
    if data["exists"].as_bool() != Some(true) {
        return Err("Directory does not exist".to_string());
    }
    uri_tree(host_id, &mut data["nodes"]);
    Ok(data)
}

/// 扫描远端的自定义命令与技能文件：`<配置目录>/commands/*.md`、`<配置目录>/skills/**/SKILL.md`，
/// 以及项目内的 `.claude/commands`、`.claude/skills`。只负责把文件读回来（技能只取开头一段，
/// 够解析 frontmatter 和描述即可），解析逻辑在 skills.rs，与本机共用，保证两边行为一致。
/// `__PROJECT__` 由调用方替换为项目目录（Windows 路径）。
const SCAN_SKILLS_SCRIPT: &str = r#"
$ErrorActionPreference = 'SilentlyContinue'
$ProgressPreference = 'SilentlyContinue'
$root = if ($env:CLAUDE_CONFIG_DIR) { $env:CLAUDE_CONFIG_DIR } else { Join-Path $HOME '.claude' }
$proj = __PROJECT__
$script:skillFiles = @()
function Collect($scope, $dir, $depth) {
  if ($depth -gt 8) { return }
  foreach ($d in Get-ChildItem -LiteralPath $dir -Directory) {
    $sf = Join-Path $d.FullName 'SKILL.md'
    if (Test-Path -LiteralPath $sf -PathType Leaf) { $script:skillFiles += [pscustomobject]@{ scope = $scope; path = $sf } }
    else { Collect $scope $d.FullName ($depth + 1) }
  }
}
$cmds = @()
$skillRoots = @(@('global', (Join-Path $root 'skills')), @('project', (Join-Path (Join-Path $proj '.claude') 'skills')))
$cmdRoots = @(@('global', (Join-Path $root 'commands')), @('project', (Join-Path (Join-Path $proj '.claude') 'commands')))
foreach ($r in $cmdRoots) {
  if (-not (Test-Path -LiteralPath $r[1])) { continue }
  foreach ($f in (Get-ChildItem -LiteralPath $r[1] -File | Where-Object { $_.Extension -ceq '.md' })) {
    $c = [System.IO.File]::ReadAllText($f.FullName)
    $first = $null
    if ($c.Length -gt 0) { $first = ($c -split "`n")[0].TrimEnd("`r") }
    $cmds += [pscustomobject]@{ scope = $r[0]; stem = $f.BaseName; first = $first; hasArgs = $c.Contains('$ARGUMENTS') }
  }
}
foreach ($r in $skillRoots) {
  if (-not (Test-Path -LiteralPath $r[1])) { continue }
  $direct = Join-Path $r[1] 'SKILL.md'
  if (Test-Path -LiteralPath $direct -PathType Leaf) { $script:skillFiles += [pscustomobject]@{ scope = $r[0]; path = $direct } }
  else { Collect $r[0] $r[1] 0 }
}
$skills = @()
foreach ($s in $script:skillFiles) {
  $t = [System.IO.File]::ReadAllText($s.path)
  if ($t.Length -gt 3000) { $t = $t.Substring(0, 3000) }
  $skills += [pscustomobject]@{ scope = $s.scope; path = $s.path; dir = (Split-Path -Leaf (Split-Path -Parent $s.path)); head = $t }
}
Out-AsciiJson (ConvertTo-Json -InputObject ([pscustomobject]@{ commands = @($cmds); skills = @($skills) }) -Depth 4 -Compress)
"#;

/// 读取远端项目可用的自定义命令与技能原始数据（技能路径已转为 ssh:// URI）。
pub async fn scan_remote_skill_files(host_id: &str, remote_path: &str) -> Result<Value, String> {
    if remote_path.chars().any(|c| matches!(c, '\n' | '\r' | '\0')) {
        return Err(err_code!("bad_path"));
    }
    let host = find_host(host_id)?;
    let script = SCAN_SKILLS_SCRIPT.replace("__PROJECT__", &ps_quote(&native_path(remote_path)));
    let (stdout, stderr, code) =
        run_remote(&host, &powershell_command(&host, &script), Duration::from_secs(60)).await?;
    if code != 0 {
        return Err(if stderr.trim().is_empty() {
            err_code!("read_failed", "commands", code)
        } else {
            stderr.trim().to_string()
        });
    }
    let text = stdout.trim().trim_start_matches('\u{feff}');
    let mut data: Value =
        serde_json::from_str(text).map_err(|e| err_detail(err_code!("parse_failed", "commands"), e))?;
    if let Some(skills) = data["skills"].as_array_mut() {
        for skill in skills {
            let path = skill["path"].as_str().unwrap_or("").to_string();
            skill["path"] = Value::String(to_uri(host_id, &path));
        }
    }
    Ok(data)
}

/// 远端会话改名文件名，和本机 session_names_path() 用的是同一个文件名，
/// 放在远端自己的 CLAUDE_CONFIG_DIR 下——这样它就是连到这台主机的所有客户端
/// 共享的、天然的“源端”存档：谁改了名字都写回这里，谁读列表都从这里取。
const REMOTE_NAMES_FILE: &str = "tokenicode_session_names.json";

/// 归档同样是 ClaudeDeck 自己的概念（claude CLI 没有“归档”），本机存在
/// <数据目录>/config/archived.json 里。远程会话的归档状态用和改名相同的办法，
/// 在远端主机自己的 CLAUDE_CONFIG_DIR 下也存一份，以远端为准（源端）。
const REMOTE_ARCHIVED_FILE: &str = "tokenicode_archived_sessions.json";

/// 读取远端主机自己保存的一个 JSON 文件；不存在时返回 `empty_literal`（不算错误）。
async fn read_remote_json_file(host: &RemoteHost, filename: &str, empty_literal: &str) -> Result<Value, String> {
    let script = format!(
        "$root = if ($env:CLAUDE_CONFIG_DIR) {{ $env:CLAUDE_CONFIG_DIR }} else {{ Join-Path $HOME '.claude' }}; \
         $p = Join-Path $root '{file}'; \
         if (Test-Path -LiteralPath $p) {{ Out-AsciiJson (Get-Content -LiteralPath $p -Raw -Encoding UTF8) }} else {{ '{empty}' }}",
        file = filename,
        empty = empty_literal,
    );
    let (stdout, stderr, code) =
        run_remote(host, &powershell_command(host, &script), Duration::from_secs(20)).await?;
    if code != 0 {
        return Err(if stderr.trim().is_empty() {
            err_code!("read_file_failed", filename, code)
        } else {
            stderr.trim().to_string()
        });
    }
    let text = stdout.trim();
    if text.is_empty() {
        return serde_json::from_str(empty_literal).map_err(|e| e.to_string());
    }
    serde_json::from_str(text).map_err(|e| err_detail(err_code!("parse_file_failed", filename), e))
}

/// 读取远端会话改名文件。文件不存在时返回空对象，不算错误。
#[tauri::command]
pub async fn load_remote_custom_previews(host_id: String) -> Result<Value, String> {
    let host = find_host(&host_id)?;
    read_remote_json_file(&host, REMOTE_NAMES_FILE, "{}").await
}

/// 把这一次改的名字并进远端主机自己的改名文件，让远程主机保持“源端”。
///
/// 只发改动的条目（`patch`：会话 ID → 新名字，空字符串表示删掉这条），
/// 在远端一次 ssh 里完成「读 → 合并 → 写」。不能整份覆盖：
/// 本机列表里没有的会话（被隐藏名单过滤掉的旧分支，或别的客户端刚改完、本机还没拉到的）
/// 会被整份写抹掉。
#[tauri::command]
pub async fn merge_remote_custom_previews(host_id: String, patch: Value) -> Result<(), String> {
    let host = find_host(&host_id)?;
    merge_remote_string_map(&host, REMOTE_NAMES_FILE, &patch, "names").await
}

/// 在远端一次 ssh 里把 `patch`（键 → 字符串，空字符串表示删除）并进 CLI 配置目录下的 JSON 对象文件。
/// 会话改名和项目备注共用。
async fn merge_remote_string_map(host: &RemoteHost, file: &str, patch: &Value, what: &str) -> Result<(), String> {
    let content = serde_json::to_string(&patch).map_err(|e| err_detail(err_code!("serialize_failed"), e))?;
    use base64::{engine::general_purpose::STANDARD, Engine as _};
    let b64 = STANDARD.encode(content.as_bytes());
    let script = format!(
        "$ErrorActionPreference = 'Stop'; \
         $ProgressPreference = 'SilentlyContinue'; \
         $root = if ($env:CLAUDE_CONFIG_DIR) {{ $env:CLAUDE_CONFIG_DIR }} else {{ Join-Path $HOME '.claude' }}; \
         if (-not (Test-Path -LiteralPath $root)) {{ New-Item -ItemType Directory -Path $root -Force | Out-Null }}; \
         $p = Join-Path $root '{file}'; \
         $map = @{{}}; \
         if (Test-Path -LiteralPath $p) {{ \
           $raw = Get-Content -LiteralPath $p -Raw -Encoding UTF8; \
           if ($raw -and $raw.Trim()) {{ \
             try {{ $old = $raw | ConvertFrom-Json }} catch {{ $old = $null }}; \
             if ($old) {{ foreach ($e in $old.PSObject.Properties) {{ $map[$e.Name] = [string]$e.Value }} }} \
           }} \
         }}; \
         $patch = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('{b64}')) | ConvertFrom-Json; \
         foreach ($e in $patch.PSObject.Properties) {{ \
           if ([string]$e.Value -eq '') {{ $map.Remove($e.Name) }} else {{ $map[$e.Name] = [string]$e.Value }} \
         }}; \
         $json = if ($map.Count -eq 0) {{ '{{}}' }} else {{ $map | ConvertTo-Json -Depth 3 -Compress }}; \
         [System.IO.File]::WriteAllText($p, $json, (New-Object System.Text.UTF8Encoding($false)))",
        file = file,
        b64 = b64,
    );
    let (_, stderr, code) =
        run_remote(host, &powershell_command(host, &script), Duration::from_secs(20)).await?;
    if code != 0 {
        return Err(if stderr.trim().is_empty() {
            err_code!("write_failed", what, code)
        } else {
            stderr.trim().to_string()
        });
    }
    Ok(())
}

/// 读取远端主机自己保存的项目备注（路径键 → 备注）。文件不存在时返回空对象，不算错误。
#[tauri::command]
pub async fn load_remote_project_notes(host_id: String) -> Result<Value, String> {
    let host = find_host(&host_id)?;
    read_remote_json_file(&host, crate::commands::sessions::PROJECT_NOTES_FILE, "{}").await
}

/// 把项目备注的改动并进远端主机自己的备注文件，远程主机是备注的源端（与会话改名一致，只发改动项）。
#[tauri::command]
pub async fn merge_remote_project_notes(host_id: String, patch: Value) -> Result<(), String> {
    let host = find_host(&host_id)?;
    merge_remote_string_map(&host, crate::commands::sessions::PROJECT_NOTES_FILE, &patch, "notes").await
}

/// 读取远端主机自己保存的归档会话 ID 列表。文件不存在时返回空数组，不算错误。
#[tauri::command]
pub async fn load_remote_archived_sessions(host_id: String) -> Result<Value, String> {
    let host = find_host(&host_id)?;
    read_remote_json_file(&host, REMOTE_ARCHIVED_FILE, "[]").await
}

/// 把这一次的归档改动并进远端主机自己的归档文件，让远程主机保持归档状态的“源端”。
///
/// `patch`：会话 ID → true（归档）/ false（取消归档），在远端一次 ssh 里完成「读 → 合并 → 写」。
/// 和改名一样不整份覆盖：本机列表里没有的会话（别的客户端刚归档、本机还没拉到的）会被整份写抹掉。
#[tauri::command]
pub async fn merge_remote_archived_sessions(host_id: String, patch: Value) -> Result<(), String> {
    let host = find_host(&host_id)?;
    let content = serde_json::to_string(&patch).map_err(|e| err_detail(err_code!("serialize_failed"), e))?;
    use base64::{engine::general_purpose::STANDARD, Engine as _};
    let b64 = STANDARD.encode(content.as_bytes());
    let script = format!(
        "$ErrorActionPreference = 'Stop';          $ProgressPreference = 'SilentlyContinue';          $root = if ($env:CLAUDE_CONFIG_DIR) {{ $env:CLAUDE_CONFIG_DIR }} else {{ Join-Path $HOME '.claude' }};          if (-not (Test-Path -LiteralPath $root)) {{ New-Item -ItemType Directory -Path $root -Force | Out-Null }};          $p = Join-Path $root '{file}';          $set = New-Object System.Collections.Generic.List[string];          if (Test-Path -LiteralPath $p) {{            $raw = Get-Content -LiteralPath $p -Raw -Encoding UTF8;            if ($raw -and $raw.Trim()) {{              try {{ $old = $raw | ConvertFrom-Json }} catch {{ $old = $null }};              foreach ($id in @($old)) {{ if ($id -and -not $set.Contains([string]$id)) {{ $set.Add([string]$id) }} }}            }}          }};          $patch = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('{b64}')) | ConvertFrom-Json;          foreach ($e in $patch.PSObject.Properties) {{            if ($e.Value -eq $true) {{ if (-not $set.Contains($e.Name)) {{ $set.Add($e.Name) }} }} else {{ [void]$set.Remove($e.Name) }}          }};          $json = ConvertTo-Json -InputObject @($set.ToArray()) -Compress;          [System.IO.File]::WriteAllText($p, $json, (New-Object System.Text.UTF8Encoding($false)))",
        file = REMOTE_ARCHIVED_FILE,
        b64 = b64,
    );
    let (_, stderr, code) =
        run_remote(&host, &powershell_command(&host, &script), Duration::from_secs(20)).await?;
    if code != 0 {
        return Err(if stderr.trim().is_empty() {
            err_code!("write_failed", "archive", code)
        } else {
            stderr.trim().to_string()
        });
    }
    Ok(())
}

/// 在远端主机自己的隐藏名单里追加一个会话 ID（回退后隐藏被替换的旧分支）。
/// 名单放在远端的 CLAUDE_CONFIG_DIR 下，连到这台主机的所有客户端以及它本机都按它过滤。
#[tauri::command]
pub async fn hide_remote_session(host_id: String, session_id: String) -> Result<(), String> {
    // 会话 ID 是 UUID，只允许十六进制与连字符，拼进脚本前先校验
    if session_id.is_empty() || !session_id.chars().all(|c| c.is_ascii_hexdigit() || c == '-') {
        return Ok(());
    }
    let host = find_host(&host_id)?;
    let script = format!(
        "$ErrorActionPreference = 'Stop'; \
         $root = if ($env:CLAUDE_CONFIG_DIR) {{ $env:CLAUDE_CONFIG_DIR }} else {{ Join-Path $HOME '.claude' }}; \
         if (-not (Test-Path -LiteralPath $root)) {{ New-Item -ItemType Directory -Path $root -Force | Out-Null }}; \
         $p = Join-Path $root '{file}'; \
         $ids = if (Test-Path -LiteralPath $p) {{ @(Get-Content -LiteralPath $p -Encoding UTF8 | ForEach-Object {{ $_.Trim() }}) }} else {{ @() }}; \
         if ($ids -notcontains '{id}') {{ [System.IO.File]::AppendAllText($p, '{id}' + \"`n\", (New-Object System.Text.UTF8Encoding($false))) }}",
        file = crate::commands::sessions::HIDDEN_SESSIONS_FILE,
        id = session_id,
    );
    let (_, stderr, code) =
        run_remote(&host, &powershell_command(&host, &script), Duration::from_secs(20)).await?;
    if code != 0 {
        return Err(if stderr.trim().is_empty() {
            err_code!("write_failed", "hidden", code)
        } else {
            stderr.trim().to_string()
        });
    }
    Ok(())
}

/// 把远端原生路径转为 URI：反斜杠改为正斜杠，去掉 Linux 绝对路径开头的 `/`（见 `native_path`）。
fn to_uri(host_id: &str, path: &str) -> String {
    format!("{}{}/{}", REMOTE_SCHEME, host_id, path.replace('\\', "/").trim_start_matches('/'))
}

/// 远端用量统计脚本：与本机 get_usage_stats 语义一致——
/// 文件内同一消息保留 output 最大的一条，按修改时间从早到晚跨文件按消息 ID 去重，
/// 按 (UTC 小时, 模型, 项目) 聚合后输出 JSON。只对包含 usage 的助手行做完整解析以节省时间。
/// 读文件用 1MB 缓冲的 StreamReader，不用 ReadLines：会话目录在容器的挂载盘上时每次读取开销都很大，
/// ReadLines 的小缓冲实测慢 7 倍多（126MB 的文件 6.7 秒对 0.9 秒）。
const USAGE_SCRIPT: &str = r#"
$ErrorActionPreference = 'SilentlyContinue'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$root = if ($env:CLAUDE_CONFIG_DIR) { $env:CLAUDE_CONFIG_DIR } else { Join-Path $HOME '.claude' }
$proj = Join-Path $root 'projects'
$seen = New-Object 'System.Collections.Generic.HashSet[string]'
$agg = @{}
$files = @()
if (Test-Path -LiteralPath $proj) {
  foreach ($d in Get-ChildItem -LiteralPath $proj -Directory) {
    foreach ($f in Get-ChildItem -LiteralPath $d.FullName -Filter *.jsonl -File) {
      if ($f.BaseName -notlike 'desk_*') {
        $files += [pscustomobject]@{ Path = $f.FullName; Dir = $d.Name; Time = $f.LastWriteTimeUtc }
      }
    }
  }
}
$files = @($files | Sort-Object Time)
$anon = 0
$rxId = [regex]'"id":"([^"]+)"'
$rxModel = [regex]'"model":"([^"]*)"'
$rxIn = [regex]'"input_tokens":(\d+)'
$rxOut = [regex]'"output_tokens":(\d+)'
$rxCr = [regex]'"cache_read_input_tokens":(\d+)'
$rxCc = [regex]'"cache_creation_input_tokens":(\d+)'
$rx5 = [regex]'"ephemeral_5m_input_tokens":(\d+)'
$rx1 = [regex]'"ephemeral_1h_input_tokens":(\d+)'
foreach ($f in $files) {
  $cwd = ''
  $byId = @{}
  try { $sr = New-Object IO.StreamReader((New-Object IO.FileStream($f.Path, 'Open', 'Read', 'ReadWrite', 1048576)), [Text.Encoding]::UTF8, $true, 1048576) } catch { continue }
  while ($null -ne ($line = $sr.ReadLine())) {
    if (-not $cwd -and $line.Contains('"cwd":"')) {
      $m = [regex]::Match($line, '"cwd":"((?:[^"\\]|\\.)*)"')
      if ($m.Success) { $cwd = [regex]::Unescape($m.Groups[1].Value) }
    }
    if (-not $line.Contains('"usage":{')) { continue }
    if (-not $line.Contains('"type":"assistant"')) { continue }
    # 快速路径：整行 ConvertFrom-Json 占了 85% 的耗时，这里只用预编译正则取需要的几个字段。
    # message 头部（model、id 在 content 之前）与 usage 对象的第一个匹配即顶层字段（iterations 在其后）；
    # 任何字段取不到就回退到下面完整解析 JSON 的老逻辑，保证结果不变。
    $fast = $false
    $mi = $line.IndexOf('"message":{')
    if ($mi -ge 0) {
      $ui = $line.IndexOf('"usage":{', $mi)
      if ($ui -gt $mi) {
        $ci = $line.IndexOf('"content":', $mi)
        $headEnd = if ($ci -gt $mi -and $ci -lt $ui) { $ci } else { $ui }
        $head = $line.Substring($mi, $headEnd - $mi)
        $u = $line.Substring($ui)
        $mId = $rxId.Match($head); $mModel = $rxModel.Match($head)
        $mIn = $rxIn.Match($u); $mOut = $rxOut.Match($u); $mCr = $rxCr.Match($u)
        if ($mId.Success -and $mModel.Success -and $mIn.Success -and $mOut.Success -and $mCr.Success) {
          $in = [int64]$mIn.Groups[1].Value
          $out = [int64]$mOut.Groups[1].Value
          $cr = [int64]$mCr.Groups[1].Value
          if ($u.Contains('"cache_creation":{')) {
            $m5 = $rx5.Match($u); $m1 = $rx1.Match($u)
            $c5 = if ($m5.Success) { [int64]$m5.Groups[1].Value } else { [int64]0 }
            $c1 = if ($m1.Success) { [int64]$m1.Groups[1].Value } else { [int64]0 }
            $fast = $true
          } else {
            $mCc = $rxCc.Match($u)
            if ($mCc.Success) { $c5 = [int64]$mCc.Groups[1].Value; $c1 = [int64]0; $fast = $true }
          }
          if ($fast) { $id = $mId.Groups[1].Value; $model = $mModel.Groups[1].Value }
        }
      }
    }
    if (-not $fast) {
      try { $j = $line | ConvertFrom-Json } catch { continue }
      if ($j.type -ne 'assistant') { continue }
      $u = $j.message.usage
      if (-not $u) { continue }
      $in = [int64]$u.input_tokens
      $out = [int64]$u.output_tokens
      $cr = [int64]$u.cache_read_input_tokens
      $cc = $u.cache_creation
      if ($cc) { $c5 = [int64]$cc.ephemeral_5m_input_tokens; $c1 = [int64]$cc.ephemeral_1h_input_tokens }
      else { $c5 = [int64]$u.cache_creation_input_tokens; $c1 = [int64]0 }
      $id = [string]$j.message.id
      $model = [string]$j.message.model
    }
    if (($in + $out + $cr + $c5 + $c1) -eq 0) { continue }
    if (-not $id) { $id = [string]$j.uuid }
    if (-not $id) { $anon++; $id = "anon-$anon" }
    $hm = [regex]::Match($line, '"timestamp":"(\d{4}-\d{2}-\d{2}T\d{2})')
    $hour = if ($hm.Success) { $hm.Groups[1].Value } else { 'unknown' }
    if (-not $model) { $model = 'unknown' }
    if (-not $byId.ContainsKey($id) -or $byId[$id][3] -lt $out) {
      $byId[$id] = @($hour, $model, $in, $out, $cr, $c5, $c1)
    }
  }
  $sr.Dispose()
  $project = if ($cwd) { $cwd } else { $f.Dir }
  foreach ($id in $byId.Keys) {
    if (-not $seen.Add($id)) { continue }
    $r = $byId[$id]
    $key = $r[0] + '|' + $r[1] + '|' + $project
    if (-not $agg.ContainsKey($key)) { $agg[$key] = @($r[0], $r[1], $project, [int64]0, [int64]0, [int64]0, [int64]0, [int64]0, [int64]0) }
    $a = $agg[$key]
    $a[3] += $r[2]; $a[4] += $r[3]; $a[5] += $r[4]; $a[6] += $r[5]; $a[7] += $r[6]; $a[8] += 1
  }
}
$rows = foreach ($a in $agg.Values) {
  [pscustomobject]@{ hour = $a[0]; model = $a[1]; project = $a[2]; input = $a[3]; output = $a[4]; cacheRead = $a[5]; cache5m = $a[6]; cache1h = $a[7]; messages = $a[8] }
}
Out-AsciiJson (ConvertTo-Json -InputObject @{ rows = @($rows); sessionCount = $files.Count; machine = [string]$env:COMPUTERNAME; projectsDir = [string]$proj } -Compress -Depth 4)
"#;

/// 读取远端主机上的用量统计，返回与本机 `get_usage_stats` 相同结构的行，
/// 其中 project 为 ssh:// URI，并附带 host 字段。远端需要解析全部会话文件，耗时较长（超时 5 分钟）。
#[tauri::command]
pub async fn get_remote_usage(host_id: String) -> Result<Value, String> {
    let host = find_host(&host_id)?;
    let (stdout, stderr, code) =
        run_remote(&host, &powershell_command(&host, USAGE_SCRIPT), Duration::from_secs(300)).await?;
    if code != 0 {
        return Err(if stderr.trim().is_empty() {
            err_code!("read_failed", "usage", code)
        } else {
            stderr.trim().to_string()
        });
    }
    let text = stdout.trim().trim_start_matches('\u{feff}');
    let mut result: Value =
        serde_json::from_str(text).map_err(|e| err_detail(err_code!("parse_failed", "usage"), e))?;
    if let Some(rows) = result["rows"].as_array_mut() {
        for row in rows {
            let project = row["project"].as_str().unwrap_or("").to_string();
            row["project"] = Value::String(to_uri(&host_id, &project));
            row["host"] = Value::String(host_id.clone());
        }
    }
    // 远程主机其实就是本机（如 ssh 到 localhost）且读的是同一个会话目录时打上标记，
    // 前端在“全部”视图里不再重复计入
    let same = is_same_as_local(
        result["machine"].as_str().unwrap_or(""),
        result["projectsDir"].as_str().unwrap_or(""),
    );
    result["sameAsLocal"] = Value::Bool(same);
    Ok(result)
}

/// 判断远端读取的会话目录是否就是本机的会话目录：机器名相同且目录路径相同（不区分大小写和斜杠方向）
fn is_same_as_local(machine: &str, projects_dir: &str) -> bool {
    let local_machine = std::env::var("COMPUTERNAME").unwrap_or_default();
    if machine.is_empty() || !machine.eq_ignore_ascii_case(&local_machine) {
        return false;
    }
    let Ok(local_dir) = crate::claude_projects_dir() else {
        return false;
    };
    let norm = |p: &str| p.replace('/', "\\").trim_end_matches('\\').to_lowercase();
    !projects_dir.is_empty() && norm(projects_dir) == norm(&local_dir.to_string_lossy())
}

/// 按修改时间从新到旧排序，同一个会话 ID 只留一条。
/// 项目文件夹改名后，旧目录可能是指向新目录的链接，同一个文件会被列出两次：两行看着是两个会话，
/// 删掉一行，另一行的文件也没了。修改时间相同时留目录名与 cwd 对得上的那条（CLI 按 cwd 找会话文件）。
fn dedup_sessions(sessions: &mut Vec<Value>) {
    let encode = |p: &str| {
        let s: String = p.chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '-' }).collect();
        s.trim_matches('-').to_string()
    };
    let rank = |s: &Value| {
        let cwd = s["project"].as_str().and_then(parse_remote_uri).map(|(_, p)| encode(&p));
        let dir = encode(s["projectDir"].as_str().unwrap_or(""));
        (s["modifiedAt"].as_u64().unwrap_or(0), cwd.is_some_and(|c| c == dir))
    };
    sessions.sort_by_key(|s| std::cmp::Reverse(rank(s)));
    let mut seen = std::collections::HashSet::new();
    sessions.retain(|s| seen.insert(s["id"].as_str().unwrap_or("").to_string()));
}

/// 列出远端主机上的 CLI 会话，返回结构与本机 `list_sessions` 一致，
/// 其中 project、path 均为 ssh:// URI，另附 host 字段。
#[tauri::command]
pub async fn list_remote_sessions(host_id: String) -> Result<Vec<Value>, String> {
    let host = find_host(&host_id)?;
    let (stdout, stderr, code) =
        run_remote(&host, &powershell_command(&host, LIST_SESSIONS_SCRIPT), Duration::from_secs(90)).await?;
    if code != 0 {
        return Err(if stderr.trim().is_empty() {
            err_code!("read_failed", "sessions", code)
        } else {
            stderr.trim().to_string()
        });
    }
    let text = stdout.trim().trim_start_matches('\u{feff}');
    if text.is_empty() {
        return Ok(vec![]);
    }
    let items: Vec<Value> =
        serde_json::from_str(text).map_err(|e| err_detail(err_code!("parse_failed", "sessions"), e))?;
    let hidden = crate::load_hidden_sessions();

    let mut sessions: Vec<Value> = items
        .into_iter()
        .filter_map(|item| {
            let id = item["id"].as_str()?.to_string();
            if !crate::is_listable_session(&id, &hidden) {
                return None;
            }
            let path = item["path"].as_str()?;
            let project_dir = item["projectDir"].as_str().unwrap_or("");
            // cwd 是权威来源；缺失时退回目录名（有损编码，仅作兜底显示）
            let cwd = item["cwd"].as_str().filter(|c| !c.is_empty()).unwrap_or(project_dir);
            Some(json!({
                "id": id,
                "path": to_uri(&host_id, path),
                "project": to_uri(&host_id, cwd),
                "projectDir": project_dir,
                "modifiedAt": item["modifiedAt"].as_u64().unwrap_or(0),
                "lastPromptAt": item["lastPromptAt"].as_u64().unwrap_or(0),
                "activeSince": item["activeSince"].as_u64().unwrap_or(0),
                "preview": item["preview"].as_str().unwrap_or(""),
                "host": host_id,
            }))
        })
        .collect();
    dedup_sessions(&mut sessions);
    // 记下这次成功读到的列表：下次启动时先显示它，主机连不上也能看到会话
    if let Ok(cache) = remote_list_cache_path(&host_id) {
        if let Ok(bytes) = serde_json::to_vec(&sessions) {
            let _ = std::fs::write(cache, bytes);
        }
    }
    Ok(sessions)
}

/// 上次成功读取的远程会话列表（不连 ssh）。没有缓存或主机已删除时返回空列表。
/// 隐藏名单在读取时重新过滤一次：缓存写入后才隐藏的会话（回退替换的旧分支）不会冒出来。
#[tauri::command]
pub async fn load_cached_remote_sessions(host_id: String) -> Result<Vec<Value>, String> {
    if find_host(&host_id).is_err() {
        return Ok(vec![]);
    }
    let Ok(bytes) = std::fs::read(remote_list_cache_path(&host_id)?) else {
        return Ok(vec![]);
    };
    let items: Vec<Value> = serde_json::from_slice(&bytes).unwrap_or_default();
    let hidden = crate::load_hidden_sessions();
    let mut sessions: Vec<Value> = items
        .into_iter()
        .filter(|s| s["id"].as_str().is_some_and(|id| crate::is_listable_session(id, &hidden)))
        .collect();
    // 旧版本写的缓存里可能有重复的行
    dedup_sessions(&mut sessions);
    Ok(sessions)
}

/// 从会话列表缓存里去掉一个会话（远端删除成功后调用）
fn remove_from_list_cache(host_id: &str, session_path_uri: &str) {
    let Ok(cache) = remote_list_cache_path(host_id) else { return };
    let Ok(bytes) = std::fs::read(&cache) else { return };
    let Ok(mut items) = serde_json::from_slice::<Vec<Value>>(&bytes) else { return };
    items.retain(|s| s["path"].as_str() != Some(session_path_uri));
    if let Ok(bytes) = serde_json::to_vec(&items) {
        let _ = std::fs::write(cache, bytes);
    }
}

/// 列出远端终端里正在运行的 claude 会话的脚本：读取 <配置目录>/sessions/<pid>.json，
/// 只保留进程仍存活、且创建时间与 procStart 一致的条目（排除残留文件和 PID 复用）。
const LIST_TERMINAL_SESSIONS_SCRIPT: &str = r#"
$ErrorActionPreference = 'SilentlyContinue'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$root = if ($env:CLAUDE_CONFIG_DIR) { $env:CLAUDE_CONFIG_DIR } else { Join-Path $HOME '.claude' }
$dir = Join-Path $root 'sessions'
$out = @()
if (Test-Path -LiteralPath $dir) {
  foreach ($f in Get-ChildItem -LiteralPath $dir -Filter *.json -File) {
    try { $j = Get-Content -LiteralPath $f.FullName -Raw -Encoding UTF8 | ConvertFrom-Json } catch { continue }
    if (-not $j.pid -or -not $j.sessionId) { continue }
    $p = Get-Process -Id ([int]$j.pid) -ErrorAction SilentlyContinue
    if (-not $p) { continue }
    if ($j.procStart) {
      $created = $null
      try { $created = [string]$p.StartTime.ToFileTimeUtc() } catch {}
      if ($created -and $created -ne [string]$j.procStart) { continue }
    }
    $out += [pscustomobject]@{ pid = [int64]$j.pid; sessionId = [string]$j.sessionId; status = [string]$j.status; entrypoint = [string]$j.entrypoint }
  }
}
Out-AsciiJson (ConvertTo-Json -InputObject @($out) -Compress)
"#;

/// 列出远端终端里正在运行的 claude 会话及其状态（与本机的 list_terminal_sessions 返回格式相同）。
#[tauri::command]
pub async fn list_remote_terminal_sessions(host_id: String) -> Result<Vec<Value>, String> {
    let host = find_host(&host_id)?;
    let (stdout, stderr, code) = run_remote(
        &host,
        &powershell_command(&host, LIST_TERMINAL_SESSIONS_SCRIPT),
        Duration::from_secs(30),
    )
    .await?;
    if code != 0 {
        return Err(if stderr.trim().is_empty() {
            err_code!("read_failed", "terminal_sessions", code)
        } else {
            stderr.trim().to_string()
        });
    }
    let text = stdout.trim().trim_start_matches('\u{feff}');
    if text.is_empty() {
        return Ok(vec![]);
    }
    let items: Vec<Value> =
        serde_json::from_str(text).map_err(|e| err_detail(err_code!("parse_failed", "terminal_sessions"), e))?;
    // 存活校验已在远端做过，这里只按入口过滤并统一字段
    Ok(items
        .iter()
        .filter_map(|item| crate::commands::sessions::terminal_session_entry(item).map(|(_, _, v)| v))
        .collect())
}

/// 本地增量缓存文件所在目录：<数据目录>/cache/remote_cache/
fn remote_cache_dir() -> Result<std::path::PathBuf, String> {
    let dir = crate::app_paths::cache_path("remote_cache")?;
    std::fs::create_dir_all(&dir).map_err(|e| format!("Failed to create remote cache dir: {}", e))?;
    Ok(dir)
}

/// 每个远程会话对应一个本地缓存文件，内容是远端 jsonl 的逐字节镜像（用于算增量），
/// 文件名用 URI 整体做（把非文件名安全字符替换掉），避免不同主机同名会话互相覆盖。
fn remote_cache_path(uri: &str) -> Result<std::path::PathBuf, String> {
    let dir = remote_cache_dir()?;
    let safe: String = uri
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.') { c } else { '_' })
        .collect();
    Ok(dir.join(format!("{}.jsonl", safe)))
}

/// 远程会话列表的缓存文件：<数据目录>/cache/remote_cache/sessions_<主机>.json
fn remote_list_cache_path(host_id: &str) -> Result<std::path::PathBuf, String> {
    let safe: String = host_id
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.') { c } else { '_' })
        .collect();
    Ok(remote_cache_dir()?.join(format!("sessions_{}.json", safe)))
}

/// 把缓存镜像的字节解析为记录列表，跳过解析不了的行（如末尾写了一半的行）
fn parse_jsonl_bytes(bytes: &[u8]) -> Vec<Value> {
    String::from_utf8_lossy(bytes)
        .lines()
        .filter_map(|line| serde_json::from_str::<Value>(line).ok())
        .collect()
}

/// 只读本地缓存镜像、不连 ssh：打开远程会话时先显示它，主机连不上也能看到上次的内容。
/// 没有缓存时报错，由调用方改为直接经 ssh 读取。
pub fn load_remote_session_cache(uri: &str) -> Result<Vec<Value>, String> {
    let (_, path) = parse_remote_uri(uri).ok_or_else(|| err_code!("invalid_remote_uri"))?;
    if !path.to_ascii_lowercase().ends_with(".jsonl") {
        return Err(err_code!("jsonl_only"));
    }
    let bytes = std::fs::read(remote_cache_path(uri)?).map_err(|_| err_code!("no_local_cache"))?;
    Ok(parse_jsonl_bytes(&bytes))
}

/// 读取远端会话 JSONL 并解析为消息列表。只允许读取 .jsonl 文件。
///
/// 会话日志是只追加写的（compact、resume 都只会在后面继续追加，不会改写前面的字节，
/// 应用里别处的同步逻辑也是按这个假设做的），所以本地维护一份逐字节镜像缓存：
/// - 远端文件长度和缓存一致 → 内容没变，完全不用传输；
/// - 远端更长 → 只把新增的那一段（从缓存长度处开始）gzip 压缩后传回来，追加到缓存；
/// - 远端反而更短（文件被替换/重建等极少数情况）→ 放弃增量，整份重新下载覆盖缓存。
///
/// 网速差、会话大、反复打开同一会话时收益最明显。
pub async fn load_remote_session(uri: &str) -> Result<Vec<Value>, String> {
    let (host_id, path) = parse_remote_uri(uri).ok_or_else(|| err_code!("invalid_remote_uri"))?;
    if !path.to_ascii_lowercase().ends_with(".jsonl") {
        return Err(err_code!("jsonl_only"));
    }
    if path.chars().any(|c| matches!(c, '"' | '%' | '\n' | '\r' | '\0')) {
        return Err(err_code!("bad_path"));
    }
    let host = find_host(&host_id)?;
    let cache_path = remote_cache_path(uri)?;
    let local_len = std::fs::metadata(&cache_path).map(|m| m.len()).unwrap_or(0);

    let win_path = native_path(&path).replace('\'', "''");
    let script = format!(
        "$ErrorActionPreference = 'Stop'; \
         if (-not (Test-Path -LiteralPath '{win_path}')) {{ ConvertTo-Json -Compress -InputObject @{{ mode = 'missing' }}; exit 0 }}; \
         $fi = Get-Item -LiteralPath '{win_path}'; \
         $remoteLen = $fi.Length; \
         $localLen = {local_len}; \
         if ($remoteLen -eq $localLen) {{ \
           ConvertTo-Json -Compress -InputObject @{{ mode = 'none'; remoteLength = $remoteLen }} \
         }} else {{ \
           $mode = if ($remoteLen -gt $localLen) {{ 'delta' }} else {{ 'full' }}; \
           $offset = if ($mode -eq 'delta') {{ $localLen }} else {{ 0 }}; \
           $fs = [System.IO.File]::OpenRead('{win_path}'); \
           $fs.Seek($offset, [System.IO.SeekOrigin]::Begin) | Out-Null; \
           $take = $fs.Length - $offset; \
           $buf = New-Object byte[] $take; \
           $fs.Read($buf, 0, $take) | Out-Null; \
           $fs.Close(); \
           $ms = New-Object System.IO.MemoryStream; \
           $gz = New-Object System.IO.Compression.GZipStream($ms, [System.IO.Compression.CompressionMode]::Compress); \
           $gz.Write($buf, 0, $buf.Length); $gz.Close(); \
           ConvertTo-Json -Compress -InputObject @{{ mode = $mode; remoteLength = $remoteLen; data = [Convert]::ToBase64String($ms.ToArray()) }} \
         }}",
        win_path = win_path,
        local_len = local_len,
    );
    let (stdout, stderr, code) =
        run_remote(&host, &powershell_command(&host, &script), Duration::from_secs(120)).await?;
    if code != 0 {
        return Err(err_detail(err_code!("read_error", "session"), stderr.trim()));
    }
    let text = stdout.trim().trim_start_matches('\u{feff}');
    let resp: Value = serde_json::from_str(text).map_err(|e| err_detail(err_code!("parse_failed", "session"), e))?;
    let mode = resp["mode"].as_str().unwrap_or("full");
    if mode == "missing" {
        return Err(err_code!("session_missing"));
    }

    if mode != "none" {
        use base64::{engine::general_purpose::STANDARD, Engine as _};
        let compressed = STANDARD
            .decode(resp["data"].as_str().unwrap_or("").as_bytes())
            .map_err(|e| err_detail(err_code!("decode_failed", "session"), e))?;
        let mut delta = Vec::new();
        std::io::Read::read_to_end(
            &mut flate2::read::GzDecoder::new(std::io::Cursor::new(compressed)),
            &mut delta,
        )
        .map_err(|e| err_detail(err_code!("decompress_failed", "session"), e))?;

        if mode == "full" {
            std::fs::write(&cache_path, &delta)
                .map_err(|e| err_detail(err_code!("cache_write_failed"), e))?;
        } else {
            use std::io::Write;
            let mut f = std::fs::OpenOptions::new()
                .append(true)
                .create(true)
                .open(&cache_path)
                .map_err(|e| err_detail(err_code!("cache_write_failed"), e))?;
            f.write_all(&delta)
                .map_err(|e| err_detail(err_code!("cache_write_failed"), e))?;
        }
    }

    let bytes = std::fs::read(&cache_path).map_err(|e| err_detail(err_code!("cache_read_failed"), e))?;
    Ok(parse_jsonl_bytes(&bytes))
}

/// 读取远端任意文件的原始字节（会话里点开的文件链接用）。超过 max_bytes 报错，
/// 大小限制与本机读文件保持一致。内容 gzip + base64 传回，省流量。
/// 脚本里自己 try/catch 把错误写成 JSON：直接 throw 的话，PowerShell 在没有控制台时
/// 会把错误序列化成 CLIXML，前端只能看到一串不可读的 "#< CLIXML"。
pub async fn read_remote_file(uri: &str, max_bytes: u64) -> Result<Vec<u8>, String> {
    let (host_id, path) = parse_remote_uri(uri).ok_or_else(|| err_code!("invalid_remote_uri"))?;
    check_remote_file_path(&path)?;
    let host = find_host(&host_id)?;
    read_file_on(&host, &path, max_bytes).await
}

async fn read_file_on(host: &RemoteHost, path: &str, max_bytes: u64) -> Result<Vec<u8>, String> {
    let win_path = native_path(path).replace('\'', "''");
    let script = format!(
        "try {{ \
           $ErrorActionPreference = 'Stop'; \
           $fi = Get-Item -LiteralPath '{win_path}'; \
           if ($fi.PSIsContainer) {{ throw 'ERR:is_directory' }}; \
           if ($fi.Length -gt {max}) {{ throw ('ERR:file_too_large:' + $fi.Length) }}; \
           $buf = [System.IO.File]::ReadAllBytes($fi.FullName); \
           $ms = New-Object System.IO.MemoryStream; \
           $gz = New-Object System.IO.Compression.GZipStream($ms, [System.IO.Compression.CompressionMode]::Compress); \
           $gz.Write($buf, 0, $buf.Length); $gz.Close(); \
           ConvertTo-Json -Compress -InputObject @{{ ok = $true; data = [Convert]::ToBase64String($ms.ToArray()) }} \
         }} catch {{ \
           Out-AsciiJson (ConvertTo-Json -Compress -InputObject @{{ ok = $false; error = $_.Exception.Message }}) \
         }}",
        win_path = win_path,
        max = max_bytes,
    );
    let (stdout, stderr, code) =
        run_remote(host, &powershell_command(host, &script), Duration::from_secs(60)).await?;
    let text = stdout.trim().trim_start_matches('\u{feff}');
    let resp: Value = serde_json::from_str(text).map_err(|_| {
        if stderr.trim().is_empty() {
            err_code!("read_failed", "file", code)
        } else {
            err_detail(err_code!("read_error", "file"), stderr.trim())
        }
    })?;
    if resp["ok"].as_bool() != Some(true) {
        return Err(err_detail(err_code!("read_error", "file"), resp["error"].as_str().unwrap_or("?")));
    }
    use base64::{engine::general_purpose::STANDARD, Engine as _};
    let compressed = STANDARD
        .decode(resp["data"].as_str().unwrap_or("").as_bytes())
        .map_err(|e| err_detail(err_code!("decode_failed", "file"), e))?;
    let mut bytes = Vec::new();
    std::io::Read::read_to_end(
        &mut flate2::read::GzDecoder::new(std::io::Cursor::new(compressed)),
        &mut bytes,
    )
    .map_err(|e| err_detail(err_code!("decompress_failed", "file"), e))?;
    Ok(bytes)
}

/// 附件上传每一步（建目录、scp）的超时；界面上另有取消按钮
const UPLOAD_TIMEOUT: Duration = Duration::from_secs(20);

/// scp 命令，连接参数与 ssh_command 一致（scp 的端口参数是大写 -P）
fn scp_command(host: &RemoteHost) -> Command {
    let mut cmd = Command::new("scp");
    cmd.arg("-q")
        .args(["-o", "BatchMode=yes"])
        .args(["-o", "ConnectTimeout=15"])
        .args(["-o", "StrictHostKeyChecking=accept-new"]);
    if let Some(port) = host.port {
        cmd.arg("-P").arg(port.to_string());
    }
    if let Some(identity) = &host.identity_file {
        if !identity.trim().is_empty() {
            cmd.arg("-i").arg(identity.trim());
        }
    }
    cmd.creation_flags(0x08000000);
    cmd
}

/// 校验远端文件/目录路径：不能含换行、NUL，不能有 `..` 段。
/// 读目录树、读文件、下载、查大小共用，路径会拼进远端脚本或 scp 参数
fn check_remote_file_path(path: &str) -> Result<(), String> {
    if path.chars().any(|c| matches!(c, '\n' | '\r' | '\0'))
        || path.split(['/', '\\']).any(|seg| seg == "..")
    {
        return Err(err_code!("bad_path"));
    }
    Ok(())
}

/// 用 scp（docker 直连时用 docker cp）把远端文件下载到本机路径的命令（边下边写文件，可按本地文件大小算进度）。
/// 远端路径用正斜杠，Windows OpenSSH 的 sftp 服务端可直接识别，空格、中文无需加引号。
/// 同时返回这个程序启动失败时用的错误码。
pub fn download_command(uri: &str, local: &std::path::Path) -> Result<(Command, String), String> {
    let (host_id, path) = parse_remote_uri(uri).ok_or_else(|| err_code!("invalid_remote_uri"))?;
    check_remote_file_path(&path)?;
    let host = find_host(&host_id)?;
    if host.is_docker() {
        let cmd = remote_docker::download_command(&host, &native_path(&path), local);
        return Ok((cmd, host.transfer_spawn_error()));
    }
    let mut cmd = scp_command(&host);
    // Linux 路径要补回开头的 `/`，否则 scp 按相对用户主目录的路径去找
    cmd.arg(format!("{}:{}", host.destination.trim(), native_path(&path).replace('\\', "/")))
        .arg(local);
    Ok((cmd, host.transfer_spawn_error()))
}

/// 每次 ssh 查询携带的路径总长上限（UTF-8 字节）。脚本经 -EncodedCommand 传给远端，
/// 编码后长度约为脚本的 2.7 倍，远端默认 shell 是 cmd 时整条命令不能超过 8191 字符
const EXIST_BATCH_BYTES: usize = 1000;

/// 批量查询同一台远端主机上的路径是否存在（文件或目录都算）。
/// 返回值与 `paths`（远端路径，不含 ssh:// 前缀）一一对应。路径太多时分几次 ssh 查询。
pub async fn remote_paths_exist(host_id: &str, paths: &[String]) -> Result<Vec<bool>, String> {
    let host = find_host(host_id)?;
    let mut result = Vec::with_capacity(paths.len());
    let mut start = 0;
    while start < paths.len() {
        // 按 JSON 长度切一批，至少放一条
        let mut end = start + 1;
        let mut size = paths[start].len() + 4;
        while end < paths.len() && size + paths[end].len() + 4 <= EXIST_BATCH_BYTES {
            size += paths[end].len() + 4;
            end += 1;
        }
        result.extend(remote_paths_exist_batch(&host, &paths[start..end]).await?);
        start = end;
    }
    Ok(result)
}

async fn remote_paths_exist_batch(host: &RemoteHost, paths: &[String]) -> Result<Vec<bool>, String> {
    use base64::{engine::general_purpose::STANDARD, Engine as _};
    // 路径里不会有换行（前端解析时已排除），按换行拼接传过去
    let list: Vec<String> = paths
        .iter()
        .map(|p| native_path(p).replace(['\r', '\n'], ""))
        .collect();
    // 输出一串 0/1，第 i 位对应第 i 条路径；非法路径 Exists 返回 false，不抛异常。
    // 只用 .NET 方法：不触发模块自动加载，启动快，也不会输出“首次使用模块”的进度记录
    let script = format!(
        "$list = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('{b64}')).Split([char]10); \
         $out = foreach ($p in $list) {{ if ([System.IO.File]::Exists($p) -or [System.IO.Directory]::Exists($p)) {{ '1' }} else {{ '0' }} }}; \
         'R:' + (@($out) -join '')",
        b64 = STANDARD.encode(list.join("\n").as_bytes()),
    );
    let (stdout, stderr, code) =
        run_remote(host, &powershell_command(host, &script), Duration::from_secs(20)).await?;
    let flags = stdout
        .lines()
        .find_map(|l| l.trim().strip_prefix("R:"))
        .filter(|f| f.len() == paths.len() && f.chars().all(|c| c == '0' || c == '1'))
        .ok_or_else(|| {
            if stderr.trim().is_empty() {
                err_code!("read_failed", "exists", code)
            } else {
                stderr.trim().to_string()
            }
        })?;
    Ok(flags.chars().map(|c| c == '1').collect())
}

/// 生成查看（可选创建）远端目录的命令，输出一行 `R:dir|file|missing|created`。
/// Linux 用 sh，不依赖 pwsh；Windows 只用 .NET 方法，路径里的通配符不会被展开
fn remote_dir_command(host: &RemoteHost, path: &str, create: bool) -> String {
    if host.is_linux() {
        encode_sh(&format!(
            "p={}\nif [ -d \"$p\" ]; then echo R:dir; elif [ -e \"$p\" ]; then echo R:file; \
             elif {}; then mkdir -p -- \"$p\" && echo R:created; else echo R:missing; fi\n",
            sh_quote(path),
            if create { "true" } else { "false" }
        ))
    } else {
        powershell_command(
            host,
            &format!(
                "$p = {}; if ([System.IO.Directory]::Exists($p)) {{ 'R:dir' }} \
                 elseif ([System.IO.File]::Exists($p)) {{ 'R:file' }} \
                 elseif (${}) {{ [void][System.IO.Directory]::CreateDirectory($p); 'R:created' }} \
                 else {{ 'R:missing' }}",
                ps_quote(path),
                create
            ),
        )
    }
}

/// 新建远程对话前查看远端目录：返回 dir（已存在）、file（同名文件）、missing（不存在），
/// create 为 true 且不存在时创建并返回 created。remote_path 是用户输入的远端路径
#[tauri::command]
pub async fn remote_dir(host_id: String, remote_path: String, create: bool) -> Result<String, String> {
    let host = find_host(&host_id)?;
    let cleaned = remote_path.trim().replace('\\', "/");
    if cleaned.trim_start_matches('/').is_empty() || cleaned.contains(['\r', '\n', '\0']) {
        return Err(err_code!("bad_path"));
    }
    let path = native_path(&cleaned);
    let (stdout, stderr, code) =
        run_remote(&host, &remote_dir_command(&host, &path, create), Duration::from_secs(30)).await?;
    stdout
        .lines()
        .find_map(|l| l.trim().strip_prefix("R:"))
        .filter(|s| matches!(*s, "dir" | "file" | "missing" | "created"))
        .map(str::to_string)
        .ok_or_else(|| {
            if stderr.trim().is_empty() {
                err_code!("read_failed", "dir", code)
            } else {
                stderr.trim().to_string()
            }
        })
}

/// 远端文件大小（字节）。是目录或不存在时报错
pub async fn remote_file_size(uri: &str) -> Result<u64, String> {
    let (host_id, path) = parse_remote_uri(uri).ok_or_else(|| err_code!("invalid_remote_uri"))?;
    check_remote_file_path(&path)?;
    let host = find_host(&host_id)?;
    let script = format!(
        "try {{ $fi = Get-Item -LiteralPath {} -ErrorAction Stop; \
           if ($fi.PSIsContainer) {{ 'DIR' }} else {{ $fi.Length }} }} catch {{ 'ERR' }}",
        ps_quote(&native_path(&path))
    );
    let (stdout, _, _) = run_remote(&host, &powershell_command(&host, &script), Duration::from_secs(30)).await?;
    match stdout.trim() {
        "DIR" => Err(err_code!("is_directory")),
        s => s.parse().map_err(|_| err_code!("file_size_failed")),
    }
}

/// 粘贴、选择的附件只有内容没有本机文件：先写到本机临时目录，上传后删除
pub async fn save_remote_temp_file(cwd_uri: &str, file_name: &str, data: &[u8]) -> Result<String, String> {
    let dir = std::env::temp_dir().join("tokenicode").join("upload");
    std::fs::create_dir_all(&dir).map_err(|e| err_detail(err_code!("temp_dir_failed"), e))?;
    let local = dir.join(file_name);
    std::fs::write(&local, data).map_err(|e| err_detail(err_code!("temp_write_failed"), e))?;
    let result = upload_remote_temp_file(cwd_uri, file_name, &local).await;
    let _ = std::fs::remove_file(&local);
    result
}

/// 把本机文件上传到远端 `<项目>/.tokenicode/tmp/<file_name>`，返回远端绝对路径（Windows 格式），
/// 与本机 save_temp_file 的落盘位置约定一致。
/// 分两步：先在远端建目录并算出目标路径（脚本自己 try/catch 把错误写成 JSON，避免看到 CLIXML），
/// 再用 scp 传文件。不经 ssh 的标准输入传内容：Windows OpenSSH 上一次性命令的 stdin
/// 时常收不到结束，小文件也会一直卡在「处理中」直到超时。
pub async fn upload_remote_temp_file(
    cwd_uri: &str,
    file_name: &str,
    local_path: &std::path::Path,
) -> Result<String, String> {
    let (host_id, path) = parse_remote_uri(cwd_uri).ok_or_else(|| err_code!("invalid_remote_uri"))?;
    if path.chars().any(|c| matches!(c, '\n' | '\r' | '\0')) {
        return Err(err_code!("bad_path"));
    }
    // 去掉路径分隔符等 Windows 文件名不允许的字符，防止写到 tmp 目录之外
    let safe_name: String = file_name
        .chars()
        .map(|c| {
            if c.is_control() || matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|') {
                '_'
            } else {
                c
            }
        })
        .collect();
    if safe_name.trim_matches(['.', ' ']).is_empty() {
        return Err(err_code!("file_name_invalid"));
    }
    let host = find_host(&host_id)?;
    // 第一次上传时在远端建好目录并记下；之后直接 scp，只连一次。
    // 目录被删导致 scp 失败时，清掉记录重建一次再传
    let cached = remote_tmp_dirs().lock().unwrap().get(cwd_uri).cloned();
    let tmp_dir = match &cached {
        Some(dir) => dir.clone(),
        None => prepare_remote_tmp_dir(&host, cwd_uri, &path).await?,
    };
    let remote_path = join_remote(&host, &tmp_dir, &safe_name);
    match upload_file(&host, local_path, &remote_path).await {
        Err(_) if cached.is_some() => {
            remote_tmp_dirs().lock().unwrap().remove(cwd_uri);
            let tmp_dir = prepare_remote_tmp_dir(&host, cwd_uri, &path).await?;
            let remote_path = join_remote(&host, &tmp_dir, &safe_name);
            upload_file(&host, local_path, &remote_path).await?;
            Ok(remote_path)
        }
        result => result.map(|_| remote_path),
    }
}

/// 按远端平台的分隔符拼接远端目录和文件名
fn join_remote(host: &RemoteHost, dir: &str, name: &str) -> String {
    let sep = if host.is_linux() { '/' } else { '\\' };
    format!("{}{}{}", dir.trim_end_matches(sep), sep, name)
}

/// 已在远端建好的附件目录：远程项目 URI → 远端 `<项目>\.tokenicode\tmp` 绝对路径
fn remote_tmp_dirs() -> &'static std::sync::Mutex<std::collections::HashMap<String, String>> {
    static DIRS: std::sync::OnceLock<std::sync::Mutex<std::collections::HashMap<String, String>>> =
        std::sync::OnceLock::new();
    DIRS.get_or_init(Default::default)
}

/// 在远端建 `<项目>\.tokenicode\tmp`（并写 .gitignore），返回其绝对路径并记入 remote_tmp_dirs。
/// 脚本自己 try/catch 把错误写成 JSON，避免看到 CLIXML
async fn prepare_remote_tmp_dir(host: &RemoteHost, cwd_uri: &str, path: &str) -> Result<String, String> {
    let win_path = native_path(path);
    let script = format!(
        "try {{ \
           $ErrorActionPreference = 'Stop'; \
           $base = Join-Path {dir} '.tokenicode'; \
           $tmp = Join-Path $base 'tmp'; \
           [System.IO.Directory]::CreateDirectory($tmp) | Out-Null; \
           $gi = Join-Path $base '.gitignore'; \
           if (-not [System.IO.File]::Exists($gi)) {{ [System.IO.File]::WriteAllText($gi, \"*`n\") }}; \
           Out-AsciiJson (ConvertTo-Json -Compress -InputObject @{{ ok = $true; path = $tmp }}) \
         }} catch {{ \
           Out-AsciiJson (ConvertTo-Json -Compress -InputObject @{{ ok = $false; error = $_.Exception.Message }}) \
         }}",
        dir = ps_quote(&win_path),
    );
    let (stdout, stderr, code) =
        run_remote(host, &powershell_command(host, &script), UPLOAD_TIMEOUT).await?;
    let text = stdout.trim().trim_start_matches('\u{feff}');
    let resp: Value = serde_json::from_str(text).map_err(|_| {
        if stderr.trim().is_empty() {
            err_code!("upload_failed", code)
        } else {
            err_detail(err_code!("upload_error"), stderr.trim())
        }
    })?;
    match resp["path"].as_str() {
        Some(dir) if resp["ok"].as_bool() == Some(true) => {
            remote_tmp_dirs().lock().unwrap().insert(cwd_uri.to_string(), dir.to_string());
            Ok(dir.to_string())
        }
        _ => Err(err_detail(err_code!("upload_error"), resp["error"].as_str().unwrap_or("?"))),
    }
}

/// 把本机文件传到远端绝对路径：ssh 主机用 scp，docker 直连时经 docker exec 写入
async fn upload_file(host: &RemoteHost, local_path: &std::path::Path, remote_path: &str) -> Result<(), String> {
    let mut cmd = if host.is_docker() {
        remote_docker::upload_command(host, local_path, remote_path)
            .map_err(|e| err_detail(err_code!("upload_error"), e))?
    } else {
        // scp 的远端路径用正斜杠（F:/a/b.png），Windows OpenSSH 的 sftp 服务端可直接识别，空格、中文无需加引号
        let mut cmd = scp_command(host);
        cmd.arg(local_path)
            .arg(format!("{}:{}", host.destination.trim(), remote_path.replace('\\', "/")))
            .stdin(Stdio::null());
        cmd
    };
    let output = tokio::time::timeout(UPLOAD_TIMEOUT, cmd.kill_on_drop(true).output())
        .await
        .map_err(|_| err_code!("upload_timeout", UPLOAD_TIMEOUT.as_secs()))?
        .map_err(|e| err_detail(host.transfer_spawn_error(), e))?;
    if output.status.success() {
        return Ok(());
    }
    let err = String::from_utf8_lossy(&output.stderr);
    Err(if err.trim().is_empty() {
        err_code!("upload_failed", output.status.code().unwrap_or(-1))
    } else {
        err_detail(err_code!("upload_error"), err.trim())
    })
}

/// 回溯时恢复文件的兜底路径（会话进程已不在、无法走控制协议时）：在远端项目目录下执行
/// `claude --resume <会话> --rewind-files <用户消息 ID>`，与本机 rewind_files 一致。
/// 参数格式（UUID）由调用方校验。
/// 在远端采集 Git / gh 信息的脚本，输出字段与 git.rs 中的 `GitProbe` 一一对应（判断逻辑在本端统一做）。
/// 每条外部命令都经 Run 带超时执行：gh auth status 要联网校验令牌，网络不通时不能拖住整个脚本。
/// `gh auth token` 的标准输出就是令牌本身，只取退出码和 stderr，绝不回传。
const GIT_PROBE_SCRIPT: &str = r#"
$ErrorActionPreference = 'SilentlyContinue'
$ProgressPreference = 'SilentlyContinue'
Set-Location -LiteralPath __DIR__ -ErrorAction Stop
function Run($exe, $argLine, $ms, [switch]$NoStdout) {
  $psi = New-Object Diagnostics.ProcessStartInfo
  $psi.FileName = $exe
  $psi.Arguments = $argLine
  $psi.WorkingDirectory = (Get-Location).ProviderPath
  $psi.UseShellExecute = $false
  $psi.CreateNoWindow = $true
  $psi.RedirectStandardOutput = $true
  $psi.RedirectStandardError = $true
  $psi.StandardOutputEncoding = New-Object Text.UTF8Encoding($false)
  $psi.StandardErrorEncoding = New-Object Text.UTF8Encoding($false)
  try { $p = [Diagnostics.Process]::Start($psi) } catch { return $null }
  # 两个管道同时异步读取，避免一方写满缓冲区后双方互相等待
  $o = $p.StandardOutput.ReadToEndAsync()
  $e = $p.StandardError.ReadToEndAsync()
  if (-not $p.WaitForExit($ms)) { try { $p.Kill() } catch {}; return @{ code = $null; out = ''; err = '' } }
  $p.WaitForExit()
  $out = if ($NoStdout) { '' } else { [string]$o.Result.Trim() }
  return @{ code = $p.ExitCode; out = $out; err = [string]$e.Result.Trim() }
}
$git = (Get-Command git -CommandType Application | Select-Object -First 1).Source
$gh = (Get-Command gh -CommandType Application | Select-Object -First 1).Source
function GitOut($a) { $x = Run $git "--no-optional-locks $a" 5000; if ($x -and $x.code -eq 0) { [string]$x.out } else { '' } }
function GitOk($a) { $x = Run $git "--no-optional-locks $a" 5000; [bool]($x -and $x.code -eq 0) }
$r = [ordered]@{
  isRepo = $false; branch = ''; originHead = ''; hasOriginMain = $false; hasOriginMaster = $false
  userName = ''; userEmail = ''; remoteUrl = ''; changedFiles = 0; statusOutput = ''; unpushed = ''
  ghInstalled = $false; ghTokenCode = $null; ghTokenStderr = ''; ghStatusCode = $null; ghStatusOutput = ''
}
if ($git -and (GitOut 'rev-parse --is-inside-work-tree') -eq 'true') {
  $r.isRepo = $true
  $r.branch = GitOut 'branch --show-current'
  # 主分支取法与 CLI 相同：origin/HEAD 指向且该远程分支确实存在
  $h = (GitOut 'symbolic-ref --short refs/remotes/origin/HEAD') -replace '^origin/', ''
  if ($h -and (GitOk "show-ref --verify --quiet refs/remotes/origin/$h")) { $r.originHead = $h }
  $r.hasOriginMain = GitOk 'show-ref --verify --quiet refs/remotes/origin/main'
  $r.hasOriginMaster = GitOk 'show-ref --verify --quiet refs/remotes/origin/master'
  $r.userName = GitOut 'config --show-scope --get user.name'
  $r.userEmail = GitOut 'config --show-scope --get user.email'
  $r.remoteUrl = GitOut 'remote get-url origin'
  $s = GitOut '-c core.quotePath=false status --porcelain'
  $r.changedFiles = @($s -split "`n" | Where-Object { $_.Trim() }).Count
  $r.statusOutput = $s
  $r.unpushed = GitOut 'rev-list --count HEAD --not --remotes'
}
if ($gh) {
  $x = Run $gh 'auth token' 5000 -NoStdout
  if ($x) {
    $r.ghInstalled = $true
    $r.ghTokenCode = $x.code
    $r.ghTokenStderr = $x.err
    $x = Run $gh 'auth status' 8000
    if ($x) { $r.ghStatusCode = $x.code; $r.ghStatusOutput = $x.out + "`n" + $x.err }
  }
}
Out-AsciiJson (ConvertTo-Json -InputObject $r -Compress)
"#;

/// 在远端项目目录下采集 Git / gh 原始信息（结构见 `GIT_PROBE_SCRIPT`），由 git.rs 统一解析。
pub async fn probe_remote_git(host_id: &str, remote_path: &str) -> Result<Value, String> {
    if remote_path.chars().any(|c| matches!(c, '\n' | '\r' | '\0')) {
        return Err(err_code!("bad_path"));
    }
    let host = find_host(host_id)?;
    let script = GIT_PROBE_SCRIPT.replace("__DIR__", &ps_quote(&native_path(remote_path)));
    let (stdout, stderr, code) =
        run_remote(&host, &powershell_command(&host, &script), Duration::from_secs(45)).await?;
    if code != 0 {
        return Err(if stderr.trim().is_empty() {
            err_code!("read_failed", "git", code)
        } else {
            stderr.trim().to_string()
        });
    }
    let text = stdout.trim().trim_start_matches('\u{feff}');
    serde_json::from_str(text).map_err(|e| err_detail(err_code!("parse_failed", "git"), e))
}

pub async fn rewind_remote_files(
    host_id: &str,
    remote_path: &str,
    session_id: &str,
    checkpoint_uuid: &str,
) -> Result<String, String> {
    let host = find_host(host_id)?;
    let args = [
        "--resume".to_string(),
        session_id.to_string(),
        "--rewind-files".to_string(),
        checkpoint_uuid.to_string(),
    ];
    let remote_cmd = build_remote_claude_command(
        &host,
        remote_path,
        &[("CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING", "1")],
        &args,
        crate::proxy_strict(),
    )?;
    let (stdout, stderr, code) = run_remote(&host, &remote_cmd, Duration::from_secs(120)).await?;
    if code == 0 {
        Ok(stdout)
    } else if stderr.trim().is_empty() {
        Err(format!("rewind_files failed: {}", err_code!("remote_exit", code)))
    } else {
        Err(format!("rewind_files failed: {}", stderr.trim()))
    }
}

/// 删除远端会话：只允许删除 CLI projects 目录内的 .jsonl 文件，和本机 delete_session 的白名单逻辑一致。
/// 文件已经不在（在别处删过）也算成功，否则列表里的这一行永远删不掉。
/// 脚本自己 try/catch 把错误写成 JSON，避免看到 CLIXML
pub async fn delete_remote_session(uri: &str) -> Result<(), String> {
    let (host_id, path) = parse_remote_uri(uri).ok_or_else(|| err_code!("invalid_remote_uri"))?;
    if !path.to_ascii_lowercase().ends_with(".jsonl") {
        return Err(err_code!("jsonl_delete_only"));
    }
    if path.chars().any(|c| matches!(c, '"' | '%' | '\n' | '\r' | '\0')) {
        return Err(err_code!("bad_path"));
    }
    let host = find_host(&host_id)?;
    let native = native_path(&path).replace('\'', "''");
    // Linux 文件系统区分大小写，比较前缀也要区分；前缀带上分隔符，`projects-x` 这种同名前缀目录不算在内
    let cmp = if host.is_linux() { "Ordinal" } else { "OrdinalIgnoreCase" };
    let script = format!(
        "try {{ \
         $ErrorActionPreference = 'Stop'; \
         if (-not (Test-Path -LiteralPath '{native}')) {{ ConvertTo-Json -Compress -InputObject @{{ ok = $true; missing = $true }}; exit 0 }}; \
         $root = if ($env:CLAUDE_CONFIG_DIR) {{ $env:CLAUDE_CONFIG_DIR }} else {{ Join-Path $HOME '.claude' }}; \
         $proj = (Resolve-Path -LiteralPath (Join-Path $root 'projects')).Path.TrimEnd('/', '\\') + [IO.Path]::DirectorySeparatorChar; \
         $target = (Resolve-Path -LiteralPath '{native}').Path; \
         if (-not $target.StartsWith($proj, [System.StringComparison]::{cmp})) {{ throw 'ERR:delete_outside_projects' }}; \
         Remove-Item -LiteralPath $target -Force; \
         ConvertTo-Json -Compress -InputObject @{{ ok = $true; missing = $false }} \
         }} catch {{ Out-AsciiJson (ConvertTo-Json -Compress -InputObject @{{ ok = $false; error = $_.Exception.Message }}) }}",
        native = native,
        cmp = cmp,
    );
    let (stdout, stderr, code) =
        run_remote(&host, &powershell_command(&host, &script), Duration::from_secs(30)).await?;
    let text = stdout.trim().trim_start_matches('\u{feff}');
    let resp: Value = serde_json::from_str(text).map_err(|_| {
        if stderr.trim().is_empty() {
            err_code!("delete_session_failed", code)
        } else {
            stderr.trim().to_string()
        }
    })?;
    if resp["ok"].as_bool() != Some(true) {
        return Err(resp["error"].as_str().unwrap_or("?").to_string());
    }
    // 顺带清掉本地的增量缓存镜像，缓存文件不存在或删不掉都不影响远端删除已经成功。
    // 远端文件早已不在时留着镜像：它可能是这个会话仅剩的一份
    if resp["missing"].as_bool() != Some(true) {
        if let Ok(cache_path) = remote_cache_path(uri) {
            let _ = std::fs::remove_file(&cache_path);
        }
    }
    remove_from_list_cache(&host_id, uri);
    Ok(())
}

#[tauri::command]
pub async fn list_remote_hosts() -> Result<Vec<RemoteHost>, String> {
    load_hosts()
}

/// 保存时要检查是否存在的私钥路径：新主机填了私钥，或已有主机改了私钥路径时返回它
fn identity_to_check<'a>(saved: &[RemoteHost], host: &'a RemoteHost) -> Option<&'a str> {
    let f = host.identity_file.as_deref()?;
    let unchanged = saved
        .iter()
        .any(|h| h.id == host.id && h.identity_file.as_deref().map(str::trim) == Some(f));
    (!unchanged).then_some(f)
}

/// 规范化目录映射：两边都空的行丢掉；本机目录必须存在（仅换算链接的除外）；远端目录按平台校验
fn normalize_mounts(mounts: Vec<PathMount>, linux: bool) -> Result<Vec<PathMount>, String> {
    let mut out = Vec::new();
    for m in mounts {
        if m.local.trim().is_empty() && m.remote.trim().is_empty() {
            continue;
        }
        let local = super::remote_mount::normalize_local(&m.local)
            .ok_or_else(|| err_detail(err_code!("mount_local_invalid"), m.local.trim()))?;
        if !m.link_only && !std::path::Path::new(&local).is_dir() {
            return Err(err_detail(err_code!("mount_local_missing"), &local));
        }
        let remote = super::remote_mount::normalize_remote(&m.remote, linux)
            .ok_or_else(|| err_detail(err_code!("mount_remote_invalid"), m.remote.trim()))?;
        out.push(PathMount { local, remote, link_only: m.link_only });
    }
    Ok(out)
}

/// 新增或更新（按 id）一个远程主机。
/// 前端没传平台时保留原来的识别结果，否则编辑一次主机就会把它清掉。
#[tauri::command]
pub async fn save_remote_host(mut host: RemoteHost) -> Result<(), String> {
    if let Some(p) = host.platform.as_deref() {
        if p != "windows" && p != "linux" {
            return Err(err_detail(err_code!("unknown_platform"), p));
        }
    }
    if let Some(k) = host.kind.as_deref() {
        if k != "container" && k != "remote" {
            return Err(err_detail(err_code!("unknown_host_kind"), k));
        }
    }
    match host.network.as_deref() {
        None | Some("auto") | Some("transparent") => {}
        Some("fixed") => validate_proxy_url(host.fixed_proxy())?,
        Some(other) => return Err(err_detail(err_code!("unknown_network"), other)),
    }
    host.proxy_url = host.proxy_url.map(|u| u.trim().to_string()).filter(|u| !u.is_empty());
    host.identity_file = host.identity_file.map(|f| f.trim().to_string()).filter(|f| !f.is_empty());
    let mut hosts = load_hosts()?;
    if host.transport.is_none() {
        // 前端没传连接方式时保留原来的，连同 docker 的几项设置
        if let Some(existing) = hosts.iter().find(|h| h.id == host.id) {
            host.transport = existing.transport.clone();
            host.container = existing.container.clone();
            host.container_user = existing.container_user.clone();
            host.docker_path = existing.docker_path.clone();
        }
    }
    match host.transport.as_deref() {
        None | Some("ssh") => {}
        Some("docker") => remote_docker::normalize_host(&mut host)?,
        Some(other) => return Err(err_detail(err_code!("unknown_transport"), other)),
    }
    validate_host(&host)?;
    if let Some(mounts) = host.mounts.take() {
        // 远端路径按平台校验：平台没传时用已保存的识别结果
        let linux = host.platform.as_deref().or_else(|| {
            hosts.iter().find(|h| h.id == host.id).and_then(|h| h.platform.as_deref())
        }) == Some("linux");
        host.mounts = Some(normalize_mounts(mounts, linux)?);
    }
    // 私钥文件不存在时 ssh 只会警告后改用别的私钥，报错会很费解，保存时就拦下。
    // 只检查新填或改过的路径：私钥暂时不在（如在移动硬盘上）时，不妨碍改这台主机的其他设置
    if let Some(f) = identity_to_check(&hosts, &host) {
        if !expand_home(f, dirs::home_dir().as_deref()).is_file() {
            return Err(err_detail(err_code!("identity_not_found"), f));
        }
    }
    match hosts.iter_mut().find(|h| h.id == host.id) {
        Some(existing) => {
            if host.platform.is_none() {
                host.platform = existing.platform.take();
            }
            if host.kind.is_none() {
                host.kind = existing.kind.take();
            }
            if host.mounts.is_none() {
                host.mounts = existing.mounts.take();
            }
            if host.network.is_none() {
                host.network = existing.network.take();
                host.proxy_url = existing.proxy_url.take();
            }
            *existing = host
        }
        None => hosts.push(host),
    }
    save_hosts(&hosts)
}

#[tauri::command]
pub async fn delete_remote_host(id: String) -> Result<(), String> {
    let mut hosts = load_hosts()?;
    hosts.retain(|h| h.id != id);
    save_hosts(&hosts)
}

/// 读取 ~/.ssh/config 中不含通配符的 Host 别名，供添加主机时选择。
#[tauri::command]
pub async fn list_ssh_config_hosts() -> Result<Vec<String>, String> {
    let Some(home) = dirs::home_dir() else {
        return Ok(vec![]);
    };
    let Ok(content) = std::fs::read_to_string(home.join(".ssh").join("config")) else {
        return Ok(vec![]);
    };
    let mut names = vec![];
    for line in content.lines() {
        let mut words = line.split_whitespace();
        if words.next().map(|w| w.eq_ignore_ascii_case("host")) != Some(true) {
            continue;
        }
        for name in words {
            if !name.contains(['*', '?', '!']) && !names.iter().any(|n| n == name) {
                names.push(name.to_string());
            }
        }
    }
    Ok(names)
}

/// `ssh -G` 解析出的实际连接参数（不连接远端），供主机表单显示别名展开后的结果
#[derive(Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SshEffective {
    hostname: String,
    user: String,
    port: u16,
    /// 本机确实存在的私钥文件（ssh -G 还会列出不存在的默认路径，已滤掉）
    identity_files: Vec<String>,
    proxy_jump: Option<String>,
}

/// 本机路径里开头的 `~/` 按用户目录展开（ssh 配置和私钥路径常这样写）
fn expand_home(path: &str, home: Option<&std::path::Path>) -> std::path::PathBuf {
    match (path.strip_prefix("~/").or(path.strip_prefix("~\\")), home) {
        (Some(rest), Some(home)) => home.join(rest),
        _ => std::path::PathBuf::from(path),
    }
}

/// 解析 `ssh -G` 的输出：每行 `关键字 值`，关键字为小写；identityfile 可有多行
fn parse_ssh_g(stdout: &str, home: Option<&std::path::Path>) -> SshEffective {
    let mut eff = SshEffective { port: 22, ..Default::default() };
    for line in stdout.lines() {
        let Some((key, value)) = line.trim().split_once(' ') else { continue };
        let value = value.trim();
        match key.to_ascii_lowercase().as_str() {
            "hostname" => eff.hostname = value.to_string(),
            "user" => eff.user = value.to_string(),
            "port" => eff.port = value.parse().unwrap_or(22),
            "proxyjump" if value != "none" => eff.proxy_jump = Some(value.to_string()),
            "identityfile"
                if expand_home(value, home).is_file() && !eff.identity_files.iter().any(|f| f == value) =>
            {
                eff.identity_files.push(value.to_string());
            }
            _ => {}
        }
    }
    eff
}

/// 用 `ssh -G <目标>` 查看 ssh 配置展开后实际生效的主机、端口、用户和私钥。
/// 只读本机 ssh 配置，不连接远端；不带表单里的端口和私钥，由前端决定以哪边为准。
#[tauri::command]
pub async fn resolve_ssh_destination(destination: String) -> Result<SshEffective, String> {
    let dest = destination.trim();
    // 与 validate_host 相同：以 - 开头会被当作 ssh 选项
    if dest.is_empty() || dest.starts_with('-') || dest.chars().any(|c| c.is_whitespace()) {
        return Err(err_code!("destination_invalid"));
    }
    let output = tokio::time::timeout(
        Duration::from_secs(10),
        Command::new("ssh")
            .arg("-G")
            .arg(dest)
            .stdin(Stdio::null())
            .creation_flags(0x08000000)
            .kill_on_drop(true)
            .output(),
    )
    .await
    .map_err(|_| err_detail(err_code!("ssh_config_failed"), "timeout"))?
    .map_err(|e| err_detail(err_code!("ssh_spawn"), e))?;
    if !output.status.success() {
        return Err(err_detail(
            err_code!("ssh_config_failed"),
            String::from_utf8_lossy(&output.stderr).trim(),
        ));
    }
    Ok(parse_ssh_g(&String::from_utf8_lossy(&output.stdout), dirs::home_dir().as_deref()))
}

/// 由 `uname -s` 的结果判断远端平台。只有正好是 `Linux` 才算 Linux；命令失败（cmd、PowerShell
/// 都不认 uname）或输出 `MINGW64_NT-...`、`MSYS_NT-...`（远端 Windows 的 PATH 里有 Git 的 usr/bin）
/// 都是 Windows；macOS 不支持。
/// Err 里是错误类别（见 `test_remote_connection` 的 errorKind），文案由前端按语言生成
fn platform_from_uname(stdout: &str, code: i32) -> Result<&'static str, &'static str> {
    let name = stdout.lines().next().unwrap_or("").trim();
    if code == 0 && name == "Linux" {
        Ok("linux")
    } else if code == 0 && name == "Darwin" {
        Err("macos")
    } else {
        Ok("windows")
    }
}

/// 只改一台主机的平台字段并保存，不动其余字段（测试连接时写回识别结果用）
fn set_host_platform(id: &str, platform: &str) -> Result<(), String> {
    let mut hosts = load_hosts()?;
    if let Some(h) = hosts.iter_mut().find(|h| h.id == id) {
        if h.platform.as_deref() != Some(platform) {
            h.platform = Some(platform.to_string());
            save_hosts(&hosts)?;
        }
    }
    Ok(())
}

/// 测试连接：验证 ssh 可达、认证通过，识别远端平台（结果写回主机配置），确认 claude 可用。
/// Linux 远端另外检查 pwsh：没有它会话照样能用，只是会话列表等辅助功能不可用，不算失败。
///
/// docker 直连的主机先确认容器在运行，平台固定为 Linux。
///
/// 只返回结构化结果，界面文案由前端按语言生成：失败时 errorKind 为 `ssh`（ssh 自身出错）、
/// `docker`（docker 连不上、容器没运行或用户不存在）、
/// `macos`（远端是 macOS，不支持）或 `exit`（远端命令失败，exitCode 为退出码），
/// message 是远端原始的 stderr（可能为空）。
#[tauri::command]
pub async fn test_remote_connection(id: String) -> Result<Value, String> {
    let mut host = find_host(&id)?;
    let docker_error = |message: String| {
        Ok(json!({ "ok": false, "claudeVersion": "", "errorKind": "docker", "message": message }))
    };
    if host.is_docker() {
        if let Err(e) = remote_docker::check_running(&host).await {
            return docker_error(e);
        }
    }
    // uname 跟远端 shell 无关：Windows 上的 cmd、PowerShell 都会报找不到命令
    let (uname_out, uname_err, uname_code) = run_remote(&host, "uname -s", Duration::from_secs(30)).await?;
    // 容器在运行却连 uname 都执行不了：多半是用户不存在。不能像 ssh 那样当成 Windows
    if host.is_docker() && (uname_code != 0 || uname_out.trim() != "Linux") {
        let detail = if uname_err.trim().is_empty() { uname_out.trim() } else { uname_err.trim() };
        return docker_error(err_detail(err_code!("docker_failed"), detail));
    }
    // 255 是 ssh 自己的错误（连不上、认证失败），不是远端命令的退出码
    if uname_code == 255 {
        return Ok(json!({
            "ok": false,
            "claudeVersion": "",
            "errorKind": "ssh",
            "exitCode": 255,
            "message": uname_err.trim(),
        }));
    }
    let platform = match platform_from_uname(&uname_out, uname_code) {
        Ok(p) => p,
        Err(kind) => return Ok(json!({ "ok": false, "claudeVersion": "", "errorKind": kind, "message": "" })),
    };
    set_host_platform(&id, platform)?;
    host.platform = Some(platform.to_string());

    // 各项结果按行带前缀输出，便于区分。登录状态取自 `claude auth status --json`，
    // 只在远端截出 loggedIn 一项，账号邮箱等其余字段不传回本机。
    // auth status 从 2.1.41 才有，旧版会把 "auth status" 当成提示词；2.1.325 之前它还有几个副作用
    // （中途退出打断令牌刷新导致登出、在 Console 账户上留锁让下一个会话卡一分钟，见 CHANGELOG），
    // 所以远端版本低于 2.1.325 时不查，登录状态按未知处理。
    let (stdout, stderr, code) = if host.is_linux() {
        // 和启动会话一样经 sh 执行；有 timeout 命令时给 auth status 限时 15 秒
        // OS 行：发行版名称（在子 shell 里读 os-release，不污染后面的变量）
        let script = r#"echo "OS:$( . /etc/os-release 2>/dev/null; printf %s "${PRETTY_NAME:-}" )"
v=$(claude --version)
echo "CLAUDE:$v"
if printf '%s\n' "$v" | awk -F. '{ exit !($1 > 2 || ($1 == 2 && ($2 > 1 || ($2 == 1 && $3 + 0 >= 325)))) }'; then
  t=; if command -v timeout >/dev/null 2>&1; then t='timeout 15'; fi
  echo "AUTH:$($t claude auth status --json 2>/dev/null | grep -o '"loggedIn": *[a-z]*')"
fi
if command -v pwsh >/dev/null 2>&1; then echo "PWSH:$(pwsh -NoProfile -NonInteractive -Command '$PSVersionTable.PSVersion.ToString()')"; fi
"#;
        run_remote(&host, &encode_sh(script), Duration::from_secs(30)).await?
    } else {
        // 启动 claude 时显式调用 powershell -EncodedCommand，不依赖远端账户的默认 shell 是 cmd
        // 还是 PowerShell，这里也用同样的方式探测，结果才能真实反映实际能不能连上。
        // PS 行：脚本能跑到这里就说明 powershell 可用；OS 行：系统名称会随语言本地化（如“专业版”），
        // 经 Out-AsciiJson 转成纯 ASCII 的 JSON 字符串输出，避免经 ssh 传回时按系统代码页乱码
        let script = r#""PS:$($PSVersionTable.PSVersion)"
try { "OS:" + (Out-AsciiJson (ConvertTo-Json -Compress ([string](Get-CimInstance Win32_OperatingSystem).Caption))) } catch {}
$v = & claude --version
"CLAUDE:$v"
if ("$v" -match '^\d+\.\d+\.\d+' -and [version]$Matches[0] -ge [version]'2.1.325') {
  try { $a = (& claude auth status --json 2>$null | Out-String) | ConvertFrom-Json; "AUTH:loggedIn: $($a.loggedIn)" } catch {}
}
"#;
        run_remote(&host, &powershell_command(&host, script), Duration::from_secs(30)).await?
    };
    let field = |prefix: &str| stdout.lines().find_map(|l| l.trim().strip_prefix(prefix).map(|v| v.trim().to_string()));
    let version = field("CLAUDE:").unwrap_or_default();
    // 远端 PowerShell 版本：Linux 是可选的 pwsh，Windows 是必需的 powershell（PS 行）
    let ps_version = field(if host.is_linux() { "PWSH:" } else { "PS:" }).filter(|v| !v.is_empty());
    let os = field("OS:").and_then(|v| parse_os_name(&v));
    let logged_in = field("AUTH:").and_then(|v| parse_logged_in(&v));
    let ok = code == 0 && !version.is_empty();
    let error_kind = if ok {
        None
    } else if !host.is_linux() && ps_version.is_none() {
        // Windows 上脚本一行都没跑起来：远端找不到 powershell（多半是平台设错，或者远端不是 Windows）
        Some("noPowershell")
    } else if code == 0 {
        // 退出码为 0 但没拿到版本：sh 脚本里 claude 找不到时 echo 照样成功
        Some("noVersion")
    } else {
        Some("exit")
    };
    Ok(json!({
        "ok": ok,
        "claudeVersion": version,
        "errorKind": error_kind,
        "exitCode": code,
        "message": if ok { "" } else { stderr.trim() },
        "platform": platform,
        "os": os,
        "pwshVersion": ps_version,
        "loggedIn": logged_in,
    }))
}

/// 测试连接脚本的 OS 行：Windows 输出的是 JSON 字符串（非 ASCII 已转义），Linux 是原文；空的返回 None
fn parse_os_name(v: &str) -> Option<String> {
    let name = if v.starts_with('"') { serde_json::from_str::<String>(v).ok()? } else { v.to_string() };
    let name = name.trim().to_string();
    (!name.is_empty()).then_some(name)
}

/// 解析测试连接脚本输出的 `loggedIn: true` / `"loggedIn": false`；取不到时返回 None（旧版 claude 没有 auth status）
fn parse_logged_in(v: &str) -> Option<bool> {
    let value = v.rsplit(':').next()?.trim().to_ascii_lowercase();
    match value.as_str() {
        "true" => Some(true),
        "false" => Some(false),
        _ => None,
    }
}

// ---------------------------------------------------------------------------
// 用本机程序打开远程目录：VS Code Remote-SSH、远程终端
// ---------------------------------------------------------------------------

/// 远端 Windows 路径转成 vscode-remote URI 的路径部分：`C:\Users\me` → `/c:/Users/me`。
/// 盘符小写、冒号不转义（转成 %3A 后 VS Code 认不出盘符，会打开空窗口），
/// 其余非安全字符按 UTF-8 百分号编码。`%` `&` 也会被编码，避免经 cmd /C 传参时被解释。
fn vscode_remote_path(remote_path: &str) -> String {
    let mut path = remote_path.replace('\\', "/");
    let bytes = path.as_bytes();
    if bytes.len() >= 2 && bytes[1] == b':' && bytes[0].is_ascii_alphabetic() {
        path = format!("{}{}", (bytes[0] as char).to_ascii_lowercase(), &path[1..]);
    }
    if !path.starts_with('/') {
        path.insert(0, '/');
    }
    let mut out = String::with_capacity(path.len());
    for b in path.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'/' | b':' | b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{:02X}", b));
        }
    }
    out
}

/// 构造 `code --folder-uri` 用的 URI。VS Code 的 ssh-remote 授权部分只能写 ssh 目标，
/// 带不了端口和私钥参数：配置了非默认端口或私钥时，要求改用 ~/.ssh/config 里的 Host 别名。
fn vscode_remote_uri(host: &RemoteHost, remote_path: &str) -> Result<String, String> {
    if host.is_docker() {
        return Err(err_code!("vscode_docker"));
    }
    let custom_port = host.port.is_some_and(|p| p != 22);
    let custom_identity = host.identity_file.as_deref().is_some_and(|f| !f.trim().is_empty());
    if custom_port || custom_identity {
        return Err(err_code!("vscode_custom_ssh"));
    }
    let dest = host.destination.trim();
    // 目标只允许 ssh 主机名常见字符，防止拼进 URI / 命令行后改变含义
    if dest.is_empty()
        || dest.starts_with('-')
        || !dest.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | '@'))
    {
        return Err(err_detail(err_code!("vscode_bad_dest"), dest));
    }
    Ok(format!("vscode-remote://ssh-remote+{}{}", dest, vscode_remote_path(remote_path)))
}

/// 用 VS Code（需安装 Remote-SSH 扩展）打开远程目录。`uri` 为 `ssh://<主机>/<远端目录>`。
#[tauri::command]
pub async fn open_remote_in_vscode(uri: String) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    let (host_id, remote_path) = parse_remote_uri(&uri).ok_or_else(|| err_code!("invalid_remote_uri"))?;
    let host = find_host(&host_id)?;
    let folder_uri = vscode_remote_uri(&host, &remote_path)?;
    // code 实际是 code.cmd，必须经 cmd /C 启动；--folder-uri 要放在最后（Windows 上放前面会静默失败）
    std::process::Command::new("cmd")
        .args(["/C", "code", "--folder-uri", &folder_uri])
        .creation_flags(0x08000000)
        .spawn()
        .map_err(|e| err_detail(err_code!("vscode_spawn"), e))?;
    Ok(())
}

/// 远程终端里先执行的命令（Linux）：进入目标目录，换成用户自己的登录 shell（不用 pwsh）。
/// 路径编码后传，不用处理引号和中文
fn posix_terminal_command(remote_path: &str) -> String {
    encode_sh(&format!("cd {} || exit 1\nexec \"${{SHELL:-sh}}\" -l\n", sh_quote(&native_path(remote_path))))
}

/// 远程终端的参数（docker 直连时是 docker 的参数，否则是 ssh 的）：-t 分配 pty，登录后用 PowerShell 进入目标目录并保持交互。
/// 不加 BatchMode：终端里可以正常询问密码或确认主机指纹。
fn remote_terminal_args(host: &RemoteHost, remote_path: &str) -> Result<Vec<String>, String> {
    use base64::{engine::general_purpose::STANDARD, Engine as _};
    if remote_path.chars().any(|c| matches!(c, '\n' | '\r' | '\0')) {
        return Err(err_code!("bad_path"));
    }
    if host.is_docker() {
        return Ok(remote_docker::exec_args(host, "-it", &posix_terminal_command(remote_path)));
    }
    let mut args = vec!["-t".to_string()];
    if let Some(port) = host.port {
        args.push("-p".to_string());
        args.push(port.to_string());
    }
    if let Some(identity) = host.identity_file.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        args.push("-i".to_string());
        args.push(identity.to_string());
    }
    args.push(host.destination.trim().to_string());
    if host.is_linux() {
        args.push(posix_terminal_command(remote_path));
        return Ok(args);
    }
    let script = format!("Set-Location -LiteralPath {}", ps_quote(&native_path(remote_path)));
    let encoded: Vec<u8> = script.encode_utf16().flat_map(|u| u.to_le_bytes()).collect();
    // 远端默认 shell 无论是 cmd 还是 PowerShell，这一行都能原样执行；编码后不用处理路径里的引号
    args.push(format!("powershell -NoLogo -NoExit -EncodedCommand {}", STANDARD.encode(encoded)));
    Ok(args)
}

/// 打开一个连到远端并已进入指定目录的终端窗口。优先 Windows Terminal，没有时用新控制台窗口。
#[tauri::command]
pub async fn open_remote_terminal(uri: String) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    let (host_id, remote_path) = parse_remote_uri(&uri).ok_or_else(|| err_code!("invalid_remote_uri"))?;
    let host = find_host(&host_id)?;
    validate_host(&host)?;
    let args = remote_terminal_args(&host, &remote_path)?;
    let program = if host.is_docker() {
        remote_docker::docker_program(host.docker_path.as_deref())
    } else {
        std::path::PathBuf::from("ssh")
    };
    let wt = std::process::Command::new("wt")
        .arg(&program)
        .args(&args)
        .creation_flags(0x08000000)
        .spawn();
    if wt.is_err() {
        std::process::Command::new(&program)
            .args(&args)
            .creation_flags(0x00000010) // CREATE_NEW_CONSOLE
            .spawn()
            .map_err(|e| err_detail(host.spawn_error(), e))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn link_only_mount_skips_local_check() {
        let m = |link_only| PathMount { local: r"Q:\no-such-dir-claudedeck\x\".into(), remote: "/workspace/code/".into(), link_only };
        assert!(normalize_mounts(vec![m(false)], true).unwrap_err().contains("mount_local_missing"));
        let saved = normalize_mounts(vec![m(true)], true).unwrap();
        assert_eq!(saved, [PathMount { local: "Q:/no-such-dir-claudedeck/x".into(), remote: "/workspace/code".into(), link_only: true }]);
        // 旧配置没有 linkOnly 字段，按普通映射处理
        let old: PathMount = serde_json::from_str(r#"{"local":"F:/a","remote":"/a"}"#).unwrap();
        assert!(!old.link_only);
        assert_eq!(serde_json::to_string(&old).unwrap(), r#"{"local":"F:/a","remote":"/a"}"#);
        assert!(serde_json::to_string(&saved[0]).unwrap().contains(r#""linkOnly":true"#));
    }

    #[test]
    fn vscode_uri_for_windows_path() {
        let host = RemoteHost { id: "h".into(), destination: "me@win-pc".into(), port: Some(22), identity_file: None, ..Default::default() };
        assert_eq!(
            vscode_remote_uri(&host, "C:/Users/me/my proj").unwrap(),
            "vscode-remote://ssh-remote+me@win-pc/c:/Users/me/my%20proj"
        );
        assert_eq!(vscode_remote_path("D:\\a&b\\中"), "/d:/a%26b/%E4%B8%AD");
    }

    #[test]
    fn vscode_uri_rejects_custom_port() {
        let host = RemoteHost { id: "h".into(), destination: "win-pc".into(), port: Some(2222), identity_file: None, ..Default::default() };
        assert!(vscode_remote_uri(&host, "C:/p").is_err());
    }

    #[test]
    fn terminal_args_include_port_and_cd() {
        let host = RemoteHost { id: "h".into(), destination: "win-pc".into(), port: Some(2222), identity_file: None, ..Default::default() };
        let args = remote_terminal_args(&host, "C:/p").unwrap();
        assert_eq!(&args[..4], ["-t", "-p", "2222", "win-pc"]);
        assert!(args[4].starts_with("powershell -NoLogo -NoExit -EncodedCommand "));
    }

    #[test]
    fn parse_uri() {
        assert_eq!(
            parse_remote_uri("ssh://win-pc/C:/Users/me/proj"),
            Some(("win-pc".to_string(), "C:/Users/me/proj".to_string()))
        );
        assert_eq!(parse_remote_uri("C:/Users/me"), None);
        assert_eq!(parse_remote_uri("ssh:///C:/x"), None);
    }

    #[test]
    fn quote_json_arg() {
        assert_eq!(
            quote_cmd_arg(r#"{"a":true}"#).unwrap(),
            r#""{\"a\":true}""#
        );
        assert!(quote_cmd_arg("a&b").is_err());
    }

    /// 把 build_remote_claude_command 生成的 `powershell -EncodedCommand <base64>` 解回原始脚本，方便断言内容。
    fn decode_encoded_command(cmd: &str) -> String {
        use base64::{engine::general_purpose::STANDARD, Engine as _};
        let b64 = cmd.rsplit(' ').next().unwrap();
        let bytes = STANDARD.decode(b64).unwrap();
        let u16s: Vec<u16> = bytes.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
        String::from_utf16(&u16s).unwrap()
    }

    #[test]
    fn build_command() {
        let cmd = build_remote_claude_command(&win(), 
            "C:/Users/me/my proj",
            &[("K", "V")],
            &["--settings".to_string(), r#"{"alwaysThinkingEnabled":true}"#.to_string()],
            true,
        )
        .unwrap();
        assert!(cmd.starts_with("powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand "));
        let script = decode_encoded_command(&cmd);
        assert!(script.contains("Set-Location -LiteralPath 'C:\\Users\\me\\my proj' -ErrorAction Stop"));
        assert!(script.contains("$env:K = 'V'"));
        // 远端 Windows PowerShell 5.1 不认 &&，脚本里不能出现
        assert!(!script.contains("&&"));
        // `--%` 之后 PowerShell 不再重新加引号，claude 收到的 --settings 值必须完整
        // 保留内嵌的双引号——这正是之前那个 bug（PowerShell 自身转发原生命令参数时
        // 把内嵌双引号弄丢，claude 报 "Invalid JSON provided to --settings"）要防住的东西。
        assert!(script.contains(r#"cmd /c --% claude "--settings" "{\"alwaysThinkingEnabled\":true}""#));
        assert!(script.contains("exit $LASTEXITCODE"));
    }

    fn host(id: &str, destination: &str) -> RemoteHost {
        RemoteHost { id: id.into(), destination: destination.into(), port: None, identity_file: None, ..Default::default() }
    }

    /// 旧配置（没有 platform 字段）的 Windows 主机
    fn win() -> RemoteHost {
        host("h", "win-pc")
    }

    fn linux() -> RemoteHost {
        RemoteHost { platform: Some("linux".into()), ..host("gc", "goldcage") }
    }

    /// 把 encode_sh 生成的命令解回原始 sh 脚本
    fn decode_sh(cmd: &str) -> String {
        use base64::{engine::general_purpose::STANDARD, Engine as _};
        let b64 = cmd
            .strip_prefix("exec sh -c 'eval \"$(printf %s ")
            .and_then(|s| s.strip_suffix(" | base64 -d)\"'"))
            .expect("不是 encode_sh 的格式");
        String::from_utf8(STANDARD.decode(b64).unwrap()).unwrap()
    }

    #[test]
    fn old_host_config_defaults_to_windows() {
        let h: RemoteHost = serde_json::from_str(r#"{"id":"h","destination":"win-pc","port":null,"identityFile":null}"#).unwrap();
        assert!(!h.is_linux());
        assert!(h.kind.is_none());
        let h: RemoteHost = serde_json::from_str(r#"{"id":"h","destination":"gc","platform":"linux"}"#).unwrap();
        assert!(h.is_linux());
    }

    #[test]
    fn native_path_by_drive_letter() {
        assert_eq!(native_path("C:/Users/me/proj"), r"C:\Users\me\proj");
        assert_eq!(native_path("d:"), "d:");
        assert_eq!(native_path("workspace/code/proj"), "/workspace/code/proj");
        // 兼容双斜杠写法，以及 Linux 根目录
        assert_eq!(native_path("/workspace/code"), "/workspace/code");
        assert_eq!(native_path(""), "/");
        // 第二个字符是冒号但不是盘符（如目录名 1:x、a:b）仍按 Linux 路径处理
        assert_eq!(native_path("1:/x"), "/1:/x");
        assert_eq!(native_path("a:b/x"), "/a:b/x");
        // URI 和原生路径互相转换后不变
        assert_eq!(to_uri("gc", "/workspace/code/proj"), "ssh://gc/workspace/code/proj");
        assert_eq!(to_uri("w", r"C:\Users\me"), "ssh://w/C:/Users/me");
        let (_, p) = parse_remote_uri(&to_uri("gc", "/workspace/a b")).unwrap();
        assert_eq!(native_path(&p), "/workspace/a b");
    }

    #[test]
    fn os_name_parsing() {
        assert_eq!(parse_os_name(r#""Microsoft Windows 10 \u4e13\u4e1a\u7248""#).as_deref(), Some("Microsoft Windows 10 专业版"));
        assert_eq!(parse_os_name("Debian GNU/Linux 12 (bookworm)").as_deref(), Some("Debian GNU/Linux 12 (bookworm)"));
        assert_eq!(parse_os_name(""), None);
        assert_eq!(parse_os_name(r#""""#), None);
    }

    #[test]
    fn logged_in_parsing() {
        assert_eq!(parse_logged_in("\"loggedIn\": true"), Some(true));
        assert_eq!(parse_logged_in("\"loggedIn\":false"), Some(false));
        assert_eq!(parse_logged_in("loggedIn: True"), Some(true));
        assert_eq!(parse_logged_in(""), None);
        assert_eq!(parse_logged_in("loggedIn: "), None);
    }

    #[test]
    fn uname_decides_platform() {
        assert_eq!(platform_from_uname("Linux\n", 0), Ok("linux"));
        // Windows：cmd / PowerShell 不认 uname，或者 PATH 里有 Git 的 usr/bin
        assert_eq!(platform_from_uname("", 1), Ok("windows"));
        assert_eq!(platform_from_uname("MINGW64_NT-10.0-19045\n", 0), Ok("windows"));
        assert_eq!(platform_from_uname("MSYS_NT-10.0\n", 0), Ok("windows"));
        assert_eq!(platform_from_uname("Darwin\n", 0), Err("macos"));
    }

    #[test]
    fn sh_quote_escapes_single_quotes() {
        assert_eq!(sh_quote("it's"), r"'it'\''s'");
        assert_eq!(sh_quote(r#"{"a":true}"#), r#"'{"a":true}'"#);
        assert_eq!(sh_quote(""), "''");
    }

    #[test]
    fn linux_command_runs_sh_not_powershell() {
        let cmd = build_remote_claude_command(
            &linux(),
            "workspace/code/it's a test",
            &[("CLAUDE_CODE_ENTRYPOINT", "claude-desktop")],
            &["--settings".to_string(), r#"{"alwaysThinkingEnabled":true}"#.to_string()],
            true,
        )
        .unwrap();
        // 发给 ssh 的命令只含 ASCII，不经 PowerShell / cmd
        assert!(cmd.is_ascii());
        assert!(!cmd.contains("powershell") && !cmd.contains("pwsh"));
        let script = decode_sh(&cmd);
        assert!(script.starts_with(r"cd '/workspace/code/it'\''s a test' || exit 1"));
        assert!(script.contains("export CLAUDE_CODE_ENTRYPOINT='claude-desktop'\n"));
        assert!(script.contains("if [ 1 = 1 ] && [ -z \"$ok\" ]"));
        assert!(!script.contains("__STRICT__"));
        assert!(script.trim_end().ends_with(r#"exec claude '--settings' '{"alwaysThinkingEnabled":true}'"#));
        // 代理要在启动 claude 之前设好
        assert!(script.find("export HTTPS_PROXY").unwrap() < script.find("exec claude").unwrap());
        let loose = decode_sh(&build_remote_claude_command(&linux(), "p", &[], &[], false).unwrap());
        assert!(loose.contains("if [ 0 = 1 ]"));
    }

    fn with_network(mut h: RemoteHost, network: &str, proxy: Option<&str>) -> RemoteHost {
        h.network = Some(network.into());
        h.proxy_url = proxy.map(Into::into);
        h
    }

    #[test]
    fn proxy_url_validation() {
        for ok in ["http://127.0.0.1:7890", "socks5://127.0.0.1:1080", "https://u:p@proxy.lan:8443/", "http://[::1]:7890"] {
            assert!(validate_proxy_url(ok).is_ok(), "应接受 {}", ok);
        }
        for bad in ["127.0.0.1:7890", "ftp://h:21", "http://h", "http://h:0", "http://h:7890'; rm", "http://h:7890 x"] {
            assert!(validate_proxy_url(bad).is_err(), "应拒绝 {}", bad);
        }
        // 地址不合法的 fixed 退回 auto
        assert_eq!(with_network(linux(), "fixed", Some("bad")).network_mode(), NetworkMode::Auto);
        assert_eq!(with_network(linux(), "fixed", Some(" http://h:1 ")).network_mode(), NetworkMode::Fixed);
        assert_eq!(linux().network_mode(), NetworkMode::Auto);
    }

    #[test]
    fn transparent_injects_no_proxy_vars() {
        let lx = with_network(linux(), "transparent", None);
        let script = decode_sh(&build_remote_claude_command(&lx, "p", &[], &[], true).unwrap());
        for word in ["PROXY", "hp ", "$ok"] {
            assert!(!script.contains(word), "transparent 脚本不应包含 {:?}：{}", word, script);
        }
        let win = with_network(win(), "transparent", None);
        let script = decode_encoded_command(&build_remote_claude_command(&win, "C:/p", &[], &[], true).unwrap());
        assert!(!script.contains("PROXY") && !script.contains("$reachable"), "{}", script);
        assert!(script.contains("cmd /c --% claude"));
    }

    #[test]
    fn fixed_proxy_is_used_without_probing() {
        let lx = with_network(linux(), "fixed", Some("http://10.0.0.2:3128"));
        let script = decode_sh(&build_remote_claude_command(&lx, "p", &[], &[], true).unwrap());
        assert!(script.contains("p='http://10.0.0.2:3128'; src=fixed; ok=; if hp \"$p\"; then ok=1; fi"));
        assert!(!script.contains("127.0.0.1:7890"), "fixed 不应探测常用端口");
        assert!(script.contains("[ $src = fixed ]; then export HTTPS_PROXY"));
        let win = with_network(win(), "fixed", Some("http://10.0.0.2:3128"));
        let script = decode_encoded_command(&build_remote_claude_command(&win, "C:/p", &[], &[], true).unwrap());
        assert!(script.contains("$proxy = 'http://10.0.0.2:3128'"));
        assert!(script.contains("$source = 'fixed'"));
        assert!(!script.contains("127.0.0.1:7890"));
        assert!(script.contains("if ($source -in 'probe', 'fixed')"));
        assert!(script.contains("'ERR:proxy_blocked_' + $('fixed')"));
    }

    #[test]
    fn linux_command_rejects_unsafe_input() {
        assert!(build_remote_claude_command(&linux(), "p\nrm", &[], &[], true).is_err());
        assert!(build_remote_claude_command(&linux(), "p", &[("A-B", "v")], &[], true).is_err());
        assert!(build_remote_claude_command(&linux(), "p", &[], &["a\0b".to_string()], true).is_err());
        // sh 单引号里 & | ; 都是普通字符，不像 cmd 那样需要拒绝
        assert!(build_remote_claude_command(&linux(), "p", &[], &["a&b|c;d".to_string()], true).is_ok());
    }

    #[test]
    fn linux_terminal_and_helpers_use_posix() {
        let args = remote_terminal_args(&linux(), "workspace/code").unwrap();
        assert_eq!(args[..2], ["-t", "goldcage"]);
        let script = decode_sh(&args[2]);
        assert!(script.starts_with("cd '/workspace/code' || exit 1\n"));
        assert!(script.contains("exec \"${SHELL:-sh}\" -l"));
        assert!(powershell_command(&linux(), "x").starts_with("pwsh -NoProfile -NonInteractive "));
        assert!(powershell_command(&win(), "x").starts_with("powershell -NoProfile -NonInteractive "));
    }

    /// 取出 tokio Command 的参数列表，便于断言
    fn args_of(cmd: &Command) -> Vec<String> {
        cmd.as_std().get_args().map(|a| a.to_string_lossy().into_owned()).collect()
    }

    #[test]
    fn validate_host_rules() {
        assert!(validate_host(&host("win-pc_1.lan", "me@win-pc")).is_ok());
        // 名称会拼进 ssh://<名称>/ URI，只允许安全字符
        assert!(validate_host(&host("", "win-pc")).is_err());
        assert!(validate_host(&host("local", "win-pc")).is_err());
        assert!(validate_host(&host("a/b", "win-pc")).is_err());
        assert!(validate_host(&host("中文", "win-pc")).is_err());
        assert!(validate_host(&host(&"a".repeat(33), "win-pc")).is_err());
        assert!(validate_host(&host(&"a".repeat(32), "win-pc")).is_ok());
        // 以 - 开头会被 ssh 当成选项（如 -oProxyCommand=...），是命令注入入口
        assert!(validate_host(&host("h", "-oProxyCommand=calc")).is_err());
        assert!(validate_host(&host("h", "  -oProxyCommand=calc")).is_err());
        assert!(validate_host(&host("h", "win pc")).is_err());
        assert!(validate_host(&host("h", "   ")).is_err());
    }

    /// 实机测试：读远端 Linux 主机（需装 pwsh）上的文件树和文件，结果打印出来人工核对。
    /// 连接目标由环境变量 CLAUDEDECK_TEST_LINUX_HOST 指定（ssh 别名或 user@host），并预先在远端建好
    /// /tmp/cd-tree-test（含 中文目录/说明.md、src/、big.bin 等）。手动运行：
    /// CLAUDEDECK_TEST_LINUX_HOST=<别名> cargo test linux_remote_files -- --ignored --nocapture
    #[tokio::test]
    #[ignore]
    async fn linux_remote_files() {
        let Ok(dest) = std::env::var("CLAUDEDECK_TEST_LINUX_HOST") else {
            println!("未设置 CLAUDEDECK_TEST_LINUX_HOST，跳过");
            return;
        };
        let host = RemoteHost {
            id: "t".into(),
            destination: dest,
            platform: Some("linux".into()),
            ..Default::default()
        };
        let tree = scan_tree_on(&host, "tmp/cd-tree-test", 8).await.unwrap();
        println!("{}", serde_json::to_string_pretty(&tree).unwrap());
        let text = read_file_on(&host, "tmp/cd-tree-test/中文目录/说明.md", 1 << 20).await.unwrap();
        println!("read: {:?}", String::from_utf8_lossy(&text));
        println!("dir: {:?}", read_file_on(&host, "tmp/cd-tree-test/src", 1 << 20).await);
        println!("big: {:?}", read_file_on(&host, "tmp/cd-tree-test/big.bin", 1 << 20).await);
        println!("missing: {:?}", read_file_on(&host, "tmp/cd-tree-test/nope", 1 << 20).await);
        println!("missing dir: {:?}", scan_tree_on(&host, "tmp/cd-tree-nope", 8).await);
    }

    #[test]
    fn remote_dir_scripts() {
        // Linux 走 sh：路径单引号转义，create 决定是否 mkdir
        let script = decode_sh(&remote_dir_command(&linux(), "/workspace/it's", true));
        assert!(script.starts_with(r"p='/workspace/it'\''s'"));
        assert!(script.contains("elif true; then mkdir -p -- \"$p\""));
        let script = decode_sh(&remote_dir_command(&linux(), "/w", false));
        assert!(script.contains("elif false;"));
        // Windows 走 PowerShell
        let win = RemoteHost { id: "w".into(), destination: "w".into(), ..Default::default() };
        assert!(remote_dir_command(&win, r"C:\a", true).starts_with("powershell -NoProfile"));
    }

    #[test]
    fn identity_check_only_when_changed() {
        let saved = vec![RemoteHost {
            id: "a".into(),
            identity_file: Some(" ~/.ssh/old ".into()),
            ..Default::default()
        }];
        let with = |id: &str, f: Option<&str>| RemoteHost {
            id: id.into(),
            identity_file: f.map(Into::into),
            ..Default::default()
        };
        // 路径没改（保存的值带空格也算同一个）：不检查
        assert_eq!(identity_to_check(&saved, &with("a", Some("~/.ssh/old"))), None);
        // 改了路径、新主机、没填私钥
        assert_eq!(identity_to_check(&saved, &with("a", Some("~/.ssh/new"))), Some("~/.ssh/new"));
        assert_eq!(identity_to_check(&saved, &with("b", Some("~/.ssh/old"))), Some("~/.ssh/old"));
        assert_eq!(identity_to_check(&saved, &with("a", None)), None);
    }

    #[test]
    fn home_expansion() {
        let home = std::path::Path::new(r"C:\Users\me");
        assert_eq!(expand_home("~/.ssh/id", Some(home)), home.join(".ssh/id"));
        assert_eq!(expand_home(r"D:\k\id", Some(home)), std::path::PathBuf::from(r"D:\k\id"));
        assert_eq!(expand_home("~/.ssh/id", None), std::path::PathBuf::from("~/.ssh/id"));
    }

    #[test]
    fn ssh_g_parsing() {
        let dir = std::env::temp_dir().join(format!("claudedeck-ssh-g-{}", std::process::id()));
        std::fs::create_dir_all(dir.join(".ssh")).unwrap();
        std::fs::write(dir.join(".ssh").join("id_test"), "").unwrap();
        let out = "host gc\nuser abc\nhostname 127.0.0.1\nport 2222\n\
                   identityfile ~/.ssh/id_missing\nidentityfile ~/.ssh/id_test\nidentityfile ~/.ssh/id_test\n\
                   proxyjump none\n";
        let eff = parse_ssh_g(out, Some(&dir));
        assert_eq!(
            eff,
            SshEffective {
                hostname: "127.0.0.1".into(),
                user: "abc".into(),
                port: 2222,
                // 不存在的默认私钥滤掉，重复的只留一条
                identity_files: vec!["~/.ssh/id_test".into()],
                proxy_jump: None,
            }
        );
        // 端口解析不了按 22；proxyjump 有值时保留
        let eff = parse_ssh_g("hostname h\nport x\nProxyJump bastion\n", Some(&dir));
        assert_eq!(eff.port, 22);
        assert_eq!(eff.proxy_jump.as_deref(), Some("bastion"));
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn ssh_command_args() {
        let h = RemoteHost {
            id: "h".into(),
            destination: " me@win-pc ".into(),
            port: Some(2222),
            identity_file: Some(" C:/keys/id_ed25519 ".into()),
            ..Default::default()
        };
        let args = args_of(&ssh_command(&h));
        // BatchMode 防止卡在密码输入；目标必须是最后一个参数（之后才拼远端命令）
        assert!(args.windows(2).any(|w| w == ["-o", "BatchMode=yes"]));
        assert!(args.windows(2).any(|w| w == ["-p", "2222"]));
        assert!(args.windows(2).any(|w| w == ["-i", "C:/keys/id_ed25519"]));
        assert_eq!(args.last().unwrap(), "me@win-pc");

        // 空白的密钥路径不传 -i
        let blank = RemoteHost { identity_file: Some("  ".into()), ..host("h", "win-pc") };
        assert!(!args_of(&ssh_command(&blank)).contains(&"-i".to_string()));
    }

    #[test]
    fn exec_command_follows_transport() {
        let ssh = args_of(&exec_command(&host("h", "win-pc"), "uname -s"));
        assert_eq!(ssh[ssh.len() - 2..], ["win-pc", "uname -s"]);
        // 从 ssh 切到 docker 的主机保留了 destination，但不能再走 ssh
        let docker = RemoteHost {
            transport: Some("docker".into()),
            container: Some("goldcage".into()),
            container_user: Some("abc".into()),
            ..host("gc", "goldcage-ssh")
        };
        let args = args_of(&exec_command(&docker, "uname -s"));
        assert_eq!(args[0], "exec");
        assert!(!args.contains(&"goldcage-ssh".to_string()));
        assert_eq!(vscode_remote_uri(&docker, "/a").unwrap_err(), "ERR:vscode_docker");
        assert_eq!(remote_terminal_args(&docker, "/a").unwrap()[..2], ["exec", "-it"]);
    }

    #[test]
    fn docker_host_may_omit_destination() {
        let docker = RemoteHost { transport: Some("docker".into()), ..host("gc", "") };
        assert!(validate_host(&docker).is_ok());
        assert!(validate_host(&host("gc", "")).is_err());
        assert!(validate_host(&RemoteHost { transport: Some("docker".into()), ..host("gc", "-oX") }).is_err());
    }

    #[test]
    fn scp_uses_capital_p_for_port() {
        // scp 的端口选项是 -P（小写 -p 是“保留时间戳”），写错会连到默认 22 端口
        let h = RemoteHost { port: Some(2222), ..host("h", "win-pc") };
        let args = args_of(&scp_command(&h));
        assert!(args.windows(2).any(|w| w == ["-P", "2222"]));
        assert!(!args.contains(&"-p".to_string()));
    }

    #[test]
    fn remote_file_path_rejects_traversal() {
        assert!(check_remote_file_path("C:/Users/me/proj/a.txt").is_ok());
        assert!(check_remote_file_path("C:/Users/me/a..b/c.txt").is_ok());
        assert!(check_remote_file_path("C:/Users/me/../secret").is_err());
        assert!(check_remote_file_path("C:\\Users\\me\\..\\secret").is_err());
        assert!(check_remote_file_path("..").is_err());
        assert!(check_remote_file_path("C:/a\nb").is_err());
        assert!(check_remote_file_path("C:/a\0b").is_err());
    }

    #[test]
    fn quote_cmd_arg_backslashes_and_metachars() {
        // 普通反斜杠原样保留，结尾的反斜杠要加倍，否则会把收尾的双引号转义掉
        assert_eq!(quote_cmd_arg(r"C:\a b\").unwrap(), r#""C:\a b\\""#);
        assert_eq!(quote_cmd_arg(r#"a\"b"#).unwrap(), r#""a\\\"b""#);
        assert_eq!(quote_cmd_arg("").unwrap(), r#""""#);
        // % 会被 cmd 展开成环境变量，其余是 cmd 的命令分隔/重定向符
        for bad in ["%PATH%", "a|b", "a>b", "a<b", "a^b", "a\nb"] {
            assert!(quote_cmd_arg(bad).is_err(), "应拒绝 {:?}", bad);
        }
    }

    #[test]
    fn build_command_rejects_unsafe_input() {
        assert!(build_remote_claude_command(&win(), "C:/p\nrm", &[], &[], true).is_err());
        assert!(build_remote_claude_command(&win(), "C:/p", &[("A-B", "v")], &[], true).is_err());
        assert!(build_remote_claude_command(&win(), "C:/p", &[("", "v")], &[], true).is_err());
        assert!(build_remote_claude_command(&win(), "C:/p", &[], &["a&calc".to_string()], true).is_err());
    }

    #[test]
    fn build_command_injects_proxy_before_claude() {
        for (strict, literal) in [(true, "$true"), (false, "$false")] {
            let script = decode_encoded_command(&build_remote_claude_command(&win(), "C:/p", &[], &[], strict).unwrap());
            assert!(!script.contains("__STRICT__"));
            assert!(script.contains(&format!("if ({} -and -not $reachable)", literal)));
            // 代理必须在启动 claude 之前设好
            assert!(script.find("$env:HTTPS_PROXY = $proxy").unwrap() < script.find("cmd /c --% claude").unwrap());
        }
    }

    /// 远端默认 shell 是 cmd.exe 时，整条命令不能超过 8191 个字符
    #[test]
    fn build_command_fits_cmd_line_limit() {
        let args: Vec<String> = [
            "--input-format", "stream-json", "--output-format", "stream-json", "--verbose",
            "--include-partial-messages", "--replay-user-messages", "--permission-mode", "bypassPermissions",
            "--permission-prompt-tool", "stdio", "--settings", r#"{"alwaysThinkingEnabled":true}"#,
            "--resume", "00000000-0000-0000-0000-000000000000",
            "--resume-session-at", "00000000-0000-0000-0000-000000000000", "--fork-session",
            "--model", "claude-opus-4-20250514[1m]",
        ].iter().map(|s| s.to_string()).collect();
        let env = [
            ("CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING", "1"),
            ("CLAUDE_CODE_ENTRYPOINT", "claude-desktop"),
            ("CLAUDE_CODE_MAX_OUTPUT_TOKENS", "64000"),
            ("CLAUDE_CODE_EFFORT_LEVEL", "medium"),
            ("CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION", "true"),
        ];
        let path = format!("C:/{}", "p".repeat(120));
        let len = build_remote_claude_command(&win(), &path, &env, &args, true).unwrap().len();
        assert!(len < 7600, "命令长度 {}，要给更长的路径留余量", len);
    }

    #[test]
    fn build_command_quotes_single_quotes_and_env() {
        let cmd = build_remote_claude_command(&win(), "C:/Users/O'Brien/proj", &[("TOKEN", "it's")], &[], true).unwrap();
        let script = decode_encoded_command(&cmd);
        // PowerShell 单引号字符串里 ' 要写成 ''，否则路径/变量值能截断字符串注入命令
        assert!(script.contains(r"Set-Location -LiteralPath 'C:\Users\O''Brien\proj'"));
        assert!(script.contains("$env:TOKEN = 'it''s'"));
        // 其余远端脚本都带上 ASCII JSON 辅助函数
        assert!(decode_encoded_command(&powershell_command(&win(), "x")).starts_with(PS_ASCII_HELPER));
    }

    #[test]
    fn mask_secrets_recursively() {
        let mut v = json!({
            "env": { "ANTHROPIC_AUTH_TOKEN": "sk-xxx", "ANTHROPIC_BASE_URL": "https://api.example.com" },
            "apiKeyHelper": "get-key.cmd",
            "authEnabled": true,
            "servers": [{ "name": "a", "secretValue": "s" }],
        });
        mask_secrets(&mut v);
        let masked = "***（已设置）";
        assert_eq!(v["env"]["ANTHROPIC_AUTH_TOKEN"], masked);
        assert_eq!(v["apiKeyHelper"], masked);
        assert_eq!(v["servers"][0]["secretValue"], masked);
        assert_eq!(v["servers"][0]["name"], "a");
        assert_eq!(v["env"]["ANTHROPIC_BASE_URL"], "https://api.example.com");
        // 非字符串值不是密钥本身，保留原值
        assert_eq!(v["authEnabled"], true);
    }

    #[test]
    fn uri_tree_converts_nested_paths() {
        let mut nodes = json!([
            { "path": "C:\\p\\src", "children": [{ "path": "C:\\p\\src\\a.ts" }] },
            { "path": "C:\\p\\README.md" },
        ]);
        uri_tree("win-pc", &mut nodes);
        assert_eq!(nodes[0]["path"], "ssh://win-pc/C:/p/src");
        assert_eq!(nodes[0]["children"][0]["path"], "ssh://win-pc/C:/p/src/a.ts");
        assert_eq!(nodes[1]["path"], "ssh://win-pc/C:/p/README.md");
    }

    #[test]
    fn same_as_local_requires_matching_machine() {
        // 机器名为空或不同：一定不是本机（避免把真正的远程用量当成重复而丢掉）
        assert!(!is_same_as_local("", "C:/Users/me/.claude/projects"));
        assert!(!is_same_as_local("definitely-not-this-machine-0x1", "C:/Users/me/.claude/projects"));
        if let Ok(local) = std::env::var("COMPUTERNAME") {
            assert!(!is_same_as_local(&local, ""));
            if let Ok(dir) = crate::claude_projects_dir() {
                // 大小写、斜杠方向、结尾斜杠都不影响判断
                let variant = format!("{}/", dir.to_string_lossy().replace('\\', "/").to_uppercase());
                assert!(is_same_as_local(&local.to_lowercase(), &variant));
            }
        }
    }

    #[tokio::test]
    async fn tree_and_file_reads_reject_traversal_before_connecting() {
        // 校验在查主机之前：主机不存在也应先报路径错误，而不是“主机未找到”
        let tree = scan_remote_tree("no-such-host", "C:\\p\\..\\..\\Windows", 2).await.unwrap_err();
        assert!(tree.contains("bad_path"), "{}", tree);
        let file = read_remote_file("ssh://no-such-host/C:/p/../secret.txt", 1024).await.unwrap_err();
        assert!(file.contains("bad_path"), "{}", file);
        // 合法路径通过校验，走到查主机这一步
        let ok_path = read_remote_file("ssh://no-such-host/C:/p/a..b.txt", 1024).await.unwrap_err();
        assert!(!ok_path.contains("bad_path"), "{}", ok_path);
    }

    #[tokio::test]
    async fn hide_remote_session_ignores_non_uuid_ids() {
        // 会话 ID 会拼进远端脚本：非 UUID 字符直接忽略，不会去查主机、更不会连 ssh
        assert!(hide_remote_session("no-such-host".into(), "x'; Remove-Item C:\\ -Recurse; '".into()).await.is_ok());
        assert!(hide_remote_session("no-such-host".into(), String::new()).await.is_ok());
    }

    #[test]
    fn dedup_sessions_keeps_one_row_per_id() {
        let row = |id: &str, dir: &str, ms: u64| {
            json!({ "id": id, "project": "ssh://h/workspace/code/New", "projectDir": dir, "modifiedAt": ms })
        };
        // 旧目录是指向新目录的链接：修改时间相同，留目录名与 cwd 一致的
        let mut rows = vec![
            row("a", "-workspace-code-Old", 5),
            row("a", "-workspace-code-New", 5),
            row("b", "-workspace-code-New", 9),
            // 真有两份时留较新的
            row("c", "-workspace-code-New", 1),
            row("c", "-workspace-code-Old", 3),
        ];
        dedup_sessions(&mut rows);
        let got: Vec<_> = rows.iter().map(|r| (r["id"].as_str().unwrap(), r["projectDir"].as_str().unwrap())).collect();
        assert_eq!(got, [("b", "-workspace-code-New"), ("a", "-workspace-code-New"), ("c", "-workspace-code-Old")]);
    }

    #[tokio::test]
    async fn delete_remote_session_validates_before_connecting() {
        let err = |r: Result<(), String>| r.unwrap_err();
        assert!(err(delete_remote_session("C:/local.jsonl").await).contains("invalid_remote_uri"));
        assert!(err(delete_remote_session("ssh://h/C:/Users/me/.claude/settings.json").await).contains("jsonl_delete_only"));
        for bad in ["ssh://h/C:/a\"b.jsonl", "ssh://h/C:/%TEMP%.jsonl", "ssh://h/C:/a\nb.jsonl"] {
            assert!(err(delete_remote_session(bad).await).contains("bad_path"), "应拒绝 {:?}", bad);
        }
    }
}
