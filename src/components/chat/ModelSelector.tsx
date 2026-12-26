import { useState, useRef, useEffect, useMemo } from 'react';
import { CLI_DEFAULT, useSettingsStore, MODEL_OPTIONS } from '../../stores/settingsStore';
import { useT } from '../../lib/i18n';
import { useActiveTab, useChatStore, generateMessageId } from '../../stores/chatStore';
import { useSessionStore } from '../../stores/sessionStore';
import { useProviderStore, type ApiProvider } from '../../stores/providerStore';
import { displayProviderModelName, normalizeProviderModelName } from '../../lib/deepseek-models';
import { resolveModelWithProvider } from '../../lib/api-provider';
import { isRemotePath } from '../../lib/tauri-bridge';
import { providerSource, stdinSource } from '../../lib/cli-source';
import { useCurrentSource } from '../../lib/current-source';
import { getModelDisplayName } from './chatFormat';
import { cliDefaultTooltip } from '../../lib/model-info';
import { ModelInfoCard } from '../shared/ModelInfoCard';

interface DisplayOption {
  /** 列表内唯一的键：同一个官方模型 ID 可能同时出现在多个分组里 */
  key: string;
  /** 所属服务商；null 表示「继承系统配置」（不注入服务商环境） */
  providerId: string | null;
  /** 选中后写入 selectedModel 的值 */
  id: string;
  label: string;
  short: string;
  /** 服务商分组里这一项实际发给服务商的模型名 */
  providerModel?: string;
  /** 没有官方参数可查时（「CLI 默认」、服务商的模型），说明卡片显示这段文本 */
  tip: string;
}

interface OptionGroup {
  providerId: string | null;
  title: string;
  options: DisplayOption[];
}

/** 不经服务商映射的官方模型列表（「继承系统配置」分组，以及没配映射、原样转发模型名的服务商） */
function officialOptions(providerId: string | null, source: string, t: (key: string) => string): DisplayOption[] {
  const cliDefault = t('model.cliDefault');
  return [
    { key: `${providerId ?? ''}::${CLI_DEFAULT}`, providerId, id: CLI_DEFAULT, label: cliDefault, short: cliDefault, tip: cliDefaultTooltip(t, source) },
    ...MODEL_OPTIONS.map((m) => ({
      key: `${providerId ?? ''}::${m.id}`, providerId, id: m.id, label: m.label, short: m.short, tip: '',
    })),
  ];
}

/**
 * 服务商分组：按实际模型名去重。多个档位映射到同一个模型时只列一项
 * （本地模型三档都指向同一个，列表里就只有一项，不必再选）。
 */
function providerOptions(provider: ApiProvider, t: (key: string) => string): DisplayOption[] {
  const mappings = provider.modelMappings.filter((m) => m.tier && m.providerModel);
  if (mappings.length === 0) return officialOptions(provider.id, providerSource(provider.id), t);

  const seen = new Set<string>();
  const options: DisplayOption[] = [];
  const push = (id: string, providerModel: string) => {
    if (seen.has(providerModel)) return;
    seen.add(providerModel);
    const label = displayProviderModelName(providerModel);
    const short = label.includes('/') ? label.split('/').pop()! : label;
    options.push({
      key: `${provider.id}::${providerModel}`,
      providerId: provider.id,
      id,
      label,
      short,
      providerModel,
      tip: t('model.tip.provider').replace('{provider}', provider.name).replace('{model}', label),
    });
  };
  // 先按官方模型的顺序走档位映射，再补上直接按模型 ID 或自定义名称写的映射
  for (const m of MODEL_OPTIONS) {
    const r = resolveModelWithProvider(provider, m.id);
    if (r.ok) push(m.id, r.model);
  }
  for (const m of mappings) {
    push(m.tier, normalizeProviderModelName(m.providerModel));
  }
  return options;
}

