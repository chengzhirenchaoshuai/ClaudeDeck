import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import type { ModelPrice } from '../lib/usage';
import {
  DEEPSEEK_V4_FLASH,
  DEEPSEEK_V4_PRO,
  normalizeProviderModelName,
} from '../lib/deepseek-models';
import { DEFAULT_DARK_SKIN, DEFAULT_LIGHT_SKIN, migrateLegacySkin, type SkinId } from '../lib/themes';
import { envOfPath, LOCAL_ENV } from '../lib/run-env';
import { useProviderStore } from './providerStore';

// --- Types ---

export type Theme = 'light' | 'dark' | 'system';
export type SecondaryPanelTab = 'files' | 'preview' | 'skills' | 'plugins';
export type ModelId =
  | 'claude-fable-5-1'
  | 'claude-opus-5-5'
  | 'claude-sonnet-5-5'
  | 'claude-haiku-5-5'
  | 'claude-fable-5'
  | 'claude-opus-5'
  | 'claude-sonnet-5'
  | 'claude-opus-4-8'
  | 'claude-opus-4-7'
  | 'claude-opus-4-6'
  | 'claude-opus-4-6-1m'
  | 'claude-sonnet-4-6'
  | 'claude-haiku-4-5-20251001';
export type SessionMode = 'code' | 'ask' | 'plan' | 'auto' | 'bypass';
/** 每个环境（本机 / 各主机）各记各的设置：离开环境时存下，回来时恢复 */
export interface EnvPrefs {
  workingDirectory: string;
  /** 离开时打开的会话，回来时重新打开 */
  lastSessionId: string | null;
  selectedModel: string;
  thinkingLevel: ThinkingLevel;
  sessionMode: SessionMode;
  defaultModel: string;
  defaultThinkingLevel: ThinkingLevel;
  followCli: boolean;
  contextWindowMode: ContextWindowMode;
  autoCompactThresholdTokens: number | null;
  /** 离开这个环境的时间，切到「容器 / 远程主机」模式时进入最近用过的那台 */
  leftAt: number;
}
export type SettingsTab = 'general' | 'session' | 'interface' | 'provider' | 'network' | 'cli' | 'localModels' | 'mcp' | 'remote';
export type FontFamily = 'system' | 'microsoft' | 'sourceHan' | 'lxgw' | 'mono';
/** CLI permission mode for the SDK control protocol */
export type CliPermissionMode = 'acceptEdits' | 'default' | 'plan' | 'auto' | 'bypassPermissions';
export type Locale = 'zh' | 'en';

/** Map frontend session mode to CLI permission mode */
export function mapSessionModeToPermissionMode(mode: SessionMode): CliPermissionMode {
  switch (mode) {
    case 'code': return 'acceptEdits';
    case 'ask': return 'default';
    case 'plan': return 'plan';
    case 'auto': return 'auto';
    case 'bypass': return 'bypassPermissions';
  }
}
/** 模型 / 思考档位选“CLI 默认”时的值：启动 CLI 时不传对应参数，沿用 CLI 自己的配置 */
export const CLI_DEFAULT = 'cli-default';

/** 每台远程主机记住的最近目录条数 */
export const RECENT_REMOTE_PATHS_MAX = 8;
export type ThinkingLevel = typeof CLI_DEFAULT | 'off' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export type ContextWindowMode = 'default' | 'large1m';

/** 思考档位选项（输入栏选择器与设置页共用）；labelKey 是 i18n 词条键 */
export const THINKING_LEVELS: { id: ThinkingLevel; labelKey: string }[] = [
  { id: CLI_DEFAULT, labelKey: 'think.cliDefault' },
  { id: 'off', labelKey: 'think.off' },
  { id: 'low', labelKey: 'think.low' },
  { id: 'medium', labelKey: 'think.medium' },
  { id: 'high', labelKey: 'think.high' },
  { id: 'xhigh', labelKey: 'think.xhigh' },
  { id: 'max', labelKey: 'think.max' },
];

function defaultAutoCompactThreshold(mode: ContextWindowMode): number {
  return mode === 'large1m' ? 800_000 : 160_000;
}

function clampAutoCompactThreshold(tokens: number): number {
  if (!Number.isFinite(tokens)) return 160_000;
  return Math.max(10_000, Math.min(1_000_000, Math.round(tokens)));
}

// --- Model options (display mapping) ---

/** 模型选项。maxOutput 是 CLI 模型目录里的单次输出上限（default 档），cutoff 是知识截止月份。
 *  上下文窗口不单独存，由 getContextWindowForModel 推导；价格见 lib/usage.ts 的内置价格表。 */
export interface ModelOption {
  id: ModelId;
  label: string;
  short: string;
  /** 单次输出上限（token） */
  maxOutput: number;
  /** 知识截止，YYYY-MM */
  cutoff: string;
}

