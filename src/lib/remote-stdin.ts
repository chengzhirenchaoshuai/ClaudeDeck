/**
 * 哪些 CLI 进程（按 stdinId）跑在远程主机上。
 * 后台标签页的 stderr 要按远端原因给提示，但标签页本身不记项目目录：新建的远程会话在列表刷新前
 * 也查不到所属项目。所以在启动进程时（bridge.startSession）按 cwd 记下来，进程退出时删掉。
 * 记录同时存进 sessionStorage：页面刷新后后端进程还在，重新接上时仍认得出哪些是远程的；应用重启后清空。
 * 不引用 tauri-bridge，避免循环依赖。
 */
import { forgetStdinSource } from './cli-source';
import { explainRemoteError, type RemoteErrorKey } from './remote-error';

const STORAGE_KEY = 'claudedeck_remote_stdins';

function loadSaved(): Set<string> {
  try {
    const ids = JSON.parse(sessionStorage.getItem(STORAGE_KEY) || '[]');
    return new Set(Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : []);
  } catch {
    // 测试环境没有 sessionStorage，或内容损坏
    return new Set();
  }
}

function save(): void {
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify([...remoteStdins]));
  } catch { /* 存不下时只影响刷新后的原因提示 */ }
}

const remoteStdins = loadSaved();
/** 每个进程已经提示过的原因：PowerShell 一条报错分好几行，同一原因只提示一次 */
const hintedByStdin = new Map<string, Set<RemoteErrorKey>>();

export function markRemoteStdin(stdinId: string | undefined, cwd: string | undefined): void {
  if (stdinId && cwd?.startsWith('ssh://') && !remoteStdins.has(stdinId)) {
    remoteStdins.add(stdinId);
    save();
  }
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

/** 进程退出时调用：清掉远程标记、来源和提示记录 */
export function forgetRemoteStdin(stdinId: string | undefined): void {
  if (!stdinId) return;
  forgetStdinSource(stdinId);
  if (remoteStdins.delete(stdinId)) save();
  hintedByStdin.delete(stdinId);
}
