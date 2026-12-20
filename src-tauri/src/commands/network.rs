//! 网络：代理探测（环境变量、本地常见端口）与按代理缓存的智能 HTTP 客户端。
//!
//! 代理策略由前端设置推送（`set_proxy_policy`）：
//! - 指定代理地址：填了就只用它，不再探测；
//! - 严格模式（默认开）：找不到代理或代理连不上时一律拒绝联网，绝不退回直连。

use std::sync::RwLock;

/// 严格模式下没有可用代理时使用的地址：本机 9 端口（discard）通常没有程序监听，
/// 连接会立即被拒绝，请求直接失败，而不是绕过代理直连。
const DEAD_PROXY: &str = "http://127.0.0.1:9";

/// 不经代理的本机地址（本地模型服务商等）
const LOOPBACK_NO_PROXY: &str = "localhost,127.0.0.1,::1";

struct ProxyPolicy {
    /// 用户指定的代理地址，空串表示自动探测
    url: String,
    /// 代理不可用时禁止直连
    strict: bool,
}

/// 默认严格：前端推送设置之前的启动窗口期也不会直连
static PROXY_POLICY: RwLock<ProxyPolicy> = RwLock::new(ProxyPolicy {
    url: String::new(),
    strict: true,
});

/// 前端在启动和修改设置时调用，同步代理策略
#[tauri::command]
pub(crate) fn set_proxy_policy(url: Option<String>, strict: bool) {
    let mut p = PROXY_POLICY.write().unwrap_or_else(|e| e.into_inner());
    p.url = url.map(|u| u.trim().to_string()).unwrap_or_default();
    p.strict = strict;
}

/// 是否开启了“代理不可用时禁止直连”
pub(crate) fn proxy_strict() -> bool {
    PROXY_POLICY.read().map(|p| p.strict).unwrap_or(true)
}

fn policy_url() -> Option<String> {
    let p = PROXY_POLICY.read().ok()?;
    (!p.url.is_empty()).then(|| p.url.clone())
}

/// 同步检查代理端口能否连上（1 秒超时），给启动子进程这类同步路径用
pub(crate) fn proxy_reachable_sync(proxy_url: &str) -> bool {
    use std::net::ToSocketAddrs;
    let addr = proxy_url
        .split("://")
        .last()
        .unwrap_or(proxy_url)
        .trim_end_matches('/');
    let Ok(mut addrs) = addr.to_socket_addrs() else {
        return false;
    };
    addrs.any(|a| {
        std::net::TcpStream::connect_timeout(&a, std::time::Duration::from_secs(1)).is_ok()
    })
}

/// 严格模式下拒绝联网时给用户看的说明
fn strict_block_message(url: Option<&str>) -> String {
    match url {
        Some(u) => format!(
            "代理 {} 连不上，已阻止直连（设置 → 常规 → 代理不可用时禁止直连）。请先启动 Clash 等代理软件。",
            u
        ),
        None => "没有找到可用的代理，已阻止直连（设置 → 常规 → 代理不可用时禁止直连）。请先启动 Clash 等代理软件，或在设置里填写代理地址。".to_string(),
    }
}

/// 启动 CLI 子进程时要注入的代理环境变量。
/// `existing`：服务商配置等已经设定的代理（有则不再注入代理变量，只做可用性检查）。
/// 严格模式下找不到代理或代理连不上，返回错误，调用方应放弃启动子进程。
/// 同时补上 NO_PROXY，让本机地址（本地模型服务商）不经代理。
pub(crate) fn child_proxy_env(existing: Option<&str>) -> Result<Vec<(String, String)>, String> {
    let strict = proxy_strict();
    let mut vars = Vec::new();
    let url = match existing {
        Some(u) => Some(u.to_string()),
        None => resolve_proxy_url(),
    };
    match url {
        Some(u) => {
            if strict && !proxy_reachable_sync(&u) {
                return Err(strict_block_message(Some(&u)));
            }
            if existing.is_none() {
                for key in ["https_proxy", "http_proxy", "HTTPS_PROXY", "HTTP_PROXY"] {
                    vars.push((key.to_string(), u.clone()));
                }
                if u.starts_with("socks") {
                    vars.push(("all_proxy".to_string(), u.clone()));
                    vars.push(("ALL_PROXY".to_string(), u.clone()));
                }
            }
        }
        None if strict => return Err(strict_block_message(None)),
        None => {}
    }
    let has_no_proxy = std::env::var("NO_PROXY").is_ok() || std::env::var("no_proxy").is_ok();
    if !has_no_proxy {
        vars.push(("NO_PROXY".to_string(), LOOPBACK_NO_PROXY.to_string()));
        vars.push(("no_proxy".to_string(), LOOPBACK_NO_PROXY.to_string()));
    }
    Ok(vars)
}

