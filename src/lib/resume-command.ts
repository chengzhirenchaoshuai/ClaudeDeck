import type { SessionListItem } from './tauri-bridge';
import { isLinuxHost, remoteHostOf, remoteNativePath } from './remote';

/**
 * 在终端里恢复该会话的命令。
 * 旧版本创建的会话被标记为 SDK 入口（sdk-cli），claude 的 /resume 选择器会隐藏这类会话，
 * 只能按会话 ID 恢复；新会话也可以用它一步进入原目录并恢复（会话按目录存放，必须先进入原目录）。
 * 远程会话需要先 ssh 登录到对应主机，再在远端终端里执行：Linux 主机给 sh 语法，其余给 PowerShell 语法。
 */
export function buildResumeCommand(session: SessionListItem): string {
  // 远程会话去掉 ssh://<主机>/ 前缀得到远端目录，本机会话直接用 project
  const dir = remoteNativePath(session.project);
  if (isLinuxHost(session.host ?? remoteHostOf(session.project))) {
    // POSIX 单引号里没有转义，' 要写成 '\''
    return `cd '${dir.replace(/'/g, "'\\''")}' && claude --resume ${session.id}`;
  }
  return `Set-Location -LiteralPath '${dir.replace(/'/g, "''")}'; claude --resume ${session.id}`;
}
