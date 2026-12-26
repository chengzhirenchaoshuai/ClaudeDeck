/**
 * CLI 会话的「来源」：用的是谁的账号或服务商。限额、「CLI 默认」实际用的模型按来源分开记，
 * 免得本机、各远程主机、各服务商的数据互相覆盖。
 * - `local`：本机 CLI 自己的配置（继承系统配置）
 * - `host:<主机 id>`：远程主机，用远端自己的账号或配置，与本机选了哪个服务商无关
 * - `provider:<服务商 id>`：本机会话，走 ClaudeDeck 里启用的服务商
 *
 * 会话的来源在启动进程时（bridge.startSession）记下：之后切换服务商或环境，后台会话的数据仍归到原来的来源。
 * 记录同时存进 sessionStorage，页面刷新后重新接上的进程仍认得出来源。不引用 tauri-bridge 和 store，避免循环依赖。
 */
export const LOCAL_SOURCE = 'local';

export function hostSource(hostId: string): string {
  return `host:${hostId}`;
}

export function providerSource(providerId: string | null | undefined): string {
  return providerId ? `provider:${providerId}` : LOCAL_SOURCE;
}

export function isProviderSource(source: string): boolean {
  return source.startsWith('provider:');
}

const STORAGE_KEY = 'claudedeck_stdin_sources';

function loadSaved(): Map<string, string> {
  try {
    const saved = JSON.parse(sessionStorage.getItem(STORAGE_KEY) || '{}');
    return new Map(Object.entries(saved).filter((e): e is [string, string] => typeof e[1] === 'string'));
  } catch {
    // 测试环境没有 sessionStorage，或内容损坏
    return new Map();
  }
}

const sources = loadSaved();

function save(): void {
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(sources)));
  } catch { /* 存不下时只影响刷新后的归类 */ }
}

export function markStdinSource(stdinId: string | undefined, cwd: string | undefined, providerId: string | undefined): void {
  if (!stdinId) return;
  const host = cwd?.match(/^ssh:\/\/([^/]+)\//)?.[1];
  sources.set(stdinId, host ? hostSource(host) : providerSource(providerId));
  save();
}

/** 进程的来源；没有记录时返回 undefined，调用方应丢弃数据而不是猜一个 */
export function stdinSource(stdinId: string | undefined): string | undefined {
  return stdinId ? sources.get(stdinId) : undefined;
}

export function forgetStdinSource(stdinId: string): void {
  if (sources.delete(stdinId)) save();
}
