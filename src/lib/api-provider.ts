import { useProviderStore, type ApiProvider } from '../stores/providerStore';
import { PROVIDER_PRESETS } from './provider-presets';
import { LOCAL_ENV } from './run-env';
import { CLI_DEFAULT, MODEL_TIER_MAP as TIER_MAP, THINKING_LEVELS, useSettingsStore, type ModelId, type ThinkingLevel } from '../stores/settingsStore';
import {
  DEEPSEEK_V4_FLASH,
  DEEPSEEK_V4_PRO,
  isDeepSeekApi,
  normalizeProviderModelName,
} from './deepseek-models';

/**
 * 参与模型 / 思考等级解析的本机服务商。当前环境是容器 / 远程主机时返回 null：远端 claude 用的是
 * 远端自己的账户或服务商配置，本机服务商的模型映射与思考支持对它都不适用，
 * 远程会话直接使用选择器里的官方模型 ID。
 */
function activeLocalProvider() {
  if (useSettingsStore.getState().activeEnv !== LOCAL_ENV) return null;
  return useProviderStore.getState().getActive();
}

/**
 * Result of model resolution — either a mapped model name or an error.
 */
export type ModelResolution =
  | { ok: true; model: string }
  | { ok: false; reason: 'no_mapping'; tier: string; providerName: string };

/**
 * Resolve the UI-selected model ID to the provider's actual model name,
 * returning an error if the provider has no mapping for the selected tier.
 */
export function resolveModelOrError(selectedModel: string): ModelResolution {
  const provider = activeLocalProvider();
  if (!provider) {
    return { ok: true, model: selectedModel };
  }
  return resolveModelWithProvider(provider, selectedModel);
}

/** 按给定服务商的映射解析模型（不看当前启用的是哪个服务商），模型选择器给各服务商分组时用 */
export function resolveModelWithProvider(
  provider: Pick<ApiProvider, 'name' | 'modelMappings'>,
  selectedModel: string,
): ModelResolution {
  // 1. Check direct model ID mapping first (e.g. 'claude-opus-4-6-1m' → 'glm-5-1m')
  const directMapping = provider.modelMappings.find(
    (m) => m.tier === selectedModel && m.providerModel,
  );
  if (directMapping?.providerModel) {
    return { ok: true, model: normalizeProviderModelName(directMapping.providerModel) };
  }

  // 2. Fall back to tier mapping
  const tier = TIER_MAP[selectedModel];
  if (!tier) {
    const fallback = provider.modelMappings.find(
      (m) => m.tier === 'sonnet' && m.providerModel,
    ) || provider.modelMappings.find(
      (m) => m.tier === 'haiku' && m.providerModel,
    ) || provider.modelMappings.find(
      (m) => m.tier === 'opus' && m.providerModel,
    ) || provider.modelMappings.find((m) => m.providerModel);

    if (fallback?.providerModel) {
      return { ok: true, model: normalizeProviderModelName(fallback.providerModel) };
    }

    return { ok: false, reason: 'no_mapping', tier: selectedModel, providerName: provider.name };
  }

  const mapping = provider.modelMappings.find(
    (m) => m.tier === tier && m.providerModel,
  );
  if (!mapping?.providerModel) {
    return { ok: false, reason: 'no_mapping', tier, providerName: provider.name };
  }
  return { ok: true, model: normalizeProviderModelName(mapping.providerModel) };
}

/**
 * Resolve the UI-selected model ID to the provider's actual model name.
 * When a provider is active, looks up the model mapping for the selected tier.
 * Returns the original model ID if no mapping is configured (silent fallback).
 */
/** Map internal model IDs to CLI-expected format */
const CLI_MODEL_MAP: Partial<Record<ModelId, string>> = {
  'claude-opus-4-6-1m': 'claude-opus-4-6[1m]',
};

export function resolveModelForProvider(selectedModel: string): string {
  const r = resolveModelOrError(selectedModel);
  const model = r.ok ? r.model : selectedModel;
  return CLI_MODEL_MAP[model as ModelId] ?? model;
}

export function supportsDeepSeekThinking(model: string): boolean {
  const normalized = normalizeProviderModelName(model);
  return normalized === DEEPSEEK_V4_PRO || normalized === DEEPSEEK_V4_FLASH;
}

