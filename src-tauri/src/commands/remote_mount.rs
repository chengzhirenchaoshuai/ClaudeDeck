//! 远程主机的目录映射：本机目录挂进了远端（如 Docker 容器的 bind mount）时，
//! 落在映射目录里的 `ssh://` 路径直接读写本机文件，不经 ssh——更快，文件面板也能改文件。
//!
//! 映射只是 ClaudeDeck 这边的登记，实际挂载要在远端（容器）配置好；登记了但本机目录不存在时，
//! 各处退回经 ssh 读取。
//!
//! 标了 `link_only` 的映射，本机目录在别的电脑上：只供前端换算会话里的路径，这里一律不映射到本机。

use super::remote::{native_path, parse_remote_uri, PathMount, RemoteHost, REMOTE_SCHEME};

/// 是否以 Windows 盘符开头（`C:`、`c:/`）
fn is_drive_path(p: &str) -> bool {
    let b = p.as_bytes();
    b.len() >= 2 && b[0].is_ascii_alphabetic() && b[1] == b':' && (b.len() == 2 || b[2] == b'/')
}

/// 规范化本机目录：反斜杠转正斜杠、去掉末尾斜杠；必须是盘符开头的绝对路径，且不含 `..`
pub(crate) fn normalize_local(p: &str) -> Option<String> {
    let s = p.trim().replace('\\', "/");
    let s = s.trim_end_matches('/');
    let ok = is_drive_path(s) && s.len() > 2 && !s.split('/').any(|seg| seg == "..");
    ok.then(|| s.to_string())
}

/// 规范化远端目录：Linux 必须以 `/` 开头（不能是根目录），Windows 必须以盘符开头；
/// 统一用正斜杠、去掉末尾斜杠，不含 `..`
pub(crate) fn normalize_remote(p: &str, linux: bool) -> Option<String> {
    let s = p.trim().replace('\\', "/");
    let s = s.trim_end_matches('/');
    let shape_ok = if linux { s.starts_with('/') && s.len() > 1 && !s.starts_with("//") } else { is_drive_path(s) && s.len() > 2 };
    (shape_ok && !s.split('/').any(|seg| seg == "..")).then(|| s.to_string())
}

/// `path` 是否落在 `prefix` 目录里（相等或以 `prefix/` 开头），返回剩余部分（不带开头的 `/`）
fn strip_dir_prefix<'a>(path: &'a str, prefix: &str, ignore_case: bool) -> Option<&'a str> {
    if path.len() < prefix.len() || !path.is_char_boundary(prefix.len()) {
        return None;
    }
    let (head, rest) = path.split_at(prefix.len());
    let same = if ignore_case { head.eq_ignore_ascii_case(prefix) || head.to_lowercase() == prefix.to_lowercase() } else { head == prefix };
    if !same {
        return None;
    }
    match rest {
        "" => Some(""),
        r if r.starts_with('/') => Some(&r[1..]),
        _ => None,
    }
}

/// 远端原生路径 → (所用的映射, 本机路径)。多条映射都匹配时取最长的那条；剩余部分含 `..`、
/// 或最长的那条是 `link_only` 时不映射。Linux 远端路径区分大小写，Windows 远端不区分。
fn match_local<'m>(mounts: &'m [PathMount], remote_native: &str, linux: bool) -> Option<(&'m PathMount, std::path::PathBuf)> {
    let path = remote_native.replace('\\', "/");
    let path = path.trim_end_matches('/');
    let (mount, rest) = mounts
        .iter()
        .filter_map(|m| strip_dir_prefix(path, &m.remote, !linux).map(|rest| (m, rest)))
        .max_by_key(|(m, _)| m.remote.len())?;
    if mount.link_only || rest.split('/').any(|seg| seg == "..") {
        return None;
    }
    let local = if rest.is_empty() { mount.local.clone() } else { format!("{}/{}", mount.local, rest) };
    Some((mount, std::path::PathBuf::from(local.replace('/', "\\"))))
}

/// 远端原生路径 → 本机路径，规则见 `match_local`（单测用）
#[cfg(test)]
fn map_to_local(mounts: &[PathMount], remote_native: &str, linux: bool) -> Option<std::path::PathBuf> {
    match_local(mounts, remote_native, linux).map(|(_, p)| p)
}

/// 本机路径 → 远端原生路径（本机路径不区分大小写）。文件树在本机读出来后，节点路径要转回远端路径
pub(crate) fn map_to_remote(mounts: &[PathMount], local: &str) -> Option<String> {
    let path = local.replace('\\', "/");
    let path = path.trim_end_matches('/');
    let (mount, rest) = mounts
        .iter()
        .filter(|m| !m.link_only)
        .filter_map(|m| strip_dir_prefix(path, &m.local, true).map(|rest| (m, rest)))
        .max_by_key(|(m, _)| m.local.len())?;
    Some(if rest.is_empty() { mount.remote.clone() } else { format!("{}/{}", mount.remote, rest) })
}

/// 远端原生路径拼成 `ssh://<主机>/<路径>`（与 remote.rs 的 to_uri 规则一致）
pub(crate) fn uri_for(host_id: &str, remote_native: &str) -> String {
    format!("{}{}/{}", REMOTE_SCHEME, host_id, remote_native.replace('\\', "/").trim_start_matches('/'))
}

