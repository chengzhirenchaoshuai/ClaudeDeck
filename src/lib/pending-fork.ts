// 回退后分叉新会话：新进程已启动、但 CLI 还没确认新会话（没有 system/init）时的状态。
// 这期间进程退出（启动失败、被终止），新会话并不存在，要退回到“已回退、等待发送”的状态，
// 否则原会话会丢失，下一条消息会在没有历史的新会话里开始。
import { useChatStore, type SessionMeta } from '../stores/chatStore';
import { useSessionStore } from '../stores/sessionStore';
import { bridge } from './tauri-bridge';
import { releaseStreamListener } from './stream-listeners';

/** 尚未落定的回退：已回退还没发送，或已发送但新会话还没确认 */
export function pendingRewindOf(meta: SessionMeta): { id: string; resumeAt?: string } | undefined {
  if (meta.forkFrom) return meta.forkFrom;
  return meta.rewoundFromSessionId
    ? { id: meta.rewoundFromSessionId, resumeAt: meta.resumeAtUuid }
    : undefined;
}

/** 新会话没有建立成功：恢复原会话和回退点，供下一次启动重新分叉。没有未确认的分叉时不做任何事 */
export function restorePendingFork(tabId: string): void {
  const forkFrom = useChatStore.getState().getTab(tabId)?.sessionMeta.forkFrom;
  if (!forkFrom) return;
  useChatStore.getState().setSessionMeta(tabId, {
    sessionId: forkFrom.resumeAt ? forkFrom.id : undefined,
    resumeAtUuid: forkFrom.resumeAt,
    rewoundFromSessionId: forkFrom.id,
    forkFrom: undefined,
  });
}

/** 终止还没确认的分叉：先断开监听（迟到的 init 不能再触发切换），再恢复原会话并结束进程 */
export async function abortPendingFork(tabId: string, stdinId: string | undefined): Promise<void> {
  if (stdinId) {
    releaseStreamListener(stdinId);
    useSessionStore.getState().unregisterStdinTab(stdinId);
    useChatStore.getState().setSessionMeta(tabId, { stdinId: undefined });
  }
  restorePendingFork(tabId);
  if (stdinId) await bridge.killSession(stdinId).catch(() => {});
}

/**
 * 隐藏被新分支替换的旧分支（JSONL 保留以便恢复），然后刷新列表。
 * 隐藏名单在会话所在主机的 CLI 配置目录：远程会话经 ssh 写到远端，偶尔连不上时重试一次。
 * 隐藏失败也照样刷新，保证新会话出现在列表里。
 */
export async function hideSupersededSession(
  forkFrom: { id: string; host?: string },
  retryDelayMs = 3000,
): Promise<void> {
  const { id, host } = forkFrom;
  const hide = () => (host ? bridge.hideRemoteSession(host, id) : bridge.hideSession(id));
  try {
    await hide().catch(async () => {
      await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
      await hide();
    });
  } catch (error) {
    console.warn('[ClaudeDeck:rewind] failed to hide superseded session:', error);
  }
  await useSessionStore.getState().fetchSessions();
  if (host) await useSessionStore.getState().fetchRemoteSessions();
}
