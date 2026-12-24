import { beforeEach, describe, expect, it } from 'vitest';
import { RECENT_REMOTE_PATHS_MAX, useSettingsStore } from '../settingsStore';

const recent = (host: string) => useSettingsStore.getState().recentRemotePaths[host];

describe('远程主机最近目录', () => {
  beforeEach(() => {
    useSettingsStore.setState({ recentRemotePaths: {} });
  });

  it('新的排在前面，同一目录（斜杠方向、末尾斜杠不同）只留一条', () => {
    const { addRecentRemotePath } = useSettingsStore.getState();
    addRecentRemotePath('w', 'C:/a');
    addRecentRemotePath('w', 'C:/b');
    addRecentRemotePath('w', ' C:\\a\\ ');
    expect(recent('w')).toEqual(['C:\\a\\', 'C:/b']);
  });

  it('空路径不记；各主机分开；超过上限丢掉最旧的', () => {
    const { addRecentRemotePath } = useSettingsStore.getState();
    addRecentRemotePath('w', '  ');
    expect(recent('w')).toBeUndefined();
    for (let i = 0; i < RECENT_REMOTE_PATHS_MAX + 2; i++) addRecentRemotePath('gc', `/w/${i}`);
    expect(recent('gc')).toHaveLength(RECENT_REMOTE_PATHS_MAX);
    expect(recent('gc')[0]).toBe(`/w/${RECENT_REMOTE_PATHS_MAX + 1}`);
    expect(recent('w')).toBeUndefined();
  });

  it('删除主机时清掉它的最近目录', () => {
    const { addRecentRemotePath, clearRecentRemotePaths } = useSettingsStore.getState();
    addRecentRemotePath('w', 'C:/a');
    addRecentRemotePath('gc', '/a');
    clearRecentRemotePaths('w');
    expect(useSettingsStore.getState().recentRemotePaths).toEqual({ gc: ['/a'] });
  });
});
