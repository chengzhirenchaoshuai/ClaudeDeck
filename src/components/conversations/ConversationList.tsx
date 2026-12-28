import { useEffect, useMemo, useCallback, useState, useRef } from 'react';
import { findSessionInEnv, useSessionStore } from '../../stores/sessionStore';
import { useChatStore, generateMessageId } from '../../stores/chatStore';
import { useSettingsStore } from '../../stores/settingsStore';
import { useFileStore } from '../../stores/fileStore';
import { useAgentStore } from '../../stores/agentStore';
import { bridge, isRemotePath, SessionListItem, onCliSessionsChanged } from '../../lib/tauri-bridge';
import { isSessionLocked } from '../../lib/rewind-lock';
import { applyDiskSession, syncSession } from '../../lib/session-sync';
import { startReconnect } from '../../hooks/stream/reconnect';
import { isInEnv } from '../../lib/run-env';
import { disposableListen } from '../../lib/disposable-listen';
import { buildResumeCommand } from '../../lib/resume-command';
import { listen } from '@tauri-apps/api/event';
import { save } from '@tauri-apps/plugin-dialog';
import { useT } from '../../lib/i18n';
import { SessionGroup } from './SessionGroup';
import { SessionItem } from './SessionItem';
import { SessionContextMenu, ProjectContextMenu } from './SessionContextMenu';
import { ConfirmDialog } from '../shared/ConfirmDialog';
import { showToast } from '../shared/Toast';
import {
  resolveProjectPath,
  normalizeProjectKey,
  projectLabel,
  filterSessions,
  groupByProject,
  isTempProject,
  sessionProjectKey,
  sessionsOfProject,
  sessionSortTime,
  findContentOnlyMatches,
} from './session-list-model';
import { usePinnedArchived } from './usePinnedArchived';
import { noteFor, useProjectNoteStore } from '../../stores/projectNoteStore';

/** 当前环境下属于该项目分组的会话 */
function currentProjectSessions(projectKey: string): SessionListItem[] {
  return sessionsOfProject(useSessionStore.getState().sessions, projectKey, useSettingsStore.getState().activeEnv);
}

// --- Context menu types ---

interface ContextMenuState {
  x: number;
  y: number;
  session: SessionListItem;
}

interface ProjectMenuState {
  x: number;
  y: number;
  project: string;
}

// --- Main component ---

