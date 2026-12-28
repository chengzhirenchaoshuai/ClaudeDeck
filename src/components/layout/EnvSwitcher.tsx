import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { useChatStore } from '../../stores/chatStore';
import { useSessionStore } from '../../stores/sessionStore';
import { useSettingsStore } from '../../stores/settingsStore';
import { remoteUri, switchEnv } from '../../lib/remote';
import { envForMode, envLabel, LOCAL_ENV, RUN_MODES, runModeOf, type RunMode } from '../../lib/run-env';
import { envActivities, type EnvActivity } from '../../lib/env-activity';
import { localMounts, localToRemote } from '../../lib/remote-mount';
import { confirmRemoteDir } from '../../lib/remote-dir';
import { useT } from '../../lib/i18n';
import { MODE_STYLE, ModeIcon } from '../shared/RunModeBadge';
import { Row, Section } from '../settings/GeneralTab';
import { RemoteErrorText } from '../settings/RemoteErrorText';
import { open as openDialog } from '@tauri-apps/plugin-dialog';

const ACTIVITY_DOT: Record<EnvActivity, string> = {
  awaiting: 'bg-warning animate-pulse-soft',
  running: 'bg-success animate-pulse-soft',
  unread: 'bg-accent',
};

/** 其他环境里有会话在等确认 / 运行中 / 未读时的小圆点 */
function ActivityDot({ activity }: { activity: EnvActivity | undefined }) {
  const t = useT();
  if (!activity) return null;
  return (
    <span title={t(`env.activity.${activity}`)}
      className={`w-1.5 h-1.5 rounded-full flex-shrink-0 ${ACTIVITY_DOT[activity]}`} />
  );
}

/** 各环境的会话动态 */
function useEnvActivities(): Record<string, EnvActivity> {
  const sessions = useSessionStore((s) => s.sessions);
  const running = useSessionStore((s) => s.runningSessions);
  const unread = useSessionStore((s) => s.unreadSessions);
  // 标签页表在流式输出时变化很频繁，这里取成字符串，内容没变就不重新渲染
  const awaitingIds = useChatStore((s) =>
    [...s.tabs].filter(([, tab]) => tab.activityStatus.phase === 'awaiting').map(([id]) => id).join('\n'));
  return useMemo(
    () => envActivities(sessions, { awaiting: new Set(awaitingIds.split('\n')), running, unread }),
    [sessions, running, unread, awaitingIds],
  );
}

/** 当前主机是否已不在配置里（被删）。主机列表还没读到时不算 */
function useHostMissing(): boolean {
  const activeEnv = useSettingsStore((s) => s.activeEnv);
  return useSessionStore((s) =>
    s.remoteHostsLoaded && activeEnv !== LOCAL_ENV && !s.remoteHosts.some((h) => h.id === activeEnv));
}

/**
 * 侧栏顶部的提示，平时不显示：当前主机已被删除，或其他环境里有会话在等确认 / 运行中 / 未读。
 * 切换运行模式在「设置 → 会话」里（RunModeSection），这里点一下可直接过去处理。
 */
export function EnvNotice() {
  const t = useT();
  const hosts = useSessionStore((s) => s.remoteHosts);
  const activeEnv = useSettingsStore((s) => s.activeEnv);
  const openSettings = useSettingsStore((s) => s.openSettings);
  const missing = useHostMissing();
  const activities = useEnvActivities();
  // 当前环境的动态在会话列表里就能看到；已删除的主机切不过去，不提示
  const others = [LOCAL_ENV, ...hosts.map((h) => h.id)].filter((env) => env !== activeEnv && activities[env]);
  if (!missing && others.length === 0) return null;

  const rowCls = `w-full flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs text-left
    hover:bg-bg-secondary transition-smooth`;
  return (
    <div className="px-3 mb-3">
      {missing && (
        <button onClick={() => openSettings('session')} title={t('env.openSettings')} className={`${rowCls} text-red-500`}>
          <span className="w-1.5 h-1.5 rounded-full flex-shrink-0 bg-red-500" />
          <span className="flex-1 min-w-0 truncate">{t('env.hostMissing').replace('{host}', activeEnv)}</span>
        </button>
      )}
      {others.map((env) => {
        const name = envLabel(env, hosts, t);
        const text = `${name}: ${t(`env.activity.${activities[env]}`)}`;
        return (
          <button key={env} onClick={() => switchEnv(env)} className={`${rowCls} text-text-muted`}
            title={`${text}\n${t('env.switchTo').replace('{env}', name)}`}>
            <ActivityDot activity={activities[env]} />
            <span className="flex-1 min-w-0 truncate">{text}</span>
          </button>
        );
      })}
    </div>
  );
}

