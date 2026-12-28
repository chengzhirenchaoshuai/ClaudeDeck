import { describe, expect, it } from 'vitest';
import { settingsTabGroups, visibleSettingsTab } from '../settings-tabs';

const tabs = (native: boolean) => settingsTabGroups(native).flatMap((g) => g.tabs);

describe('设置页随运行模式变化', () => {
  it('只管本机的页在容器 / 远程主机模式下不显示，其余页两边都有', () => {
    const localOnly = tabs(true).filter((id) => !tabs(false).includes(id));
    expect(localOnly).toEqual(['provider', 'cli', 'localModels', 'mcp']);
    expect(tabs(false).every((id) => tabs(true).includes(id))).toBe(true);
  });

  it('选中的页在当前模式下不存在时回到「会话」', () => {
    expect(visibleSettingsTab('mcp', true)).toBe('mcp');
    expect(visibleSettingsTab('mcp', false)).toBe('session');
    expect(visibleSettingsTab('network', false)).toBe('network');
  });
});