export function ModelSelector({ disabled = false }: { disabled?: boolean }) {
  const t = useT();
  const selectedModel = useSettingsStore((s) => s.selectedModel);
  const setSelectedModel = useSettingsStore((s) => s.setSelectedModel);
  const isRemote = useSettingsStore((s) => isRemotePath(s.workingDirectory));
  const providers = useProviderStore((s) => s.providers);
  const activeProviderId = useProviderStore((s) => s.activeProviderId);
  const setActiveProvider = useProviderStore((s) => s.setActive);
  const providersLoaded = useProviderStore((s) => s.loaded);
  // 说明文本里含价格与 CLI 上次上报的模型，这两项变了要重算
  const customModelPrices = useSettingsStore((s) => s.customModelPrices);
  const lastCliModels = useSettingsStore((s) => s.lastCliModels);
  const source = useCurrentSource();
  const sessionMeta = useActiveTab((tab) => tab.sessionMeta);
  const [open, setOpen] = useState(false);
  /** 说明卡片要展示的选项：展开时是鼠标悬停的那项，收起时是悬停按钮的当前模型 */
  const [hovered, setHovered] = useState<DisplayOption | null>(null);
  const [buttonHovered, setButtonHovered] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  // Close on outside click
  useEffect(() => {
    if (!open) return;
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        setOpen(false);
        setHovered(null);
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [open]);

  // 远程项目用远端自己的账户或配置，本机服务商不生效，只列系统配置这一组。
  // 服务商分组通常只有一两项，放在前面；系统配置的官方模型列表很长，放最后，免得要滚动才看到服务商
  const groups = useMemo((): OptionGroup[] => {
    const inherit: OptionGroup = { providerId: null, title: t('provider.inherit'), options: officialOptions(null, isRemote ? source : providerSource(null), t) };
    if (isRemote) return [inherit];
    return [
      ...providers.map((p) => ({ providerId: p.id, title: p.name || p.id, options: providerOptions(p, t) })),
      inherit,
    ];
  }, [providers, isRemote, source, t, customModelPrices, lastCliModels]);

  // 当前生效的分组：远程项目固定为系统配置；启用的服务商已被删除时也退回系统配置
  const currentGroup = groups.find((g) => g.providerId === (isRemote ? null : activeProviderId))
    ?? groups.find((g) => g.providerId === null)!;

  // 当前选中项：服务商分组按解析出的实际模型匹配，系统配置分组按模型 ID 匹配
  const matched = useMemo(() => {
    const provider = currentGroup.providerId ? providers.find((p) => p.id === currentGroup.providerId) : undefined;
    if (provider && currentGroup.options[0]?.providerModel !== undefined) {
      const r = resolveModelWithProvider(provider, selectedModel);
      return r.ok ? currentGroup.options.find((o) => o.providerModel === r.model) : undefined;
    }
    return currentGroup.options.find((o) => o.id === selectedModel);
  }, [currentGroup, providers, selectedModel]);
  const current = matched ?? currentGroup.options[0];

  // 选的是「CLI 默认」时，把实际用的模型一起显示出来：优先当前会话的 CLI 上报的，
  // 其次是同一来源（本机 / 这台主机 / 这个服务商）上次上报的；都没有就只显示「CLI 默认」，不猜
  const cliActual = current.id === CLI_DEFAULT && current.providerModel === undefined
    ? (sessionMeta.spawnedModel === CLI_DEFAULT && stdinSource(sessionMeta.stdinId) === source ? sessionMeta.model : undefined)
      ?? lastCliModels[source]
    : undefined;

  // 选中的模型在当前分组里不存在（换了服务商、改了映射）：改成分组里的第一项。
  // 远程项目只是暂时不用本机服务商，不改动全局选择；服务商列表还没加载完时也不动，
  // 否则启动瞬间会把服务商的自定义模型当成不存在，改掉用户的选择。
  useEffect(() => {
    if (providersLoaded && !isRemote && !matched && current && current.id !== selectedModel) {
      setSelectedModel(current.id);
    }
  }, [providersLoaded, isRemote, matched, current, selectedModel, setSelectedModel]);

  const handleSelect = (option: DisplayOption) => {
    setOpen(false);
    setHovered(null);
    if (option.key === current.key) return;
    const providerChanged = !isRemote && option.providerId !== currentGroup.providerId;
    if (providerChanged) setActiveProvider(option.providerId);
    setSelectedModel(option.id);
    // 在会话里插一条切换提示；换了服务商时注明新服务商。实际重启 CLI 在发送下一条消息时进行
    const msTabId = useSessionStore.getState().selectedSessionId;
    if (msTabId) {
      const groupTitle = groups.find((g) => g.providerId === option.providerId)?.title;
      useChatStore.getState().addMessage(msTabId, {
        id: generateMessageId(),
        role: 'system',
        type: 'text',
        content: providerChanged && groupTitle
          ? `${current.short} → ${option.short}（${groupTitle}）`
          : `${current.short} → ${option.short}`,
        commandType: 'model-switch',
        timestamp: Date.now(),
      });
    }
  };

  // 只有一个分组时不显示分组标题，和以前的样子一致
  const showGroupTitles = groups.length > 1;

  return (
    <div ref={ref} className="relative flex-shrink-0">
      <button
        onClick={() => !disabled && setOpen(!open)}
        onMouseEnter={() => setButtonHovered(true)}
        onMouseLeave={() => setButtonHovered(false)}
        disabled={disabled}
        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg
          text-xs text-text-muted hover:text-text-primary whitespace-nowrap
          hover:bg-bg-secondary transition-smooth
          disabled:opacity-40 disabled:cursor-not-allowed"
      >
        <svg width="12" height="12" viewBox="0 0 16 16" fill="none"
          stroke="currentColor" strokeWidth="1.5" className="flex-shrink-0">
          <circle cx="8" cy="8" r="5.5" />
          <path d="M8 5v3l2 1.5" strokeLinecap="round" />
        </svg>
        <span className="truncate max-w-[220px]">
          {current.short}{cliActual ? ` · ${getModelDisplayName(cliActual)}` : ''}
        </span>
        <svg width="10" height="10" viewBox="0 0 16 16" fill="none"
          stroke="currentColor" strokeWidth="2" strokeLinecap="round">
          <path d="M4 6l4 4 4-4" />
        </svg>
      </button>

      {!open && buttonHovered && !disabled && (
        <div className="absolute bottom-full right-0 mb-1 w-60 z-50 pointer-events-none">
          <ModelInfoCard modelId={current.providerModel ?? current.id} fallbackText={current.tip} />
        </div>
      )}

      {open && (
        <div
          onMouseLeave={() => setHovered(null)}
          className="absolute bottom-full right-0 mb-1 w-60
            bg-bg-card border border-border-subtle rounded-xl shadow-lg
            z-50 animate-in fade-in slide-in-from-bottom-1 duration-150"
        >
          {/* 悬停某一项时，参数卡片贴在列表左侧，不挡住列表本身（放在滚动区外面，免得被裁掉） */}
          {hovered && (
            <div className="absolute right-full top-1/2 -translate-y-1/2 mr-2 w-60 pointer-events-none">
              <ModelInfoCard modelId={hovered.providerModel ?? hovered.id} fallbackText={hovered.tip} />
            </div>
          )}
          <div className="max-h-[60vh] overflow-y-auto py-1">
            {groups.map((group, gi) => (
              <div key={group.providerId ?? ''}>
                {gi > 0 && <div className="border-t border-border-subtle my-1" />}
                {showGroupTitles && (
                  <div className="px-3 pt-1.5 pb-1 text-[10px] font-medium text-text-tertiary truncate">
                    {group.title}
                  </div>
                )}
                {group.options.map((option) => {
                  const selected = option.key === current.key;
                  return (
                    <button
                      key={option.key}
                      onMouseEnter={() => setHovered(option)}
                      onClick={() => handleSelect(option)}
                      className={`w-full text-left px-3 py-2 text-xs
                        transition-smooth flex items-center justify-between
                        ${selected
                          ? 'text-accent bg-accent/5'
                          : 'text-text-muted hover:text-text-primary hover:bg-bg-secondary'
                        }`}
                    >
                      <div className="min-w-0">
                        <div className={`font-medium truncate ${option.providerModel ? 'font-mono' : ''}`}>{option.label}</div>
                      </div>
                      {selected && (
                        <svg width="14" height="14" viewBox="0 0 16 16" fill="none"
                          stroke="currentColor" strokeWidth="2" strokeLinecap="round" className="shrink-0 ml-2">
                          <path d="M3 8l3.5 3.5L13 5" />
                        </svg>
                      )}
                    </button>
                  );
                })}
              </div>
            ))}
            {isRemote && providers.length > 0 && (
              <div className="px-3 pt-1 pb-1.5 text-[10px] text-text-tertiary">
                {t('model.remoteHint')}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
