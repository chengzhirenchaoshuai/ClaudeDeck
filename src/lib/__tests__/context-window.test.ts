import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CLI_DEFAULT, getAutoCompactThreshold, getContextWindowForModel, useSettingsStore } from '../../stores/settingsStore';
import { useProviderStore } from '../../stores/providerStore';
import { resolveSessionContextWindow } from '../context-window';

describe('resolveSessionContextWindow', () => {
  beforeEach(() => {
    useSettingsStore.setState({ lastCliModels: {} });
  });

  it('「CLI 默认」且 CLI 尚未上报：用上次上报的模型估算窗口', () => {
    useSettingsStore.setState({ lastCliModels: { local: 'claude-opus-5-5' } });
    const ctx = resolveSessionContextWindow({}, CLI_DEFAULT, 'default');
    expect(ctx.model).toBe('claude-opus-5-5');
    expect(ctx.window).toBe(1_000_000);
  });

  it('没有记录时仍按 200K', () => {
    expect(resolveSessionContextWindow({}, CLI_DEFAULT, 'default').window).toBe(200_000);
  });

  describe('服务商声明的上下文窗口（CLAUDE_CODE_MAX_CONTEXT_TOKENS）', () => {
    const local = {
      id: 'local',
      name: '本地',
      baseUrl: 'http://127.0.0.1:8090',
      apiFormat: 'anthropic' as const,
      modelMappings: [
        { tier: 'opus', providerModel: 'qwen4' },
        { tier: 'sonnet', providerModel: 'qwen4' },
        { tier: 'haiku', providerModel: 'qwen4' },
      ],
      extra_env: { CLAUDE_CODE_MAX_CONTEXT_TOKENS: '65536' },
      createdAt: 1,
      updatedAt: 1,
    };
    beforeEach(() => {
      useSettingsStore.setState({ workingDirectory: 'F:\\proj' });
      useProviderStore.setState({ providers: [local], activeProviderId: 'local', loaded: true });
    });
    afterEach(() => {
      useProviderStore.setState({ providers: [], activeProviderId: null });
    });

    it('服务商模型按声明的窗口算，自动压缩阈值取它的 80%', () => {
      const ctx = resolveSessionContextWindow({}, 'claude-opus-5-5', 'default');
      expect(ctx.model).toBe('qwen4');
      expect(ctx.window).toBe(65_536);
      expect(getAutoCompactThreshold(ctx.model, ctx.mode, null)).toBe(Math.round(65_536 * 0.8));
    });

    it('自定义阈值超过窗口时退回窗口的 80%，没超过就照用', () => {
      expect(getAutoCompactThreshold('qwen4', 'default', 160_000)).toBe(Math.round(65_536 * 0.8));
      expect(getAutoCompactThreshold('qwen4', 'default', 40_000)).toBe(40_000);
    });

    it('官方模型的旧会话不受服务商声明影响', () => {
      expect(resolveSessionContextWindow({ model: 'claude-sonnet-4-6' }, 'claude-opus-5-5', 'default').window).toBe(200_000);
    });

    it('远程项目不用本机服务商的声明', () => {
      useSettingsStore.setState({ activeEnv: 'host' });
      expect(getContextWindowForModel('qwen4', 'default')).toBe(200_000);
      useSettingsStore.setState({ activeEnv: 'local' });
    });

    it('没声明或值无效时按原规则', () => {
      useProviderStore.setState({ providers: [{ ...local, extra_env: { CLAUDE_CODE_MAX_CONTEXT_TOKENS: 'abc' } }] });
      expect(getContextWindowForModel('qwen4', 'default')).toBe(200_000);
    });
  });

  it('会话已上报的模型优先于上次记录', () => {
    useSettingsStore.setState({ lastCliModels: { local: 'claude-opus-5-5' } });
    const ctx = resolveSessionContextWindow({ model: 'claude-sonnet-4-6' }, CLI_DEFAULT, 'default');
    expect(ctx.model).toBe('claude-sonnet-4-6');
    expect(ctx.window).toBe(200_000);
  });
});
