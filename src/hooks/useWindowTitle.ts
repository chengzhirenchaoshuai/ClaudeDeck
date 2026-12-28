import { useEffect } from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { useSettingsStore } from '../stores/settingsStore';
import { useSessionStore } from '../stores/sessionStore';
import { useRunMode } from '../components/shared/RunModeBadge';
import { APP_NAME } from '../lib/edition';
import { LOCAL_ENV } from '../lib/run-env';

/** 系统窗口标题（任务栏、Alt+Tab 里显示）：模式 · 项目 - 应用名。没配置过主机时不写模式 */
export function windowTitle(modeLabel: string, projectPath: string): string {
  const project = projectPath.split(/[\\/]/).filter(Boolean).pop() ?? '';
  const context = [modeLabel, project].filter(Boolean).join(' · ');
  const app = `${APP_NAME}${import.meta.env.DEV ? ' Dev' : ''}`;
  return context ? `${context} - ${app}` : app;
}

export function useWindowTitle() {
  const { env, label } = useRunMode();
  const hasHosts = useSessionStore((s) => s.remoteHosts.length > 0);
  const workingDirectory = useSettingsStore((s) => s.workingDirectory);
  const title = windowTitle(env !== LOCAL_ENV || hasHosts ? label : '', workingDirectory);
  useEffect(() => {
    getCurrentWindow().setTitle(title).catch((e) => console.warn('[ClaudeDeck] 设置窗口标题失败:', e));
  }, [title]);
}
