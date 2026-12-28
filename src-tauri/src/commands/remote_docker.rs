//! 容器主机的 docker 直连：主机配置 `transport` 为 `docker` 时，不经 ssh，用本机的 docker 客户端
//! （`docker exec`）在容器里运行同一套远端命令。只支持 Linux 容器。
//!
//! 约定：
//! - 项目路径仍是 `ssh://<主机 id>/<路径>`：它只是内部的环境标识，与连接方式无关，
//!   同一台主机在 ssh 和 docker 之间切换后，历史会话、归档、备注都不变。
//! - 必须指定容器用户：不带 `-u` 时用镜像的默认用户，常常是 root，读不到登录信息，
//!   还会在挂载目录里留下 root 属主的文件。
//! - `docker exec` 不经过登录，PATH 只有镜像里写的那些，所以命令交给该用户的登录 shell 执行，见 `LAUNCHER`。
//! - 容器没运行、docker 连不上时只报错：不自动启动容器，更不退回本机或 ssh。

use serde::Serialize;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;
use tokio::process::Command;

use super::remote::RemoteHost;
use crate::errors::err_detail;

const NO_WINDOW: u32 = 0x08000000;

/// 在容器里找到用户的登录 shell，用它执行 `$0` 里的命令，效果与 ssh 登录后执行命令一致：
/// 加载 profile（PATH 等）、起始目录为用户主目录。`nologin` 这类不能执行命令的 shell 换成 /bin/sh。
/// 最后一路 exec，stdin 和退出码直接属于 claude。
const LAUNCHER: &str = r#"s=$(getent passwd "$(id -u)" 2>/dev/null | cut -d: -f7)
case $s in */bash|*/zsh|*/sh|*/dash|*/ash|*/ksh|*/fish) ;; *) s=/bin/sh;; esac
[ -x "$s" ] || s=/bin/sh
export SHELL="$s" USER="$(id -un)" LOGNAME="$(id -un)"
cd "$HOME" 2>/dev/null || cd /
exec "$s" -lc "$0"
"#;

/// 从 stdin 读指定字节数写成文件。按字节数读取，不依赖 stdin 关闭；写完核对大小，不完整算失败
const RECEIVE_FILE: &str = r#"head -c "$1" > "$2" && [ "$(wc -c < "$2")" -eq "$1" ]"#;

fn trimmed(v: &Option<String>) -> &str {
    v.as_deref().map(str::trim).unwrap_or("")
}

/// 容器名（或 ID）：docker 只允许字母、数字、`_` `.` `-`，且以字母或数字开头，不会被当成选项
fn valid_container(name: &str) -> bool {
    name.starts_with(|c: char| c.is_ascii_alphanumeric())
        && name.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '-'))
}

/// 容器用户：用户名、uid，或 `用户:组`
fn valid_user(user: &str) -> bool {
    user.starts_with(|c: char| c.is_ascii_alphanumeric() || c == '_')
        && user.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '-' | ':'))
}

/// 校验并规范化 docker 主机的配置，保存主机时调用
pub(super) fn normalize_host(host: &mut RemoteHost) -> Result<(), String> {
    let container = trimmed(&host.container).to_string();
    if !valid_container(&container) {
        return Err(err_code!("container_invalid"));
    }
    let user = trimmed(&host.container_user).to_string();
    if !valid_user(&user) {
        return Err(err_code!("container_user_invalid"));
    }
    host.docker_path = check_docker_path(host.docker_path.as_deref())?;
    host.container = Some(container);
    host.container_user = Some(user);
    host.kind = Some("container".to_string());
    host.platform = Some("linux".to_string());
    Ok(())
}

/// 手动填写的 docker.exe 路径：空白视为没填；必须是存在的 docker.exe，它会被直接执行
fn check_docker_path(path: Option<&str>) -> Result<Option<String>, String> {
    let Some(p) = path.map(str::trim).filter(|p| !p.is_empty()) else { return Ok(None) };
    let file = Path::new(p);
    let named_docker = file.file_name().is_some_and(|n| n.eq_ignore_ascii_case("docker.exe"));
    if !file.is_absolute() || !named_docker || !file.is_file() {
        return Err(err_detail(err_code!("docker_path_invalid"), p));
    }
    Ok(Some(p.to_string()))
}

