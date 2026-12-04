/**
 * useRewind — orchestration hook for the Rewind feature.
 * Manages turn parsing, kill-process, message truncation, code restore,
 * and summarization. Uses CLI native checkpoint system for file restoration.
 *
 * 5 actions after selecting a turn:
 *   1. Restore code and conversation — revert both
 *   2. Restore conversation only — keep code, rewind messages
 *   3. Restore code only — keep conversation, revert files
 *   4. Summarize from here — compress messages after selected point
 *   5. Cancel
 */
import { useMemo, useCallback } from 'react';
import { useChatStore, useActiveTab, generateMessageId, type TabSession } from '../stores/chatStore';
import { useSessionStore } from '../stores/sessionStore';
import { useSettingsStore } from '../stores/settingsStore';
import { bridge } from '../lib/tauri-bridge';
import { releaseStreamListener } from '../lib/stream-listeners';
import { parseTurns, type Turn } from '../lib/turns';
import { resolveResumeAt, resolveResumeAtForLatest, recordUuidOf, hasRecordUuid } from '../lib/rewind-point';
import { pendingRewindOf, restorePendingFork } from '../lib/pending-fork';
import { t } from '../lib/i18n';
import { showToast } from '../components/shared/Toast';
import { beginRewind, endRewind, useIsSessionLocked } from '../lib/rewind-lock';

export type RewindAction = 'restore_all' | 'restore_conversation' | 'restore_code' | 'summarize';

/**
 * Restore files to a CLI checkpoint via bridge.rewindFiles().
 * Returns true if files were restored, false if no checkpoint available.
 */
async function restoreFilesViaCheckpoint(turn: Turn, tabState: TabSession, cwd: string | null): Promise<boolean> {
  if (!turn.checkpointUuid) return false;

  const stdinId = tabState.sessionMeta.stdinId;
  const sessionId = tabState.sessionMeta.sessionId;
  if (!sessionId || !cwd) return false;

  try {
    // Primary: SDK control protocol via stdin (fast, in-process)
    // Fallback: spawn new CLI process (slow, full initialization)
    await bridge.rewindFiles(stdinId || '', turn.checkpointUuid, sessionId, cwd);
    return true;
  } catch (err) {
    console.error('[rewind] rewindFiles failed:', err);
    return false;
  }
}

