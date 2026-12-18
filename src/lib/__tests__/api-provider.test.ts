import { beforeEach, describe, expect, it } from 'vitest';
import { resolveModelForProvider, resolveModelWithProvider, resolveThinkingLevelForProvider } from '../api-provider';
import { useProviderStore } from '../../stores/providerStore';

describe('provider model resolution', () => {
  beforeEach(() => {
    useProviderStore.setState({ providers: [], activeProviderId: null, loaded: true });
  });

  it('keeps the selected Claude model when no custom provider is active', () => {
    expect(resolveModelForProvider('claude-opus-4-6')).toBe('claude-opus-4-6');
    expect(resolveModelForProvider('claude-sonnet-4-6')).toBe('claude-sonnet-4-6');
  });

  it('shows and sends the actual provider mapping only when configured', () => {
    useProviderStore.setState({
      activeProviderId: 'custom',
      providers: [{
        id: 'custom',
        name: 'Custom',
        baseUrl: 'https://example.test',
        apiFormat: 'anthropic',
        modelMappings: [{ tier: 'sonnet', providerModel: 'custom-sonnet' }],
        createdAt: 1,
        updatedAt: 1,
      }],
    });
    expect(resolveModelForProvider('claude-sonnet-4-6')).toBe('custom-sonnet');
  });

  it('resolves against a given provider regardless of which one is active', () => {
    // 当前没启用服务商，也能按指定服务商的映射解析（模型选择器给各分组算选中项时用）
    const local = {
      name: 'basalt',
      modelMappings: [
        { tier: 'opus', providerModel: 'qwen4' },
        { tier: 'sonnet', providerModel: 'qwen4' },
        { tier: 'haiku', providerModel: 'qwen4' },
      ],
    };
    expect(resolveModelWithProvider(local, 'claude-opus-5-5')).toEqual({ ok: true, model: 'qwen4' });
    expect(resolveModelWithProvider(local, 'claude-haiku-5-5')).toEqual({ ok: true, model: 'qwen4' });
    // 「CLI 默认」这类没有档位的选择，退回 sonnet 档
    expect(resolveModelWithProvider(local, 'cli-default')).toEqual({ ok: true, model: 'qwen4' });
    // 缺档位映射时报告 no_mapping，而不是悄悄用官方模型名
    const partial = { name: 'p', modelMappings: [{ tier: 'sonnet', providerModel: 's' }] };
    expect(resolveModelWithProvider(partial, 'claude-opus-5-5')).toEqual({
      ok: false, reason: 'no_mapping', tier: 'opus', providerName: 'p',
    });
    expect(resolveModelForProvider('claude-opus-5-5')).toBe('claude-opus-5-5');
  });

  it('does not disable Claude thinking for the official provider', () => {
    expect(resolveThinkingLevelForProvider('claude-sonnet-4-6', 'high')).toBe('high');
  });
});
