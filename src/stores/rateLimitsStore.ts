import { create } from 'zustand';
import type { RateLimitInfo } from '../lib/stream-message';

/** 一个用量窗口（5 小时 / 7 天）的最新已知状态 */
export interface RateLimitWindow {
  usedPercentage?: number;
  resetsAt?: number;
}

export interface RateLimitWindows {
  fiveHour?: RateLimitWindow;
  sevenDay?: RateLimitWindow;
}

const STORAGE_KEY = 'tokenicode_rate_limits';

function loadCached(): Record<string, RateLimitWindows> {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
    // 旧格式只有一份 { fiveHour, sevenDay }，分不清是本机还是哪台远程主机的，丢弃，等下次上报
    return raw?.bySource && typeof raw.bySource === 'object' ? raw.bySource : {};
  } catch {
    return {};
  }
}

function saveCached(bySource: Record<string, RateLimitWindows>): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ bySource }));
  } catch {
    // localStorage 不可用只影响下次启动是否有缓存，不影响本次运行
  }
}

interface RateLimitsState {
  /** 来源（见 lib/cli-source.ts）→ 限额。限额是账号级的，本机和各远程主机的账号可能不同，分开记 */
  bySource: Record<string, RateLimitWindows>;
  /** 用 stream-json 的 rate_limit_event 更新某个来源的限额，不挂在某个会话 tab 下；同时落一份到
   *  localStorage，下次打开应用先显示上次已知的值。某个窗口这次没带就保留上次的。 */
  setFromEvent: (source: string, info: RateLimitInfo) => void;
  /** 丢弃某个来源的限额（主机配置改了，可能已是另一台机器） */
  clear: (source: string) => void;
}

function toWindow(w?: { utilization?: number; resetsAt?: number }): RateLimitWindow | undefined {
  if (!w || typeof w.utilization !== 'number' || !Number.isFinite(w.utilization)) return undefined;
  return { usedPercentage: w.utilization * 100, resetsAt: w.resetsAt };
}

export const useRateLimitsStore = create<RateLimitsState>((set, get) => ({
  bySource: loadCached(),
  setFromEvent: (source, info) => {
    const windows = { ...info.unifiedWindows };
    // 旧版 CLI 没有 unifiedWindows，只在顶层带当前触发事件的那个窗口
    if (info.rateLimitType && !windows[info.rateLimitType]) {
      windows[info.rateLimitType] = { utilization: info.utilization, resetsAt: info.resetsAt };
    }
    const prev = get().bySource[source];
    const bySource = {
      ...get().bySource,
      [source]: {
        fiveHour: toWindow(windows.five_hour) ?? prev?.fiveHour,
        sevenDay: toWindow(windows.seven_day) ?? prev?.sevenDay,
      },
    };
    set({ bySource });
    saveCached(bySource);
  },
  clear: (source) => {
    const bySource = { ...get().bySource };
    delete bySource[source];
    set({ bySource });
    saveCached(bySource);
  },
}));
