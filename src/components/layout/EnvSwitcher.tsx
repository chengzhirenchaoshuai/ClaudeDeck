import { useEffect, useMemo, useRef, useState } from 'react';
import { useChatStore } from '../../stores/chatStore';
import { useSessionStore } from '../../stores/sessionStore';
import { useSettingsStore } from '../../stores/settingsStore';
import { remoteUri, switchEnv } from '../../lib/remote';
import { envForMode, LOCAL_ENV, RUN_MODES, runModeOf, type RunMode } from '../../lib/run-env';
import { envActivities, topActivity, type EnvActivity } from '../../lib/env-activity';
import { localMounts, localToRemote } from '../../lib/remote-mount';
import { confirmRemoteDir } from '../../lib/remote-dir';
import { useT } from '../../lib/i18n';
import { MODE_STYLE, ModeIcon } from '../shared/RunModeBadge';
import { RemoteErrorText } from '../settings/RemoteErrorText';
import { open as openDialog } from '@tauri-apps/plugin-dialog';

const ACTIVITY_DOT: Record<EnvActivity, string> = {
  awaiting: 'bg-warning animate-pulse-soft',
  running: 'bg-success animate-pulse-soft',
  unread: 'bg-accent',
};

/** 其他环境里有会话在等确认 / 运行中 / 未读时的小圆点 */
function ActivityDot({ activity, className = '' }: { activity: EnvActivity | undefined; className?: string }) {
  const t = useT();
  if (!activity) return null;
  return (
    <span title={t(`env.activity.${activity}`)}
      className={`w-1.5 h-1.5 rounded-full flex-shrink-0 ${ACTIVITY_DOT[activity]} ${className}`} />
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

/** 侧栏顶部的运行模式切换：直装 / 容器 / 远程主机，下面一行是当前主机。没有配置主机时不显示 */
export function EnvSwitcher() {
  const t = useT();
  const hosts = useSessionStore((s) => s.remoteHosts);
  const hostsLoaded = useSessionStore((s) => s.remoteHostsLoaded);
  const activeEnv = useSettingsStore((s) => s.activeEnv);
  const activities = useEnvActivities();
  const [open, setOpen] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);

  // 下拉展开时，点击外部或按 Esc 收起
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  if (hosts.length === 0 && activeEnv === LOCAL_ENV) return null;
  const mode = runModeOf(activeEnv, hosts);
  // 只列出有主机的模式；当前模式总是列出（它的主机可能已不在配置里）
  const modes = RUN_MODES.filter((m) => m === mode || envForMode(m, hosts, {}) !== null);
  const siblings = hosts.filter((h) => runModeOf(h.id, hosts) === mode);
  // 当前主机不在配置里（被删）：照实显示，不能显示成本机
  const missing = hostsLoaded && mode !== 'native' && !siblings.some((h) => h.id === activeEnv);
  // 当前环境的动态在会话列表里就能看到，这里只提示其他环境的
  const activityOf = (m: RunMode) => topActivity(
    [LOCAL_ENV, ...hosts.map((h) => h.id)]
      .filter((env) => env !== activeEnv && runModeOf(env, hosts) === m)
      .map((env) => activities[env]),
  );
  const canPick = siblings.some((h) => h.id !== activeEnv);

  const pickMode = (m: RunMode) => {
    setOpen(false);
    if (m === mode) return;
    const env = envForMode(m, hosts, useSettingsStore.getState().envPrefs);
    if (env) switchEnv(env);
  };

  return (
    <div className="px-3 mb-3">
      <div className="flex gap-0.5 p-1 rounded-xl bg-bg-secondary border border-border-subtle">
        {modes.map((m) => (
          <button
            key={m}
            onClick={() => pickMode(m)}
            aria-pressed={m === mode}
            title={t(`env.mode.${m}Hint`)}
            className={`relative flex-auto min-w-0 flex items-center justify-center gap-1 px-1 py-1.5 rounded-lg text-xs transition-smooth
              ${m === mode ? `${MODE_STYLE[m].active} font-medium` : 'text-text-muted hover:text-text-primary hover:bg-bg-tertiary'}`}
          >
            <ModeIcon mode={m} />
            <span className="truncate">{t(`env.modeShort.${m}`)}</span>
            {m !== mode && <ActivityDot activity={activityOf(m)} className="absolute top-1 right-1" />}
          </button>
        ))}
      </div>
      {mode !== 'native' && (
        <div ref={boxRef} className="relative mt-1">
          <button
            onClick={() => setOpen((v) => !v)}
            disabled={!canPick}
            className="w-full flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs text-left
              enabled:hover:bg-bg-secondary transition-smooth"
            title={missing ? t('env.hostMissing').replace('{host}', activeEnv) : activeEnv}
          >
            <span className={`w-1.5 h-1.5 rounded-full flex-shrink-0 ${missing ? 'bg-red-500' : MODE_STYLE[mode].dot}`} />
            <span className={`flex-1 min-w-0 truncate ${missing ? 'text-red-500' : 'text-text-primary'}`}>
              {missing ? t('env.hostMissing').replace('{host}', activeEnv) : activeEnv}
            </span>
            <ActivityDot activity={activityOf(mode)} />
            {canPick && (
              <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor"
                strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"
                className={`flex-shrink-0 text-text-tertiary transition-transform ${open ? 'rotate-180' : ''}`}>
                <path d="M4 6l4 4 4-4" />
              </svg>
            )}
          </button>
          {open && (
            <div className="absolute left-0 right-0 top-full mt-1 z-50 p-1 rounded-xl
              bg-bg-secondary border border-border-subtle shadow-lg max-h-64 overflow-y-auto">
              {siblings.map((h) => (
                <button
                  key={h.id}
                  onClick={() => { setOpen(false); switchEnv(h.id); }}
                  className={`w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-xs text-left transition-smooth
                    ${activeEnv === h.id
                      ? `${MODE_STYLE[mode].active} font-medium`
                      : 'text-text-muted hover:text-text-primary hover:bg-bg-tertiary'}`}
                  title={h.id}
                >
                  <span className={`w-1.5 h-1.5 rounded-full flex-shrink-0 ${MODE_STYLE[mode].dot}`} />
                  <span className="flex-1 min-w-0 truncate">{h.id}</span>
                  {h.id !== activeEnv && <ActivityDot activity={activities[h.id]} />}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** 与输入的写法无关地比较两个远端目录 */
const sameUri = (a: string, b: string) => a.replace(/\/+$/, '').toLowerCase() === b.replace(/\/+$/, '').toLowerCase();

/**
 * 远程环境下输入远端项目目录并打开；onOpen 收到完整的 ssh:// URI。
 * 打开前确认目录存在。下方列出这台主机最近用过的目录，exclude 里的（别处已列出）不重复列。
 */
export function RemotePathInput({ hostId, onOpen, exclude = [] }: {
  hostId: string;
  onOpen: (uri: string) => void;
  exclude?: string[];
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
      {mounts.length > 0 && (
        <button
          onClick={pickLocal}
          disabled={checking}
          title={t('remote.mounts.pickFolder')}
          className="px-2 py-1.5 rounded border border-border-subtle text-xs text-text-muted
            hover:bg-bg-secondary hover:text-text-primary transition-smooth"
        >
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor"
            strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
            <path d="M2 4.5A1.5 1.5 0 013.5 3h3l1.5 1.5h4.5A1.5 1.5 0 0114 6v5.5a1.5 1.5 0 01-1.5 1.5h-9A1.5 1.5 0 012 11.5z" />
          </svg>
        </button>
      )}
    </div>
    {error && <div className="mt-1 text-left"><RemoteErrorText raw={error} className="text-[11px]" /></div>}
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
