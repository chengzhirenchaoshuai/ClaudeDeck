import { useState, useCallback, useEffect } from 'react';
import { open } from '@tauri-apps/plugin-dialog';
import { useSettingsStore } from '../../stores/settingsStore';
import { useUpdateStore } from '../../stores/updateStore';
import { useChatStore } from '../../stores/chatStore';
import { useSessionStore } from '../../stores/sessionStore';
import { ConversationList } from '../conversations/ConversationList';
import { useT } from '../../lib/i18n';
import { useAgentStore } from '../../stores/agentStore';
import { EnvNotice, RemoteFolderDialog } from './EnvSwitcher';
import { LOCAL_ENV } from '../../lib/remote';
import { refreshAll } from '../../lib/session-sync';
import { useAppVersion } from '../../hooks/useAppVersion';

export function Sidebar() {
  const [remotePathOpen, setRemotePathOpen] = useState(false);
  const closeRemotePath = useCallback(() => setRemotePathOpen(false), []);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const activeEnv = useSettingsStore((s) => s.activeEnv);
  const isRemoteEnv = activeEnv !== LOCAL_ENV;
  const toggleSidebar = useSettingsStore((s) => s.toggleSidebar);
  const toggleSettings = useSettingsStore((s) => s.toggleSettings);
  const toggleUsage = useSettingsStore((s) => s.toggleUsage);
  // 设置按钮上的提示点：CLI 有新版本显示红点，应用有新版本（尚未开始下载）显示绿点。
  // 打开设置后记为已看过，同一版本不再提示，出现更新的版本时再亮
  const appUpdateVersion = useUpdateStore((s) => (s.phase === 'available' ? s.version : ''));
  // CLI 更新只针对本机，在容器 / 远程主机模式下不提示，也不记为已看过
  const cliLatestVersion = useSettingsStore((s) => (s.activeEnv === LOCAL_ENV && s.cliUpdateAvailable ? s.cliLatestVersion || 'unknown' : ''));
  const seenCliUpdate = useSettingsStore((s) => s.seenCliUpdate);
  const seenAppUpdate = useSettingsStore((s) => s.seenAppUpdate);
  const settingsOpen = useSettingsStore((s) => s.settingsOpen);
  const updateAvailable = !!appUpdateVersion && appUpdateVersion !== seenAppUpdate;
  const cliUpdateAvailable = !!cliLatestVersion && cliLatestVersion !== seenCliUpdate;
  useEffect(() => {
    if (settingsOpen) useSettingsStore.getState().markUpdatesSeen(cliLatestVersion, appUpdateVersion);
  }, [settingsOpen, cliLatestVersion, appUpdateVersion]);
  const t = useT();
  const appVersion = useAppVersion();

  const startProjectDraft = (folderPath: string) => {
    useSettingsStore.getState().setWorkingDirectory(folderPath);

    const currentTabId = useSessionStore.getState().selectedSessionId;
    if (currentTabId) {
      useChatStore.getState().ensureTab(currentTabId);
      useAgentStore.getState().saveToCache(currentTabId);
    }

    const newDraftId = `draft_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    useChatStore.getState().ensureTab(newDraftId);
    useChatStore.getState().resetTab(newDraftId);
    useSessionStore.getState().addDraftSession(newDraftId, folderPath);
  };

  const addExistingProject = async () => {
    // 容器 / 远程主机里的目录用弹窗输入路径
    if (isRemoteEnv) {
      setRemotePathOpen(true);
      return;
    }
    const selected = await open({
      directory: true,
      multiple: false,
      title: t('sidebar.addProjectTitle'),
    });
    if (typeof selected === 'string') {
      startProjectDraft(selected);
    }
  };

  const handleRefresh = useCallback(async () => {
    if (isRefreshing) return;
    setIsRefreshing(true);
    try {
      await refreshAll();
    } finally {
      setIsRefreshing(false);
    }
  }, [isRefreshing]);

  // Window dragging handled via CSS -webkit-app-region: drag on the top strip

  return (
    <div className="flex flex-col h-full pt-1 pb-4">
      {/* Logo area */}
      <div
        className="flex items-center justify-between mb-5 px-4 cursor-default">
        <div className="flex items-center">
          {/* 文字 Logo：CDeck，C 用主题色 */}
          <div className="flex items-center gap-2">
            <button
              onClick={() => toggleUsage('activity')}
              className="rounded-lg focus:outline-none focus:ring-2 focus:ring-accent/40"
              title={appVersion ? `${t('usage.tabActivity')} · v${appVersion}` : t('usage.tabActivity')}
            >
              <img src="/app-icon.png" alt="" className="w-8 h-8" />
            </button>
            <span className="text-[18px] font-bold tracking-wide text-text-primary">
              <span className="text-accent">C</span>Deck
            </span>
            <span className="text-[16px] text-success">♧</span>
            {/* 版本号在设置底部能看到，这里只标出开发版，避免和正式版混淆 */}
            {import.meta.env.DEV && (
              <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-warning/15 text-warning">Dev</span>
            )}
          </div>
        </div>
        <button onClick={toggleSidebar}
          className="p-1.5 rounded-lg hover:bg-bg-tertiary text-text-tertiary
            transition-smooth" title={t('sidebar.hide')}>
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none"
            stroke="currentColor" strokeWidth="1.5">
            <path d="M10 4L6 8L10 12" />
          </svg>
        </button>
      </div>

      <EnvNotice />

      <div className="px-3">
      <div className="flex items-center gap-2 mb-4">
      {/* New Chat — 只跳转到新建页面，选好文件夹并发送第一条消息时才真正创建 */}
      <button onClick={() => {
        const currentTabId = useSessionStore.getState().selectedSessionId;
        if (currentTabId) {
          useChatStore.getState().ensureTab(currentTabId);
          useAgentStore.getState().saveToCache(currentTabId);
        }
        useSessionStore.getState().setSelectedSession(null);
      }}
        className="flex-1 min-w-0 h-9 px-4 rounded-[20px] text-sm font-medium
          bg-accent hover:bg-accent-hover text-text-inverse
          hover:shadow-glow transition-smooth
          flex items-center justify-center gap-2">
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none"
          stroke="currentColor" strokeWidth="2" strokeLinecap="round">
          <path d="M8 3v10M3 8h10" />
        </svg>
        {t('sidebar.newChat')}
      </button>
      <button
        onClick={addExistingProject}
        className="flex-shrink-0 w-9 h-9 rounded-[20px]
          border border-border-subtle bg-bg-secondary text-text-primary
          hover:bg-bg-tertiary hover:border-border-default
          transition-smooth flex items-center justify-center"
        title={t('sidebar.addProjectTitle')}
        aria-label={t('sidebar.addProject')}
      >
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none"
          stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"
          strokeLinejoin="round">
          <path d="M2.5 4.5h4l1.2 1.5h5.8v6.5a1 1 0 0 1-1 1h-10a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1z" />
          <path d="M11 8v3M9.5 9.5h3" />
        </svg>
      </button>
      </div>
      {isRemoteEnv && remotePathOpen && (
        <RemoteFolderDialog
          hostId={activeEnv}
          onOpen={(uri) => { startProjectDraft(uri); setRemotePathOpen(false); }}
          onClose={closeRemotePath}
        />
      )}
      </div>

      {/* Conversation History */}
      <div className="flex-1 overflow-y-auto overflow-x-hidden min-h-0 -mr-1.5 pr-1.5">
        <ConversationList />
      </div>

      {/* Footer */}
      <div className="flex gap-1 pt-2 mt-2 border-t border-border-subtle px-3">
        <button onClick={handleRefresh} disabled={isRefreshing} title={t('sidebar.refreshTitle')}
          className="flex-1 min-w-0 flex flex-col items-center gap-1 py-2 rounded-xl
            text-[11px] text-text-muted hover:bg-bg-secondary hover:text-text-primary
            transition-smooth disabled:opacity-50">
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor"
            strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"
            className={isRefreshing ? 'animate-spin' : ''}>
            <path d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9M13.5 2.5v3h-3" />
          </svg>
          {t('sidebar.refresh')}
        </button>
        <button onClick={() => toggleUsage('usage')}
          className="flex-1 min-w-0 flex flex-col items-center gap-1 py-2 rounded-xl
            text-[11px] text-text-muted hover:bg-bg-secondary hover:text-text-primary
            transition-smooth">
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none"
            stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
            <path d="M3 13V8M8 13V3M13 13V6" />
          </svg>
          {t('usage.title')}
        </button>
        <button onClick={toggleSettings}
          className="flex-1 min-w-0 flex flex-col items-center gap-1 py-2 rounded-xl
            text-[11px] text-text-muted hover:bg-bg-secondary hover:text-text-primary
            transition-smooth">
          <div className="relative">
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none"
              stroke="currentColor" strokeWidth="1.5">
              <circle cx="8" cy="8" r="2" />
              <path d="M8 1v2M8 13v2M1 8h2M13 8h2M3.05 3.05l1.41 1.41M11.54 11.54l1.41 1.41M3.05 12.95l1.41-1.41M11.54 4.46l1.41-1.41" />
            </svg>
            {(updateAvailable || cliUpdateAvailable) && (
              <span className={`absolute -top-1 -right-1.5 w-2 h-2 rounded-full
                border-[1.5px] border-bg-sidebar ${cliUpdateAvailable ? 'bg-red-500' : 'bg-green-500'}`} />
            )}
          </div>
          {t('settings.title')}
        </button>
      </div>
    </div>
  );
}