export function useRewind() {
  const messages = useActiveTab((t) => t.messages);
  const sessionStatus = useActiveTab((t) => t.sessionStatus);
  const locked = useIsSessionLocked(useSessionStore((s) => s.selectedSessionId));

  const turns = useMemo(() => parseTurns(messages), [messages]);

  /** Button visible as long as there are user messages */
  const showRewind = turns.length >= 1;
  /** Button enabled when there is at least 1 turn, not running and not already rewinding */
  const canRewind = turns.length >= 1 && sessionStatus !== 'running' && !locked;

  /** 结束该标签页的 CLI 进程并清理监听（按 tabId 取，回退途中切换标签页也不会结束错进程） */
  const killProcess = useCallback(async (tid: string) => {
    const stdinId = useChatStore.getState().getTab(tid)?.sessionMeta.stdinId;
    if (stdinId) {
      await bridge.killSession(stdinId).catch(() => {});
      releaseStreamListener(stdinId);
      if (window.__claudeUnlisten) {
        window.__claudeUnlisten = null;
      }
    }
  }, []);

  /**
   * 回退后重置会话状态。
   * - keepSession（只回退代码）：对话内容不变，保留 CLI 会话 ID，下一条消息照常续接原会话。
   * - 回退对话：旧会话 ID 记为 rewoundFromSessionId（新分支创建后隐藏旧的）；
   *   resumeAt 有值时，下一次启动会续接旧会话并只保留到该消息为止的历史（分叉出新会话），
   *   为 null 表示回退到第一轮，直接开启全新会话。
   */
  const resetSession = useCallback((tid: string, opts: {
    keepSession?: boolean;
    resumeAt?: string | null;
    pendingSummary?: string;
  } = {}) => {
    const previousMeta = useChatStore.getState().getTab(tid)?.sessionMeta;
    const previousSessionId = previousMeta?.sessionId;
    useChatStore.getState().setSessionStatus(tid, 'idle');
    if (opts.keepSession) {
      useChatStore.getState().setSessionMeta(tid, { stdinId: undefined });
      return;
    }
    useChatStore.getState().setSessionMeta(tid, {
      stdinId: undefined,
      // 有回退点时保留旧会话 ID 用于续接；没有（回到第一轮 / 还没有 CLI 会话）则开新会话
      sessionId: opts.resumeAt ? previousSessionId : undefined,
      resumeAtUuid: opts.resumeAt ?? undefined,
      // 已回退到第一轮还没发送成功时没有会话 ID，保留之前记下的旧分支
      rewoundFromSessionId: previousSessionId ?? previousMeta?.rewoundFromSessionId,
      pendingSummary: opts.pendingSummary,
    });
  }, []);

  /** Save rewound state to tab cache */
  const saveToTab = useCallback((tid: string) => {
    useChatStore.getState().ensureTab(tid);
  }, []);

  /** 回退的实际步骤。tid 在开始时取定，之后全程只操作这个标签页 */
  const runRewind = useCallback(async (
    tid: string,
    turn: Turn,
    action: RewindAction,
    overrideText: string | undefined,
    silent: boolean,
  ): Promise<boolean> => {
    const state = useChatStore.getState().getTab(tid);
    if (!state) return false;

    // 工作目录在开始时取定：回退途中切到别的项目，不能去恢复那个项目的文件
    const cwd = useSettingsStore.getState().workingDirectory;

    // Guard: validate turn index
    if (turn.startMsgIdx < 0 || turn.startMsgIdx > state.messages.length) {
      console.error('[useRewind] Invalid turn startMsgIdx:', turn.startMsgIdx);
      return false;
    }

    // 回退对话前先算出 CLI 该续接到哪条消息：找不到就整体中止，不能悄悄丢掉全部上下文。
    // 必须在杀进程和改界面之前做，失败时什么都不会被改动。
    let resumeAt: string | null | undefined;
    // 最后一轮刚发出时 CLI 可能还没回显记录 uuid（进程启动中、回显未到），
    // 这时改为先结束进程，再按会话文件的末尾定位，见 resolveResumeAtForLatest
    let locateLatestAfterKill: (() => Promise<string | null>) | undefined;
    const pending = pendingRewindOf(state.sessionMeta);
    const allTurns = parseTurns(state.messages);
    const latestTurn = allTurns[allTurns.length - 1];
    const oldCliSessionId = pending
      ? (pending.resumeAt ? pending.id : undefined)
      : state.sessionMeta.sessionId;
    if (action !== 'restore_code' && pending && latestTurn?.userMessageId === turn.userMessageId && !hasRecordUuid(turn)) {
      // 回退后重发的这条消息还没进入任何会话（没有记录 uuid），回退点不变；
      // 有 uuid 的是回退前就有的旧消息（连续回退），照常重新定位
      resumeAt = pending.resumeAt ?? null;
    } else if (action !== 'restore_code' && oldCliSessionId && !oldCliSessionId.startsWith('desk_')) {
      try {
        resumeAt = await resolveResumeAt(oldCliSessionId, recordUuidOf(turn));
      } catch (err) {
        const isLatest = latestTurn?.userMessageId === turn.userMessageId;
        const prev = allTurns[allTurns.length - 2];
        let prevUuid: string | null = null;
        try {
          prevUuid = prev ? recordUuidOf(prev) : null;
        } catch { /* 上一轮也没有记录 uuid，无法兜底 */ }
        if (!isLatest || (prev && !prevUuid)) {
          console.error('[useRewind] cannot locate rewind point:', err);
          showToast(t('rewind.locateFailed'), 'error');
          return false;
        }
        locateLatestAfterKill = () => resolveResumeAtForLatest(oldCliSessionId, prevUuid);
      }
    }

    // For file-restore actions, send rewind via stdin BEFORE killing the process
    // (SDK control protocol is fast and needs the process alive)
    const needsFileRestore = action === 'restore_all' || action === 'restore_code';
    let fileRestoreOk = false;
    if (needsFileRestore && turn.checkpointUuid) {
      try {
        fileRestoreOk = await restoreFilesViaCheckpoint(turn, state, cwd);
      } catch { /* handled below */ }
    }

    // Kill CLI process after file restore (or immediately for non-file actions)
    try {
      await killProcess(tid);
    } catch (err) {
      console.warn('[useRewind] Failed to kill process:', err);
    }

    // 进程已结束，没确认的分叉不会再建立：恢复原会话 ID，供下面的重置沿用
    restorePendingFork(tid);

    if (locateLatestAfterKill) {
      try {
        resumeAt = await locateLatestAfterKill();
      } catch (err) {
        console.error('[useRewind] cannot locate rewind point after kill:', err);
        showToast(t('rewind.locateFailed'), 'error');
        // 进程已结束、监听已释放：对话保持原样，只把标签页恢复成可继续输入的状态
        resetSession(tid, { keepSession: true });
        return false;
      }
    }

    // Grab original text before truncating (or the edited replacement, if provided)
    const turnText = overrideText ?? (state.messages[turn.startMsgIdx]?.content || '');
    // 等待 CLI 处理的排队消息随进程一起没了，一并放回输入框
    const queued = useChatStore.getState().getTab(tid)?.pendingUserMessages ?? [];
    const originalUserText = [turnText, ...queued.map((p) => p.message?.sendContext?.rawInput ?? p.text)].join('\n\n');
    if (queued.length > 0) useChatStore.getState().clearPendingMessages(tid);
    useChatStore.getState().setSessionMeta(tid, { awaitingQueuedTurn: undefined });

    try {
      switch (action) {
        case 'restore_all': {
          useChatStore.getState().rewindToTurn(tid, turn.startMsgIdx);
          resetSession(tid, { resumeAt });
          useChatStore.getState().setInputDraft(tid, originalUserText);

          const successMsg = fileRestoreOk
            ? t('rewind.successAll').replace('{n}', String(turn.index))
            : t('rewind.successAllNoFiles').replace('{n}', String(turn.index));
          showToast(successMsg, fileRestoreOk ? 'success' : 'info');
          break;
        }

        case 'restore_conversation': {
          // Only restore conversation (keep code as-is)
          useChatStore.getState().rewindToTurn(tid, turn.startMsgIdx);
          resetSession(tid, { resumeAt });
          useChatStore.getState().setInputDraft(tid, originalUserText);

          if (!silent) showToast(t('rewind.success').replace('{n}', String(turn.index)), 'success');
          break;
        }

        case 'restore_code': {
          // Don't truncate messages — keep full conversation and the CLI session
          resetSession(tid, { keepSession: true });
          useChatStore.getState().setInputDraft(tid, originalUserText);

          const codeMsg = fileRestoreOk
            ? t('rewind.successCode').replace('{n}', String(turn.index))
            : t('rewind.codeRestoreFailed');
          showToast(codeMsg, fileRestoreOk ? 'success' : 'error');
          break;
        }

        case 'summarize': {
          // Compress messages from this turn onwards into a summary.
          // Messages before the selected turn stay intact (full detail).
          const msgsToSummarize = state.messages.slice(turn.startMsgIdx);
          const summaryParts: string[] = [];

          for (const m of msgsToSummarize) {
            if (m.role === 'user' && m.content) {
              summaryParts.push(`**User:** ${m.content.slice(0, 200)}${m.content.length > 200 ? '…' : ''}`);
            } else if (m.role === 'assistant' && m.type === 'text' && m.content) {
              summaryParts.push(`**Claude:** ${m.content.slice(0, 300)}${m.content.length > 300 ? '…' : ''}`);
            } else if (m.type === 'tool_use' && m.toolName) {
              const fp = m.toolInput?.file_path || m.toolInput?.command || '';
              summaryParts.push(`**${m.toolName}:** ${String(fp).slice(0, 100)}`);
            }
          }

          // Truncate to selected point
          useChatStore.getState().rewindToTurn(tid, turn.startMsgIdx);

          const totalTurns = parseTurns(state.messages).length;
          const summaryHeader = t('rewind.summaryTitle')
            .replace('{from}', String(turn.index))
            .replace('{to}', String(totalTurns));
          const summaryContent = `**${summaryHeader}**\n\n${summaryParts.join('\n\n')}`;
          // 模型的上下文也回到该轮之前，摘要作为下一条消息的前缀交给模型；
          // 否则界面上有摘要，模型却完全不知道被移除的内容
          resetSession(tid, { resumeAt, pendingSummary: summaryContent });

          // 界面上以系统消息显示摘要

          useChatStore.getState().addMessage(tid, {
            id: generateMessageId(),
            role: 'system',
            type: 'text',
            content: summaryContent,
            commandType: 'action',
            commandData: { action: 'rewind', turnIndex: turn.index, mode: 'summarize' },
            timestamp: Date.now(),
          });
          break;
        }
      }
    } catch (err) {
      console.error('[useRewind] executeRewind failed:', err);
      // Ensure we're in a recoverable state even if rewind failed
      resetSession(tid, { keepSession: true });
      saveToTab(tid);
      return false;
    }

    // Save to cache
    saveToTab(tid);
    return true;
  }, [killProcess, resetSession, saveToTab]);

  /**
   * Execute rewind with a specific action.
   * All actions restore the user's original input text to the input box.
   * overrideText：编辑已发送消息时，用修改后的文字替换原文回填到输入框
   * （其余回退到这条消息之前的逻辑完全一致）。
   * silent：不提示回退成功（终止时撤回刚发出的消息）。
   * 返回对话是否已回退到位；false 表示中止，对话保持原样。
   * 回退期间该标签页加锁（见 rewind-lock.ts）：重复触发直接返回 false，
   * 发送、终止、编辑消息等入口也会据此拦住。
   */
  const executeRewind = useCallback(async (
    turn: Turn,
    action: RewindAction = 'restore_conversation',
    overrideText?: string,
    silent = false,
  ): Promise<boolean> => {
    const tid = useSessionStore.getState().selectedSessionId;
    if (!tid || !beginRewind(tid)) return false;
    try {
      return await runRewind(tid, turn, action, overrideText, silent);
    } finally {
      endRewind(tid);
    }
  }, [runRewind]);

  return { turns, showRewind, canRewind, executeRewind };
}
