import { useEffect, useRef, useState } from 'react';
import { useSessionStore } from '../../stores/sessionStore';
import { useSettingsStore } from '../../stores/settingsStore';
import { remoteUri, switchEnv } from '../../lib/remote';
import { envForMode, LOCAL_ENV, RUN_MODES, runModeOf, type RunMode } from '../../lib/run-env';
import { localMounts, localToRemote } from '../../lib/remote-mount';
import { useT } from '../../lib/i18n';
import { open as openDialog } from '@tauri-apps/plugin-dialog';

/** 各模式的颜色与图标：直装 = 电脑，容器 = 箱子，远程主机 = 服务器 */
const MODE_STYLE: Record<RunMode, { dot: string; active: string; icon: string }> = {
  native: {
    dot: 'bg-success', active: 'bg-success/15 text-success',
    icon: 'M2 3h12v8H2zM6 14h4M8 11v3',
  },
  container: {
    dot: 'bg-sky-500', active: 'bg-sky-500/15 text-sky-500',
    icon: 'M8 1.8l5.5 3v6.4L8 14.2l-5.5-3V4.8zM2.5 4.8L8 7.8l5.5-3M8 7.8v6.4',
  },
  remote: {
    dot: 'bg-violet-500', active: 'bg-violet-500/15 text-violet-500',
    icon: 'M2.5 2.5h11v4.5h-11zM2.5 9h11v4.5h-11zM5 4.8h.01M5 11.2h.01',
  },
};

/** 侧栏顶部的运行模式切换：直装 / 容器 / 远程主机，下面一行是当前主机。没有配置主机时不显示 */
export function EnvSwitcher() {
  const t = useT();
  const hosts = useSessionStore((s) => s.remoteHosts);
  const hostsLoaded = useSessionStore((s) => s.remoteHostsLoaded);
  const activeEnv = useSettingsStore((s) => s.activeEnv);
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
  const canPick = siblings.some((h) => h.id !== activeEnv);

  const pickMode = (m: RunMode) => {
    setOpen(false);
    if (m === mode) return;
    const env = envForMode(m, hosts, useSettingsStore.getState().envPrefs);
    if (env) switchEnv(env);
  };

  return (
    <div className="px-3 mb-3">
      <div className="flex gap-1 p-1 rounded-xl bg-bg-secondary border border-border-subtle">
        {modes.map((m) => (
          <button
            key={m}
            onClick={() => pickMode(m)}
            aria-pressed={m === mode}
            title={t(`env.mode.${m}Hint`)}
            className={`flex-1 min-w-0 flex items-center justify-center gap-1 px-1.5 py-1.5 rounded-lg text-xs transition-smooth
              ${m === mode ? `${MODE_STYLE[m].active} font-medium` : 'text-text-muted hover:text-text-primary hover:bg-bg-tertiary'}`}
          >
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor"
              strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" className="flex-shrink-0">
              <path d={MODE_STYLE[m].icon} />
            </svg>
            <span className="truncate">{t(`env.mode.${m}`)}</span>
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
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** 远程环境下输入远端项目目录并打开；onOpen 收到完整的 ssh:// URI */
export function RemotePathInput({ hostId, onOpen }: { hostId: string; onOpen: (uri: string) => void }) {
  const t = useT();
  const [value, setValue] = useState('');
  const [error, setError] = useState('');
  const host = useSessionStore((s) => s.remoteHosts.find((h) => h.id === hostId));
  const linux = host?.platform === 'linux';
  const mounts = localMounts(host?.mounts);
  const submit = () => {
    const uri = remoteUri(hostId, value);
    if (!uri) return;
    onOpen(uri);
    setValue('');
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
    setError('');
    const uri = remoteUri(hostId, remote);
    if (uri) onOpen(uri);
  };
  return (
    <div className="w-full">
    <div className="flex items-center gap-2 w-full">
      <input
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter') submit(); }}
        placeholder={t(linux ? 'remote.pathPlaceholderLinux' : 'remote.pathPlaceholder')}
        className="flex-1 min-w-0 px-2.5 py-1.5 rounded border border-border-subtle bg-bg-secondary
          text-xs text-text-primary placeholder:text-text-tertiary outline-none focus:border-accent"
      />
      <button
        onClick={submit}
        disabled={!value.trim()}
        className="px-2.5 py-1.5 rounded border border-border-subtle text-xs text-text-muted
          hover:bg-bg-secondary hover:text-text-primary transition-smooth disabled:opacity-50"
      >
        {t('env.open')}
      </button>
      {mounts.length > 0 && (
        <button
          onClick={pickLocal}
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
    {error && <div className="mt-1 text-[11px] text-red-500">{error}</div>}
    </div>
  );
}