/// 按代理策略配置 reqwest 客户端（给不走智能客户端的下载、版本检查用）。
/// 严格模式：有代理就用（连不上则请求失败），没有就指向不可用端口；本机地址不经代理。
/// 非严格模式：代理能连上才用，否则保持 reqwest 默认行为。
pub(crate) fn apply_proxy_policy(builder: reqwest::ClientBuilder) -> reqwest::ClientBuilder {
    let url = resolve_proxy_url();
    if proxy_strict() {
        let u = url.unwrap_or_else(|| DEAD_PROXY.to_string());
        return match reqwest::Proxy::all(&u) {
            Ok(p) => builder
                .no_proxy()
                .proxy(p.no_proxy(reqwest::NoProxy::from_string(LOOPBACK_NO_PROXY))),
            // 地址写错也不能退回直连
            Err(_) => builder
                .no_proxy()
                .proxy(reqwest::Proxy::all(DEAD_PROXY).expect("固定地址可解析")),
        };
    }
    match url {
        Some(u) if proxy_reachable_sync(&u) => match reqwest::Proxy::all(&u) {
            Ok(p) => builder.proxy(p),
            Err(_) => builder,
        },
        _ => builder,
    }
}

/// 给 Tauri 更新插件用的代理地址：严格模式下代理不可用时返回不可用端口，让检查更新失败而不是直连
pub(crate) async fn updater_proxy() -> Option<String> {
    let url = resolve_proxy_url().filter(|u| u.starts_with("http://") || u.starts_with("https://"));
    match url {
        Some(u) if is_proxy_reachable(&u).await => Some(u),
        _ if proxy_strict() => Some(DEAD_PROXY.to_string()),
        _ => None,
    }
}

/// Probe common local proxy ports and return the first reachable one.
/// Re-probes every call (fast: ~100ms worst case) so proxy tools started after
/// ClaudeDeck are still detected. Covers Clash, Surge, common SOCKS.
pub(crate) fn probe_local_proxy() -> Option<String> {
    let ports: &[(u16, &str)] = &[
        (7890, "http"),   // Clash default
        (7897, "http"),   // Clash Verge default
        (6152, "http"),   // Surge HTTP
        (1080, "socks5"), // Common SOCKS
    ];
    for &(port, scheme) in ports {
        let addr: std::net::SocketAddr = ([127, 0, 0, 1], port).into();
        if std::net::TcpStream::connect_timeout(
            &addr,
            std::time::Duration::from_millis(80),
        )
        .is_ok()
        {
            let url = format!("{}://127.0.0.1:{}", scheme, port);
            eprintln!("auto-detected local proxy");
            return Some(url);
        }
    }
    None
}

/// Resolve the best proxy URL from environment variables, system proxy, and login shell.
/// Returns Some(url) if a proxy is configured, None otherwise.
pub(crate) fn resolve_proxy_url() -> Option<String> {
    resolve_proxy_with_source().map(|(url, _)| url)
}

/// 同 resolve_proxy_url，另外返回代理的来源：setting（设置里指定）/ env（环境变量）/ probe（探测本机端口）
pub(crate) fn resolve_proxy_with_source() -> Option<(String, &'static str)> {
    // 0. 用户在设置里指定了代理地址：只用它
    if let Some(url) = policy_url() {
        return Some((url, "setting"));
    }
    // 1. Check current process env vars (set by VPN/Clash when running)
    let from_env = std::env::var("https_proxy")
        .ok()
        .or_else(|| std::env::var("HTTPS_PROXY").ok())
        .or_else(|| std::env::var("all_proxy").ok())
        .or_else(|| std::env::var("ALL_PROXY").ok())
        .or_else(|| std::env::var("http_proxy").ok())
        .or_else(|| std::env::var("HTTP_PROXY").ok());
    if let Some(url) = from_env {
        if !url.is_empty() {
            return Some((url, "env"));
        }
    }
    // 2. Probe common local proxy ports (Clash 7890, Surge 6152, SOCKS 1080)
    probe_local_proxy().map(|url| (url, "probe"))
}

