import { beforeEach, describe, expect, it, vi } from 'vitest';

const ask = vi.fn();
vi.mock('@tauri-apps/plugin-dialog', () => ({ ask, open: vi.fn(), save: vi.fn() }));

const { confirmRemoteDir } = await import('../remote-dir');
const { bridge } = await import('../tauri-bridge');
const { useSettingsStore } = await import('../../stores/settingsStore');

describe('confirmRemoteDir', () => {
  const remoteDir = vi.spyOn(bridge, 'remoteDir');
  const recent = () => useSettingsStore.getState().recentRemotePaths.gc ?? [];
  beforeEach(() => {
    ask.mockReset();
    remoteDir.mockReset();
    useSettingsStore.setState({ recentRemotePaths: {}, locale: 'zh' });
  });

  it('目录存在：不询问，记进最近目录', async () => {
    remoteDir.mockResolvedValue('dir' as never);
    expect(await confirmRemoteDir('gc', '/w/a')).toBeNull();
    expect(ask).not.toHaveBeenCalled();
    expect(recent()).toEqual(['/w/a']);
  });

  it('目录不存在：同意才创建，取消时不创建也不记录', async () => {
    remoteDir.mockResolvedValue('missing' as never);
    ask.mockResolvedValue(false);
    expect(await confirmRemoteDir('gc', '/w/a')).toBe('');
    expect(remoteDir).toHaveBeenCalledTimes(1);
    expect(recent()).toEqual([]);
    ask.mockResolvedValue(true);
    expect(await confirmRemoteDir('gc', '/w/a')).toBeNull();
    expect(remoteDir).toHaveBeenLastCalledWith('gc', '/w/a', true);
  });

  it('是文件、或检查失败且用户不继续时返回错误', async () => {
    remoteDir.mockResolvedValue('file' as never);
    expect(await confirmRemoteDir('gc', '/w/a')).toBeTruthy();
    remoteDir.mockRejectedValue(new Error('连接超时'));
    ask.mockResolvedValue(false);
    expect(await confirmRemoteDir('gc', '/w/a')).toContain('连接超时');
    expect(recent()).toEqual([]);
    ask.mockResolvedValue(true);
    expect(await confirmRemoteDir('gc', '/w/a')).toBeNull();
  });
});
