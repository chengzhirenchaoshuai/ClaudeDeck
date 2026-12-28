import { beforeEach, describe, expect, it } from 'vitest';
import { envFingerprint, resolveModelForProvider, resolveModelWithProvider, resolveThinkingLevelForProvider, thinkingOptions } from '../api-provider';
import { useSettingsStore } from '../../stores/settingsStore';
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

  describe('思考档位', () => {
    const use = (baseUrl: string, preset?: string) => useProviderStore.setState({
      activeProviderId: 'p',
      providers: [{ id: 'p', name: 'P', baseUrl, preset, apiFormat: 'anthropic', modelMappings: [], createdAt: 1, updatedAt: 1 }],
    });
    beforeEach(() => useSettingsStore.setState({ workingDirectory: 'F:/p' }));

    it('官方模型：不支持 xhigh 的去掉这一档', () => {
      expect(thinkingOptions('claude-opus-5-5').levels).toContain('xhigh');
      expect(thinkingOptions('claude-opus-4-6').levels).not.toContain('xhigh');
      expect(resolveThinkingLevelForProvider('claude-opus-4-6', 'xhigh')).toBe('high');
    });

    it('DeepSeek 只有 low / high / max，自定义服务商填官方地址也一样', () => {
      for (const preset of ['deepseek', undefined]) {
        use('https://api.deepseek.com/anthropic', preset);
        expect(thinkingOptions('claude-opus-5-5')).toEqual({ levels: ['cli-default', 'off', 'low', 'high', 'max'], note: null, viaProvider: true });
        for (const [asked, actual] of [['medium', 'high'], ['xhigh', 'high'], ['low', 'low'], ['max', 'max'], ['off', 'off'], ['cli-default', 'cli-default']]) {
          expect(resolveThinkingLevelForProvider('claude-opus-5-5', asked), asked).toBe(actual);
        }
      }
    });

    it('自定义服务商：档位照常可选，但标明未确认', () => {
      use('https://example.test');
      expect(thinkingOptions('claude-opus-5-5').note).toBe('unknown');
      expect(resolveThinkingLevelForProvider('claude-opus-5-5', 'medium')).toBe('medium');
    });

    it('远程项目不受本机服务商影响', () => {
      use('https://api.deepseek.com/anthropic', 'deepseek');
      useSettingsStore.setState({ activeEnv: 'gc', workingDirectory: '' });
      expect(thinkingOptions('claude-opus-5-5')).toMatchObject({ note: null, viaProvider: false });
      expect(resolveThinkingLevelForProvider('claude-opus-5-5', 'medium')).toBe('medium');
      useSettingsStore.setState({ activeEnv: 'local' });
    });
  });

  it('换本机服务商、切 MCP 开关只让直装的进程过期', () => {
    const provider = (updatedAt: number) => useProviderStore.setState({
      activeProviderId: 'p',
      providers: [{ id: 'p', name: 'P', baseUrl: '', apiFormat: 'anthropic', modelMappings: [], createdAt: 1, updatedAt }],
    });
    const changedBy = (env: string, change: () => void) => {
      useSettingsStore.setState({ activeEnv: env, enableMcp: false, followCli: true });
      provider(1);
      const before = envFingerprint();
      change();
      const changed = envFingerprint() !== before;
      useSettingsStore.setState({ activeEnv: 'local', enableMcp: false, followCli: true });
      return changed;
    };
    const mcp = () => useSettingsStore.setState({ enableMcp: true });
    const follow = () => useSettingsStore.setState({ followCli: false });
    expect(changedBy('local', () => provider(2))).toBe(true);
    expect(changedBy('local', mcp)).toBe(true);
    expect(changedBy('gc', () => provider(2))).toBe(false);
    expect(changedBy('gc', mcp)).toBe(false);
    // 「跟随 CLI」对两边都生效
    expect(changedBy('gc', follow)).toBe(true);
  });
});