/// `ssh://` 路径落在主机的映射目录里、且这条映射的本机目录存在时，返回（主机配置，本机路径）。
/// 本机目录不在（登记了但没挂载、移动硬盘没插）时返回 None，调用方退回经 ssh 处理；
/// 目录在、只是目标文件不存在时照常返回，由本机读取如实报"不存在"。
pub(crate) fn local_for_uri(uri: &str) -> Option<(RemoteHost, std::path::PathBuf)> {
    let (host_id, path) = parse_remote_uri(uri)?;
    let host = super::remote::find_host(&host_id).ok()?;
    let mounts = host.mounts.as_deref().filter(|m| !m.is_empty())?;
    let (mount, local) = match_local(mounts, &native_path(&path), host.is_linux())?;
    if !std::path::Path::new(&mount.local).is_dir() {
        return None;
    }
    Some((host, local))
}

/// 本机读出的文件树，节点路径换回 `ssh://` URI：前端照旧按远程路径处理（插入对话时给远端原生路径等）
pub(crate) fn remap_tree_paths(nodes: &mut [super::files::FileNode], host: &RemoteHost) {
    let mounts = host.mounts.as_deref().unwrap_or_default();
    for node in nodes {
        if let Some(remote) = map_to_remote(mounts, &node.path) {
            node.path = uri_for(&host.id, &remote);
        }
        if let Some(children) = node.children.as_mut() {
            remap_tree_paths(children, host);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn m(local: &str, remote: &str) -> PathMount {
        PathMount { local: local.into(), remote: remote.into(), link_only: false }
    }

    #[test]
    fn link_only_never_maps_to_local() {
        let link = PathMount { link_only: true, ..m("F:/AI/mywork", "/workspace/code") };
        assert_eq!(map_to_local(std::slice::from_ref(&link), "/workspace/code/a", true), None);
        assert_eq!(map_to_remote(std::slice::from_ref(&link), r"F:\AI\mywork\a"), None);
        // 套在普通映射里面的 link_only 目录也不读本机
        let mounts = [m("E:/ws", "/workspace"), link];
        assert_eq!(map_to_local(&mounts, "/workspace/code/a", true), None);
        assert_eq!(map_to_local(&mounts, "/workspace/b", true), Some(std::path::PathBuf::from(r"E:\ws\b")));
    }

    #[test]
    fn normalize_paths() {
        assert_eq!(normalize_local(r"F:\AI\mywork\").as_deref(), Some("F:/AI/mywork"));
        assert_eq!(normalize_local("F:/AI/mywork/"), Some("F:/AI/mywork".into()));
        assert_eq!(normalize_local("F:"), None);
        assert_eq!(normalize_local("/home/me"), None);
        assert_eq!(normalize_local(r"F:\a\..\b"), None);

        assert_eq!(normalize_remote("/workspace/code/", true).as_deref(), Some("/workspace/code"));
        assert_eq!(normalize_remote("/", true), None);
        assert_eq!(normalize_remote("workspace/code", true), None);
        assert_eq!(normalize_remote(r"C:\Users\me\", false).as_deref(), Some("C:/Users/me"));
        assert_eq!(normalize_remote("/workspace", false), None);
        assert_eq!(normalize_remote("/a/../b", true), None);
    }

    #[test]
    fn linux_remote_maps_case_sensitively() {
        let mounts = [m("F:/AI/mywork", "/workspace/code")];
        assert_eq!(
            map_to_local(&mounts, "/workspace/code/ClaudeDock/src", true),
            Some(std::path::PathBuf::from(r"F:\AI\mywork\ClaudeDock\src"))
        );
        assert_eq!(map_to_local(&mounts, "/workspace/code", true), Some(std::path::PathBuf::from(r"F:\AI\mywork")));
        // 只是前缀相同的兄弟目录、大小写不同、含 .. 的都不映射
        assert_eq!(map_to_local(&mounts, "/workspace/codex/a", true), None);
        assert_eq!(map_to_local(&mounts, "/workspace/Code/a", true), None);
        assert_eq!(map_to_local(&mounts, "/workspace/code/../etc", true), None);
    }

    #[test]
    fn windows_remote_ignores_case_and_longest_mount_wins() {
        let mounts = [m("F:/AI", "D:/share"), m("E:/proj", "D:/share/proj")];
        assert_eq!(map_to_local(&mounts, r"d:\SHARE\x.txt", false), Some(std::path::PathBuf::from(r"F:\AI\x.txt")));
        assert_eq!(map_to_local(&mounts, "D:/share/proj/y", false), Some(std::path::PathBuf::from(r"E:\proj\y")));
    }

    #[test]
    fn local_back_to_remote() {
        let mounts = [m("F:/AI/mywork", "/workspace/code")];
        assert_eq!(map_to_remote(&mounts, r"f:\ai\MyWork\ClaudeDock\a b.ts").as_deref(), Some("/workspace/code/ClaudeDock/a b.ts"));
        assert_eq!(map_to_remote(&mounts, r"F:\AI\mywork").as_deref(), Some("/workspace/code"));
        assert_eq!(map_to_remote(&mounts, r"F:\AI\myworkX\a"), None);
        assert_eq!(uri_for("gc", "/workspace/code/a"), "ssh://gc/workspace/code/a");
        assert_eq!(uri_for("w", r"C:\x\y"), "ssh://w/C:/x/y");
    }

    #[test]
    fn non_ascii_prefix_is_safe() {
        // 前缀长度落在多字节字符中间时不能 panic
        let mounts = [m("F:/AI/中文", "/workspace/中文")];
        assert_eq!(map_to_local(&mounts, "/workspace/中", true), None);
        assert_eq!(map_to_local(&mounts, "/workspace/中文/a", true), Some(std::path::PathBuf::from(r"F:\AI\中文\a")));
    }
}
