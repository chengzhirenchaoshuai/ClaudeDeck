import { useSettingsStore } from '../../stores/settingsStore';
import { useSessionStore } from '../../stores/sessionStore';
import { envLabel, LOCAL_ENV, runModeOf, type RunMode } from '../../lib/run-env';
import { useT } from '../../lib/i18n';

/** 各模式的颜色与图标：直装 = 电脑，容器 = 箱子，远程主机 = 服务器。设置里的切换和各处标签共用 */
export const MODE_STYLE: Record<RunMode, { dot: string; active: string; icon: string }> = {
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

export function ModeIcon({ mode, size = 13 }: { mode: RunMode; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor"
      strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" className="flex-shrink-0">
      <path d={MODE_STYLE[mode].icon} />
    </svg>
  );
}

/** 当前运行模式；label 用于界面显示：「直装」或「容器 · goldcage」 */
export function useRunMode(): { mode: RunMode; env: string; label: string } {
  const t = useT();
  const env = useSettingsStore((s) => s.activeEnv);
  const hosts = useSessionStore((s) => s.remoteHosts);
  return { mode: runModeOf(env, hosts), env, label: envLabel(env, hosts, t) };
}

/** 当前运行模式的彩色标签，点击打开设置里的运行模式。只有本机、没配置过主机时不用区分，不显示 */
export function RunModeBadge({ className = '' }: { className?: string }) {
  const t = useT();
  const { mode, env, label } = useRunMode();
  const hasHosts = useSessionStore((s) => s.remoteHosts.length > 0);
  if (env === LOCAL_ENV && !hasHosts) return null;
  return (
    <button onClick={() => useSettingsStore.getState().openSettings('session')}
      title={`${t(`env.mode.${mode}Hint`)}\n${t('env.openSettings')}`}
      className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-medium whitespace-nowrap
        hover:opacity-80 transition-smooth
        ${MODE_STYLE[mode].active} ${className}`}>
      <ModeIcon mode={mode} size={11} />
      {label}
    </button>
  );
}