// 与已安装 CLI（2.1.319）内置的模型目录核对过；按新到旧排列。
// 不收录 Mythos 5 / 5.1：那是 Project Glasswing 限定，普通账号选了会报错。
export const MODEL_OPTIONS: ModelOption[] = [
  { id: 'claude-fable-5-1', label: 'Claude Fable 5.1', short: 'Fable 5.1', maxOutput: 64_000, cutoff: '2026-06' },
  { id: 'claude-opus-5-5', label: 'Claude Opus 5.5', short: 'Opus 5.5', maxOutput: 128_000, cutoff: '2026-06' },
  { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', short: 'Sonnet 5.5', maxOutput: 128_000, cutoff: '2026-06' },
  { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5', short: 'Haiku 5.5', maxOutput: 128_000, cutoff: '2026-06' },
  { id: 'claude-fable-5', label: 'Claude Fable 5', short: 'Fable 5', maxOutput: 64_000, cutoff: '2026-01' },
  { id: 'claude-opus-5', label: 'Claude Opus 5', short: 'Opus 5', maxOutput: 64_000, cutoff: '2026-05' },
  { id: 'claude-sonnet-5', label: 'Claude Sonnet 5', short: 'Sonnet 5', maxOutput: 64_000, cutoff: '2026-01' },
  { id: 'claude-opus-4-8', label: 'Claude Opus 4.8', short: 'Opus 4.8', maxOutput: 64_000, cutoff: '2026-01' },
  { id: 'claude-opus-4-7', label: 'Claude Opus 4.7', short: 'Opus 4.7', maxOutput: 64_000, cutoff: '2026-01' },
  { id: 'claude-opus-4-6', label: 'Claude Opus 4.6', short: 'Opus 4.6', maxOutput: 64_000, cutoff: '2025-05' },
  { id: 'claude-opus-4-6-1m', label: 'Claude Opus 4.6 (1M)', short: 'Opus 4.6 1M', maxOutput: 64_000, cutoff: '2025-05' },
  { id: 'claude-sonnet-4-6', label: 'Claude Sonnet 4.6', short: 'Sonnet 4.6', maxOutput: 32_000, cutoff: '2025-08' },
  { id: 'claude-haiku-4-5-20251001', label: 'Claude Haiku 4.5', short: 'Haiku 4.5', maxOutput: 32_000, cutoff: '2025-02' },
];

/** 各系列的当前代（CLI 模型目录里的 latest_per_family），在选择器里标出来 */
export const LATEST_MODELS = new Set<string>([
  'claude-fable-5-1',
  'claude-opus-5-5',
  'claude-sonnet-5-5',
  'claude-haiku-5-5',
]);

/** 官方模型所属档位；第三方供应商按档位（opus / sonnet / haiku）映射到自己的模型 */
export const MODEL_TIER_MAP: Record<string, 'opus' | 'sonnet' | 'haiku'> = {
  'claude-fable-5-1': 'opus',
  'claude-opus-5-5': 'opus',
  'claude-sonnet-5-5': 'sonnet',
  'claude-haiku-5-5': 'haiku',
  'claude-fable-5': 'opus',
  'claude-opus-5': 'opus',
  'claude-sonnet-5': 'sonnet',
  'claude-opus-4-8': 'opus',
  'claude-opus-4-7': 'opus',
  'claude-opus-4-6': 'opus',
  'claude-opus-4-6-1m': 'opus',
  'claude-sonnet-4-6': 'sonnet',
  'claude-haiku-4-5-20251001': 'haiku',
};

function migrateModelSelection(model: unknown): ModelId | undefined {
  if (typeof model !== 'string') return undefined;
  const normalized = normalizeProviderModelName(model);
  if (normalized === DEEPSEEK_V4_PRO) return 'claude-opus-4-6';
  if (normalized === DEEPSEEK_V4_FLASH) return 'claude-sonnet-4-6';
  if (MODEL_OPTIONS.some((option) => option.id === model)) return model as ModelId;
  if (model === 'claude-haiku-4-5') return 'claude-haiku-4-5-20251001';
  return undefined;
}

// --- Store State & Actions ---

interface SettingsState {
  theme: Theme;
  /** 浅色外观下使用的主题方案 */
  lightSkin: SkinId;
  /** 深色外观下使用的主题方案 */
  darkSkin: SkinId;
  sidebarOpen: boolean;
  secondaryPanelOpen: boolean;
  secondaryPanelTab: SecondaryPanelTab;
  secondaryPanelWidth: number;
  settingsOpen: boolean;
  /** 设置面板打开时停在哪一页（不持久化） */
  settingsTab: SettingsTab;
  /** 用量面板是否打开（不持久化） */
  usageOpen: boolean;
  /** 用量面板打开时默认停在哪个 Tab（不持久化） */
  usageModalTab: 'usage' | 'activity';
  /** 用户自定义的模型价格（键为归一化的模型名）；覆盖内置的官方标价 */
  customModelPrices: Record<string, ModelPrice>;
  workingDirectory: string;
  /** 当前环境：'local' 表示本机，否则为远程主机 id。本地与远程模式互相隔离 */
  activeEnv: string;
  /** 不在当前的那些环境各自的设置，键为环境（local 或主机 id） */
  envPrefs: Record<string, EnvPrefs>;
  selectedModel: string;
  sessionMode: SessionMode;
  locale: Locale;
  /** Global UI font size in px (default 18) */
  fontSize: number;
  /** Global UI font family preset */
  fontFamily: FontFamily;
  /** Whether mono-styled UI labels should follow the selected interface font */
  monoFontFollowsInterface: boolean;
  /** Sidebar width in px (default 280) */
  sidebarWidth: number;
  /** Whether the CLI setup wizard has been completed or skipped */
  setupCompleted: boolean;
  /** Thinking effort level: off disables, low/medium/high/max set effort */
  thinkingLevel: ThinkingLevel;
  /** Declares that the selected/provider model supports a 1M context window. */
  contextWindowMode: ContextWindowMode;
  /** User-adjustable auto compact threshold in tokens. */
  /** 自动 compact 阈值（tokens）；null 表示按所选模型自动取上下文窗口的 80% */
  autoCompactThresholdTokens: number | null;
  /** 压缩时默认附加的参数（/compact 后面的说明）；null 用内置默认文案，空串表示不附加 */
  compactInstructions: string | null;
  /** Whether a newer CLI version is available */
  cliUpdateAvailable: boolean;
  /** Latest CLI version string (for display) */
  cliLatestVersion: string;
  /** 打开设置时已看过的 CLI 新版本号：左下角红点只对没看过的版本显示 */
  seenCliUpdate: string;
  /** 打开设置时已看过的应用新版本号 */
  seenAppUpdate: string;
  /** 记下已看过的更新版本（打开设置时调用） */
  markUpdatesSeen: (cliVersion: string, appVersion: string) => void;
  /** Custom AI avatar image (data URL or empty string for default </> icon) */
  aiAvatarUrl: string;
  /** Custom user avatar image (data URL or empty string for default initials) */
  userAvatarUrl: string;
  /** User display name shown next to messages */
  userDisplayName: string;
  /** Whether to show dotfiles (hidden files) in the file tree */
  showHiddenFiles: boolean;
  /** Whether Enter sends (false, default) or Ctrl+Enter sends (true) */
  ctrlEnterToSend: boolean;
  /** 点击窗口关闭按钮时最小化到任务栏（默认开启），而不是退出应用 */
  minimizeOnClose: boolean;
  /** 在会话中加载 MCP 服务器（默认关闭：加载 MCP 会拖慢每个会话的启动） */
  enableMcp: boolean;
  /** 提示建议（默认开启）：每轮结束后预测下一句话，输入框为空时灰色显示，按 Tab 填入 */
  promptSuggestions: boolean;
  /** 跟随 CLI 配置（默认开启）：不注入 MCP、思考、输出上限等参数，行为与终端里的 claude 一致（代理仍按下面的代理设置注入） */
  followCli: boolean;
  /** 指定代理地址（如 http://127.0.0.1:7897），空串表示自动探测 */
  proxyUrl: string;
  /** 代理不可用时禁止直连（默认开启）：找不到代理或代理连不上时拒绝联网，不退回直连 */
  proxyStrict: boolean;
  /** 每台远程主机最近用来新建对话的目录（用户输入的远端路径），新的在前 */
  recentRemotePaths: Record<string, string[]>;
  /** 新会话的默认模型（默认 CLI_DEFAULT，即沿用 CLI 自己的模型）。
   *  只在「跟随 CLI 配置」开启时起作用：那种模式下模型按会话记忆，没有快照的新会话用这里的值兜底。 */
  defaultModel: string;
  /** 新会话的默认思考档位（默认 CLI_DEFAULT），生效条件同 defaultModel */
  defaultThinkingLevel: ThinkingLevel;
  /** 「CLI 默认」模式下 CLI 最近一次上报的实际模型，按来源（见 lib/cli-source.ts）分开记；
   *  模型选择器用它显示「CLI 默认」实际是哪个，新会话在 CLI 上报前用它估算上下文窗口 */
  lastCliModels: Record<string, string>;
  /** Whether Ctrl+Click on a file opens it with the system default app */
  ctrlClickOpenExternally: boolean;
  /** Whether to show image thumbnail previews in chat for images < 50MB */
  showImageThumbnails: boolean;
  /** Extra user-selected roots containing Claude-compatible skills. */
  skillDirectories: string[];

  // ── Custom background (user-uploaded image) ──
  /** Base64 data URL of user-uploaded custom background image, empty = disabled */
  customBgImage: string;
  /** 背景图上的面板毛玻璃模糊（px，0–20） */
  glassBlur: number;
  /** 背景图上的面板不透明度（%，30–100，越大越不透明、文字越清楚） */
  glassOpacity: number;

  toggleTheme: () => void;
  setTheme: (theme: Theme) => void;
  setLightSkin: (skin: SkinId) => void;
  setDarkSkin: (skin: SkinId) => void;
  /** Whether the floating agent panel is open */
  agentPanelOpen: boolean;

  toggleSidebar: () => void;
  toggleSecondaryPanel: () => void;
  toggleAgentPanel: () => void;
  setSecondaryTab: (tab: SecondaryPanelTab) => void;
  setSecondaryPanelWidth: (width: number) => void;
  toggleSettings: () => void;
  setSettingsTab: (tab: SettingsTab) => void;
  /** 打开设置并停在指定页 */
  openSettings: (tab: SettingsTab) => void;
  /** 消息区右侧的轮次导航条是否收起 */
  timelineHidden: boolean;
  toggleTimeline: () => void;
  /** 窗口不在前台时，回复完成或需要确认是否弹出系统通知 */
  systemNotifications: boolean;
  toggleSystemNotifications: () => void;
  setWorkingDirectory: (dir: string) => void;
  /** 切换环境：存下当前环境的设置，恢复目标环境的。界面上切换请用 lib/remote.ts 的 switchEnv */
  setActiveEnv: (env: string, lastSessionId?: string | null) => void;
  /** 删掉某台主机的设置（删除主机时用） */
  clearEnvPrefs: (env: string) => void;
  setSelectedModel: (model: string) => void;
  setSessionMode: (mode: SessionMode) => void;
  setLocale: (locale: Locale) => void;
  toggleLocale: () => void;
  setFontSize: (size: number) => void;
  setFontFamily: (family: FontFamily) => void;
  setMonoFontFollowsInterface: (enabled: boolean) => void;
  increaseFontSize: () => void;
  decreaseFontSize: () => void;
  setSidebarWidth: (width: number) => void;
  setSetupCompleted: (completed: boolean) => void;
  setThinkingLevel: (level: ThinkingLevel) => void;
  setContextWindowMode: (mode: ContextWindowMode) => void;
  setAutoCompactThresholdTokens: (tokens: number | null) => void;
  setCompactInstructions: (text: string | null) => void;
  setAiAvatarUrl: (url: string) => void;
  setUserAvatarUrl: (url: string) => void;
  setUserDisplayName: (name: string) => void;
  toggleHiddenFiles: () => void;
  toggleCtrlEnterToSend: () => void;
  toggleMinimizeOnClose: () => void;
  toggleEnableMcp: () => void;
  togglePromptSuggestions: () => void;
  toggleFollowCli: () => void;
  setProxyUrl: (url: string) => void;
  toggleProxyStrict: () => void;
  /** 记一条远程主机最近用过的目录 */
  addRecentRemotePath: (hostId: string, path: string) => void;
  /** 删掉某台主机的最近目录（删除主机时用） */
  clearRecentRemotePaths: (hostId: string) => void;
  /** 设置新会话的默认模型；当前选择还停在原默认值时一并切过去 */
  setDefaultModel: (model: string) => void;
  /** 设置新会话的默认思考档位；当前选择还停在原默认值时一并切过去 */
  setDefaultThinkingLevel: (level: ThinkingLevel) => void;
  setLastCliModel: (source: string, model: string) => void;
  /** 打开/关闭用量面板；传入 tab 时同时切到该 Tab（仅在从关闭状态打开时生效） */
  toggleUsage: (tab?: 'usage' | 'activity') => void;
  /** 面板打开时手动切换 Tab */
  setUsageModalTab: (tab: 'usage' | 'activity') => void;
  setCustomModelPrice: (model: string, price: ModelPrice | null) => void;
  toggleCtrlClickOpenExternally: () => void;
  toggleShowImageThumbnails: () => void;
  addSkillDirectory: (path: string) => void;
  removeSkillDirectory: (path: string) => void;
  setCustomBgImage: (image: string) => void;
  setGlassBlur: (blur: number) => void;
  setGlassOpacity: (opacity: number) => void;
  clearCustomBg: () => void;
}

// --- 浅色 / 深色互切；旧的「跟随系统」按系统当前深浅切到相反的一种 ---

function nextTheme(current: Theme): Theme {
  const dark = current === 'system'
    ? window.matchMedia('(prefers-color-scheme: dark)').matches
    : current === 'dark';
  return dark ? 'light' : 'dark';
}

// --- Store ---

/**
 * localStorage 写满（通常是背景图、头像这类 data URL 太大）时 setItem 会同步抛错，
 * zustand 的 persist 不捕获，异常会从每次 set() 冒出来，打断调用方后续逻辑（例如打开会话）。
 * 这里吞掉写入错误，只记日志：设置照常生效，只是这次没能保存。
 */
const safeLocalStorage = {
  getItem: (name: string) => localStorage.getItem(name),
  setItem: (name: string, value: string) => {
    try {
      localStorage.setItem(name, value);
    } catch (e) {
      console.error(`[settings] 保存失败（${(value.length / 1024 / 1024).toFixed(1)}MB）：`, e);
    }
  },
  removeItem: (name: string) => localStorage.removeItem(name),
};

export const useSettingsStore = create<SettingsState>()(
  persist(
    (set) => ({
      theme: 'system',
      lightSkin: DEFAULT_LIGHT_SKIN,
      darkSkin: DEFAULT_DARK_SKIN,
      sidebarOpen: true,
      secondaryPanelOpen: false,
      secondaryPanelTab: 'files',
      secondaryPanelWidth: 300,
      settingsOpen: false,
      settingsTab: 'general',
      usageOpen: false,
      usageModalTab: 'usage',
      customModelPrices: {},
      agentPanelOpen: false,
      workingDirectory: '',
      activeEnv: LOCAL_ENV,
      envPrefs: {},
      selectedModel: CLI_DEFAULT,
      sessionMode: 'bypass',
      locale: 'zh',
      fontSize: 18,
      fontFamily: 'microsoft',
      monoFontFollowsInterface: true,
      sidebarWidth: 280,
      setupCompleted: false,
      thinkingLevel: CLI_DEFAULT as ThinkingLevel,
      contextWindowMode: 'default',
      autoCompactThresholdTokens: null,
      compactInstructions: null,
      cliUpdateAvailable: false,
      cliLatestVersion: '',
      seenCliUpdate: '',
      seenAppUpdate: '',
      markUpdatesSeen: (cliVersion, appVersion) =>
        set((state) => ({
          seenCliUpdate: cliVersion || state.seenCliUpdate,
          seenAppUpdate: appVersion || state.seenAppUpdate,
        })),
      aiAvatarUrl: '',
      userAvatarUrl: '',
      userDisplayName: '',
      showHiddenFiles: false,
      ctrlEnterToSend: false,
      minimizeOnClose: true,
      enableMcp: false,
      promptSuggestions: true,
      followCli: true,
      proxyUrl: '',
      proxyStrict: true,
      recentRemotePaths: {},
      defaultModel: CLI_DEFAULT,
      defaultThinkingLevel: CLI_DEFAULT as ThinkingLevel,
      lastCliModels: {},
      ctrlClickOpenExternally: false,
      showImageThumbnails: false,
      skillDirectories: [],
      customBgImage: '',
      glassBlur: 8,
      glassOpacity: 65,

      toggleTheme: () =>
        set((state) => ({ theme: nextTheme(state.theme) })),

      setTheme: (theme) => set(() => ({ theme })),

      setLightSkin: (lightSkin) => set(() => ({ lightSkin })),

      setDarkSkin: (darkSkin) => set(() => ({ darkSkin })),

      toggleSidebar: () =>
        set((state) => ({ sidebarOpen: !state.sidebarOpen })),

      toggleSecondaryPanel: () =>
        set((state) => ({
          secondaryPanelOpen: !state.secondaryPanelOpen,
        })),

      toggleAgentPanel: () =>
        set((state) => ({ agentPanelOpen: !state.agentPanelOpen })),

      setSecondaryTab: (tab) =>
        set(() => ({
          secondaryPanelTab: tab,
          secondaryPanelOpen: true,
        })),

      setSecondaryPanelWidth: (width) =>
        set(() => ({ secondaryPanelWidth: width })),

      timelineHidden: false,
      toggleTimeline: () => set((state) => ({ timelineHidden: !state.timelineHidden })),
      systemNotifications: true,
      toggleSystemNotifications: () => set((state) => ({ systemNotifications: !state.systemNotifications })),

      toggleSettings: () =>
        set((state) => ({
          settingsOpen: !state.settingsOpen,
          settingsTab: 'session',
        })),

      setSettingsTab: (tab) => set({ settingsTab: tab }),
      openSettings: (tab) => set({ settingsOpen: true, settingsTab: tab }),

      // 工作目录必须属于当前环境，否则界面显示在容器 / 远程主机里，claude 却在本机运行（或反过来）。
      // 不属于时清空：没有工作目录就发不出消息
      setWorkingDirectory: (dir) =>
        set((state) => {
          if (dir && envOfPath(dir) !== state.activeEnv) {
            console.warn('[ClaudeDeck] 工作目录不属于当前环境，已清空:', { dir, activeEnv: state.activeEnv });
            return { workingDirectory: '' };
          }
          return { workingDirectory: dir };
        }),

      setActiveEnv: (env, lastSessionId = null) =>
        set((state) => {
          if (state.activeEnv === env) return {};
          const {
            workingDirectory, selectedModel, thinkingLevel, sessionMode, defaultModel, defaultThinkingLevel,
            followCli, contextWindowMode, autoCompactThresholdTokens,
          } = state;
          const left: EnvPrefs = {
            workingDirectory, lastSessionId, selectedModel, thinkingLevel, sessionMode,
            defaultModel, defaultThinkingLevel, followCli, contextWindowMode, autoCompactThresholdTokens,
            leftAt: Date.now(),
          };
          const next: EnvPrefs = state.envPrefs[env] ?? {
            ...left,
            workingDirectory: '',
            // 第一次进入的环境不沿用「跳过权限」：在容器里放开的权限不能带到本机，要在新环境里自己选
            sessionMode: sessionMode === 'bypass' ? 'code' : sessionMode,
          };
          return {
            activeEnv: env,
            envPrefs: { ...state.envPrefs, [state.activeEnv]: left },
            workingDirectory: envOfPath(next.workingDirectory) === env ? next.workingDirectory : '',
            defaultModel: next.defaultModel,
            defaultThinkingLevel: next.defaultThinkingLevel,
            followCli: next.followCli,
            contextWindowMode: next.contextWindowMode,
            autoCompactThresholdTokens: next.autoCompactThresholdTokens,
            // 跟随 CLI 时模型按会话记忆，没有打开会话就用默认值（与 chatStore 里的订阅一致）
            selectedModel: next.followCli ? next.defaultModel : next.selectedModel,
            thinkingLevel: next.followCli ? next.defaultThinkingLevel : next.thinkingLevel,
            sessionMode: next.sessionMode,
          };
        }),

      clearEnvPrefs: (env) =>
        set((state) => {
          if (!(env in state.envPrefs)) return {};
          const next = { ...state.envPrefs };
          delete next[env];
          return { envPrefs: next };
        }),

      setSelectedModel: (model) =>
        set(() => ({ selectedModel: model })),

      setSessionMode: (mode) =>
        set(() => ({ sessionMode: mode })),

      setLocale: (locale) =>
        set(() => ({ locale })),

      toggleLocale: () =>
        set((state) => ({ locale: state.locale === 'zh' ? 'en' : 'zh' })),

      setFontSize: (size) =>
        set(() => ({ fontSize: Math.max(10, Math.min(36, size)) })),

      setFontFamily: (fontFamily) =>
        set(() => ({ fontFamily })),

      setMonoFontFollowsInterface: (monoFontFollowsInterface) =>
        set(() => ({ monoFontFollowsInterface })),

      increaseFontSize: () =>
        set((state) => ({ fontSize: Math.min(36, state.fontSize + 1) })),

      decreaseFontSize: () =>
        set((state) => ({ fontSize: Math.max(10, state.fontSize - 1) })),

      setSidebarWidth: (width) =>
        set(() => ({ sidebarWidth: Math.max(180, Math.min(450, width)) })),

      setSetupCompleted: (completed) =>
        set(() => ({ setupCompleted: completed })),

      setThinkingLevel: (level) =>
        set(() => ({ thinkingLevel: level })),

      setContextWindowMode: (contextWindowMode) =>
        set(() => ({ contextWindowMode })),

      setAutoCompactThresholdTokens: (autoCompactThresholdTokens) =>
        set(() => ({
          autoCompactThresholdTokens:
            autoCompactThresholdTokens === null ? null : clampAutoCompactThreshold(autoCompactThresholdTokens),
        })),

      setCompactInstructions: (compactInstructions) =>
        set(() => ({ compactInstructions })),

      setAiAvatarUrl: (url) =>
        set(() => ({ aiAvatarUrl: url })),

      setUserAvatarUrl: (url) =>
        set(() => ({ userAvatarUrl: url })),

      setUserDisplayName: (name) =>
        set(() => ({ userDisplayName: name.slice(0, 20) })),
      setCustomBgImage: (image) => set(() => ({ customBgImage: image })),
      setGlassBlur: (blur) => set(() => ({ glassBlur: Math.max(0, Math.min(20, blur)) })),
      setGlassOpacity: (opacity) => set(() => ({ glassOpacity: Math.max(30, Math.min(100, opacity)) })),
      clearCustomBg: () => set(() => ({ customBgImage: '', glassBlur: 8, glassOpacity: 65 })),
      toggleHiddenFiles: () =>
        set((state) => ({ showHiddenFiles: !state.showHiddenFiles })),
      toggleCtrlEnterToSend: () =>
        set((state) => ({ ctrlEnterToSend: !state.ctrlEnterToSend })),

      toggleMinimizeOnClose: () =>
        set((state) => ({ minimizeOnClose: !state.minimizeOnClose })),

      toggleEnableMcp: () =>
        set((state) => ({ enableMcp: !state.enableMcp })),

      togglePromptSuggestions: () =>
        set((state) => ({ promptSuggestions: !state.promptSuggestions })),

      setLastCliModel: (source, model) =>
        set((state) => ({ lastCliModels: { ...state.lastCliModels, [source]: model } })),
      toggleFollowCli: () =>
        set((state) => ({ followCli: !state.followCli })),
      setProxyUrl: (url) => set(() => ({ proxyUrl: url.trim() })),
      toggleProxyStrict: () =>
        set((state) => ({ proxyStrict: !state.proxyStrict })),

      addRecentRemotePath: (hostId, path) =>
        set((state) => {
          const p = path.trim();
          if (!p) return {};
          // 斜杠方向、末尾斜杠不同的同一目录只留一条
          const norm = (s: string) => s.replace(/\\/g, '/').replace(/\/+$/, '');
          const list = (state.recentRemotePaths[hostId] ?? []).filter((x) => norm(x) !== norm(p));
          return {
            recentRemotePaths: { ...state.recentRemotePaths, [hostId]: [p, ...list].slice(0, RECENT_REMOTE_PATHS_MAX) },
          };
        }),

      clearRecentRemotePaths: (hostId) =>
        set((state) => {
          if (!(hostId in state.recentRemotePaths)) return {};
          const next = { ...state.recentRemotePaths };
          delete next[hostId];
          return { recentRemotePaths: next };
        }),

      setDefaultModel: (model) =>
        set((state) => ({
          defaultModel: model,
          // 当前选择还停在原来的默认值时一并切过去（比如还在欢迎屏、尚未开始会话），
          // 用户已手动给当前会话选过别的模型则不动，免得下一条消息莫名重启进程
          selectedModel: state.selectedModel === state.defaultModel ? model : state.selectedModel,
        })),

      setDefaultThinkingLevel: (level) =>
        set((state) => ({
          defaultThinkingLevel: level,
          thinkingLevel: state.thinkingLevel === state.defaultThinkingLevel ? level : state.thinkingLevel,
        })),

      toggleUsage: (tab) => set((state) => ({
        usageOpen: !state.usageOpen,
        usageModalTab: !state.usageOpen && tab ? tab : state.usageModalTab,
      })),
      setUsageModalTab: (tab) => set({ usageModalTab: tab }),

      setCustomModelPrice: (model, price) =>
        set((state) => {
          const next = { ...state.customModelPrices };
          if (price) next[model] = price;
          else delete next[model];
          return { customModelPrices: next };
        }),
      toggleCtrlClickOpenExternally: () =>
        set((state) => ({ ctrlClickOpenExternally: !state.ctrlClickOpenExternally })),
      toggleShowImageThumbnails: () =>
        set((state) => ({ showImageThumbnails: !state.showImageThumbnails })),
      addSkillDirectory: (path) =>
        set((state) => {
          const normalized = path.trim().replace(/[\\/]+$/, '');
          if (!normalized || state.skillDirectories.includes(normalized)) return state;
          return { skillDirectories: [...state.skillDirectories, normalized] };
        }),
      removeSkillDirectory: (path) =>
        set((state) => ({ skillDirectories: state.skillDirectories.filter((item) => item !== path) })),
    }),
    {
      name: 'tokenicode-settings',
      storage: createJSONStorage(() => safeLocalStorage),
      version: 33,
      migrate: (persistedState: unknown, version: number) => {
        const persisted = persistedState as Record<string, unknown>;
        if (version === 0) {
          // Migrate legacy model IDs to current ones
          const legacyMap: Record<string, ModelId> = {
            'claude-opus-4-0': 'claude-opus-4-6',
            'claude-sonnet-4-0': 'claude-sonnet-4-6',
            'claude-haiku-3-5': 'claude-haiku-4-5-20251001',
          };
          const old = persisted.selectedModel as string;
          if (old && legacyMap[old]) {
            persisted.selectedModel = legacyMap[old];
          }
        }
        if (version < 2) {
          persisted.updateAvailable = false;
          persisted.updateVersion = '';
        }
        if (version < 3) {
          persisted.apiProviderMode = 'inherit';
          persisted.customProviderName = '';
          persisted.customProviderBaseUrl = '';
          persisted.customProviderModelMappings = [];
          persisted.customProviderApiFormat = 'anthropic';
        }
        if (version < 4) {
          // Migrate boolean thinkingEnabled → ThinkingLevel
          const oldThinking = persisted.thinkingEnabled;
          persisted.thinkingLevel = oldThinking === false ? 'off' : 'high';
          delete persisted.thinkingEnabled;
        }
        if (version < 5) {
          // Force default mode to bypass — old versions may have persisted 'code'/'ask'
          persisted.sessionMode = 'bypass';
        }
        if (version < 6) {
          // Fix Haiku model ID: claude-haiku-4-5 → claude-haiku-4-5-20251001
          if (persisted.selectedModel === 'claude-haiku-4-5') {
            persisted.selectedModel = 'claude-haiku-4-5-20251001';
          }
        }
        if (version < 7) {
          const migratedModel = migrateModelSelection(persisted.selectedModel);
          if (migratedModel) {
            persisted.selectedModel = migratedModel;
          }
        }
        if (version < 8) {
          persisted.backgroundTheme = 'garden';
        }
        if (version < 9) {
          persisted.monoFontFollowsInterface = true;
        }
        if (version < 10) {
          persisted.contextWindowMode = 'default';
        }
        if (version < 11) {
          const mode = persisted.contextWindowMode === 'large1m' ? 'large1m' : 'default';
          persisted.autoCompactThresholdTokens = defaultAutoCompactThreshold(mode);
        }
        if (version < 12) {
          persisted.customBgImage = '';
          persisted.customBgSize = 'cover';
          persisted.customBgPositionX = 50;
          persisted.customBgPositionY = 50;
          persisted.glassBlur = 8;
          persisted.glassOpacity = 85;
        }
        if (version < 13) {
          persisted.ctrlEnterToSend = false;
        }
        if (version < 14) {
          persisted.ctrlClickOpenExternally = false;
          persisted.showImageThumbnails = false;
        }
        if (version < 15) {
          persisted.skillDirectories = [];
        }
        if (version < 16) {
          // 旧版本的阈值固定为 160K / 800K（随模式的默认值），改为“按模型自动”；用户自定义的值保留
          const old = persisted.autoCompactThresholdTokens;
          if (old === 160_000 || old === 800_000) persisted.autoCompactThresholdTokens = null;
        }
        if (version < 17) {
          // 新增“跟随 CLI 配置”，默认开启；模型与思考档位改为跟随 CLI 自己的设置
          persisted.followCli = true;
          persisted.selectedModel = CLI_DEFAULT;
          persisted.thinkingLevel = CLI_DEFAULT;
        }
        if (version < 18) {
          // 主题色、背景风格合并为浅色 / 深色两套主题方案
          migrateLegacySkin(persisted);
        }
        if (version < 19) {
          // 背景图去掉尺寸与位置调节（固定铺满、居中）
          delete persisted.customBgSize;
          delete persisted.customBgPositionX;
          delete persisted.customBgPositionY;
        }
        if (version < 20) {
          persisted.lastCliModel = '';
        }
        if (version < 21) {
          // 应用更新状态移到不持久化的 updateStore
          delete persisted.updateAvailable;
          delete persisted.updateVersion;
        }
        if (version < 22) {
          // 新增提示建议，默认开启
          persisted.promptSuggestions = true;
        }
        if (version < 23) {
          // 新增：已看过的更新版本，用于点开设置后隐藏左下角红点
          persisted.seenCliUpdate = '';
          persisted.seenAppUpdate = '';
        }
        if (version < 24) {
          // 新增：轮次导航条可收起，默认展开
          persisted.timelineHidden = false;
        }
        if (version < 25) {
          // 新增：系统通知，默认开启
          persisted.systemNotifications = true;
        }
        if (version < 26) {
          // 新增：压缩默认参数，null 表示用内置默认文案
          persisted.compactInstructions = null;
        }
        if (version < 27) {
          // 新增：新会话的默认模型 / 默认思考档位。沿用升级前的行为，默认仍是「CLI 默认」
          persisted.defaultModel = CLI_DEFAULT;
          persisted.defaultThinkingLevel = CLI_DEFAULT;
        }
        if (version < 28) {
          // 毛玻璃改成只做最外层一层后，面板上还会再叠一层卡片色，85% 太厚、模糊看不出来；
          // 只把没动过的旧默认值 85 调到 65，用户自己调过的值不动
          if (persisted.glassOpacity === 85) persisted.glassOpacity = 65;
        }
        if (version < 29) {
          // 新增代理设置：默认自动探测，代理不可用时禁止直连
          persisted.proxyUrl = '';
          persisted.proxyStrict = true;
        }
        if (version < 30) {
          // 新增：远程主机最近用过的目录
          persisted.recentRemotePaths = {};
        }
        if (version < 31) {
          // 「CLI 默认」实际用的模型改为按来源分开记；旧值分不清来自本机还是远程，丢弃，等下次上报
          delete persisted.lastCliModel;
          persisted.lastCliModels = {};
        }
        if (version < 32) {
          // 新增：工作目录、模型、权限模式等按环境分开记。现有的值算当前环境的，其他环境第一次进入时再建
          persisted.envPrefs = {};
        }
        if (version < 33) {
          // 「跟随 CLI」、1M 上下文、自动压缩阈值改为按环境分开记：已有的环境先沿用原来的全局值
          const { followCli = true, contextWindowMode = 'default', autoCompactThresholdTokens = null } = persisted;
          persisted.envPrefs = Object.fromEntries(
            Object.entries((persisted.envPrefs ?? {}) as Record<string, object>)
              .map(([env, prefs]) => [env, { followCli, contextWindowMode, autoCompactThresholdTokens, ...prefs }]),
          );
        }
        return persisted;
      },
      partialize: (state) => ({
        theme: state.theme,
        lightSkin: state.lightSkin,
        darkSkin: state.darkSkin,
        sidebarOpen: state.sidebarOpen,
        secondaryPanelWidth: state.secondaryPanelWidth,
        workingDirectory: state.workingDirectory,
        activeEnv: state.activeEnv,
        envPrefs: state.envPrefs,
        selectedModel: state.selectedModel,
        sessionMode: state.sessionMode,
        locale: state.locale,
        fontSize: state.fontSize,
        fontFamily: state.fontFamily,
        monoFontFollowsInterface: state.monoFontFollowsInterface,
        sidebarWidth: state.sidebarWidth,
        setupCompleted: state.setupCompleted,
        thinkingLevel: state.thinkingLevel,
        contextWindowMode: state.contextWindowMode,
        autoCompactThresholdTokens: state.autoCompactThresholdTokens,
        compactInstructions: state.compactInstructions,
        aiAvatarUrl: state.aiAvatarUrl,
        userAvatarUrl: state.userAvatarUrl,
        userDisplayName: state.userDisplayName,
        showHiddenFiles: state.showHiddenFiles,
        ctrlEnterToSend: state.ctrlEnterToSend,
        minimizeOnClose: state.minimizeOnClose,
        enableMcp: state.enableMcp,
        promptSuggestions: state.promptSuggestions,
        followCli: state.followCli,
        proxyUrl: state.proxyUrl,
        proxyStrict: state.proxyStrict,
        recentRemotePaths: state.recentRemotePaths,
        defaultModel: state.defaultModel,
        defaultThinkingLevel: state.defaultThinkingLevel,
        lastCliModels: state.lastCliModels,
        customModelPrices: state.customModelPrices,
        ctrlClickOpenExternally: state.ctrlClickOpenExternally,
        showImageThumbnails: state.showImageThumbnails,
        skillDirectories: state.skillDirectories,
        customBgImage: state.customBgImage,
        glassBlur: state.glassBlur,
        glassOpacity: state.glassOpacity,
        seenCliUpdate: state.seenCliUpdate,
        seenAppUpdate: state.seenAppUpdate,
        timelineHidden: state.timelineHidden,
        systemNotifications: state.systemNotifications,
      }),
    },
  ),
);

// --- Per-session effective value helpers (Phase 4) ---
// These read the snapshotted value from SessionMeta, falling back to the global store.
// Import SessionMeta lazily to avoid circular dependency.

/** Get the effective session mode for a given session's meta snapshot */
export function getEffectiveMode(meta: { snapshotMode?: SessionMode } | undefined): SessionMode {
  return meta?.snapshotMode ?? useSettingsStore.getState().sessionMode;
}

/** Get the effective model for a given session's meta snapshot */
export function getEffectiveModel(meta: { snapshotModel?: string } | undefined): string {
  return meta?.snapshotModel ?? useSettingsStore.getState().selectedModel;
}

/** Get the effective thinking level for a given session's meta snapshot */
export function getEffectiveThinking(meta: { snapshotThinking?: ThinkingLevel } | undefined): ThinkingLevel {
  return meta?.snapshotThinking ?? useSettingsStore.getState().thinkingLevel;
}

export function isLargeContextMode(model?: string, mode?: ContextWindowMode): boolean {
  if (mode === 'large1m') return true;
  const lower = (model || '').toLowerCase();
  // 官方 API 下默认即 1M 上下文、无需 [1m] 后缀的模型：
  // Fable 5.x、Sonnet 5.x、Opus 5.x、Opus 4.7 / 4.8、Haiku 5.5（CLI 2.1.319 模型目录里 native_1m）
  if (/^claude-(fable-5|sonnet-5|opus-5|opus-4-[78]|haiku-5-5)/.test(lower)) return true;
  // DeepSeek V4 Pro / Flash 官方文档标注 1,000,000 token 上下文
  if (lower.replace(/[\s_.()[\]-]/g, '').includes('deepseekv4')) return true;
  return lower.includes('1m') || lower.includes('[1m]');
}

/**
 * 当前启用的本机服务商在额外环境变量里声明的上下文窗口（CLAUDE_CODE_MAX_CONTEXT_TOKENS，
 * 和交给 CLI 的是同一个值）。本地模型等窗口远小于 200K 的服务商靠它把用量条、自动压缩阈值算对。
 * 容器 / 远程主机不用本机服务商，返回 undefined。
 */
export function providerDeclaredContextWindow(): number | undefined {
  if (useSettingsStore.getState().activeEnv !== LOCAL_ENV) return undefined;
  const raw = useProviderStore.getState().getActive()?.extra_env?.CLAUDE_CODE_MAX_CONTEXT_TOKENS;
  const n = raw ? Number.parseInt(raw, 10) : NaN;
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

export function getContextWindowForModel(model?: string, mode?: ContextWindowMode): number {
  // 官方模型（claude-*）不受服务商声明影响：切换服务商后再看旧的官方会话，仍按官方窗口算
  if (!/^claude-/i.test(model || '')) {
    const declared = providerDeclaredContextWindow();
    if (declared) return declared;
  }
  return isLargeContextMode(model, mode) ? 1_000_000 : 200_000;
}

/** 自动 compact 阈值：用户自定义值优先；否则取所选模型上下文窗口的 80%（200K -> 160K，1M -> 800K） */
export function getAutoCompactThreshold(model?: string, mode?: ContextWindowMode, overrideTokens?: number | null): number {
  const window = getContextWindowForModel(model, mode);
  // 自定义阈值超过窗口（例如设了 160K，却切到了 64K 的本地模型）就永远触发不了，退回窗口的 80%
  if (typeof overrideTokens === 'number') {
    const custom = clampAutoCompactThreshold(overrideTokens);
    if (custom < window) return custom;
  }
  return Math.round(window * 0.8);
}

// --- 运行时切换模式 ---
// 实际发送 set_permission_mode 的订阅在 chatStore.ts（避免循环依赖），这里只管「跳过一次」标记。

let _skipNextModeSync = false;

/** Update frontend sessionMode WITHOUT sending set_permission_mode to CLI.
 *  Use when CLI already switched modes internally (e.g. after ExitPlanMode allow). */
export function setSessionModeLocal(mode: SessionMode): void {
  _skipNextModeSync = true;
  useSettingsStore.getState().setSessionMode(mode);
}

/** 批准计划时要让 CLI 切到的权限模式：前端处于 plan 模式时，批准后切到 code（acceptEdits）。
 *  ExitPlanMode 获批后 CLI 只会回到启动前的模式，所以要随权限响应显式指定，否则写文件仍会请求授权。 */
export function planApprovalCliMode(): string | undefined {
  return useSettingsStore.getState().sessionMode === 'plan'
    ? mapSessionModeToPermissionMode('code')
    : undefined;
}

/** 读取并清除「跳过下一次模式同步」标记，供 chatStore 里的模式同步订阅使用 */
export function takeSkipModeSync(): boolean {
  const skip = _skipNextModeSync;
  _skipNextModeSync = false;
  return skip;
}