/** 设置里的运行模式：直装 / 容器 / 远程主机，以及用哪台主机 */
export function RunModeSection() {
  const t = useT();
  const hosts = useSessionStore((s) => s.remoteHosts);
  const activeEnv = useSettingsStore((s) => s.activeEnv);
  const openSettings = useSettingsStore((s) => s.openSettings);
  // 当前主机被删时照实显示，不能显示成本机
  const missing = useHostMissing();
  const mode = runModeOf(activeEnv, hosts);
  // 只列出有主机的模式；当前模式总是列出（它的主机可能已不在配置里）
  const modes = RUN_MODES.filter((m) => m === mode || envForMode(m, hosts, {}) !== null);
  const siblings = hosts.filter((h) => runModeOf(h.id, hosts) === mode);

  const pickMode = (m: RunMode) => {
    if (m === mode) return;
    const env = envForMode(m, hosts, useSettingsStore.getState().envPrefs);
    if (env) switchEnv(env);
  };

  return (
    <Section title={t('settings.section.runMode')}>
      <Row title={t('settings.runMode')} hint={t(`env.mode.${mode}Hint`)}>
        {modes.length > 1 ? (
          <div className="flex gap-0.5 p-1 rounded-xl bg-bg-secondary border border-border-subtle">
            {modes.map((m) => (
              <button key={m} onClick={() => pickMode(m)} aria-pressed={m === mode} title={t(`env.mode.${m}Hint`)}
                className={`flex items-center gap-1.5 px-3 py-1 rounded-lg text-xs whitespace-nowrap transition-smooth
                  ${m === mode ? `${MODE_STYLE[m].active} font-medium` : 'text-text-muted hover:text-text-primary hover:bg-bg-tertiary'}`}>
                <ModeIcon mode={m} />
                {t(`env.mode.${m}`)}
              </button>
            ))}
          </div>
        ) : (
          <button onClick={() => openSettings('remote')} className="text-[12px] text-accent hover:underline">
            {t('env.addHost')}
          </button>
        )}
      </Row>
      {mode !== 'native' && (
        <Row title={t('settings.runModeHost')}
          hint={missing && <span className="text-red-500">{t('env.hostMissing').replace('{host}', activeEnv)}</span>}>
          <select
            value={activeEnv}
            onChange={(e) => switchEnv(e.target.value)}
            className="h-8 max-w-[240px] px-2 rounded-lg bg-bg-secondary border border-border-subtle
              text-[13px] text-text-primary outline-none focus:border-accent/60"
          >
            {!siblings.some((h) => h.id === activeEnv) && <option value={activeEnv} disabled>{activeEnv}</option>}
            {siblings.map((h) => <option key={h.id} value={h.id}>{h.id}</option>)}
          </select>
        </Row>
      )}
    </Section>
  );
}

/** 与输入的写法无关地比较两个远端目录 */
const sameUri = (a: string, b: string) => a.replace(/\/+$/, '').toLowerCase() === b.replace(/\/+$/, '').toLowerCase();

/**
 * 远程环境下输入远端项目目录并打开；onOpen 收到完整的 ssh:// URI。
 * 打开前确认目录存在。下方列出这台主机最近用过的目录，exclude 里的（别处已列出）不重复列。
 */
