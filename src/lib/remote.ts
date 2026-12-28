import { useSettingsStore } from '../stores/settingsStore';
import { useSessionStore } from '../stores/sessionStore';
import { useChatStore } from '../stores/chatStore';
import { useAgentStore } from '../stores/agentStore';
import { localToRemote, remoteToLocal } from './remote-mount';
import { LOCAL_ENV } from './run-env';

export { LOCAL_ENV };

/**
 * 拼出远程项目 URI：ssh://<主机>/<远端路径>，路径为空返回空串。
 * URI 里的路径不带开头的 `/`：`C:/a` 是 Windows 路径，`workspace/a` 表示 Linux 的 `/workspace/a`
 * （规则与后端 remote.rs 的 native_path 一致）。
 */
export function remoteUri(hostId: string, remotePath: string): string {
  const cleaned = remotePath.trim().replace(/\\/g, '/').replace(/^\/+/, '');
  return cleaned ? `ssh://${hostId}/${cleaned}` : '';
}

/** 是否以 Windows 盘符开头（C:、C:/、C:\） */
function isDrivePath(p: string): boolean {
  return /^[a-zA-Z]:([/\\]|$)/.test(p);
}

/**
 * 远程 URI → 远端 claude 看到的原生路径：ssh://<主机>/C:/a/b → C:\a\b，
 * ssh://<主机>/workspace/a → /workspace/a。非远程路径原样返回。
 */
export function remoteNativePath(uri: string): string {
  const match = uri.match(/^ssh:\/\/[^/]+\/(.+)$/);
  if (!match) return uri;
  const p = match[1].replace(/^\/+/, '');
  return isDrivePath(p) ? p.replace(/\//g, '\\') : `/${p}`;
}

/** 远程 URI 的主机 id；不是远程路径返回 undefined */
export function remoteHostOf(uri: string): string | undefined {
  return uri.match(/^ssh:\/\/([^/]+)\//)?.[1];
}

/** 远程主机是不是 Linux（按主机配置的 platform，没识别过的按 Windows 处理） */
export function isLinuxHost(hostId: string | undefined): boolean {
  if (!hostId) return false;
  return useSessionStore.getState().remoteHosts.find((h) => h.id === hostId)?.platform === 'linux';
}

/**
 * 远程路径是否落在主机的目录映射里（本机已挂进远端）：这样的文件由本机直接读写，
 * 文件面板可以新建、重命名、删除、编辑。本机目录是否真的存在由后端再查，不在时写操作会报错。
 */
export function isMountedRemotePath(uri: string | null | undefined): boolean {
  return mountedLocalPath(uri) !== null;
}

/** 远程路径按目录映射对应的本机路径；不在映射里（或本机目录在别的电脑上）返回 null */
export function mountedLocalPath(uri: string | null | undefined): string | null {
  const hostId = uri ? remoteHostOf(uri) : undefined;
  if (!hostId) return null;
  const host = useSessionStore.getState().remoteHosts.find((h) => h.id === hostId);
  if (!host?.mounts?.length) return null;
  return remoteToLocal(host.mounts, remoteNativePath(uri!), host.platform === 'linux');
}

/**
 * Linux 主机的会话里出现的 Windows 盘符路径，按目录映射换算成 ssh:// 路径；不在映射里返回 null。
 * Windows 主机不换算：盘符路径就是远端自己的路径。
 */
export function mapDrivePath(path: string, hostId: string | undefined): string | null {
  if (!hostId || !isDrivePath(path) || !isLinuxHost(hostId)) return null;
  const mounts = useSessionStore.getState().remoteHosts.find((h) => h.id === hostId)?.mounts;
  const remote = localToRemote(mounts, path);
  return remote ? remoteUri(hostId, remote) : null;
}

/**
 * 会话里点到的文件路径。当前处于远程项目（工作目录为 ssh://<主机>/...）时，
 * 远端 claude 给出的绝对路径（如 C:\x\y.ts、Linux 上的 /workspace/y.ts）要转成 ssh:// 走远程读取，
 * 否则会被当成本机路径——读不到，或者读到本机上恰好同名的另一个文件。
 * Linux 主机上出现的 Windows 盘符路径（F:\x）说的是宿主机上的文件：落在目录映射里时换算成远端路径。
 * 以 / 开头的路径只在 Linux 主机上这样转：Windows 远端不会给出这种路径。
 */
export function toSessionFilePath(path: string): string {
  if (path.startsWith('ssh://')) return path;
  const host = remoteHostOf(useSettingsStore.getState().workingDirectory || '');
  if (!host) return path;
  const mapped = mapDrivePath(path, host);
  if (mapped) return mapped;
  if (/^[a-zA-Z]:[/\\]/.test(path)) return `ssh://${host}/${path.replace(/\\/g, '/')}`;
  if (path.startsWith('/') && !path.startsWith('//') && isLinuxHost(host)) {
    return `ssh://${host}/${path.replace(/^\/+/, '')}`;
  }
  return path;
}

/**
 * 会话里的文件能否交给本机程序打开、在资源管理器中定位。远程会话的文件在远端：
 * 原样传 C:\x 会打开本机上同路径的另一个文件，传 ssh:// 会被 Windows 当成协议链接。
 */
export function isLocalSessionFile(path: string): boolean {
  return !toSessionFilePath(path).startsWith('ssh://');
}

/** 保存当前标签的对话与 Agent 状态，切走后回来仍能恢复 */
function saveCurrentTab() {
  const currentTabId = useSessionStore.getState().selectedSessionId;
  if (currentTabId) {
    useChatStore.getState().ensureTab(currentTabId);
    useAgentStore.getState().saveToCache(currentTabId);
  }
}

/**
 * 切换环境（直装 / 容器 / 远程主机）：保存当前标签状态，取消选中会话，换成目标环境自己的设置。
 * 必须先取消选中再换设置：权限模式一变就会同步给选中会话的进程，那个进程还属于上一个环境。
 */
export function switchEnv(env: string) {
  if (useSettingsStore.getState().activeEnv === env) return;
  saveCurrentTab();
  const lastSessionId = useSessionStore.getState().selectedSessionId;
  useSessionStore.getState().setSelectedSession(null);
  // Ctrl+Tab 只在当前环境内切换：不留下上一个环境的会话
  useSessionStore.setState({ previousSessionId: null });
  useSettingsStore.getState().setActiveEnv(env, lastSessionId);
  // 远程会话没有实时同步，进入远程环境时刷新一次
  if (env !== LOCAL_ENV) useSessionStore.getState().fetchRemoteSessions();
}

/** 切换到指定远程主机，并在其目录下新建一个草稿对话 */
export function startRemoteProject(hostId: string, remotePath: string) {
  const uri = remoteUri(hostId, remotePath);
  if (!uri) return;
  // 已在该环境时 switchEnv 不会保存当前标签，这里补一次
  saveCurrentTab();
  switchEnv(hostId);
  useSettingsStore.getState().setWorkingDirectory(uri);
  const draftId = `draft_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  useChatStore.getState().ensureTab(draftId);
  useChatStore.getState().resetTab(draftId);
  useSessionStore.getState().addDraftSession(draftId, uri);
}
