/**
 * 运行环境：claude 在哪里运行。`local` 是本机，其他值是远程主机 id。
 * 本文件不依赖任何 store。「某个路径 / 会话属于哪个环境」一律用这里的函数判断，不要各处自己写。
 */

export const LOCAL_ENV = 'local';

/** 运行模式：直装（本机的 claude）/ 容器 / 远程主机。由当前环境推导，不单独保存，避免两份状态不一致 */
export type RunMode = 'native' | 'container' | 'remote';

export const RUN_MODES: RunMode[] = ['native', 'container', 'remote'];

/** 主机类型。旧配置没有 kind，按远程主机处理 */
export type HostKind = 'container' | 'remote';

interface HostLike { id: string; kind?: HostKind | null }

/** 环境对应的运行模式；主机不在配置里时按远程主机处理，绝不当成本机 */
export function runModeOf(env: string, hosts: HostLike[]): RunMode {
  if (env === LOCAL_ENV) return 'native';
  return hosts.find((h) => h.id === env)?.kind === 'container' ? 'container' : 'remote';
}

/** 环境在界面上的名称：「直装」「容器 · goldcage」 */
export function envLabel(env: string, hosts: HostLike[], t: (key: string) => string): string {
  const name = t(`env.mode.${runModeOf(env, hosts)}`);
  return env === LOCAL_ENV ? name : `${name} · ${env}`;
}

/** 「全自动」要不要用警示色：容器里出错只影响容器和挂进去的目录，直装和远程主机会直接动到整台电脑 */
export function warnsOnBypass(mode: RunMode): boolean {
  return mode !== 'container';
}

/** 切到某个模式时进入哪个环境：同类主机里最近用过的，没用过就取第一台；没有这类主机返回 null */
export function envForMode(
  mode: RunMode,
  hosts: HostLike[],
  prefs: Record<string, { leftAt?: number }>,
): string | null {
  if (mode === 'native') return LOCAL_ENV;
  const candidates = hosts.filter((h) => runModeOf(h.id, hosts) === mode);
  const leftAt = (id: string) => prefs[id]?.leftAt ?? 0;
  return candidates.reduce<string | null>(
    (best, h) => (best === null || leftAt(h.id) > leftAt(best) ? h.id : best), null,
  );
}

/** 路径所属的环境：ssh://<主机>/<路径> 是该主机，其余是本机；残缺的 ssh:// 路径不属于任何环境，返回 null */
export function envOfPath(path: string): string | null {
  if (!path.startsWith('ssh://')) return LOCAL_ENV;
  return path.match(/^ssh:\/\/([^/]+)\/./)?.[1] ?? null;
}

/** 会话是否属于某个环境 */
export function isInEnv(session: { host?: string }, env: string): boolean {
  return (session.host ?? LOCAL_ENV) === env;
}
