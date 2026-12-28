import { LOCAL_ENV } from './run-env';

/** 某个环境里最需要留意的事：等你确认 > 正在运行 > 有未读 */
export type EnvActivity = 'awaiting' | 'running' | 'unread';

const RANK: Record<EnvActivity, number> = { awaiting: 3, running: 2, unread: 1 };

/** 几个环境合在一起时取最需要留意的 */
export function topActivity(items: (EnvActivity | undefined)[]): EnvActivity | undefined {
  return items.reduce((best, a) => (a && (!best || RANK[a] > RANK[best]) ? a : best), undefined);
}

/** 各环境的会话动态，键为环境（local 或主机 id）；没有动态的环境不在结果里 */
export function envActivities(
  sessions: { id: string; host?: string }[],
  state: { awaiting: Set<string>; running: Set<string>; unread: Set<string> },
): Record<string, EnvActivity> {
  const result: Record<string, EnvActivity> = {};
  for (const { id, host } of sessions) {
    const activity: EnvActivity | undefined = state.awaiting.has(id) ? 'awaiting'
      : state.running.has(id) ? 'running'
        : state.unread.has(id) ? 'unread' : undefined;
    if (!activity) continue;
    const env = host ?? LOCAL_ENV;
    result[env] = topActivity([result[env], activity])!;
  }
  return result;
}
