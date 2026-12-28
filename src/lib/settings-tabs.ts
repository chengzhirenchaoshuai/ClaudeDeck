import type { SettingsTab } from '../stores/settingsStore';

export interface SettingsTabGroup {
  /** env = 当前环境（标题显示环境名）；app = 所有环境共用；hosts = 容器和远程主机的连接 */
  id: 'env' | 'app' | 'hosts';
  tabs: SettingsTab[];
}

const APP_GROUP: SettingsTabGroup = { id: 'app', tabs: ['general', 'interface', 'network'] };

/**
 * 设置面板里显示哪些页，随运行模式变化。
 * API 提供商、CLI、本地模型、MCP 只管本机的 claude，容器 / 远程主机用自己的配置，那时不显示；
 * 主机页在容器 / 远程主机模式下就是当前环境的连接，归到当前环境里。
 */
export function settingsTabGroups(native: boolean): SettingsTabGroup[] {
  return native
    ? [
        { id: 'env', tabs: ['session', 'provider', 'cli', 'localModels', 'mcp'] },
        APP_GROUP,
        { id: 'hosts', tabs: ['remote'] },
      ]
    : [{ id: 'env', tabs: ['session', 'remote'] }, APP_GROUP];
}

/** 要显示的页：选中的页在当前模式下不存在时（切换模式后）回到「会话」 */
export function visibleSettingsTab(tab: SettingsTab, native: boolean): SettingsTab {
  return settingsTabGroups(native).some((g) => g.tabs.includes(tab)) ? tab : 'session';
}
