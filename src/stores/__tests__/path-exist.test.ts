// 文件链接是否存在的缓存：合并查询、失败时视为存在、重新确认不存在的路径、文件监听更新。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bridge } from '../../lib/tauri-bridge';
import {
  __resetPathExistForTest, checkPathNow, notePathChanged, pathKey, recheckMissingPaths,
  requestPathExist, usePathExistStore,
} from '../pathExistStore';

const state = () => usePathExistStore.getState().exists;

describe('pathExistStore', () => {
  let spy: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    vi.useFakeTimers();
    __resetPathExistForTest();
    spy = vi.spyOn(bridge, 'pathsExist');
  });
  afterEach(() => {
    spy.mockRestore();
    vi.useRealTimers();
  });

  it('缓存键忽略大小写、统一斜杠、去掉末尾斜杠', () => {
    expect(pathKey('F:\\AI\\Plan.md')).toBe('f:/ai/plan.md');
    expect(pathKey('ssh://h/C:/p/dir/')).toBe('ssh://h/c:/p/dir');
    // Linux 远端区分大小写：只差大小写的两个文件各占一条缓存
    expect(pathKey('ssh://gc/tmp/Proj/README.md/')).toBe('ssh://gc/tmp/Proj/README.md');
    expect(pathKey('ssh://gc/tmp/readme.md')).not.toBe(pathKey('ssh://gc/tmp/README.md'));
  });

  it('短时间内登记的路径合并成一次查询，已查过的不再查', async () => {
    spy.mockResolvedValue([true, false]);
    requestPathExist('F:/a.md');
    requestPathExist('ssh://h/C:/b.md');
    requestPathExist('f:\\A.md'); // 同一个文件的另一种写法
    await vi.advanceTimersByTimeAsync(60);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith(['F:/a.md', 'ssh://h/C:/b.md']);
    expect(state()).toEqual({ 'f:/a.md': true, 'ssh://h/c:/b.md': false });

    requestPathExist('F:/a.md');
    await vi.advanceTimersByTimeAsync(60);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('查询失败时不标记（界面视为存在）', async () => {
    spy.mockRejectedValue(new Error('ssh 超时'));
    requestPathExist('ssh://h/C:/x.md');
    await vi.advanceTimersByTimeAsync(60);
    expect(state()).toEqual({});
    expect(await checkPathNow('ssh://h/C:/x.md')).toBe(true);
  });

  it('重新确认只查标成不存在的路径，文件生成后变为存在', async () => {
    spy.mockResolvedValue([true, false]);
    requestPathExist('F:/a.md');
    requestPathExist('F:/plan.md');
    await vi.advanceTimersByTimeAsync(60);

    spy.mockResolvedValue([true]);
    recheckMissingPaths();
    await vi.advanceTimersByTimeAsync(60);
    expect(spy).toHaveBeenLastCalledWith(['F:/plan.md']);
    expect(state()['f:/plan.md']).toBe(true);
  });

  it('文件监听：新建直接标为存在，删除重新查一次，没查过的路径不记录', async () => {
    spy.mockResolvedValue([false]);
    requestPathExist('F:/plan.md');
    await vi.advanceTimersByTimeAsync(60);

    notePathChanged('F:\\plan.md', 'created');
    expect(state()['f:/plan.md']).toBe(true);
    notePathChanged('F:/other.md', 'created');
    expect('f:/other.md' in state()).toBe(false);

    spy.mockResolvedValue([false]);
    notePathChanged('F:/plan.md', 'removed');
    await vi.advanceTimersByTimeAsync(60);
    expect(state()['f:/plan.md']).toBe(false);
  });
});
