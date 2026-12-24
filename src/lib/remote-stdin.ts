/**
 * 哪些 CLI 进程（按 stdinId）跑在远程主机上。
 * 后台标签页的 stderr 要按远端原因给提示，但标签页本身不记项目目录：新建的远程会话在列表刷新前
 * 也查不到所属项目。所以在启动进程时（bridge.startSession）按 cwd 记下来，进程退出时删掉。
 * 不引用 tauri-bridge，避免循环依赖。
 */
import { explainRemoteError, type RemoteErrorKey } from './remote-error';

const remoteStdins = new Set<string>();
/** 每个进程已经提示过的原因：PowerShell 一条报错分好几行，同一原因只提示一次 */
const hintedByStdin = new Map<string, Set<RemoteErrorKey>>();

export function markRemoteStdin(stdinId: string | undefined, cwd: string | undefined): void {
  if (stdinId && cwd?.startsWith('ssh://')) remoteStdins.add(stdinId);
}

export function isRemoteStdin(stdinId: string | undefined): boolean {
  return !!stdinId && remoteStdins.has(stdinId);
}

/** 远程进程的一行 stderr 认得出原因、且这个进程还没提示过这个原因时返回词条 key */
export function remoteHintOnce(stdinId: string, line: string): RemoteErrorKey | null {
  if (!isRemoteStdin(stdinId)) return null;
  const key = explainRemoteError(line, { launch: true });
  if (!key) return null;
  const hinted = hintedByStdin.get(stdinId) ?? new Set<RemoteErrorKey>();
  if (hinted.has(key)) return null;
  hinted.add(key);
  hintedByStdin.set(stdinId, hinted);
  return key;
}

/** 进程退出时调用：清掉远程标记和提示记录 */
export function forgetRemoteStdin(stdinId: string | undefined): void {
  if (!stdinId) return;
  remoteStdins.delete(stdinId);
  hintedByStdin.delete(stdinId);
}