/// Check if a proxy endpoint is actually reachable (TCP connect with 1s timeout).
pub(crate) async fn is_proxy_reachable(proxy_url: &str) -> bool {
    // Parse host:port from proxy URL like "http://127.0.0.1:7890"
    let addr = proxy_url
        .trim_start_matches("http://")
        .trim_start_matches("https://")
        .trim_start_matches("socks5://")
        .trim_start_matches("socks5h://")
        .trim_end_matches('/');
    matches!(
        tokio::time::timeout(
            std::time::Duration::from_secs(1),
            tokio::net::TcpStream::connect(addr),
        )
        .await,
        Ok(Ok(_))
    )
}

/// Build a reqwest Client with smart proxy handling.
///
/// Logic: if a proxy URL is found in env/login-shell, probe the proxy port first.
/// If reachable → use proxy; if not (VPN off) → bypass and connect directly.
/// This makes the app "just work" regardless of VPN state.
pub(crate) async fn build_smart_http_client(
    connect_timeout: std::time::Duration,
    request_timeout: std::time::Duration,
) -> reqwest::Client {
    // Reuse clients across calls — building a reqwest::Client (TLS + pool) on
    // every request is wasteful. Keyed by timeout + the resolved proxy so a
    // proxy change still yields a fresh client. Only the no-proxy client is
    // cached: when a proxy is configured we re-probe reachability each call to
    // honor VPN on/off (the "smart proxy" behavior).
    // 严格模式：不走“连不上就直连”的逻辑，按策略固定走代理（连不上则请求失败）
    if proxy_strict() {
        let builder = reqwest::Client::builder()
            .connect_timeout(connect_timeout)
            .timeout(request_timeout);
        return apply_proxy_policy(builder).build().unwrap_or_else(|_| {
            reqwest::Client::builder()
                .proxy(reqwest::Proxy::all(DEAD_PROXY).expect("固定地址可解析"))
                .build()
                .unwrap_or_default()
        });
    }

    let proxy_key = resolve_proxy_url().unwrap_or_default();
    let cache_key = format!(
        "{}|{}|{}",
        connect_timeout.as_millis(),
        request_timeout.as_millis(),
        proxy_key
    );
    static CLIENTS: std::sync::OnceLock<
        std::sync::Mutex<std::collections::HashMap<String, reqwest::Client>>,
    > = std::sync::OnceLock::new();
    if proxy_key.is_empty() {
        if let Some(c) = CLIENTS
            .get_or_init(|| std::sync::Mutex::new(std::collections::HashMap::new()))
            .lock()
            .unwrap()
            .get(&cache_key)
        {
            return c.clone();
        }
    }

    let mut builder = reqwest::Client::builder()
        .connect_timeout(connect_timeout)
        .timeout(request_timeout)
        .no_proxy(); // Disable automatic env proxy reading — we manage it ourselves

    if let Some(proxy_url) = resolve_proxy_url() {
        if is_proxy_reachable(&proxy_url).await {
            if let Ok(proxy) = reqwest::Proxy::all(&proxy_url) {
                eprintln!("Smart proxy: using configured proxy");
                builder = builder.proxy(proxy);
            }
        } else {
            eprintln!("Smart proxy: configured proxy unreachable, connecting directly");
        }
    }

    let client = builder.build().unwrap_or_else(|_| {
        reqwest::Client::builder()
            .no_proxy()
            .build()
            .unwrap_or_default()
    });
    if proxy_key.is_empty() {
        CLIENTS
            .get_or_init(|| std::sync::Mutex::new(std::collections::HashMap::new()))
            .lock()
            .unwrap()
            .insert(cache_key, client.clone());
    }
    client
}
