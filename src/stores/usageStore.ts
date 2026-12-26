import { create } from 'zustand';
import { bridge, type ProfileStats } from '../lib/tauri-bridge';
import type { UsageRow, UsageStats } from '../lib/usage';
import { isDeepSeekApi } from '../lib/deepseek-models';
import { useProviderStore } from './providerStore';

export interface ProviderBalance {
  isAvailable: boolean;
  balances: { currency: string; total: string; granted: string; toppedUp: string }[];
}

/** 某台远程主机的用量（按需读取并缓存，读取很慢） */
export interface RemoteUsage {
  rows: UsageRow[];
  sessionCount: number;
  /** 与本机是同一份会话数据，“全部”视图里不重复计入 */
  sameAsLocal: boolean;
  loading: boolean;
  error: string;
  fetchedAt: number;
}

const REMOTE_TTL = 30 * 60 * 1000;

interface UsageState {
  stats: UsageStats | null;
  /** 各远程主机的用量，键为主机 id */
  remote: Record<string, RemoteUsage>;
  loading: boolean;
  error: string;
  lastFetched: number;
  balance: ProviderBalance | null;
  balanceError: string;
  balanceLoading: boolean;
  /** 活动记录统计；切换标签时保留，再次进入先显示上次结果 */
  profile: ProfileStats | null;
  profileLoading: boolean;
  profileError: string;
  profileFetched: number;
  /** 刷新活动记录；force 为 false 时 30 秒内不重复读取 */
  refreshProfile: (force?: boolean) => Promise<void>;
  /** 刷新用量；force 为 false 时 30 秒内不重复读取 */
  refresh: (force?: boolean) => Promise<void>;
  refreshBalance: () => Promise<void>;
  /** 读取某台远程主机的用量；未 force 时 30 分钟内不重复读取 */
  refreshRemote: (hostId: string, force?: boolean) => Promise<void>;
  /** 读取全部已配置远程主机的用量，并清掉已被删除的主机 */
  refreshAllRemote: (force?: boolean) => Promise<void>;
  /** 丢弃某台主机的远程用量缓存（主机配置被修改后，旧数据可能来自另一台机器） */
  clearRemote: (hostId: string) => void;
}

/** 当前供应商是否支持余额查询（目前仅 DeepSeek 官方主机） */
export function activeProviderSupportsBalance(): boolean {
  const provider = useProviderStore.getState().getActive();
  return !!provider && isDeepSeekApi(provider.baseUrl);
}

/** 当前余额（或正在进行的查询）属于哪个服务商配置 */
let balanceFor = '';

export const useUsageStore = create<UsageState>()((set, get) => ({
  stats: null,
  remote: {},
  loading: false,
  error: '',
  lastFetched: 0,
  balance: null,
  balanceError: '',
  balanceLoading: false,
  profile: null,
  profileLoading: false,
  profileError: '',
  profileFetched: 0,

  refreshProfile: async (force = false) => {
    const { profileLoading, profileFetched } = get();
    if (profileLoading || (!force && Date.now() - profileFetched < 30_000)) return;
    set({ profileLoading: true, profileError: '' });
    try {
      const profile = await bridge.getProfileStats();
      set({ profile, profileLoading: false, profileFetched: Date.now() });
    } catch (e) {
      set({ profileLoading: false, profileError: String(e) });
    }
  },

  refresh: async (force = false) => {
    const { loading, lastFetched } = get();
    if (loading || (!force && Date.now() - lastFetched < 30_000)) return;
    set({ loading: true, error: '' });
    try {
      const stats = await bridge.getUsageStats();
      set({ stats, loading: false, lastFetched: Date.now() });
    } catch (e) {
      set({ loading: false, error: String(e) });
    }
  },

  refreshRemote: async (hostId, force = false) => {
    const current = get().remote[hostId];
    if (current?.loading) return;
    if (!force && current && !current.error && Date.now() - current.fetchedAt < REMOTE_TTL) return;
    const base: RemoteUsage = current ?? { rows: [], sessionCount: 0, sameAsLocal: false, loading: false, error: '', fetchedAt: 0 };
    set((state) => ({ remote: { ...state.remote, [hostId]: { ...base, loading: true, error: '' } } }));
    try {
      const result = await bridge.getRemoteUsage(hostId);
      set((state) => ({
        remote: {
          ...state.remote,
          [hostId]: {
            rows: result.rows, sessionCount: result.sessionCount, sameAsLocal: !!result.sameAsLocal,
            loading: false, error: '', fetchedAt: Date.now(),
          },
        },
      }));
    } catch (e) {
      set((state) => ({
        remote: { ...state.remote, [hostId]: { ...base, loading: false, error: String(e) } },
      }));
    }
  },

  refreshAllRemote: async (force = false) => {
    let hosts: { id: string }[] = [];
    try {
      hosts = await bridge.listRemoteHosts();
    } catch {
      return;
    }
    const ids = new Set(hosts.map((h) => h.id));
    set((state) => ({
      remote: Object.fromEntries(Object.entries(state.remote).filter(([id]) => ids.has(id))),
    }));
    await Promise.allSettled(hosts.map((h) => get().refreshRemote(h.id, force)));
  },

  clearRemote: (hostId) =>
    set((state) => {
      const next = { ...state.remote };
      delete next[hostId];
      return { remote: next };
    }),

  refreshBalance: async () => {
    const provider = useProviderStore.getState().getActive();
    if (!provider || !activeProviderSupportsBalance()) {
      balanceFor = '';
      set({ balance: null, balanceError: '', balanceLoading: false });
      return;
    }
    // 同一服务商的查询还没回来就不重复发；换了服务商则清掉旧余额重新查，旧查询的结果作废
    const key = `${provider.id}:${provider.updatedAt}`;
    if (get().balanceLoading && balanceFor === key) return;
    if (balanceFor !== key) set({ balance: null });
    balanceFor = key;
    // 查询期间换了服务商：结果作废，由换服务商触发的下一次查询接手
    const stale = () => {
      const now = useProviderStore.getState().getActive();
      return balanceFor !== key || !now || `${now.id}:${now.updatedAt}` !== key;
    };
    set({ balanceLoading: true, balanceError: '' });
    try {
      const balance = await bridge.getProviderBalance(provider.id);
      if (!stale()) set({ balance, balanceLoading: false });
    } catch (e) {
      if (!stale()) set({ balanceLoading: false, balanceError: String(e), balance: null });
    }
  },
}));
