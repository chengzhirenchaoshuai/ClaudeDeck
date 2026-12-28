import { useSettingsStore } from '../../stores/settingsStore';
import { useSessionStore } from '../../stores/sessionStore';
import { runModeOf } from '../../lib/run-env';
import { useT } from '../../lib/i18n';

/** 容器 / 远程主机模式下打开只管本机的页面时的说明，附「查看远端配置」的入口 */
export function LocalOnlyNotice({ className = '' }: { className?: string }) {
  const t = useT();
  const activeEnv = useSettingsStore((s) => s.activeEnv);
  const openSettings = useSettingsStore((s) => s.openSettings);
  const mode = useSessionStore((s) => runModeOf(activeEnv, s.remoteHosts));
  return (
    <div className={`px-3 py-2.5 rounded-lg bg-warning/10 border border-warning/30 text-xs leading-relaxed text-text-secondary ${className}`}>
      {t('env.localOnly').replace('{env}', `${t(`env.mode.${mode}`)} · ${activeEnv}`)}
      <button onClick={() => openSettings('remote')} className="ml-1 text-accent hover:underline">
        {t('env.localOnlyLink')}
      </button>
    </div>
  );
}