export function ConversationList() {
  const t = useT();

  // Store subscriptions
  const sessions = useSessionStore((s) => s.sessions);
  const isLoading = useSessionStore((s) => s.isLoading);
  const searchQuery = useSessionStore((s) => s.searchQuery);
  const fetchSessions = useSessionStore((s) => s.fetchSessions);
  const setSearchQuery = useSessionStore((s) => s.setSearchQuery);
  const selectedId = useSessionStore((s) => s.selectedSessionId);
  const setSelected = useSessionStore((s) => s.setSelectedSession);
  const customPreviews = useSessionStore((s) => s.customPreviews);
  const setCustomPreview = useSessionStore((s) => s.setCustomPreview);
  const runningSessions = useSessionStore((s) => s.runningSessions);
  const unreadSessions = useSessionStore((s) => s.unreadSessions);
  const contentSearchResults = useSessionStore((s) => s.contentSearchResults);
  const isContentSearching = useSessionStore((s) => s.isContentSearching);
  const searchSessionContent = useSessionStore((s) => s.searchSessionContent);
  const clearContentSearch = useSessionStore((s) => s.clearContentSearch);
  const remoteHosts = useSessionStore((s) => s.remoteHosts);
  const remoteSessionsList = useSessionStore((s) => s.remoteSessions);

  // Context menus
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [projectMenu, setProjectMenu] = useState<ProjectMenuState | null>(null);
  const [renamingSessionId, setRenamingSessionId] = useState<string | null>(null);

  // Delete confirmation
  const [deleteTarget, setDeleteTarget] = useState<SessionListItem | null>(null);
  const [deleteAllTarget, setDeleteAllTarget] = useState<{
    projectKey: string;
    count: number;
  } | null>(null);

  // Shift+click multi-select: track last clicked index
  const [lastClickedIndex, setLastClickedIndex] = useState<number | null>(null);

  // 项目分组的展开/收起：只记录用户手动收起过的项目，默认都是展开的
  const [manualCollapsed, setManualCollapsed] = useState<Set<string>>(new Set());

  // 置顶、归档与本机隐藏项目（实现见 usePinnedArchived.ts）
  const {
    pinnedSessions, archivedSessions, hiddenProjects,
    persistPinned, persistArchived, persistHiddenProjects, pushArchivedToRemote,
  } = usePinnedArchived(remoteHosts, remoteSessionsList);
  // 临时显示本机隐藏的项目：只在本次运行内有效，重启后恢复隐藏
  const [showHidden, setShowHidden] = useState(false);
  // View mode: 'folder' | 'recent' | 'archived'——“归档”和“按文件夹”一样按项目分组，
  // 只是数据源换成已归档的会话，showArchived 直接从这里派生，不再单独维护一份状态。
  const [viewMode, setViewMode] = useState<'folder' | 'recent' | 'archived'>(() => {
    try {
      const saved = localStorage.getItem('tokenicode_conversation_view_mode');
      return saved === 'recent' || saved === 'archived' ? saved : 'folder';
    } catch { return 'folder'; }
  });
  const showArchived = viewMode === 'archived';

  // Highlight a session (for "Locate in Folder" flash)
  const [highlightedSessionId, setHighlightedSessionId] = useState<string | null>(null);

  // Ref map for project group scrolling
  const projectGroupRefs = useRef<Map<string, HTMLDivElement>>(new Map());

  // Multi-select
  const [multiSelect, setMultiSelect] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());

  // ESC to cancel multi-select
  useEffect(() => {
    if (!multiSelect) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMultiSelect(false);
        setSelectedIds(new Set());
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [multiSelect]);

  // Initial fetch + polling
  useEffect(() => {
    // 先等刷新前存活的进程重新接上，再恢复上次选中的会话（见 hooks/stream/reconnect.ts）；
    // 远程会话列表先用本地缓存填上，上次停在远程会话时也能立即恢复（只读，连上后刷新）
    Promise.all([
      fetchSessions(),
      startReconnect(),
      useSessionStore.getState().loadCachedRemoteSessions(),
    ]).then(() => {
      const currentSelected = useSessionStore.getState().selectedSessionId;
      if (!currentSelected) {
        const lastId = useSessionStore.getState().getLastSessionId();
        if (lastId) {
          const sessions = useSessionStore.getState().sessions;
          const match = findSessionInEnv(sessions, lastId);
          if (match && isInEnv(match, useSettingsStore.getState().activeEnv)) {
            handleLoadSession(match);
          }
        }
      }
    });
    // 远程会话经 ssh 读取较慢，只在启动时拉取一次，之后在设置的“容器与远程”里手动刷新
    useSessionStore.getState().fetchRemoteSessions();
    const interval = setInterval(fetchSessions, 30000);
    return () => clearInterval(interval);
  }, []);

  // CLI 会话目录变化（含终端里直接运行的 claude）：刷新列表，并同步已打开的会话
  useEffect(() => {
    let running = false;
    let pending = false;
    const norm = (p: string) => p.replace(/\\/g, '/').toLowerCase();

    const currentSession = () => {
      const st = useSessionStore.getState();
      return findSessionInEnv(st.sessions, st.selectedSessionId);
    };
    // 同一时刻只同步一次；期间又有变化则在 2 秒后再补一次，避免大会话被高频重复解析
    const syncCurrent = async () => {
      if (running) { pending = true; return; }
      running = true;
      try {
        await syncSession(currentSession());
      } finally {
        running = false;
        if (pending) { pending = false; setTimeout(syncCurrent, 2000); }
      }
    };

    return disposableListen(onCliSessionsChanged((paths) => {
      fetchSessions();
      const cur = currentSession();
      if (cur?.path && !cur.host && paths.some((p) => norm(p) === norm(cur.path))) {
        syncCurrent();
      }
    }));
  }, [fetchSessions]);

  // 当前打开的会话短周期轮询：覆盖不了文件系统事件的场景（远程会话、
  // 由外部终端而非本应用驱动的会话）。syncSession 内部已经做了“未变化跳过”
  // 和“本应用正在驱动则不覆盖”的保护，这里高频调用成本很低。
  useEffect(() => {
    const interval = setInterval(() => {
      const st = useSessionStore.getState();
      const current = findSessionInEnv(st.sessions, st.selectedSessionId);
      void syncSession(current);
    }, 3000);
    return () => clearInterval(interval);
  }, []);

  // Listen for sessions:changed event for instant refresh
  useEffect(() => {
    return disposableListen(listen('sessions:changed', () => {
      fetchSessions();
      // 远程会话没有目录监听，会话进程结束时顺带刷新远程列表
      if (useSettingsStore.getState().activeEnv !== 'local') {
        useSessionStore.getState().fetchRemoteSessions();
      }
    }));
  }, [fetchSessions]);

  // Debounce content search: 300ms after searchQuery changes, ≥2 chars
  useEffect(() => {
    if (!searchQuery.trim() || searchQuery.trim().length < 2) {
      clearContentSearch();
      return;
    }
    const timer = setTimeout(() => {
      searchSessionContent(searchQuery.trim());
    }, 300);
    return () => clearTimeout(timer);
  }, [searchQuery, searchSessionContent, clearContentSearch]);

  // Display name resolver
  const displayName = useCallback((session: SessionListItem) => {
    return customPreviews[session.id] || session.preview || '';
  }, [customPreviews]);

  // Filtered sessions (search + archive)
  const activeEnv = useSettingsStore((s) => s.activeEnv);
  // 项目备注：替换分组标题里的文件夹名，搜索时也能搜到
  const projectNotes = useProjectNoteStore((s) => s.notes);
  const noteOfPath = useCallback((projectPath: string) => noteFor(projectNotes, projectPath), [projectNotes]);
  const [editingNoteProject, setEditingNoteProject] = useState<string | null>(null);
  const filtered = useMemo(
    () => filterSessions(sessions, {
      activeEnv, showArchived, archivedSessions, searchQuery, displayName, hiddenProjects, showHidden,
      projectNote: (s) => noteOfPath(s.project || resolveProjectPath(s.projectDir)),
    }),
    [sessions, searchQuery, displayName, showArchived, archivedSessions, activeEnv, hiddenProjects, showHidden, noteOfPath],
  );

  // 当前环境下实际存在会话的隐藏项目数（隐藏记录里可能有已删光会话的旧项目，不计入）
  const hiddenProjectCount = useMemo(() => {
    if (hiddenProjects.size === 0) return 0;
    const present = new Set<string>();
    for (const s of sessions) {
      const inEnv = isInEnv(s, activeEnv);
      if (!inEnv || isTempProject(s.project)) continue;
      const key = sessionProjectKey(s);
      if (hiddenProjects.has(key)) present.add(key);
    }
    return present.size;
  }, [sessions, activeEnv, hiddenProjects]);

  // Group by project
  const projectGroups = useMemo(() => groupByProject(filtered, pinnedSessions), [filtered, pinnedSessions]);

  // 最近活跃视图：按最后发言时间从新到旧平铺。会话置顶只在所属项目内生效（文件夹视图），
  // 这里不跨项目把置顶会话排到整个列表最前，只在标题前显示图钉
  const recentlyActiveGroups = useMemo(() => {
    const others = [...filtered].sort((a, b) => sessionSortTime(b) - sessionSortTime(a));
    return { others };
  }, [filtered]);

  // Content-only matches: sessions hit by content search but NOT by metadata filter
  const contentOnlyMatches = useMemo(
    () => findContentOnlyMatches(
      sessions, filtered, contentSearchResults, searchQuery, showArchived, archivedSessions,
      showHidden ? undefined : hiddenProjects,
    ),
    [sessions, filtered, contentSearchResults, searchQuery, showArchived, archivedSessions, showHidden, hiddenProjects],
  );

  // 默认全部展开，只有用户手动点了收起才收起——不再因为选中了别的项目的会话
  // 就把当前项目自动收起（之前那种“只展开选中项所在项目”的智能收起会导致
  // 点别的项目时，原本展开的项目页签被莫名其妙收起）
  const isExpanded = useCallback((key: string) => {
    return !manualCollapsed.has(key);
  }, [manualCollapsed]);

  const toggleCollapse = useCallback((project: string) => {
    if (isExpanded(project)) {
      setManualCollapsed((prev) => { const next = new Set(prev); next.add(project); return next; });
    } else {
      setManualCollapsed((prev) => { const next = new Set(prev); next.delete(project); return next; });
    }
  }, [isExpanded]);

  // --- Session loading (slim version using session-loader) ---
  const handleLoadSession = useCallback(async (session: SessionListItem) => {
    const { path: sessionPath, id: sessionId, project: projectOrDir } = session;
    const currentTabId = selectedId;
    if (currentTabId === sessionId) return;

    // Save current to cache
    if (currentTabId) {
      useChatStore.getState().ensureTab(currentTabId);
      useAgentStore.getState().saveToCache(currentTabId);
    }

    // Close file preview
    useFileStore.getState().closePreview();

    // Switch selection
    setSelected(sessionId);

    // Try cache first
    const restored = useChatStore.getState().restoreFromCache(sessionId);
    if (restored) {
      useAgentStore.getState().restoreFromCache(sessionId);
      if (projectOrDir) {
        useSettingsStore.getState().setWorkingDirectory(resolveProjectPath(projectOrDir));
      }
      // 缓存可能已落后于磁盘（例如终端里的 claude 在此期间继续了对话），后台刷新一次
      void syncSession(session);
      return;
    }

    // Draft sessions
    if (!sessionPath) {
      useChatStore.getState().ensureTab(sessionId);
      useChatStore.getState().resetTab(sessionId);
      useAgentStore.getState().clearAgents();
      return;
    }

    // Load from disk
    useChatStore.getState().ensureTab(sessionId);
    useSettingsStore.getState().setWorkingDirectory(resolveProjectPath(projectOrDir));
    const { clearMessages, addMessage, setSessionStatus, setSessionMeta } = useChatStore.getState();
    const agentActions = useAgentStore.getState();
    // 页面刷新后重新接上的进程（stdinToTab 指向这个会话）要保留，连同它的运行状态；
    // 其他残留的 stdinId 可能属于别的会话，照旧清掉，下一条消息用 --resume 新开进程
    const before = useChatStore.getState().getTab(sessionId);
    const liveStdinId = before?.sessionMeta.stdinId
      && useSessionStore.getState().getTabForStdin(before.sessionMeta.stdinId) === sessionId
      ? before.sessionMeta.stdinId : undefined;
    const liveRunning = !!liveStdinId && before?.sessionStatus === 'running';
    clearMessages(sessionId);
    agentActions.clearAgents();
    setSessionStatus(sessionId, 'running');
    setSessionMeta(sessionId, { sessionId, stdinId: liveStdinId });

    // 远程会话先显示本地缓存（只读），再经 ssh 读最新内容：主机连不上时至少能看到上次的内容和结论
    if (isRemotePath(sessionPath) && !liveStdinId) {
      const fromCache = await applyDiskSession(sessionId, sessionPath, { cacheOnly: true }).catch(() => false);
      if (fromCache) {
        setSessionStatus(sessionId, 'completed');
        applyDiskSession(sessionId, sessionPath, { skipIfUnchanged: true }).catch((err) => {
          console.warn('[ClaudeDeck] remote session refresh failed, showing cache:', err);
          // 主机连不上时输入框已有提示；文件被删则要说明，否则会一直以为在等连接
          if (!String(err).includes(t('backendErr.session_missing'))) return;
          addMessage(sessionId, {
            id: generateMessageId(),
            role: 'system',
            type: 'text',
            content: t('conv.missingShowingCache'),
            timestamp: Date.now(),
          });
        });
        return;
      }
    }

    // 加载途中切到了别的会话：撤销上面为显示加载状态设置的“运行中”，否则侧栏会一直转圈
    const undoLoading = () => {
      const tab = useChatStore.getState().getTab(sessionId);
      if (tab?.sessionStatus === 'running' && !liveRunning) setSessionStatus(sessionId, 'idle');
    };
    try {
      const applied = await applyDiskSession(sessionId, sessionPath);
      if (!applied) {
        undoLoading();
        return;
      }

      setSessionStatus(sessionId, liveRunning ? 'running' : 'completed');
    } catch (err) {
      if (useSessionStore.getState().selectedSessionId !== sessionId) {
        undoLoading();
        return;
      }
      setSessionStatus(sessionId, 'error');
      addMessage(sessionId, {
        id: generateMessageId(),
        role: 'system',
        type: 'text',
        content: `${t('conv.loadFailed')}: ${err}`,
        timestamp: Date.now(),
      });
    }
  }, [selectedId, setSelected, t]);

  // 切换环境后重新打开上次在该环境里看的会话；切换的同时已新建对话（selectedSessionId 有值）时不打扰
  const shownEnvRef = useRef(activeEnv);
  useEffect(() => {
    if (shownEnvRef.current === activeEnv) return;
    shownEnvRef.current = activeEnv;
    const { sessions: all, selectedSessionId } = useSessionStore.getState();
    const lastId = useSettingsStore.getState().envPrefs[activeEnv]?.lastSessionId;
    if (selectedSessionId || !lastId) return;
    const match = all.find((s) => s.id === lastId && isInEnv(s, activeEnv));
    if (match) void handleLoadSession(match);
  }, [activeEnv, handleLoadSession]);

  // --- Delete handlers ---
  const executeDelete = useCallback(async (sessionId: string, sessionPath: string) => {
    // 回退、切换新会话期间要读写这个会话的文件，不能删
    if (isSessionLocked(sessionId)) {
      showToast(t('rewind.locked'), 'info');
      return;
    }
    try {
      if (sessionPath) {
        await bridge.deleteSession(sessionId, sessionPath);
        // 远程会话列表是缓存，fetchSessions 只重读本机，需手动从缓存中去掉
        useSessionStore.getState().removeRemoteSession(sessionId);
      } else {
        useSessionStore.getState().removeDraft(sessionId);
      }
      // 经 ssh 删除要几秒，期间可能又点开了它或切到了别的会话：以现在选中的为准
      const store = useSessionStore.getState();
      if (store.selectedSessionId === sessionId) {
        setSelected(null);
        useChatStore.getState().resetTab(sessionId);
      }
      useChatStore.getState().removeTab(sessionId);
      // 删除时正在加载的话，“运行中”标记没有标签页可撤销了，在这里清掉
      if (store.runningSessions.has(sessionId)) {
        store.setSessionRunning(sessionId, false);
        store.markRead(sessionId);
      }
      fetchSessions();
    } catch (err) {
      console.error('Failed to delete session:', err);
      showToast(`${t('conv.deleteFailed')}: ${err}`, 'error');
    }
  }, [setSelected, fetchSessions, t]);

  // Single delete → confirm dialog
  const handleDeleteSingle = useCallback((session: SessionListItem) => {
    setDeleteTarget(session);
  }, []);

  // Delete all in project → confirm dialog
  const handleDeleteAllInProject = useCallback((projectKey: string) => {
    const projectSessions = currentProjectSessions(projectKey);
    if (projectSessions.length === 0) return;
    setDeleteAllTarget({ projectKey, count: projectSessions.length });
  }, []);

  const confirmDeleteAll = useCallback(async () => {
    if (!deleteAllTarget) return;
    const projectSessions = currentProjectSessions(deleteAllTarget.projectKey);
    for (const session of projectSessions) {
      await executeDelete(session.id, session.path);
    }
    setDeleteAllTarget(null);
    fetchSessions();
  }, [deleteAllTarget, executeDelete, fetchSessions]);

  // 远程项目“加载全部”：逐个把会话内容读一遍，让 load_remote_session 的本地增量缓存预热，
  // 之后逐个点开就是秒开（内容没变时完全不用再传输）。限制并发数，避免同时打开太多 ssh 连接。
  const [loadingAllProject, setLoadingAllProject] = useState<string | null>(null);
  const handleLoadAllInProject = useCallback(async (projectKey: string) => {
    const targets = currentProjectSessions(projectKey).filter((s) => s.host && s.path);
    if (targets.length === 0) return;

    setLoadingAllProject(projectKey);
    showToast(t('conv.loadAllStarted').replace('{count}', String(targets.length)), 'info');
    let done = 0;
    let failed = 0;
    const queue = [...targets];
    const worker = async () => {
      while (queue.length > 0) {
        const session = queue.shift();
        if (!session) break;
        try {
          await bridge.loadSession(session.path);
          done++;
        } catch (err) {
          failed++;
          console.warn('[ClaudeDeck] preload remote session failed:', session.id, err);
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(3, targets.length) }, worker));
    setLoadingAllProject(null);
    showToast(
      failed > 0
        ? t('conv.loadAllDoneWithErrors').replace('{done}', String(done)).replace('{failed}', String(failed))
        : t('conv.loadAllDone').replace('{done}', String(done)),
      failed > 0 ? 'error' : 'success',
    );
  }, [t]);

  // --- Context menu handlers ---
  const handleContextMenu = useCallback((e: React.MouseEvent, session: SessionListItem) => {
    e.preventDefault();
    e.stopPropagation();
    setContextMenu({ x: e.clientX, y: e.clientY, session });
  }, []);

  const handleProjectContextMenu = useCallback((e: React.MouseEvent, project: string) => {
    e.preventDefault();
    e.stopPropagation();
    setProjectMenu({ x: e.clientX, y: e.clientY, project });
  }, []);

  const handleRevealInFinder = useCallback((session: SessionListItem) => {
    if (session.path) bridge.revealInFinder(session.path).catch(() => {});
  }, []);

  const handleExportMarkdown = useCallback(async (session: SessionListItem) => {
    if (!session.path) return;
    const outputPath = await save({
      defaultPath: `${session.id}.md`,
      filters: [{ name: 'Markdown', extensions: ['md'] }],
    });
    if (outputPath) {
      bridge.exportSessionMarkdown(session.path, outputPath).catch(() => {});
    }
  }, []);

  const handleCopyResumeCommand = useCallback((session: SessionListItem) => {
    navigator.clipboard.writeText(buildResumeCommand(session)).then(
      () => showToast(t('conv.resumeCommandCopied'), 'success'),
      () => showToast(t('conv.resumeCommandCopyFailed'), 'error'),
    );
  }, [t]);

  const handleNewSessionInProject = useCallback((projectKey: string) => {
    const match = currentProjectSessions(projectKey)[0];
    const realPath = match ? (match.project || match.projectDir) : resolveProjectPath(projectKey);
    useSettingsStore.getState().setWorkingDirectory(realPath);
    const currentTabId = useSessionStore.getState().selectedSessionId;
    if (currentTabId) {
      useChatStore.getState().ensureTab(currentTabId);
      useAgentStore.getState().saveToCache(currentTabId);
    }
    const newDraftId = `draft_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    useChatStore.getState().ensureTab(newDraftId);
    useChatStore.getState().resetTab(newDraftId);
    useSessionStore.getState().addDraftSession(newDraftId, realPath);
  }, []);

  // Pin / Archive handlers
  const handleTogglePin = useCallback((session: SessionListItem) => {
    const next = new Set(pinnedSessions);
    if (next.has(session.id)) next.delete(session.id);
    else next.add(session.id);
    persistPinned(next);
  }, [pinnedSessions, persistPinned]);

  // 回退换成新会话后，置顶跟着新会话走
  useEffect(() => {
    const handler = (e: Event) => {
      const { from, to } = (e as CustomEvent<{ from: string; to: string }>).detail;
      if (!pinnedSessions.has(from)) return;
      persistPinned(new Set([...pinnedSessions].map((id) => (id === from ? to : id))));
    };
    window.addEventListener('claudedeck:session-forked', handler);
    return () => window.removeEventListener('claudedeck:session-forked', handler);
  }, [pinnedSessions, persistPinned]);

  const handleToggleArchive = useCallback((session: SessionListItem) => {
    if (isSessionLocked(session.id)) {
      showToast(t('rewind.locked'), 'info');
      return;
    }
    const next = new Set(archivedSessions);
    if (next.has(session.id)) next.delete(session.id);
    else next.add(session.id);
    persistArchived(next);
    pushArchivedToRemote([session], next);
  }, [archivedSessions, persistArchived, pushArchivedToRemote, t]);

  // Build flat list of visible session IDs for shift+click range selection
  const flatSessionIds = useMemo(() => {
    const ids: string[] = [];
    if (viewMode === 'recent') {
      for (const s of recentlyActiveGroups.others) ids.push(s.id);
    } else {
      for (const [project, items] of projectGroups) {
        if (isExpanded(project)) {
          for (const s of items) ids.push(s.id);
        }
      }
    }
    return ids;
  }, [projectGroups, recentlyActiveGroups, isExpanded, viewMode]);

  // Multi-select handlers (with shift+click range support)
  const handleToggleCheck = useCallback((sessionId: string, shiftKey?: boolean) => {
    // Auto-enter multiSelect mode if not already in it
    if (!multiSelect) {
      setMultiSelect(true);
    }
    setSelectedIds((prev) => {
      const next = new Set(prev);

      // Shift+click: range select
      if (shiftKey && lastClickedIndex !== null) {
        const currentIndex = flatSessionIds.indexOf(sessionId);
        if (currentIndex !== -1) {
          const start = Math.min(lastClickedIndex, currentIndex);
          const end = Math.max(lastClickedIndex, currentIndex);
          for (let i = start; i <= end; i++) {
            next.add(flatSessionIds[i]);
          }
          setLastClickedIndex(currentIndex);
          return next;
        }
      }

      if (next.has(sessionId)) next.delete(sessionId);
      else next.add(sessionId);

      setLastClickedIndex(flatSessionIds.indexOf(sessionId));
      return next;
    });
  }, [flatSessionIds, lastClickedIndex, multiSelect]);

  const handleBatchDelete = useCallback(() => {
    if (selectedIds.size === 0) return;
    setDeleteAllTarget({
      projectKey: '__batch__',
      count: selectedIds.size,
    });
  }, [selectedIds]);

  const confirmBatchDelete = useCallback(async () => {
    const allSessions = useSessionStore.getState().sessions;
    for (const id of selectedIds) {
      const session = allSessions.find((s) => s.id === id);
      if (session) await executeDelete(session.id, session.path);
    }
    setSelectedIds(new Set());
    setMultiSelect(false);
    setDeleteAllTarget(null);
    fetchSessions();
  }, [selectedIds, executeDelete, fetchSessions]);

  const handleBatchArchive = useCallback(() => {
    const next = new Set(archivedSessions);
    for (const id of selectedIds) next.add(id);
    persistArchived(next);
    // 批量归档涉及到的会话（含远程列表里同 ID 的），按主机各推一次改动
    pushArchivedToRemote(sessions.filter((s) => selectedIds.has(s.id)), next);
    setSelectedIds(new Set());
    setMultiSelect(false);
  }, [selectedIds, archivedSessions, persistArchived, pushArchivedToRemote, sessions]);

  const handleRename = useCallback((sessionId: string, newName: string) => {
    setCustomPreview(sessionId, newName);
  }, [setCustomPreview]);

  // Rename from context menu — trigger inline edit in SessionItem
  const handleRenameFromMenu = useCallback((session: SessionListItem) => {
    setRenamingSessionId(session.id);
  }, []);

  const handleRenameDone = useCallback(() => {
    setRenamingSessionId(null);
  }, []);

  // 从会话右键菜单进入多选，并预先勾选该会话
  const handleSelectSession = useCallback((session: SessionListItem) => {
    setMultiSelect(true);
    setSelectedIds(new Set([session.id]));
  }, []);

  const handleToggleUnread = useCallback((session: SessionListItem) => {
    useSessionStore.getState().toggleUnread(session.id);
  }, []);

  const handleToggleProjectPin = useCallback((project: string) => {
    const key = `project:${project}`;
    const next = new Set(pinnedSessions);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    persistPinned(next);
  }, [pinnedSessions, persistPinned]);

  // Folder operation handlers (resolve projectKey to real path)
  const resolveRealPathFromKey = useCallback((projectKey: string): string => {
    const match = currentProjectSessions(projectKey)[0];
    const realPath = match ? (match.project || match.projectDir) : resolveProjectPath(projectKey);
    return realPath;
  }, []);

  /** 项目在列表里显示的名字：有备注用备注，否则用文件夹名 */
  const projectDisplayName = useCallback(
    (projectKey: string) => noteOfPath(resolveRealPathFromKey(projectKey)) || projectLabel(projectKey),
    [noteOfPath, resolveRealPathFromKey],
  );

  // 在本机隐藏 / 取消隐藏项目：按项目分组键记录，之后在该项目新建的会话也一并隐藏
  const handleToggleProjectHidden = useCallback((project: string) => {
    const next = new Set(hiddenProjects);
    if (next.has(project)) {
      next.delete(project);
    } else {
      next.add(project);
      showToast(t('conv.projectHiddenToast').replace('{project}', projectDisplayName(project)), 'info');
    }
    persistHiddenProjects(next);
  }, [hiddenProjects, persistHiddenProjects, projectDisplayName, t]);

  const handleProjectNoteDone = useCallback((projectKey: string, note: string | null) => {
    setEditingNoteProject(null);
    if (note === null) return;
    void useProjectNoteStore.getState().setNote(resolveRealPathFromKey(projectKey), note);
  }, [resolveRealPathFromKey]);

  const handleOpenInExplorer = useCallback((projectKey: string) => {
    const realPath = resolveRealPathFromKey(projectKey);
    bridge.openWithDefaultApp(realPath).catch(() => {});
  }, [resolveRealPathFromKey]);

  const handleLocateInFolder = useCallback((session: SessionListItem) => {
    const raw = session.project || session.projectDir;
    const projectKey = normalizeProjectKey(raw);
    // Switch to folder view and expand the group
    setViewMode('folder');
    setManualCollapsed((prev) => { const next = new Set(prev); next.delete(projectKey); return next; });
    setHighlightedSessionId(session.id);
    // Scroll to the project group after render
    setTimeout(() => {
      const el = projectGroupRefs.current.get(projectKey);
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    }, 100);
  }, []);

  // Clear highlight after animation
  useEffect(() => {
    if (!highlightedSessionId) return;
    const timer = setTimeout(() => setHighlightedSessionId(null), 2200);
    return () => clearTimeout(timer);
  }, [highlightedSessionId]);

  return (
    <div className="flex flex-col gap-1 px-3">
      {/* Search + Filters */}
      <div className="px-1 mb-2">
        <div className="flex items-center gap-2">
          <div className="flex-1 min-w-0 flex items-center gap-2 px-3 py-2 rounded-xl
            bg-bg-secondary border border-border-subtle
            focus-within:border-border-focus transition-smooth">
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none"
              stroke="currentColor" strokeWidth="1.5"
              className="text-text-tertiary flex-shrink-0">
              <circle cx="7" cy="7" r="4.5" />
              <path d="M10.5 10.5L14 14" />
            </svg>
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={t('conv.search')}
              className="flex-1 bg-transparent text-xs text-text-primary
                placeholder:text-text-tertiary outline-none"
            />
            {searchQuery && (
              <button
                onClick={() => setSearchQuery('')}
                className="flex-shrink-0 p-0.5 rounded text-text-tertiary
                  hover:text-text-primary transition-smooth">
                <svg width="12" height="12" viewBox="0 0 16 16" fill="none"
                  stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                  <path d="M4 4l8 8M12 4l-8 8" />
                </svg>
              </button>
            )}
          </div>
        </div>
      </div>

      {/* View mode toggle */}
      <div className="flex items-center gap-1 px-1 mb-1">
        <button
          onClick={() => setViewMode('folder')}
          className={`flex-1 py-1 text-[11px] rounded-lg transition-smooth
            ${viewMode === 'folder'
              ? 'bg-accent/10 text-accent font-medium'
              : 'text-text-tertiary hover:text-text-primary hover:bg-bg-secondary'
            }`}
        >
          <span className="flex items-center justify-center gap-1">
            <svg width="11" height="11" viewBox="0 0 16 16" fill="none"
              stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
              <path d="M2 4h4l2 2h6v7H2V4z" />
            </svg>
            {t('conv.viewFolder')}
          </span>
        </button>
        <button
          onClick={() => setViewMode('recent')}
          className={`flex-1 py-1 text-[11px] rounded-lg transition-smooth
            ${viewMode === 'recent'
              ? 'bg-accent/10 text-accent font-medium'
              : 'text-text-tertiary hover:text-text-primary hover:bg-bg-secondary'
            }`}
        >
          <span className="flex items-center justify-center gap-1">
            <svg width="11" height="11" viewBox="0 0 16 16" fill="none"
              stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
              <circle cx="8" cy="8" r="6" />
              <path d="M8 4v4l3 2" />
            </svg>
            {t('conv.viewRecent')}
          </span>
        </button>
        <button
          onClick={() => setViewMode('archived')}
          className={`flex-1 py-1 text-[11px] rounded-lg transition-smooth
            ${viewMode === 'archived'
              ? 'bg-accent/10 text-accent font-medium'
              : 'text-text-tertiary hover:text-text-primary hover:bg-bg-secondary'
            }`}
        >
          <span className="flex items-center justify-center gap-1">
            <svg width="11" height="11" viewBox="0 0 16 16" fill="none"
              stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
              <rect x="1" y="2" width="14" height="3" rx="1" />
              <path d="M2 5v7a1 1 0 001 1h10a1 1 0 001-1V5" />
              <path d="M6 8h4" />
            </svg>
            {t('conv.viewArchived')}
          </span>
        </button>
      </div>

      {/* Loading */}
      {isLoading && sessions.length === 0 && (
        <div className="flex items-center justify-center py-6">
          <div className="w-5 h-5 border-2 border-accent/30
            border-t-accent rounded-full animate-spin" />
        </div>
      )}

      {/* Session listing — folder/archived view (grouped by project) or recent view (flat) */}
      {viewMode !== 'recent' ? (
        /* ---- Folder View (also used for the "归档" tab — same grouping, filtered data source) ---- */
        projectGroups.map(([project, items]) => {
          const baseName = projectLabel(project);
          const isDuplicate = projectGroups.filter(([k]) => projectLabel(k) === baseName).length > 1;
          const realPath = items.find((s) => s.project)?.project || resolveRealPathFromKey(project);
          const note = noteOfPath(realPath);
          return (
          <div
            key={project}
            ref={(el) => {
              if (el) projectGroupRefs.current.set(project, el as HTMLDivElement);
              else projectGroupRefs.current.delete(project);
            }}
          >
            <SessionGroup
              projectKey={project}
              projectLabel={note || projectLabel(project, isDuplicate)}
              projectTitle={realPath}
              projectNote={note}
              editingNote={editingNoteProject === project}
              onNoteEditDone={(n) => handleProjectNoteDone(project, n)}
              sessions={items}
              isExpanded={isExpanded(project)}
              selectedId={selectedId}
              runningSessions={runningSessions}
              pinnedSessions={pinnedSessions}
              archivedSessions={archivedSessions}
              customPreviews={customPreviews}
              multiSelect={multiSelect}
              showAll={multiSelect || !!searchQuery.trim()}
              selectedIds={selectedIds}
              onToggleCollapse={toggleCollapse}
              onContextMenu={handleContextMenu}
              onPin={handleTogglePin}
              unreadSessions={unreadSessions}
              isPinned={pinnedSessions.has(`project:${project}`)}
              isHidden={hiddenProjects.has(project)}
              onProjectContextMenu={handleProjectContextMenu}
              onLoadSession={handleLoadSession}
              onRename={handleRename}
              onNewSession={handleNewSessionInProject}
              onToggleCheck={handleToggleCheck}
              renamingSessionId={renamingSessionId}
              onRenameDone={handleRenameDone}
              highlightedSessionId={highlightedSessionId}
            />
          </div>
          );
        })
      ) : (
        /* ---- Recently Active View ----
           置顶在这个跨项目的平铺视图里不生效（只在文件夹视图内排序），
           这里不传 isPinned/onPin，不再显示没有实际作用的置顶入口。 */
        <>
          {recentlyActiveGroups.others.map((session) => (
            <SessionItem
              key={session.id}
              session={session}
              isSelected={selectedId === session.id}
              isRunning={runningSessions.has(session.id)}
              isArchived={archivedSessions.has(session.id)}
              displayName={displayName(session)}
              multiSelect={multiSelect}
              isChecked={selectedIds.has(session.id)}
              onSelect={handleLoadSession}
              onContextMenu={handleContextMenu}
              onRename={handleRename}
              isUnread={unreadSessions.has(session.id)}
              onToggleCheck={handleToggleCheck}
              triggerRename={renamingSessionId === session.id}
              onRenameDone={handleRenameDone}
              isHighlighted={highlightedSessionId === session.id}
            />
          ))}
        </>
      )}

      {/* Content matches section (async, appears after metadata results) */}
      {searchQuery.trim() && contentOnlyMatches.length > 0 && (
        <div className="mt-3 mb-1">
          <div className="flex items-center gap-2 px-3 py-1">
            <div className="flex-1 h-px bg-border-subtle" />
            <span className="text-[10px] text-text-tertiary font-medium uppercase tracking-wider">
              {t('conv.contentMatches')} ({contentOnlyMatches.length})
            </span>
            <div className="flex-1 h-px bg-border-subtle" />
          </div>
          {contentOnlyMatches.map((session) => {
            const result = contentSearchResults.get(session.id);
            return (
              <SessionItem
                key={session.id}
                session={session}
                isSelected={selectedId === session.id}
                isRunning={runningSessions.has(session.id)}
                isArchived={archivedSessions.has(session.id)}
                displayName={displayName(session)}
                contentSnippet={result?.snippet}
                matchCount={result?.match_count}
                searchQuery={searchQuery}
                multiSelect={multiSelect}
                isChecked={selectedIds.has(session.id)}
                onSelect={handleLoadSession}
                onContextMenu={handleContextMenu}
                onRename={handleRename}
                isUnread={unreadSessions.has(session.id)}
                onToggleCheck={handleToggleCheck}
                triggerRename={renamingSessionId === session.id}
                onRenameDone={handleRenameDone}
              />
            );
          })}
        </div>
      )}

      {/* Content search loading spinner */}
      {searchQuery.trim() && isContentSearching && (
        <div className="flex items-center justify-center gap-1.5 py-3 text-text-tertiary">
          <div className="w-3 h-3 border-[1.5px] border-text-tertiary/20
            border-t-text-tertiary/60 rounded-full animate-spin" />
          <span className="text-[10px]">{t('conv.searchingContent')}</span>
        </div>
      )}

      {/* Empty state */}
      {!isLoading && filtered.length === 0 && contentOnlyMatches.length === 0 && !isContentSearching && (
        <div className="text-center py-8 px-4">
          <div className="text-text-tertiary text-xs">
            {searchQuery ? t('conv.noMatch') : t('conv.noConv')}
          </div>
        </div>
      )}

      {/* 本机隐藏项目：显示数量，可临时显示 */}
      {hiddenProjectCount > 0 && (
        <div className="flex items-center justify-center gap-1.5 py-2 text-[11px] text-text-tertiary">
          <span>{t('conv.hiddenProjectsCount').replace('{n}', String(hiddenProjectCount))}</span>
          <span>·</span>
          <button
            onClick={() => setShowHidden((v) => !v)}
            className="text-accent hover:underline"
          >
            {showHidden ? t('conv.collapseHiddenProjects') : t('conv.showHiddenProjects')}
          </button>
        </div>
      )}

      {/* Multi-select floating toolbar — sticky at bottom of scroll container */}
      {multiSelect && (
        <div className="sticky bottom-0 mx-1 mt-2 p-2 rounded-xl
          bg-bg-card/95 backdrop-blur-sm border border-border-subtle shadow-lg
          flex items-center gap-2 animate-fade-in z-10">
          <span className="text-xs text-text-muted flex-1">
            {t('conv.selected').replace('{n}', String(selectedIds.size))}
          </span>
          <button
            onClick={handleBatchArchive}
            disabled={selectedIds.size === 0}
            className="px-2 py-1 text-xs rounded-lg bg-bg-tertiary text-text-primary
              hover:bg-accent/10 hover:text-accent transition-smooth
              disabled:opacity-30"
          >
            {t('conv.archive')}
          </button>
          <button
            onClick={handleBatchDelete}
            disabled={selectedIds.size === 0}
            className="px-2 py-1 text-xs rounded-lg bg-error/10 text-error
              hover:bg-error/20 transition-smooth
              disabled:opacity-30"
          >
            {t('conv.delete')}
          </button>
          <button
            onClick={() => { setMultiSelect(false); setSelectedIds(new Set()); }}
            className="px-2 py-1 text-xs rounded-lg bg-bg-tertiary text-text-muted
              hover:text-text-primary transition-smooth"
          >
            {t('common.cancel')}
          </button>
        </div>
      )}

      {/* Session context menu */}
      {contextMenu && (
        <SessionContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          session={contextMenu.session}
          onRename={handleRenameFromMenu}
          onRevealInFinder={handleRevealInFinder}
          onExport={handleExportMarkdown}
          onCopyResumeCommand={handleCopyResumeCommand}
          onDelete={handleDeleteSingle}
          onPin={viewMode === 'recent' ? undefined : handleTogglePin}
          onArchive={handleToggleArchive}
          isPinned={pinnedSessions.has(contextMenu.session.id)}
          isArchived={archivedSessions.has(contextMenu.session.id)}
          onLocateInFolder={viewMode === 'recent' ? handleLocateInFolder : undefined}
          onSelectMode={handleSelectSession}
          onToggleUnread={handleToggleUnread}
          isUnread={unreadSessions.has(contextMenu.session.id)}
          onClose={() => setContextMenu(null)}
        />
      )}

      {/* Project context menu */}
      {projectMenu && (
        <ProjectContextMenu
          x={projectMenu.x}
          y={projectMenu.y}
          project={projectMenu.project}
          onNewSession={handleNewSessionInProject}
          onDeleteAll={handleDeleteAllInProject}
          onPin={handleToggleProjectPin}
          onEditNote={setEditingNoteProject}
          onOpenInExplorer={projectMenu.project.startsWith('ssh://') ? undefined : handleOpenInExplorer}
          onLoadAll={projectMenu.project.startsWith('ssh://') ? handleLoadAllInProject : undefined}
          isLoadingAll={loadingAllProject === projectMenu.project}
          isPinned={pinnedSessions.has(`project:${projectMenu.project}`)}
          onToggleHidden={handleToggleProjectHidden}
          isHidden={hiddenProjects.has(projectMenu.project)}
          onClose={() => setProjectMenu(null)}
        />
      )}

      {/* Delete single confirm dialog */}
      {deleteTarget && (
        <ConfirmDialog
          open={true}
          title={t('conv.delete')}
          message={t('conv.deleteConfirm')}
          detail={displayName(deleteTarget) || deleteTarget.preview}
          variant="danger"
          confirmLabel={t('conv.delete')}
          onConfirm={() => {
            executeDelete(deleteTarget.id, deleteTarget.path);
            setDeleteTarget(null);
          }}
          onCancel={() => setDeleteTarget(null)}
        />
      )}

      {/* Delete all confirm dialog */}
      {deleteAllTarget && (
        <ConfirmDialog
          open={true}
          title={t('conv.deleteAll')}
          message={
            deleteAllTarget.projectKey === '__batch__'
              ? t('conv.deleteAllConfirm')
                  .replace('{count}', String(deleteAllTarget.count))
                  .replace('{project}', t('conv.selected').replace('{n}', String(deleteAllTarget.count)))
              : t('conv.deleteAllConfirm')
                  .replace('{count}', String(deleteAllTarget.count))
                  .replace('{project}', projectDisplayName(deleteAllTarget.projectKey))
          }
          detail={t('conv.deleteAllConfirmDetail')}
          variant="danger"
          confirmLabel={t('conv.delete')}
          onConfirm={deleteAllTarget.projectKey === '__batch__' ? confirmBatchDelete : confirmDeleteAll}
          onCancel={() => setDeleteAllTarget(null)}
        />
      )}
    </div>
  );
}
