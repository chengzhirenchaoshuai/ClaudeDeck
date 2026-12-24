import { describe, expect, it, vi } from 'vitest';

const invokeMock = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
  Channel: class {},
}));

import { bridge, setErrorLocalizer } from '../tauri-bridge';

describe('bridge 错误翻译', () => {
  it('字符串错误经注册的翻译函数处理', async () => {
    setErrorLocalizer((m) => m.replace('ERR:remote_timeout:30', '超时30'));
    invokeMock.mockRejectedValueOnce('读取失败: ERR:remote_timeout:30');
    await expect(bridge.testRemoteConnection('h')).rejects.toBe('读取失败: 超时30');
  });

  it('非字符串错误原样抛出', async () => {
    const err = new Error('boom');
    invokeMock.mockRejectedValueOnce(err);
    await expect(bridge.testRemoteConnection('h')).rejects.toBe(err);
  });
});
