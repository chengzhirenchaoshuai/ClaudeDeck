/**
 * Ollama 本地模型作为服务商的配置。
 *
 * Claude Code 用的是 Anthropic 接口：CLI 会在 ANTHROPIC_BASE_URL 后面拼 /v1/messages，
 * 所以地址不能带 /v1（Ollama 官方文档 docs.ollama.com/integrations/claude-code 也是不带的）。
 * 早期版本按 OpenAI 格式填了 http://localhost:11434/v1，CLI 实际请求 /v1/v1/messages 得到 404，
 * 而设置里的「测试连接」走 OpenAI 的 /chat/completions，测得通，把问题掩盖了。
 */
import type { ApiProvider } from '../stores/providerStore';

export const OLLAMA_BASE_URL = 'http://localhost:11434';

/**
 * 声明给 CLI 的上下文窗口。Ollama 建议智能体、编程类任务至少 64000（docs.ollama.com/context-length）；
 * Ollama 自己的上下文要另外调到这么大，界面上有提示。
 */
const OLLAMA_CONTEXT_TOKENS = '64000';
/** 单次输出上限：CLI 默认预留 32000，加上开局约 4 万 token 的提示，会超出 64K 窗口 */
const OLLAMA_MAX_OUTPUT_TOKENS = '8192';

/** 所有档位和后台小任务都用同一个模型，避免请求落到 Ollama 不认识的官方模型名上 */
function ollamaEnv(model: string): Record<string, string> {
  return {
    ANTHROPIC_DEFAULT_OPUS_MODEL: model,
    ANTHROPIC_DEFAULT_SONNET_MODEL: model,
    ANTHROPIC_DEFAULT_HAIKU_MODEL: model,
    ANTHROPIC_DEFAULT_FABLE_MODEL: model,
    ANTHROPIC_SMALL_FAST_MODEL: model,
    CLAUDE_CODE_MAX_CONTEXT_TOKENS: OLLAMA_CONTEXT_TOKENS,
    CLAUDE_CODE_MAX_OUTPUT_TOKENS: OLLAMA_MAX_OUTPUT_TOKENS,
  };
}

/** 用一个已下载的 Ollama 模型生成服务商配置 */
export function buildOllamaProvider(model: string): Omit<ApiProvider, 'id' | 'createdAt' | 'updatedAt'> {
  return {
    name: `Ollama ${model}`,
    baseUrl: OLLAMA_BASE_URL,
    apiFormat: 'anthropic',
    apiKey: 'ollama',
    modelMappings: [
      { tier: 'opus', providerModel: model },
      { tier: 'sonnet', providerModel: model },
      { tier: 'haiku', providerModel: model },
    ],
    extra_env: ollamaEnv(model),
    preset: 'ollama',
  };
}

/**
 * 修正早期版本生成的 Ollama 服务商（OpenAI 格式 + /v1 地址）。用户自己改过的环境变量保留。
 * 不是这种旧配置的原样返回。
 */
export function fixLegacyOllamaProvider(p: ApiProvider): ApiProvider {
  if (p.preset !== 'ollama' || p.apiFormat !== 'openai') return p;
  const base = p.baseUrl.trim().replace(/\/+$/, '');
  if (!/^https?:\/\/(localhost|127\.0\.0\.1):11434\/v1$/i.test(base)) return p;
  const model = p.modelMappings.find((m) => m.providerModel)?.providerModel;
  return {
    ...p,
    baseUrl: base.slice(0, -'/v1'.length),
    apiFormat: 'anthropic',
    extra_env: { ...(model ? ollamaEnv(model) : {}), ...p.extra_env },
  };
}