/// 没有手动指定时依次找 PATH 和 Docker Desktop 的默认安装位置；都没有就返回 `docker`，由启动失败来报错
fn find_docker() -> PathBuf {
    let from_path = std::env::var_os("PATH")
        .map(|p| std::env::split_paths(&p).map(|d| d.join("docker.exe")).collect::<Vec<_>>())
        .unwrap_or_default();
    let installed = [("ProgramFiles", r"Docker\Docker"), ("LOCALAPPDATA", r"Programs\DockerDesktop")]
        .into_iter()
        .filter_map(|(var, dir)| {
            std::env::var_os(var).map(|root| Path::new(&root).join(dir).join(r"resources\bin\docker.exe"))
        });
    from_path.into_iter().chain(installed).find(|p| p.is_file()).unwrap_or_else(|| PathBuf::from("docker"))
}

pub(super) fn docker_program(docker_path: Option<&str>) -> PathBuf {
    match docker_path.map(str::trim).filter(|p| !p.is_empty()) {
        Some(p) => PathBuf::from(p),
        None => find_docker(),
    }
}

fn docker(docker_path: Option<&str>) -> Command {
    let mut cmd = Command::new(docker_program(docker_path));
    cmd.creation_flags(NO_WINDOW);
    cmd
}

/// `docker` 之后的参数：在容器里以指定用户的登录 shell 执行 `remote_cmd`。
/// 启动段先编码，参数里就没有换行和分号（Windows Terminal 会把分号当成命令分隔符）
pub(super) fn exec_args(host: &RemoteHost, flags: &str, remote_cmd: &str) -> Vec<String> {
    use base64::{engine::general_purpose::STANDARD, Engine as _};
    let launcher = format!("eval \"$(printf %s {} | base64 -d)\"", STANDARD.encode(LAUNCHER));
    ["exec", flags, "-u", trimmed(&host.container_user), trimmed(&host.container), "sh", "-c", &launcher, remote_cmd]
        .map(str::to_string)
        .to_vec()
}

/// 在容器里执行一条远端命令，stdin 接通
pub(super) fn exec_command(host: &RemoteHost, remote_cmd: &str) -> Command {
    let mut cmd = docker(host.docker_path.as_deref());
    cmd.args(exec_args(host, "-i", remote_cmd));
    cmd
}

/// 下载容器里的文件。`-L`：符号链接取它指向的文件，与 scp 一致
pub(super) fn download_command(host: &RemoteHost, remote_path: &str, local: &Path) -> Command {
    let mut cmd = docker(host.docker_path.as_deref());
    cmd.args(["cp", "-L"]).arg(format!("{}:{}", trimmed(&host.container), remote_path)).arg(local);
    cmd
}

/// 上传文件。不用 `docker cp`：它写进容器的文件不属于会话用户
pub(super) fn upload_command(host: &RemoteHost, local: &Path, remote_path: &str) -> std::io::Result<Command> {
    let file = std::fs::File::open(local)?;
    let size = file.metadata()?.len().to_string();
    let mut cmd = docker(host.docker_path.as_deref());
    cmd.args(["exec", "-i", "-u", trimmed(&host.container_user), trimmed(&host.container)])
        .args(["sh", "-c", RECEIVE_FILE, "sh", &size, remote_path])
        .stdin(Stdio::from(file));
    Ok(cmd)
}

/// 运行一条 docker 管理命令，返回标准输出；失败时报错带上 docker 的原始 stderr
async fn run_docker(docker_path: Option<&str>, args: &[&str]) -> Result<String, String> {
    let output = tokio::time::timeout(
        Duration::from_secs(15),
        docker(docker_path).args(args).stdin(Stdio::null()).kill_on_drop(true).output(),
    )
    .await
    .map_err(|_| err_code!("docker_timeout"))?
    .map_err(|e| err_detail(err_code!("docker_spawn"), e))?;
    if !output.status.success() {
        return Err(err_detail(err_code!("docker_failed"), String::from_utf8_lossy(&output.stderr).trim()));
    }
    Ok(String::from_utf8_lossy(&output.stdout).to_string())
}

/// 测试连接的第一步：docker 可用，且容器正在运行
pub(super) async fn check_running(host: &RemoteHost) -> Result<(), String> {
    let args = ["inspect", "--type", "container", "-f", "{{.State.Status}}", trimmed(&host.container)];
    let status = run_docker(host.docker_path.as_deref(), &args).await?;
    match status.trim() {
        "running" => Ok(()),
        other => Err(err_code!("container_not_running", other)),
    }
}