export function RemotePathInput({ hostId, onOpen, exclude = [], autoFocus }: {
  hostId: string;
  onOpen: (uri: string) => void;
  exclude?: string[];
  autoFocus?: boolean;
}) {
  const t = useT();
  const [value, setValue] = useState('');
  const [error, setError] = useState('');
  const [checking, setChecking] = useState(false);
  const host = useSessionStore((s) => s.remoteHosts.find((h) => h.id === hostId));
  const recent = useSettingsStore((s) => s.recentRemotePaths[hostId]);
  const linux = host?.platform === 'linux';
  const mounts = localMounts(host?.mounts);
  const shownRecent = (recent ?? [])
    .filter((p) => !exclude.some((uri) => sameUri(uri, remoteUri(hostId, p))))
    .slice(0, 5);

  const openPath = async (path: string) => {
    const uri = remoteUri(hostId, path);
    if (!uri || checking) return;
    setChecking(true);
    setError('');
    try {
      const failed = await confirmRemoteDir(hostId, path.trim());
      // 检查要走 SSH，期间用户可能已切到别的环境，那就不再打开
      if (useSettingsStore.getState().activeEnv !== hostId) return;
      if (failed !== null) { setError(failed); return; }
      setValue('');
      onOpen(uri);
    } finally {
      setChecking(false);
    }
  };
  // 主机配了目录映射时，可以直接选本机文件夹，换算成远端看到的路径
  const pickLocal = async () => {
    const selected = await openDialog({
      directory: true,
      multiple: false,
      title: t('remote.mounts.pickFolder'),
      defaultPath: mounts[0]?.local,
    }).catch(() => null);
    if (typeof selected !== 'string') return;
    const remote = localToRemote(mounts, selected);
    if (!remote) { setError(t('remote.mounts.outside')); return; }
    await openPath(remote);
  };
  return (
    <div className="w-full">
    <div className="flex items-center gap-2 w-full">
      <input
        autoFocus={autoFocus}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) void openPath(value); }}
        placeholder={t(linux ? 'remote.pathPlaceholderLinux' : 'remote.pathPlaceholder')}
        className="flex-1 min-w-0 px-2.5 py-1.5 rounded border border-border-subtle bg-bg-secondary
          text-xs text-text-primary placeholder:text-text-tertiary outline-none focus:border-accent"
      />
      <button
        onClick={() => void openPath(value)}
        disabled={!value.trim() || checking}
        className="px-2.5 py-1.5 rounded border border-border-subtle text-xs text-text-muted whitespace-nowrap
          hover:bg-bg-secondary hover:text-text-primary transition-smooth disabled:opacity-50"
      >
        {t(checking ? 'remote.dir.checking' : 'env.open')}
      </button>
    </div>
    {error && <div className="mt-1 text-left"><RemoteErrorText raw={error} className="text-[11px]" /></div>}
    {/* 目录映射把本机文件夹挂进了远端：可以在 Windows 里选，打开的仍是远端路径 */}
    {mounts.length > 0 && (
      <button onClick={pickLocal} disabled={checking} title={t('remote.mounts.pickHint')}
        className="mt-1.5 block text-[11px] text-accent hover:underline disabled:opacity-50">
        {t('remote.mounts.pickFromWindows')}
      </button>
    )}
    {shownRecent.length > 0 && (
      <div className="mt-1.5 flex flex-wrap items-center gap-1 text-[11px]">
        <span className="text-text-tertiary">{t('remote.dir.recent')}</span>
        {shownRecent.map((p) => (
          <button key={p} title={p} disabled={checking} onClick={() => void openPath(p)}
            className="max-w-full truncate px-1.5 py-0.5 rounded bg-bg-secondary text-text-muted
              hover:text-text-primary transition-smooth disabled:opacity-50">
            {p}
          </button>
        ))}
      </div>
    )}
    </div>
  );
}

/** 容器 / 远程主机模式下「添加文件夹」的弹窗：侧栏太窄，放不下完整路径 */
export function RemoteFolderDialog({ hostId, onOpen, onClose }: {
  hostId: string;
  onOpen: (uri: string) => void;
  onClose: () => void;
}) {
  const t = useT();
  const hosts = useSessionStore((s) => s.remoteHosts);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  // 挂到 body：侧栏有 overflow 和毛玻璃，留在里面会被裁掉
  return createPortal(
    <div className="fixed inset-0 z-[9999] flex items-center justify-center"
      onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="absolute inset-0 bg-black/30 pointer-events-none" />
      <div role="dialog" aria-label={t('sidebar.addProject')}
        className="relative w-[min(90vw,480px)] p-5 rounded-2xl bg-bg-card border border-border-subtle shadow-2xl animate-fade-in">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-[15px] font-semibold text-text-primary">{t('sidebar.addProject')}</h2>
          <button onClick={onClose} title={t('window.close')} aria-label={t('window.close')}
            className="-mr-1.5 p-1.5 rounded-lg text-text-tertiary hover:bg-bg-tertiary hover:text-text-primary transition-smooth">
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor"
              strokeWidth="1.5" strokeLinecap="round">
              <path d="M4 4l8 8M12 4l-8 8" />
            </svg>
          </button>
        </div>
        <p className="mt-1 mb-4 text-[12px] text-text-tertiary">
          {t('env.remoteWelcome').replace('{env}', envLabel(hostId, hosts, t))}
        </p>
        <RemotePathInput hostId={hostId} onOpen={onOpen} autoFocus />
      </div>
    </div>,
    document.body,
  );
}
