// 远程进程记录存进 sessionStorage：页面刷新（模块重新加载）后仍认得出远程进程
import { beforeEach, describe, expect, it, vi } from 'vitest';

const memory = new Map<string, string>();
vi.stubGlobal('sessionStorage', {
  getItem: (k: string) => memory.get(k) ?? null,
  setItem: (k: string, v: string) => { memory.set(k, v); },
  removeItem: (k: string) => { memory.delete(k); },
});

/** 重新加载模块，相当于页面刷新 */
async function reload() {
  vi.resetModules();
  return import('../remote-stdin');
}

describe('remote-stdin 刷新后保留', () => {
  beforeEach(() => memory.clear());

  it('标记过的远程进程刷新后仍在，退出后清掉', async () => {
    const before = await reload();
    before.markRemoteStdin('desk_r', 'ssh://gc/workspace/x');
    before.markRemoteStdin('desk_l', 'F:\\proj');

    const after = await reload();
    expect(after.isRemoteStdin('desk_r')).toBe(true);
    expect(after.isRemoteStdin('desk_l')).toBe(false);
    // 刷新后同一原因仍能提示一次（提示记录不跨刷新保存）
    expect(after.remoteHintOnce('desk_r', "sh: 1: cd: can't cd to /x")).toBe('remote.err.cdFailed');

    after.forgetRemoteStdin('desk_r');
    expect((await reload()).isRemoteStdin('desk_r')).toBe(false);
  });

  it('存储内容损坏时当作没有记录', async () => {
    memory.set('claudedeck_remote_stdins', '{bad');
    expect((await reload()).isRemoteStdin('x')).toBe(false);
  });
});
