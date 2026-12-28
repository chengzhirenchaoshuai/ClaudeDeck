import { useState, useCallback, useEffect } from 'react';
import { open } from '@tauri-apps/plugin-dialog';
import { useSettingsStore } from '../../stores/settingsStore';
import { useUpdateStore } from '../../stores/updateStore';
import { useChatStore } from '../../stores/chatStore';
import { useSessionStore } from '../../stores/sessionStore';
import { ConversationList } from '../conversations/ConversationList';
import { useT } from '../../lib/i18n';
import { useAgentStore } from '../../stores/agentStore';
import { EnvSwitcher, RemotePathInput } from './EnvSwitcher';
import { LOCAL_ENV } from '../../lib/remote';
import { refreshAll } from '../../lib/session-sync';
import { useAppVersion } from '../../hooks/useAppVersion';

export function Sidebar() {
  const [remotePathOpen, setRemotePathOpen] = useState(false);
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
    // 远程环境下没有本机文件夹选择框，改为展开路径输入
    if (isRemoteEnv) {
      setRemotePathOpen((open) => !open);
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
        className="flex items-center justify-between mb-6 px-5 cursor-default">
        <div className="flex items-center">
          {/* 文字 Logo：CDeck，C 用主题色 */}
          <div className="flex items-center gap-2">
            <button
              onClick={() => toggleUsage('activity')}
              className="rounded-lg focus:outline-none focus:ring-2 focus:ring-accent/40"
              title={t('usage.tabActivity')}
            >
              <img src="/app-icon.png" alt="" className="w-8 h-8" />
            </button>
            <span className="text-[18px] font-bold tracking-wide text-text-primary">
              <span className="text-accent">C</span>Deck
            </span>
            <span className="text-[16px] text-success">♧</span>
            {appVersion && (
              <span className="self-end mb-0.5 text-[11px] text-text-tertiary">
                v{appVersion}{import.meta.env.DEV ? ' Dev' : ''}
              </span>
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

      <EnvSwitcher />

      {/* New Chat — navigate to WelcomeScreen where user picks a folder */}
      <div className="px-3">
      {/* New Chat — 只跳转到新建页面，选好文件夹并发送第一条消息时才真正创建 */}
      <button onClick={() => {
        const currentTabId = useSessionStore.getState().selectedSessionId;
        if (currentTabId) {
          useChatStore.getState().ensureTab(currentTabId);
          useAgentStore.getState().saveToCache(currentTabId);
        }
        useSessionStore.getState().setSelectedSession(null);
      }}
        className="w-full py-2.5 px-4 rounded-[20px] text-sm font-medium
          bg-accent hover:bg-accent-hover text-text-inverse
          hover:shadow-glow transition-smooth mb-2
          flex items-center justify-center gap-2">
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none"
          stroke="currentColor" strokeWidth="2" strokeLinecap="round">
          <path d="M8 3v10M3 8h10" />
        </svg>
        {t('sidebar.newChat')}
      </button>
      <button
        onClick={addExistingProject}
        className="w-full py-2.5 px-4 rounded-[16px] text-sm font-medium
          border border-border-subtle bg-bg-secondary text-text-primary
          hover:bg-bg-tertiary hover:border-border-default
          transition-smooth mb-4 flex items-center justify-center gap-2"
        title={t('sidebar.addProjectTitle')}
      >
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none"
          stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"
          strokeLinejoin="round">
          <path d="M2.5 4.5h4l1.2 1.5h5.8v6.5a1 1 0 0 1-1 1h-10a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1z" />
          <path d="M11 8v3M9.5 9.5h3" />
        </svg>
        {t('sidebar.addProject')}
      </button>
      {isRemoteEnv && remotePathOpen && (
        <div className="mb-4">
          <RemotePathInput
            hostId={activeEnv}
            onOpen={(uri) => { startProjectDraft(uri); setRemotePathOpen(false); }}
          />
        </div>
      )}
      </div>

      {/* Conversation History */}
      <div className="flex-1 overflow-y-auto overflow-x-hidden min-h-0 -mr-1.5 pr-1.5">
        <ConversationList />
      </div>

      {/* Footer */}
      <div className="pt-3 mt-3 border-t border-border-subtle px-3">
        <button onClick={handleRefresh} disabled={isRefreshing} title={t('sidebar.refreshTitle')}
          className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl
            text-sm text-text-muted hover:bg-bg-secondary hover:text-text-primary
            transition-smooth disabled:opacity-50">
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor"
            strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"
            className={isRefreshing ? 'animate-spin' : ''}>
            <path d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9M13.5 2.5v3h-3" />
          </svg>
          {isRefreshing ? t('sidebar.refreshing') : t('sidebar.refresh')}
        </button>
        <button onClick={() => toggleUsage('usage')}
          className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl
            text-sm text-text-muted hover:bg-bg-secondary hover:text-text-primary
            transition-smooth">
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none"
            stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
            <path d="M3 13V8M8 13V3M13 13V6" />
          </svg>
          {t('usage.title')}
        </button>
        <button onClick={toggleSettings}
          className="w-full flex items-center gap-2.5 px-3 py-2 rounded-xl
            text-sm text-text-muted hover:bg-bg-secondary hover:text-text-primary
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