#[derive(Debug, PartialEq, Serialize)]
pub struct DockerContainer {
    name: String,
    image: String,
    /// docker 的原始状态：running / exited / paused 等
    state: String,
}

fn parse_containers(stdout: &str) -> Vec<DockerContainer> {
    stdout
        .lines()
        .filter_map(|line| {
            let mut f = line.trim().split('\t');
            let (name, image, state) = (f.next()?, f.next()?, f.next()?);
            Some(DockerContainer { name: name.to_string(), image: image.to_string(), state: state.to_string() })
        })
        .collect()
}

/// 列出本机的容器（含未运行的），供添加主机时选择
#[tauri::command]
pub async fn list_docker_containers(docker_path: Option<String>) -> Result<Vec<DockerContainer>, String> {
    let docker_path = check_docker_path(docker_path.as_deref())?;
    let args = ["ps", "-a", "--format", "{{.Names}}\t{{.Image}}\t{{.State}}"];
    Ok(parse_containers(&run_docker(docker_path.as_deref(), &args).await?))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn host() -> RemoteHost {
        RemoteHost {
            id: "gc".into(),
            transport: Some("docker".into()),
            container: Some(" goldcage ".into()),
            container_user: Some("abc".into()),
            ..Default::default()
        }
    }

    fn args_of(cmd: &Command) -> Vec<String> {
        cmd.as_std().get_args().map(|a| a.to_string_lossy().to_string()).collect()
    }

    #[test]
    fn exec_always_sets_user_and_keeps_command_last() {
        let args = args_of(&exec_command(&host(), "uname -s"));
        assert_eq!(args[..7], ["exec", "-i", "-u", "abc", "goldcage", "sh", "-c"]);
        assert_eq!(args.last().unwrap(), "uname -s");
        // 启动段里不能有换行和分号
        assert!(!args[7].contains(['\n', ';']));
    }

    #[test]
    fn normalize_fixes_kind_and_platform() {
        let mut h = host();
        normalize_host(&mut h).unwrap();
        assert_eq!(h.container.as_deref(), Some("goldcage"));
        assert_eq!((h.kind.as_deref(), h.platform.as_deref()), (Some("container"), Some("linux")));
    }

    #[test]
    fn normalize_rejects_bad_values() {
        for bad in ["", "--privileged", "a b", "a;b"] {
            let mut h = RemoteHost { container: Some(bad.into()), ..host() };
            assert_eq!(normalize_host(&mut h).unwrap_err(), "ERR:container_invalid", "{bad}");
        }
        for bad in ["", "-u", "a b"] {
            let mut h = RemoteHost { container_user: Some(bad.into()), ..host() };
            assert_eq!(normalize_host(&mut h).unwrap_err(), "ERR:container_user_invalid", "{bad}");
        }
        let mut h = RemoteHost { docker_path: Some(r"C:\Windows\System32\cmd.exe".into()), ..host() };
        assert!(normalize_host(&mut h).unwrap_err().starts_with("ERR:docker_path_invalid"));
    }

    #[test]
    fn download_and_upload_args() {
        let args = args_of(&download_command(&host(), "/a b/中.txt", Path::new(r"C:\t\x")));
        assert_eq!(args, ["cp", "-L", "goldcage:/a b/中.txt", r"C:\t\x"]);

        let local = std::env::temp_dir().join(format!("cd-docker-{}", uuid::Uuid::new_v4()));
        std::fs::write(&local, b"12345").unwrap();
        let args = args_of(&upload_command(&host(), &local, "/p/a.png").unwrap());
        std::fs::remove_file(&local).ok();
        assert_eq!(args[..5], ["exec", "-i", "-u", "abc", "goldcage"]);
        assert_eq!(args[8..], ["sh", "5", "/p/a.png"]);
    }

    #[test]
    fn parses_container_list() {
        let list = parse_containers("gc\tlsio/webtop:latest\trunning\n\nold\talpine\texited\r\n");
        assert_eq!(list.len(), 2);
        assert_eq!((list[1].name.as_str(), list[1].state.as_str()), ("old", "exited"));
    }
}
