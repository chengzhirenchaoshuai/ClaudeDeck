import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.stubGlobal('sessionStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });
vi.stubGlobal('window', {});

const { useChatStore } = await import('../../stores/chatStore');
const { useSessionStore } = await import('../../stores/sessionStore');
const { bridge } = await import('../tauri-bridge');
const { isSessionLocked, isDiskStale } = await import('../rewind-lock');
const { pendingRewindOf, restorePendingFork, hideSupersededSession } = await import('../pending-fork');

const TAB = 'pending_fork_tab';
const meta = () => useChatStore.getState().getTab(TAB)!.sessionMeta;

describe('分叉没有建成时恢复原会话', () => {
  beforeEach(() => {
    useChatStore.getState().ensureTab(TAB);
    useChatStore.getState().resetTab(TAB);
  });

  it('恢复会话 ID 和回退点，下次启动仍能分叉', () => {
    useChatStore.getState().setSessionMeta(TAB, { sessionId: 'old', forkFrom: { id: 'old', resumeAt: 'a1' } });
    restorePendingFork(TAB);
    expect(meta()).toMatchObject({ sessionId: 'old', resumeAtUuid: 'a1', rewoundFromSessionId: 'old' });
    expect(meta().forkFrom).toBeUndefined();
    expect(pendingRewindOf(meta())).toEqual({ id: 'old', resumeAt: 'a1' });
  });

  it('回退到第一轮时不续接，但记住旧分支', () => {
    useChatStore.getState().setSessionMeta(TAB, { sessionId: 'desk_1', forkFrom: { id: 'old' } });
    restorePendingFork(TAB);
    expect(meta().sessionId).toBeUndefined();
    expect(meta().rewoundFromSessionId).toBe('old');
  });

  it('没有未确认的分叉时不改动', () => {
    useChatStore.getState().setSessionMeta(TAB, { sessionId: 'new' });
    restorePendingFork(TAB);
    expect(meta().sessionId).toBe('new');
  });
});

it('切换中只读；恢复后可操作，但磁盘内容仍不能覆盖界面', () => {
  useChatStore.getState().resetTab(TAB);
  useChatStore.getState().setSessionMeta(TAB, { forkFrom: { id: 'old', resumeAt: 'a1' } });
  expect(isSessionLocked(TAB)).toBe(true);
  restorePendingFork(TAB);
  expect(isSessionLocked(TAB)).toBe(false);
  expect(isDiskStale(TAB)).toBe(true);
});

it('隐藏旧分支失败会重试一次，仍失败也要刷新列表', async () => {
  const hide = vi.spyOn(bridge, 'hideRemoteSession').mockRejectedValue('ssh');
  const fetchSessions = vi.fn().mockResolvedValue(undefined);
  const fetchRemoteSessions = vi.fn().mockResolvedValue(undefined);
  useSessionStore.setState({ fetchSessions, fetchRemoteSessions });
  await hideSupersededSession({ id: 'old', host: 'h' }, 0);
  expect(hide).toHaveBeenCalledTimes(2);
  expect(fetchSessions).toHaveBeenCalled();
  expect(fetchRemoteSessions).toHaveBeenCalled();
});
