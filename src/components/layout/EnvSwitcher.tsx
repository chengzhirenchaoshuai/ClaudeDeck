import { useEffect, useRef, useState } from 'react';
import { useSessionStore } from '../../stores/sessionStore';
import { useSettingsStore } from '../../stores/settingsStore';
import { LOCAL_ENV, remoteUri, switchEnv } from '../../lib/remote';
import { localToRemote } from '../../lib/remote-mount';
import { useT } from '../../lib/i18n';
import { open as openDialog } from '@tauri-apps/plugin-dialog';

/** 侧栏顶部的环境切换：本地 / 各远程主机。没有配置远程主机时不显示 */
export function EnvSwitcher() {
  const t = useT();
  const hosts = useSessionStore((s) => s.remoteHosts);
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

  if (hosts.length === 0) return null;
  const isRemote = activeEnv !== LOCAL_ENV;
  const options = [
    { id: LOCAL_ENV, label: t('env.local') },
    ...hosts.map((h) => ({ id: h.id, label: `${t('env.remoteMode')} · ${h.id}` })),
  ];
  const current = options.find((o) => o.id === activeEnv) ?? options[0];

  return (
    <div className="px-3 mb-3">
      <div ref={boxRef} className="relative">
        <button
          onClick={() => setOpen((v) => !v)}
          className={`w-full flex items-center gap-2 px-3 py-2.5 rounded-xl text-xs
            bg-bg-secondary border transition-smooth
            ${open ? 'border-accent' : 'border-border-subtle hover:border-border-default'}`}
          title={current.label}
        >
          <span className={`w-1.5 h-1.5 rounded-full flex-shrink-0 ${isRemote ? 'bg-accent' : 'bg-success'}`} />
          <span className="flex-1 min-w-0 truncate text-left text-text-primary">{current.label}</span>
          <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor"
            strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"
            className={`flex-shrink-0 text-text-tertiary transition-transform ${open ? 'rotate-180' : ''}`}>
            <path d="M4 6l4 4 4-4" />
          </svg>
        </button>
        {open && (
          <div className="absolute left-0 right-0 top-full mt-1 z-50 p-1 rounded-xl
            bg-bg-secondary border border-border-subtle shadow-lg max-h-64 overflow-y-auto">
            {options.map((o) => (
              <button
                key={o.id}
                onClick={() => { setOpen(false); if (o.id !== activeEnv) switchEnv(o.id); }}
                className={`w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-xs text-left transition-smooth
                  ${activeEnv === o.id
                    ? 'bg-accent/15 text-accent font-medium'
                    : 'text-text-muted hover:text-text-primary hover:bg-bg-tertiary'}`}
                title={o.label}
              >
                <span className={`w-1.5 h-1.5 rounded-full flex-shrink-0 ${o.id === LOCAL_ENV ? 'bg-success' : 'bg-accent'}`} />
                <span className="flex-1 min-w-0 truncate">{o.label}</span>
                {activeEnv === o.id && (
                  <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor"
                    strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="flex-shrink-0">
                    <path d="M3.5 8.5l3 3 6-7" />
                  </svg>
                )}
              </button>
            ))}
          </div>
        )}
      </div>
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
  const mounts = (host?.mounts ?? []).filter((m) => m.local && m.remote);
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
