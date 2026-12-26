// 限额、余额按来源区分：本机、远程主机、服务商互不覆盖
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { hostSource, markStdinSource, stdinSource, forgetStdinSource } from '../../lib/cli-source';
import { currentSource } from '../../lib/current-source';
import { getModelDisplayName } from '../../components/chat/chatFormat';
import { bridge } from '../../lib/tauri-bridge';
import { useProviderStore } from '../providerStore';
import { useRateLimitsStore } from '../rateLimitsStore';
import { useSettingsStore } from '../settingsStore';
import { useUsageStore } from '../usageStore';

const provider = (id: string, updatedAt = 1) => ({
  id, name: id, baseUrl: 'https://api.deepseek.com/anthropic', apiFormat: 'anthropic' as const,
  modelMappings: [], createdAt: 1, updatedAt,
});
const balanceOf = (total: string) => ({ isAvailable: true, balances: [{ currency: 'CNY', total, granted: '0', toppedUp: total }] });

beforeEach(() => {
  useRateLimitsStore.setState({ bySource: {} });
  useProviderStore.setState({ providers: [provider('a'), provider('b')], activeProviderId: null, loaded: true });
  useSettingsStore.setState({ activeEnv: 'local' });
  useUsageStore.setState({ balance: null, balanceLoading: false, balanceError: '' });
});

describe('来源', () => {
  it('远程优先于服务商；进程退出后清掉', () => {
    markStdinSource('s', 'ssh://gc/workspace/x', 'a');
    expect(stdinSource('s')).toBe('host:gc');
    markStdinSource('s', 'F:/x', 'a');
    expect(stdinSource('s')).toBe('provider:a');
    markStdinSource('s', 'F:/x', undefined);
    expect(stdinSource('s')).toBe('local');
    forgetStdinSource('s');
    expect(stdinSource('s')).toBeUndefined();
  });

  it('当前来源跟随环境和服务商', () => {
    expect(currentSource()).toBe('local');
    useProviderStore.setState({ activeProviderId: 'a' });
    expect(currentSource()).toBe('provider:a');
    useSettingsStore.setState({ activeEnv: 'gc' });
    expect(currentSource()).toBe('host:gc');
  });
});

describe('限额', () => {
  it('本机和远程各记各的，没带的窗口保留上次的', () => {
    const { setFromEvent, clear } = useRateLimitsStore.getState();
    setFromEvent('local', { unifiedWindows: { five_hour: { utilization: 0.5, resetsAt: 1 }, seven_day: { utilization: 0.25, resetsAt: 2 } } } as never);
    setFromEvent(hostSource('gc'), { unifiedWindows: { five_hour: { utilization: 0.75, resetsAt: 3 } } } as never);
    setFromEvent('local', { unifiedWindows: { five_hour: { utilization: 1, resetsAt: 4 } } } as never);
    const { bySource } = useRateLimitsStore.getState();
    expect(bySource.local).toEqual({ fiveHour: { usedPercentage: 100, resetsAt: 4 }, sevenDay: { usedPercentage: 25, resetsAt: 2 } });
    expect(bySource['host:gc']).toEqual({ fiveHour: { usedPercentage: 75, resetsAt: 3 }, sevenDay: undefined });
    clear(hostSource('gc'));
    expect(Object.keys(useRateLimitsStore.getState().bySource)).toEqual(['local']);
  });
});

describe('余额', () => {
  it('查询期间换了服务商：旧结果作废，不会显示成新服务商的余额', async () => {
    const resolvers: Record<string, (v: ReturnType<typeof balanceOf>) => void> = {};
    vi.spyOn(bridge, 'getProviderBalance').mockImplementation((id: string) => new Promise((r) => { resolvers[id] = r as never; }));
    const { refreshBalance } = useUsageStore.getState();
    useProviderStore.setState({ activeProviderId: 'a' });
    const first = refreshBalance();
    useProviderStore.setState({ activeProviderId: 'b' });
    const second = refreshBalance();
    resolvers.b(balanceOf('2'));
    await second;
    resolvers.a(balanceOf('1'));
    await first;
    expect(useUsageStore.getState().balance?.balances[0].total).toBe('2');
    expect(useUsageStore.getState().balanceLoading).toBe(false);
    useProviderStore.setState({ activeProviderId: null });
    await refreshBalance();
    expect(useUsageStore.getState().balance).toBeNull();
    vi.restoreAllMocks();
  });
});

describe('getModelDisplayName', () => {
  it('列表里没有的官方模型也显示成短名称，第三方模型原样', () => {
    expect(getModelDisplayName('claude-opus-5-6')).toBe('Opus 5.6');
    expect(getModelDisplayName('claude-opus-5-6[1m]')).toBe('Opus 5.6 1M');
    expect(getModelDisplayName('claude-sonnet-4-20250514')).toBe('Sonnet 4');
    expect(getModelDisplayName('glm-5')).toBe('glm-5');
  });
});
