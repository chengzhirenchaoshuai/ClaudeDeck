import { useEffect, useState, type ReactNode } from 'react';
import { useSettingsStore } from '../../stores/settingsStore';
import { useSessionStore } from '../../stores/sessionStore';
import { useT } from '../../lib/i18n';
import { LOCAL_ENV } from '../../lib/run-env';
import { localMounts } from '../../lib/remote-mount';

/** 分组：小标题 + 带边框的设置行列表 */
export function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h3 className="mb-1.5 text-[12px] font-medium text-text-tertiary">{title}</h3>
      <div className="rounded-xl border border-border-subtle px-4 divide-y divide-border-subtle">
        {children}
      </div>
    </section>
  );
}

/** 设置行：左边标题与一行说明，右边控件 */
export function Row({ title, hint, tip, children, below }: {
  title: string;
  hint?: ReactNode;
  /** 完整说明，悬停标题旁的 ⓘ 显示 */
  tip?: string;
  children: ReactNode;
  /** 行下方的附加内容（错误信息、自定义输入框等） */
  below?: ReactNode;
}) {
  return (
    <div className="py-3">
      <div className="flex items-center justify-between gap-6">
        <div className="min-w-0">
          <div className="flex items-center gap-1 text-[13px] text-text-primary">
            {title}
            {tip && (
              <span title={tip} className="cursor-help text-text-tertiary">
                <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
                  <circle cx="8" cy="8" r="6.5" />
                  <path d="M8 7.2v3.8M8 5v.01" strokeLinecap="round" />
                </svg>
              </span>
            )}
          </div>
          {hint && <div className="mt-0.5 text-[11px] text-text-tertiary leading-relaxed">{hint}</div>}
        </div>
        <div className="shrink-0">{children}</div>
      </div>
      {below}
    </div>
  );
}

export function Toggle({ on, onClick, disabled }: { on: boolean; onClick: () => void; disabled?: boolean }) {
  return (
    <button
      role="switch"
      aria-checked={on}
      onClick={onClick}
      disabled={disabled}
      className={`relative block w-8 h-4 rounded-full transition-smooth border disabled:opacity-50
        ${on ? 'bg-accent/80 border-accent/30' : 'bg-text-tertiary/30 border-transparent'}`}
    >
      <span className={`absolute top-1/2 -translate-y-1/2 w-3 h-3 rounded-full bg-white shadow-sm transition-all
        ${on ? 'right-0.5' : 'left-0.5'}`}
      />
    </button>
  );
}

/** 应用自己的设置，所有环境共用；按环境分开的在 SessionTab */
export function GeneralTab() {
  const t = useT();
  // 开机自启动的状态以系统为准（注册表启动项），而不是本地存储
  const [autostart, setAutostart] = useState<boolean | null>(null);
  const [autostartError, setAutostartError] = useState('');
  useEffect(() => {
    import('@tauri-apps/plugin-autostart')
      .then(({ isEnabled }) => isEnabled())
      .then(setAutostart)
      .catch(() => setAutostart(false));
  }, []);
  const toggleAutostart = async () => {
    setAutostartError('');
    try {
      const { enable, disable } = await import('@tauri-apps/plugin-autostart');
      if (autostart) await disable();
      else await enable();
      setAutostart(!autostart);
    } catch (e) {
      setAutostartError(String(e));
    }
  };
  const compactInstructions = useSettingsStore((s) => s.compactInstructions);
  const setCompactInstructions = useSettingsStore((s) => s.setCompactInstructions);
  const ctrlEnterToSend = useSettingsStore((s) => s.ctrlEnterToSend);
  const systemNotifications = useSettingsStore((s) => s.systemNotifications);
  const toggleSystemNotifications = useSettingsStore((s) => s.toggleSystemNotifications);
  const toggleCtrlEnterToSend = useSettingsStore((s) => s.toggleCtrlEnterToSend);
  const promptSuggestions = useSettingsStore((s) => s.promptSuggestions);
  const togglePromptSuggestions = useSettingsStore((s) => s.togglePromptSuggestions);
  const minimizeOnClose = useSettingsStore((s) => s.minimizeOnClose);
  const toggleMinimizeOnClose = useSettingsStore((s) => s.toggleMinimizeOnClose);
  const ctrlClickOpenExternally = useSettingsStore((s) => s.ctrlClickOpenExternally);
  const toggleCtrlClickOpenExternally = useSettingsStore((s) => s.toggleCtrlClickOpenExternally);
  // 容器 / 远程主机里的文件要配了目录映射才能用本机程序打开，没配时这个开关不起作用
  const activeEnv = useSettingsStore((s) => s.activeEnv);
  const canOpenExternally = useSessionStore((s) => activeEnv === LOCAL_ENV
    || localMounts(s.remoteHosts.find((h) => h.id === activeEnv)?.mounts).length > 0);
  return (
    <div className="space-y-6 max-w-[640px]">
      <Section title={t('settings.section.chat')}>
        <Row
          title={t('settings.compactInstructions')}
          hint={t('settings.compactInstructionsHint')}
          below={(
            // null 表示用内置默认文案：直接显示出来，用户一改就存为自定义内容
            <textarea
              value={compactInstructions ?? t('settings.compactInstructionsDefault')}
              onChange={(e) => setCompactInstructions(e.target.value)}
              rows={3}
              className="mt-2 w-full px-2 py-1.5 text-[12px] leading-relaxed bg-bg-secondary border border-border-subtle
                rounded-lg text-text-primary outline-none focus:border-accent/60 resize-y"
            />
          )}
        >
          <button
            type="button"
            onClick={() => setCompactInstructions(null)}
            disabled={compactInstructions === null}
            className="h-8 px-3 rounded-lg border border-border-subtle text-[12px] text-text-secondary
              hover:bg-bg-secondary disabled:opacity-40 disabled:cursor-default"
          >
            {t('settings.compactInstructionsReset')}
          </button>
        </Row>
        <Row title={t('settings.systemNotifications')} hint={t('settings.systemNotificationsHint')}>
          <Toggle on={systemNotifications} onClick={toggleSystemNotifications} />
        </Row>
      </Section>

      <Section title={t('settings.section.input')}>
        <Row title={t('settings.ctrlEnterToSend')} hint={t('settings.ctrlEnterToSendHint')}>
          <Toggle on={ctrlEnterToSend} onClick={toggleCtrlEnterToSend} />
        </Row>
        <Row title={t('settings.promptSuggestions')} hint={t('settings.promptSuggestionsHint')}>
          <Toggle on={promptSuggestions} onClick={togglePromptSuggestions} />
        </Row>
        {canOpenExternally && (
          <Row title={t('settings.ctrlClickOpenExternally')} hint={t('settings.ctrlClickOpenExternallyHint')}>
            <Toggle on={ctrlClickOpenExternally} onClick={toggleCtrlClickOpenExternally} />
          </Row>
        )}
      </Section>

      <Section title={t('settings.window')}>
        <Row
          title={t('settings.autostart')}
          hint={t('settings.autostartHint')}
          below={autostartError && <p className="mt-1 text-[11px] text-error">{autostartError}</p>}
        >
          <Toggle on={!!autostart} onClick={toggleAutostart} disabled={autostart === null} />
        </Row>
        <Row title={t('settings.minimizeOnClose')} hint={t('settings.minimizeOnCloseHint')}>
          <Toggle on={minimizeOnClose} onClick={toggleMinimizeOnClose} />
        </Row>
      </Section>
    </div>
  );
}