export interface ThinkingOptions {
  /** 实际有区别、可以选的档位 */
  levels: ThinkingLevel[];
  /** 菜单底部的说明：服务商忽略思考设置 / 未确认支持；null 表示不需要说明 */
  note: 'ignored' | 'unknown' | null;
  /** 经本机服务商：不指定档位时由服务商决定，界面写「默认」而不是「CLI 默认」 */
  viaProvider: boolean;
}

/** DeepSeek 官方接口只有 low / high / max 三档，medium、xhigh 都按 high 执行（官方文档 thinking_mode） */
const DEEPSEEK_LEVELS: ThinkingLevel[] = [CLI_DEFAULT, 'off', 'low', 'high', 'max'];

/** 当前会话能选哪些思考档位：按服务商和模型去掉不支持的。远程项目按官方模型处理 */
export function thinkingOptions(selectedModel: string): ThinkingOptions {
  const provider = activeLocalProvider();
  const support = provider
    ? PROVIDER_PRESETS.find((preset) => preset.id === provider.preset)?.thinkingSupport ?? 'unknown'
    : 'full';
  if (support === 'ignored') return { levels: ['off'], note: 'ignored', viaProvider: true };
  if (provider && isDeepSeekApi(provider.baseUrl)) return { levels: DEEPSEEK_LEVELS, note: null, viaProvider: true };
  // xhigh 仅 Opus 4.7 及之后、Sonnet 5.x、Fable 5.x、Haiku 5.5 支持（CLI 2.1.319 模型目录里的
  // xhigh_effort 能力）；Opus 4.6、Sonnet 4.6、Haiku 4.5 不支持
  const noXhigh = /opus-4-6|sonnet-4-6|haiku-4-5/.test(selectedModel);
  return {
    levels: THINKING_LEVELS.map((l) => l.id).filter((id) => !(noXhigh && id === 'xhigh')),
    note: support === 'unknown' ? 'unknown' : null,
    viaProvider: !!provider,
  };
}

/** 选中的档位实际按哪一档执行：不支持的中间档按 high，整个不支持思考设置时为 off。界面显示与启动参数共用 */
export function resolveThinkingLevelForProvider(selectedModel: string, requestedLevel: string): string {
  if (requestedLevel === 'off') return 'off';
  const { levels, note } = thinkingOptions(selectedModel);
  if (note === 'ignored') return 'off';
  return levels.some((id) => id === requestedLevel) ? requestedLevel : 'high';
}

/**
 * 进程启动条件的指纹：发送消息前与当前值比较，变了就要重启进程。
 * 容器 / 远程主机上的进程不注入本机服务商，也不受本机的 MCP 开关影响，这两项不参与比较。
 */
export function envFingerprint(): string {
  const { activeEnv, enableMcp, followCli, promptSuggestions } = useSettingsStore.getState();
  if (activeEnv !== LOCAL_ENV) return JSON.stringify({ env: activeEnv, followCli, promptSuggestions });
  const { activeProviderId, providers } = useProviderStore.getState();
  const provider = providers.find((p) => p.id === activeProviderId);
  return JSON.stringify({
    activeProviderId,
    updatedAt: provider?.updatedAt ?? 0,
    // MCP 开关只能在进程启动时决定，切换后旧进程需要重启
    enableMcp,
    followCli,
    // 提示建议也只能在进程启动时开启
    promptSuggestions,
  });
}

/**
 * 启动 CLI 时与模型 / 思考档位相关的参数。“CLI 默认”转成不传，由 CLI 自己的配置决定。
 * resolvedModel、thinkingLevel 应是 resolveModelForProvider / resolveThinkingLevelForProvider 的结果。
 */
export function cliLaunchArgs(resolvedModel: string, thinkingLevel: string): {
  model?: string;
  thinking_level?: string;
  follow_cli: boolean;
  prompt_suggestions: boolean;
} {
  return {
    model: resolvedModel && resolvedModel !== CLI_DEFAULT ? resolvedModel : undefined,
    thinking_level: thinkingLevel !== CLI_DEFAULT ? thinkingLevel : undefined,
    follow_cli: useSettingsStore.getState().followCli,
    prompt_suggestions: useSettingsStore.getState().promptSuggestions,
  };
}
