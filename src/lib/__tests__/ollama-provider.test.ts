import { describe, expect, it } from 'vitest';
import { buildOllamaProvider, fixLegacyOllamaProvider } from '../ollama-provider';
import type { ApiProvider } from '../../stores/providerStore';

const legacy: ApiProvider = {
  id: 'o1',
  name: 'Ollama qwen3:8b',
  baseUrl: 'http://localhost:11434/v1',
  apiFormat: 'openai',
  apiKey: 'ollama',
  modelMappings: [
    { tier: 'opus', providerModel: 'qwen3:8b' },
    { tier: 'sonnet', providerModel: 'qwen3:8b' },
    { tier: 'haiku', providerModel: 'qwen3:8b' },
  ],
  preset: 'ollama',
  createdAt: 1,
  updatedAt: 1,
};

describe('Ollama 服务商配置', () => {
  it('新生成的配置走 Anthropic 接口、地址不带 /v1，并声明上下文与输出上限', () => {
    const p = buildOllamaProvider('qwen3:8b');
    expect(p.baseUrl).toBe('http://localhost:11434');
    expect(p.apiFormat).toBe('anthropic');
    expect(p.extra_env?.CLAUDE_CODE_MAX_CONTEXT_TOKENS).toBe('64000');
    expect(p.extra_env?.CLAUDE_CODE_MAX_OUTPUT_TOKENS).toBe('8192');
    expect(p.extra_env?.ANTHROPIC_SMALL_FAST_MODEL).toBe('qwen3:8b');
    expect(p.modelMappings.every((m) => m.providerModel === 'qwen3:8b')).toBe(true);
  });

  it('修正早期的 OpenAI 格式 + /v1 配置', () => {
    const fixed = fixLegacyOllamaProvider(legacy);
    expect(fixed.baseUrl).toBe('http://localhost:11434');
    expect(fixed.apiFormat).toBe('anthropic');
    expect(fixed.extra_env?.ANTHROPIC_DEFAULT_OPUS_MODEL).toBe('qwen3:8b');
    expect(fixed.id).toBe('o1');
  });

  it('修正时保留用户自己设过的环境变量', () => {
    const fixed = fixLegacyOllamaProvider({ ...legacy, extra_env: { CLAUDE_CODE_MAX_CONTEXT_TOKENS: '131072' } });
    expect(fixed.extra_env?.CLAUDE_CODE_MAX_CONTEXT_TOKENS).toBe('131072');
  });

  it('不是旧 Ollama 配置的原样返回', () => {
    const ok = buildOllamaProvider('x');
    const p: ApiProvider = { ...ok, id: 'a', createdAt: 1, updatedAt: 1 };
    expect(fixLegacyOllamaProvider(p)).toBe(p);
    // 用户把 OpenAI 格式指向了别的主机，不替他改
    const other: ApiProvider = { ...legacy, baseUrl: 'http://192.168.1.5:11434/v1' };
    expect(fixLegacyOllamaProvider(other)).toBe(other);
  });
});
