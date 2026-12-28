import { useState } from 'react';
import {
  CLI_DEFAULT,
  useSettingsStore,
  getContextWindowForModel,
  getAutoCompactThreshold,
  MODEL_OPTIONS,
  MODEL_TIER_MAP as TIER_MAP,
  THINKING_LEVELS,
  type SessionMode,
  type ThinkingLevel,
} from '../../stores/settingsStore';
import { useProviderStore } from '../../stores/providerStore';
import { useSessionStore } from '../../stores/sessionStore';
import { useT } from '../../lib/i18n';
import { LOCAL_ENV } from '../../lib/run-env';
import { useCurrentSource } from '../../lib/current-source';
import { displayProviderModelName } from '../../lib/deepseek-models';
import { cliDefaultTooltip, formatTokens } from '../../lib/model-info';
import { ModelInfoCard } from '../shared/ModelInfoCard';
import { RunModeSection } from '../layout/EnvSwitcher';
import { Row, Section, Toggle } from './GeneralTab';

/** 自动压缩阈值的预设（K tokens）；不在其中的值归为“自定义” */
const COMPACT_PRESETS = [160, 400, 800];

const SESSION_MODES: SessionMode[] = ['code', 'ask', 'plan', 'auto', 'bypass'];

/** 会话设置：每个环境（本机 / 各主机）各记各的，这里改的是当前环境的 */
export function SessionTab() {
  const t = useT();
  // 本机服务商的模型映射只对直装有效
  const isLocal = useSettingsStore((s) => s.activeEnv === LOCAL_ENV);
  const activeProvider = useProviderStore((s) => {
    if (!isLocal || !s.activeProviderId) return null;
    return s.providers.find((p) => p.id === s.activeProviderId) ?? null;
  });
  const selectedModel = useSettingsStore((s) => s.selectedModel);
  const contextWindowMode = useSettingsStore((s) => s.contextWindowMode);
  const autoCompactThresholdTokens = useSettingsStore((s) => s.autoCompactThresholdTokens);
  const setContextWindowMode = useSettingsStore((s) => s.setContextWindowMode);
  const setAutoCompactThresholdTokens = useSettingsStore((s) => s.setAutoCompactThresholdTokens);
  const sessionMode = useSettingsStore((s) => s.sessionMode);
  const setSessionMode = useSettingsStore((s) => s.setSessionMode);
  const hasHosts = useSessionStore((s) => s.remoteHosts.length > 0);
  const followCli = useSettingsStore((s) => s.followCli);
  const source = useCurrentSource();
  const lastCliModel = useSettingsStore((s) => s.lastCliModels[source]);
  const toggleFollowCli = useSettingsStore((s) => s.toggleFollowCli);
  const defaultModel = useSettingsStore((s) => s.defaultModel);
  const setDefaultModel = useSettingsStore((s) => s.setDefaultModel);
  const defaultThinkingLevel = useSettingsStore((s) => s.defaultThinkingLevel);
  const setDefaultThinkingLevel = useSettingsStore((s) => s.setDefaultThinkingLevel);

  // 当前实际使用的模型（经服务商映射），用于显示窗口大小与阈值
  const selectedTier = TIER_MAP[selectedModel];
  const selectedMapping = selectedTier
    ? activeProvider?.modelMappings.find((m) => m.tier === selectedTier)
    : undefined;
  const selected = selectedMapping?.providerModel || selectedModel;
  // 「CLI 默认」不是真实模型名，用 CLI 上次上报的模型估算窗口
  const actualModel = selected === CLI_DEFAULT ? lastCliModel : selected;
  const actualModelLabel = selected === CLI_DEFAULT
    ? (lastCliModel ? `${t('model.cliDefault')}（${displayProviderModelName(lastCliModel)}）` : t('model.cliDefault'))
    : displayProviderModelName(actualModel);
  const contextWindow = getContextWindowForModel(actualModel, contextWindowMode);
  const compactThreshold = getAutoCompactThreshold(actualModel, contextWindowMode, autoCompactThresholdTokens);

  // 阈值下拉框：自动 / 预设 / 自定义；选了“自定义”但还没改数值时也保持在自定义
  const [forceCustom, setForceCustom] = useState(false);
  const thresholdK = autoCompactThresholdTokens === null ? null : Math.round(autoCompactThresholdTokens / 1000);
  const compactChoice = forceCustom
    ? 'custom'
    : thresholdK === null ? 'auto' : COMPACT_PRESETS.includes(thresholdK) ? String(thresholdK) : 'custom';
  const onCompactChoice = (value: string) => {
    if (value === 'auto') {
      setForceCustom(false);
      setAutoCompactThresholdTokens(null);
    } else if (value === 'custom') {
      setForceCustom(true);
      setAutoCompactThresholdTokens(compactThreshold);
    } else {
      setForceCustom(false);
      setAutoCompactThresholdTokens(Number(value) * 1000);
    }
  };

  const compactInfo = t('settings.compactInfo')
    .replace('{model}', actualModelLabel)
    .replace('{window}', formatTokens(contextWindow))
    .replace('{threshold}', formatTokens(compactThreshold));

  return (
    <div className="space-y-6 max-w-[640px]">
      <RunModeSection />
      {(!isLocal || hasHosts) && (
        <p className="text-[12px] text-text-tertiary leading-relaxed">
          {t('settings.sessionPerEnv')}
          {!isLocal && <>{' '}{t('settings.remoteOwnConfig')}</>}
        </p>
      )}
      <Section title={t('settings.section.sessionDefaults')}>
        <Row title={t('settings.permissionMode')} hint={t('settings.permissionModeHint')}>
          <select
            value={sessionMode}
            onChange={(e) => setSessionMode(e.target.value as SessionMode)}
            className="h-8 px-2 rounded-lg bg-bg-secondary border border-border-subtle
              text-[13px] text-text-primary outline-none focus:border-accent/60"
          >
            {SESSION_MODES.map((m) => <option key={m} value={m}>{t(`mode.${m}`)}</option>)}
          </select>
        </Row>
        <Row title={t('settings.followCliToggle')} hint={t('settings.followCliShort')} tip={t('settings.followCliHint')}>
          <Toggle on={followCli} onClick={toggleFollowCli} />
        </Row>
        {followCli && (
          <Row
            title={t('settings.defaultModel')}
            hint={t('settings.defaultModelHint')}
            below={(
              // 选中模型的参数直接摊开显示，不用悬停去找
              <div className="mt-2 max-w-[300px]">
                <ModelInfoCard
                  modelId={defaultModel}
                  fallbackText={defaultModel === CLI_DEFAULT ? cliDefaultTooltip(t, source) : undefined}
                />
              </div>
            )}
          >
            <select
              value={defaultModel}
              onChange={(e) => setDefaultModel(e.target.value)}
              className="h-8 px-2 rounded-lg bg-bg-secondary border border-border-subtle
                text-[13px] text-text-primary outline-none focus:border-accent/60"
            >
              <option value={CLI_DEFAULT}>{t('model.cliDefault')}</option>
              {MODEL_OPTIONS.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
            </select>
          </Row>
        )}
        {followCli && (
          <Row title={t('settings.defaultThinking')} hint={t('settings.defaultThinkingHint')}>
            <select
              value={defaultThinkingLevel}
              onChange={(e) => setDefaultThinkingLevel(e.target.value as ThinkingLevel)}
              className="h-8 px-2 rounded-lg bg-bg-secondary border border-border-subtle
                text-[13px] text-text-primary outline-none focus:border-accent/60"
            >
              {THINKING_LEVELS.map((lv) => (
                <option key={lv.id} value={lv.id}>
                  {lv.id === CLI_DEFAULT ? t('model.cliDefault') : t(lv.labelKey)}
                </option>
              ))}
            </select>
          </Row>
        )}
        <Row title={t('settings.large1m')} hint={t('settings.large1mHint')}>
          <Toggle
            on={contextWindowMode === 'large1m'}
            onClick={() => setContextWindowMode(contextWindowMode === 'large1m' ? 'default' : 'large1m')}
          />
        </Row>
        {!followCli && (
          <Row
            title={t('settings.compactThreshold')}
            hint={<>{t('settings.compactThresholdHint')}<br />{compactInfo}</>}
            below={compactChoice === 'custom' && (
              <div className="mt-2 flex items-center gap-2">
                <input
                  type="number"
                  min={10}
                  max={1000}
                  step={10}
                  value={Math.round(compactThreshold / 1000)}
                  onChange={(e) => setAutoCompactThresholdTokens(Number(e.target.value) * 1000)}
                  className="w-24 h-8 px-2 text-[13px] bg-bg-secondary border border-border-subtle
                    rounded-lg text-text-primary outline-none focus:border-accent/60"
                />
                <span className="text-xs text-text-tertiary">K tokens</span>
              </div>
            )}
          >
            <select
              value={compactChoice}
              onChange={(e) => onCompactChoice(e.target.value)}
              className="h-8 px-2 rounded-lg bg-bg-secondary border border-border-subtle
                text-[13px] text-text-primary outline-none focus:border-accent/60"
            >
              <option value="auto">{t('settings.compactAuto')}</option>
              {COMPACT_PRESETS.map((k) => <option key={k} value={String(k)}>{k}K</option>)}
              <option value="custom">{t('settings.compactCustom')}</option>
            </select>
          </Row>
        )}
      </Section>
    </div>
  );
}
