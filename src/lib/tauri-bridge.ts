import type { HostKind } from './run-env';
import { invoke as tauriInvoke, Channel, type InvokeArgs } from '@tauri-apps/api/core';
import { listen, UnlistenFn } from '@tauri-apps/api/event';
import type { GitInfo } from './git-info';
import { markStdinSource } from './cli-source';
import { markRemoteStdin } from './remote-stdin';

// --- 后端错误码翻译 ---

let errorLocalizer: ((message: string) => string) | null = null;

/**
 * 注册后端错误的翻译函数（启动时由 backend-error.ts 注册）。
 * 本文件不直接引用 i18n：i18n → settingsStore → 本文件，会形成循环依赖。
 */
export function setErrorLocalizer(fn: (message: string) => string): void {
  errorLocalizer = fn;
}

/** 防火墙检测失败的原因放在返回值的 firewallError 字段里（不是 invoke 的错误），要单独翻译错误码 */
function localizeNetStatus(s: NetGuardStatus): NetGuardStatus {
  return s.firewallError && errorLocalizer ? { ...s, firewallError: errorLocalizer(s.firewallError) } : s;
}

/** 所有命令都经这里调用：后端返回的字符串错误里带错误码（`ERR:<代码>:<参数>`）时，换成当前语言的文案 */
function invoke<T>(cmd: string, args?: InvokeArgs): Promise<T> {
  return tauriInvoke<T>(cmd, args).catch((e: unknown) => {
    throw typeof e === 'string' && errorLocalizer ? errorLocalizer(e) : e;
  });
}

// --- Types ---

export interface StartSessionParams {
  prompt: string;
  cwd: string;
  /** 发送时所处的环境（local 或主机 id）。后端与 cwd 核对，不一致就拒绝启动，免得在错误的机器上运行 */
  run_env: string;
  model?: string;
  /** Desk-generated process key (stdinId) — used as key in Rust StdinManager/ProcessManager.
   *  NOT the Claude CLI session UUID (that comes back as SessionInfo.session_id). */
  session_id?: string;
  allowed_tools?: string[];
  /** Resume an existing Claude CLI conversation by its UUID (for session continuity) */
  resume_session_id?: string;
  /** Thinking effort level: 'off' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' */
  thinking_level?: string;
  /** Session mode: "ask", "plan", or undefined for auto */
  session_mode?: string;
  /** Active provider ID from providers.json */
  provider_id?: string;
  /** Declared model context window, e.g. 1000000 for compatible DeepSeek/CC Switch routes. */
  context_window?: number;
  /** 是否在会话中加载 MCP 服务器（默认不加载，启动更快） */
  enable_mcp?: boolean;
  /** 回退：续接时只保留到该助手消息（uuid）为止的历史，并分叉出新会话 */
  resume_session_at?: string;
  /** 跟随 CLI 配置：不注入 MCP、思考、输出上限、代理等参数；model / thinking_level 不传表示 CLI 默认 */
  follow_cli?: boolean;
  /** 开启提示建议：每轮结束后 CLI 预测下一句话 */
  prompt_suggestions?: boolean;
  /** Permission mode for CLI control protocol.
   *  "acceptEdits" | "default" | "plan" | "bypassPermissions"
   *  When not "bypassPermissions", enables structured permission requests via SDK protocol. */
  permission_mode?: string;
}

export interface SessionInfo {
  /** The Claude CLI's own conversation UUID (used for --resume).
   *  This is different from the stdinId (desk-generated process key). */
  session_id: string;
  pid: number;
  cli_path: string;
}

export interface SessionListItem {
  id: string;
  path: string;
  project: string;
  projectDir: string;
  modifiedAt: number;
  /** 最后一条用户亲自发出的消息的时间（Unix 毫秒），列表右侧显示它；未知时为 0 或缺失 */
  lastPromptAt?: number;
  /** 这一轮连续使用开始的时间（两次发消息间隔 1 小时以上算新一轮），列表按它排序；未知时为 0 或缺失 */
  activeSince?: number;
  preview: string;
  /** 远程会话所属主机 id；本机会话为空 */
  host?: string;
}

/** 终端里直接运行的 claude 会话状态：busy 正在回复，idle 等待输入 */
export type TerminalSessionStatus = 'busy' | 'idle';

/** CLI 进程状态文件（<配置目录>/sessions/<pid>.json）中的一条，进程已确认存活 */
export interface TerminalSessionInfo {
  sessionId: string;
  /** CLI 写入的原始状态，通常为 busy / idle */
  status: string;
}

/** 远程主机配置：id 同时作为 ssh://<id>/<路径> 中的主机名 */
/** get_task_output 的结果（字段与后端 TaskOutput 一致） */
export interface TaskOutput {
  /** 输出末尾，可能含终端转义序列，按纯文本显示 */
  output: string;
  total_bytes: number;
  /** output 是否只是更长输出的末尾 */
  truncated: boolean;
}

/** 远端平台：测试连接时自动识别；旧配置没有这个字段，按 Windows 处理 */
export type RemotePlatform = 'windows' | 'linux';

/** 远端怎么上网：auto 探测并注入代理 / transparent 不注入任何代理变量 / fixed 用 proxyUrl */
export type RemoteNetwork = 'auto' | 'transparent' | 'fixed';

/** 怎么连到主机：系统 ssh，或本机 docker 客户端（仅限容器） */
export type RemoteTransport = 'ssh' | 'docker';

export interface RemoteHost {
  id: string;
  /** ssh 目标：~/.ssh/config 的 Host 别名，或 user@host */
  destination: string;
  port?: number | null;
  identityFile?: string | null;
  /** 主机类型，决定显示为「容器」还是「远程主机」；没有时按远程主机。不传时后端保留原值 */
  kind?: HostKind | null;
  /** 不传时后端保留原值 */
  platform?: RemotePlatform | null;
  /** 不传时后端保留原值（连同 proxyUrl） */
  network?: RemoteNetwork | null;
  proxyUrl?: string | null;
  /** 目录映射：本机目录挂进了远端（如容器的 bind mount）。不传时后端保留原值 */
  mounts?: PathMount[] | null;
  /** 连接方式：docker 时经本机 docker exec 进入容器。不传时后端保留原值（连同下面三项） */
  transport?: RemoteTransport | null;
  /** docker 直连的容器名 */
  container?: string | null;
  /** docker 直连时在容器里使用的用户 */
  containerUser?: string | null;
  /** docker.exe 路径，为空时自动查找 */
  dockerPath?: string | null;
}

/** 本机 docker 里的一个容器；state 为 docker 原始状态（running / exited 等） */
export interface DockerContainer {
  name: string;
  image: string;
  state: string;
}

/** 一条目录映射：本机目录 ↔ 远端看到的目录（都用正斜杠） */
export interface PathMount {
  local: string;
  remote: string;
  /** local 不在这台电脑上：只用于换算会话里的路径，不读写本机 */
  linkOnly?: boolean;
}

/** ssh -G 解析出的实际连接参数 */
export interface SshEffective {
  hostname: string;
  user: string;
  port: number;
  /** 本机确实存在的私钥文件 */
  identityFiles: string[];
  proxyJump: string | null;
}

export interface RemoteTestResult {
  ok: boolean;
  claudeVersion: string;
  /**
   * 失败类别：ssh 自身出错 / docker 连不上、容器没运行或用户不存在 / 远端是 macOS / Windows 远端找不到 powershell /
   * 远端命令失败 / 命令成功但没拿到 claude 版本
   */
  errorKind?: 'ssh' | 'docker' | 'macos' | 'noPowershell' | 'exit' | 'noVersion' | null;
  exitCode?: number;
  /** 失败时远端原始的 stderr，可能为空；成功时为空 */
  message: string;
  /** 识别出的远端平台（SSH 没连上时没有） */
  platform?: RemotePlatform;
  /** 远端系统名称：Linux 发行版（如 Debian GNU/Linux 13）或 Windows 版本，取不到为 null */
  os?: string | null;
  /** 远端 PowerShell 版本：Linux 是可选的 pwsh（没装为 null），Windows 是必需的 powershell */
  pwshVersion?: string | null;
  /** 远端 `claude auth status` 的登录状态；旧版 claude 取不到时为 null */
  loggedIn?: boolean | null;
}

/** 远端 Claude 配置的只读快照（密钥已在后端脱敏） */
export interface RemoteConfig {
  configDir: string;
  settings: Record<string, unknown> | null;
  mcpServers: { name: string; type: string; command: string; url: string }[];
  skills: string[];
  commands: string[];
}

/** 判断路径是否为远程项目 URI（ssh://<主机>/<路径>） */
export const isRemotePath = (p: string | null | undefined): boolean =>
  !!p && p.startsWith('ssh://');

export interface ContentSearchResult {
  session_id: string;
  snippet: string;
  match_count: number;
  match_role: 'user' | 'assistant';
}

export interface ProfileDailyStats {
  date: string;
  input_tokens: number;
  output_tokens: number;
  cache_tokens: number;
  total_tokens: number;
  message_count: number;
}

export interface ProfileModelStats {
  model: string;
  total_tokens: number;
  message_count: number;
}

export interface ProfileStats {
  totalInputTokens: number;
  totalOutputTokens: number;
  totalCacheTokens: number;
  totalTokens: number;
  sessionCount: number;
  messageCount: number;
  activeDays: number;
  peakDayTokens: number;
  daily: ProfileDailyStats[];
  models: ProfileModelStats[];
}

export interface FileNode {
  name: string;
  path: string;
  is_dir: boolean;
  children: FileNode[] | null;
}

export interface RecentProject {
  name: string;
  path: string;
  shortPath: string;
  lastUsed: number;
}

export interface FileChangeEvent {
  kind: 'created' | 'modified' | 'removed';
  paths: string[];
  root: string;
}

export interface SlashCommand {
  name: string;
  description: string;
  source: 'builtin' | 'global' | 'project';
  has_args: boolean;
}

export interface SkillInfo {
  name: string;
  description: string;
  path: string;
  scope: 'global' | 'project';
  disable_model_invocation?: boolean;
  user_invocable?: boolean;
  allowed_tools?: string[];
  argument_hint?: string;
  model?: string;
  context?: string;
  agent?: string;
  version?: string;
}

export interface SkillTranslationItem {
  key: string;
  name: string;
  description: string;
}

export interface SkillTranslation {
  key: string;
  name: string;
  description: string;
}

export interface SkillTranslationConfig {
  baseUrl: string;
  apiFormat: 'anthropic' | 'openai';
  apiKey: string;
  model: string;
  proxyUrl?: string;
}

export interface ClaudePluginSource {
  source?: string;
  url?: string;
  path?: string;
  ref?: string;
  sha?: string;
}

export interface ClaudePluginInfo {
  pluginId: string;
  name: string;
  description?: string;
  marketplaceName?: string;
  version?: string;
  source?: ClaudePluginSource | string;
  installCount?: number;
  enabled?: boolean;
}

export interface ClaudePluginListResult {
  installed: ClaudePluginInfo[];
  available: ClaudePluginInfo[];
}

export interface CliStatus {
  installed: boolean;
  path: string | null;
  version: string | null;
  version_compatible: boolean;
  git_bash_missing: boolean;
}

export interface CliCandidate {
  path: string;
  source: 'official' | 'system' | 'appLocal' | 'versionManager' | 'dynamic';
  isNative: boolean;
  version: string | null;
  issues: string[];
}

export interface CleanupResult {
  removed: string[];
  skipped: { path: string; reason: string }[];
}

export interface ClaudeAccount {
  loggedIn: boolean;
  authMethod?: string | null;
  email?: string | null;
  orgName?: string | null;
  subscriptionType?: string | null;
}

export interface AuthStatus {
  authenticated: boolean;
  unknown?: boolean;
}

export interface StepResult {
  ok: boolean;
  message: string;
}

/** 网络与安全页里的一个受保护程序 */
export interface GuardProgram {
  path: string;
  /** app：ClaudeDeck 本身；cli：Claude CLI */
  kind: 'app' | 'cli';
  /** 是否为当前启动会话用的 CLI */
  inUse: boolean;
  /** 能否按程序拦截（npm 版 CLI 由 node.exe 运行，不能） */
  blockable: boolean;
  /** 是否已有启用的出站阻止规则 */
  covered: boolean;
}

/** 网络与安全状态 */
export interface NetGuardStatus {
  proxyUrl: string | null;
  /**
   * config：远程主机的 CLI 配置 settings.json；fixed：远程主机设置里指定；
   * transparent：远程主机的网络方式为透明代理，不用代理（后三者只有远端检测会返回）
   */
  proxySource: 'setting' | 'config' | 'env' | 'probe' | 'none' | 'fixed' | 'transparent';
  proxyReachable: boolean;
  strict: boolean;
  /** Windows 系统代理，未开启为 null */
  systemProxy: string | null;
  /** 防火墙是否开启，查询失败为 null */
  firewallEnabled: boolean | null;
  programs: GuardProgram[];
  /** 经代理访问 Anthropic API 的结果；没有可用代理时不检测，为 null */
  api: { status: number | null; error: string | null; millis: number } | null;
  firewallError: string | null;
  /** 以下只有远端检测会返回 */
  platform?: RemotePlatform;
  network?: RemoteNetwork;
  /** auto 模式没找到代理时，远端透明代理的迹象（TUN 网卡名、代理程序进程名）；没有迹象为 null */
  tunnel?: { iface: string | null; process: string | null } | null;
}

/** 远程主机的出口 IP 查询结果 */
export interface RemoteEgress {
  /** 有可用的路（透明代理或可用的代理）才查；false 表示没查，避免直连 */
  checked: boolean;
  /** Anthropic 看到的地址和国家/地区代码（api.anthropic.com/cdn-cgi/trace），查不到为 null */
  egress: { ip: string; loc: string } | null;
}

export interface ConnectionTestResult {
  connectivity: StepResult;
  auth: StepResult;
  model: StepResult;
}

export interface SetupOutputEvent {
  stream: 'stdout' | 'stderr';
  line: string;
}

export interface SetupExitEvent {
  code: number;
}

export interface DownloadProgressEvent {
  downloaded: number;
  total: number;
  percent: number;
  phase: 'version' | 'downloading' | 'installing' | 'complete'
       | 'native_version' | 'native_manifest' | 'native_download' | 'native_verify' | 'native_install'
       | 'npm_fallback'
       | 'node_downloading' | 'node_extracting' | 'node_complete'
       | 'git_downloading' | 'git_extracting' | 'git_complete';
}

export interface NodeEnvStatus {
  node_available: boolean;
  node_version: string | null;
  node_source: string | null; // "system" | "local"
  npm_available: boolean;
}

export interface LocalModelInfo {
  name: string;
  id: string;
  size: string;
  modified: string;
}

export interface LocalModelServiceStatus {
  installed: boolean;
  version: string | null;
  models: LocalModelInfo[];
  error: string | null;
}

export interface LocalModelPullEvent {
  model: string;
  stream: 'stdout' | 'stderr' | 'status';
  line: string;
}

export interface ProvidersFile {
  version: number;
  activeProviderId: string | null;
  providers: {
    id: string;
    name: string;
    baseUrl: string;
    apiFormat: string;
    apiKey?: string;
    modelMappings: { tier: string; providerModel: string }[];
    extra_env?: Record<string, string>;
    preset?: string;
    createdAt: number;
    updatedAt: number;
  }[];
}

export interface UnifiedCommand {
  name: string;
  description: string;
  source: 'builtin' | 'global' | 'project';
  category: 'builtin' | 'command' | 'skill';
  has_args: boolean;
  path?: string;
  immediate: boolean;
  execution?: 'ui' | 'cli' | 'session';
}

// --- Bridge ---

/** 回复权限请求/提问之后的回调（参数为 stdinId），由 App 注册：把运行状态从“等待确认”恢复过来 */
let permissionAnsweredHook: ((stdinId: string) => void) | null = null;
export function setPermissionAnsweredHook(fn: ((stdinId: string) => void) | null) {
  permissionAnsweredHook = fn;
}

/** 从文件树拖出窗口的结果。pulling：远程文件下载完成前松开了鼠标，后台继续拉取 */
export type DragOutcome =
  | { kind: 'dropped' }
  | { kind: 'cancelled' }
  | { kind: 'pulling'; id: number; name: string; target: string | null };

/** 后台拉取进度 */
export interface PullStatus {
  received: number;
  /** 远端文件大小，0 表示还不知道 */
  total: number;
  downloaded: boolean;
  savedTo: string | null;
  error: string | null;
}

export const bridge = {
  previewOpenUrl: (url: string) =>
    invoke<string>('preview_open_url', { url }),

  previewRefresh: () =>
    invoke<void>('preview_refresh'),

  previewBack: () =>
    invoke<void>('preview_back'),

  previewForward: () =>
    invoke<void>('preview_forward'),

  /** 在应用内独立浏览窗口打开外部网页（由后端创建，与主窗口共用 WebView 数据目录） */
  openBrowserWindow: (url: string) =>
    invoke<void>('open_browser_window', { url }),

  startSession: (params: StartSessionParams) => {
    // 记下远程进程，stderr 和退出时按远端原因给提示（见 remote-stdin.ts）
    markRemoteStdin(params.session_id, params.cwd);
    // 限额等数据按会话启动时的账号 / 服务商归类（见 cli-source.ts）
    markStdinSource(params.session_id, params.cwd, params.provider_id);
    return invoke<SessionInfo>('start_claude_session', { params });
  },

  sendMessage: (sessionId: string, message: string) =>
    invoke<void>('send_message', { sessionId, message }),

  sendStdin: (sessionId: string, message: string, uuid?: string) =>
    invoke<void>('send_stdin', { sessionId, message, uuid }),

  /** 撤回已写入 stdin、CLI 还没开始处理的消息；false 表示已被 CLI 取走 */
  cancelQueuedMessage: (sessionId: string, messageUuid: string) =>
    invoke<boolean>('cancel_queued_message', { sessionId, messageUuid }),

  /** 后台 shell / Monitor 任务输出的末尾（最多 8 KiB）；sessionId 为 stdinId */
  getTaskOutput: (sessionId: string, taskId: string) =>
    invoke<TaskOutput>('get_task_output', { sessionId, taskId }),

  /** 停止一个后台任务；sessionId 为 stdinId */
  stopBackgroundTask: (sessionId: string, taskId: string) =>
    invoke<void>('stop_background_task', { sessionId, taskId }),

  sendRawStdin: (sessionId: string, message: string) =>
    invoke<void>('send_raw_stdin', { sessionId, message }),

  killSession: (sessionId: string) =>
    invoke<void>('kill_session', { sessionId }),

  /** TK-329: List all active stdinIds from backend ProcessManager.
   *  Used after refresh to detect orphaned processes. */
  /** 退出前有序终止所有会话进程（含经 ssh 的远端会话） */
  shutdownAllSessions: () => invoke<void>('shutdown_all_sessions'),

  listActiveProcesses: () =>
    invoke<string[]>('list_active_processes'),

  abortSession: (sessionId: string) =>
    invoke<void>('abort_session', { sessionId }),

  /** 从列表隐藏被回退替换的旧分支（不删除 JSONL 文件） */
  hideSession: (sessionId: string) =>
    invoke<void>('hide_session', { sessionId }),
  /** 远程会话：隐藏名单写在远端主机自己的 CLI 配置目录里，连到它的所有客户端都会隐藏 */
  hideRemoteSession: (hostId: string, sessionId: string) =>
    invoke<void>('hide_remote_session', { hostId, sessionId }),

  listRemoteHosts: () => invoke<RemoteHost[]>('list_remote_hosts'),
  saveRemoteHost: (host: RemoteHost) => invoke<void>('save_remote_host', { host }),
  deleteRemoteHost: (id: string) => invoke<void>('delete_remote_host', { id }),
  listDockerContainers: (dockerPath: string | null) =>
    invoke<DockerContainer[]>('list_docker_containers', { dockerPath }),
  listSshConfigHosts: () => invoke<string[]>('list_ssh_config_hosts'),
  /** 新建远程对话前查看远端目录；create 为 true 且不存在时创建 */
  remoteDir: (hostId: string, remotePath: string, create: boolean) =>
    invoke<'dir' | 'file' | 'missing' | 'created'>('remote_dir', { hostId, remotePath, create }),
  /** 用 ssh -G 查看连接目标在 ssh 配置展开后实际生效的参数（不连接远端） */
  resolveSshDestination: (destination: string) =>
    invoke<SshEffective>('resolve_ssh_destination', { destination }),
  testRemoteConnection: (id: string) =>
    invoke<RemoteTestResult>('test_remote_connection', { id }),
  listRemoteSessions: (hostId: string) =>
    invoke<SessionListItem[]>('list_remote_sessions', { hostId }),
  /** 上次成功读取的远程会话列表（本地缓存，不连 ssh） */
  loadCachedRemoteSessions: (hostId: string) =>
    invoke<SessionListItem[]>('load_cached_remote_sessions', { hostId }),
  /** 远端终端里正在运行的 claude 会话（经 ssh 读取） */
  listRemoteTerminalSessions: (hostId: string) =>
    invoke<TerminalSessionInfo[]>('list_remote_terminal_sessions', { hostId }),
  readRemoteConfig: (hostId: string) =>
    invoke<RemoteConfig>('read_remote_config', { hostId }),
  /** 读取远程主机自己保存的会话改名文件——远程主机是这些名字的源端 */
  loadRemoteCustomPreviews: (hostId: string) =>
    invoke<Record<string, string>>('load_remote_custom_previews', { hostId }),
  /** 把这次改的名字并进远程主机自己的文件（只发改动项，空字符串表示删除），让它保持源端 */
  mergeRemoteCustomPreviews: (hostId: string, patch: Record<string, string>) =>
    invoke<void>('merge_remote_custom_previews', { hostId, patch }),

  deleteSession: (sessionId: string, sessionPath: string) =>
    invoke<void>('delete_session', { sessionId, sessionPath }),

  listSessions: () =>
    invoke<SessionListItem[]>('list_sessions'),

  getProfileStats: () =>
    invoke<ProfileStats>('get_profile_stats'),

  searchSessions: (query: string) =>
    invoke<ContentSearchResult[]>('search_sessions', { query }),

  loadSession: (path: string) =>
    invoke<any[]>('load_session', { path }),

  /** 远程会话的本地缓存镜像（不连 ssh）；没有缓存时报错 */
  loadCachedSession: (path: string) =>
    invoke<any[]>('load_cached_session', { path }),

  /** 增量读取本机会话：从字节偏移 offset 读到末尾；reset 为 true 表示是从头读取的，需丢弃旧缓存 */
  loadSessionTail: (path: string, offset: number) =>
    invoke<{ records: any[]; end: number; reset: boolean }>('load_session_tail', { path, offset }),

  getSessionTokens: (sessionId: string) =>
    invoke<{
      totalInputTokens: number;
      totalOutputTokens: number;
      contextInputTokens: number;
      contextOutputTokens: number;
      /** 会话最后一次 API 调用的模型（无记录时为空串） */
      model: string;
    }>('get_session_tokens', { sessionId }),

  openInVscode: (path: string) =>
    invoke<void>('open_in_vscode', { path }),

  revealInFinder: (path: string) =>
    invoke<void>('reveal_in_finder', { path }),

  /** 从文件树拖出窗口：发起系统级拖拽（远程文件先下载到本机缓存） */
  startFileDrag: (path: string) =>
    invoke<DragOutcome>('start_file_drag', { path }),

  /** 把远程文件下载到本机指定位置，立即返回拉取任务 id */
  startDownload: (src: string, dest: string) =>
    invoke<number>('start_download', { src, dest }),

  /** 后台拉取（下载到本机，或拖出远程文件时松开太快）的进度 */
  pullStatus: (id: number) =>
    // 失败原因放在返回值的 error 字段里（不是 invoke 的错误），要单独翻译错误码
    invoke<PullStatus>('pull_status', { id }).then((s) =>
      s.error && errorLocalizer ? { ...s, error: errorLocalizer(s.error) } : s),

  /** 目标位置识别不出时：下载完成后保存到用户选择的位置 */
  savePull: (id: number, dest: string) =>
    invoke<void>('save_pull', { id, dest }),

  /** 关闭拉取任务（还在下载就取消） */
  closePull: (id: number) =>
    invoke<void>('close_pull', { id }),

  /** 用 VS Code Remote-SSH 打开远程目录（uri 为 ssh://<主机>/<目录>） */
  openRemoteInVscode: (uri: string) =>
    invoke<void>('open_remote_in_vscode', { uri }),

  /** 打开 ssh 到远端并已进入该目录的终端窗口 */
  openRemoteTerminal: (uri: string) =>
    invoke<void>('open_remote_terminal', { uri }),

  /** 在资源管理器中打开目录（其实是文件时选中它） */
  openDirectory: (path: string) =>
    invoke<void>('open_directory', { path }),

  openWithDefaultApp: (path: string) =>
    invoke<void>('open_with_default_app', { path }),



  readFileTree: (path: string, depth?: number) =>
    invoke<FileNode[]>('read_file_tree', { path, depth }),

  readFileContent: (path: string) =>
    invoke<string>('read_file_content', { path }),

  // 批量查询路径是否存在（本机与 ssh:// 远程路径），返回值与 paths 一一对应；远端查询失败的视为存在
  pathsExist: (paths: string[]) =>
    invoke<boolean[]>('paths_exist', { paths }),

  writeFileContent: (path: string, content: string) =>
    invoke<void>('write_file_content', { path, content }),

  /** 写入二进制文件，data 为 base64（不带 data: 前缀） */
  writeFileBase64: (path: string, data: string) =>
    invoke<void>('write_file_base64', { path, data }),

  /** 另存为：src、dest 都是本机路径，远程文件用 startDownload */
  saveFileAs: (src: string, dest: string) =>
    invoke<void>('save_file_as', { src, dest }),

  copyFile: (src: string, dest: string) =>
    invoke<void>('copy_file', { src, dest }),

  renameFile: (src: string, dest: string) =>
    invoke<void>('rename_file', { src, dest }),

  deleteFile: (path: string) =>
    invoke<void>('delete_file', { path }),

  createDirectory: (path: string) =>
    invoke<void>('create_directory', { path }),

  getHomeDir: () =>
    invoke<string>('get_home_dir'),

  /** 用量统计：按 UTC 小时 / 模型 / 项目聚合的 token（已跨文件去重） */
  getUsageStats: () => invoke<import('./usage').UsageStats>('get_usage_stats'),

  /** 远程主机的用量统计（经 ssh 解析远端会话文件，较慢） */
  getRemoteUsage: (hostId: string) =>
    invoke<import('./usage').UsageStats>('get_remote_usage', { hostId }),

  /** 查询供应商账户余额（目前仅 DeepSeek） */
  getProviderBalance: (providerId: string) =>
    invoke<import('../stores/usageStore').ProviderBalance>('get_provider_balance', { providerId }),

  /** Claude CLI 的配置目录与 .claude.json 路径（遵循 CLAUDE_CONFIG_DIR） */
  getClaudeConfigPaths: () =>
    invoke<{ configDir: string; claudeJson: string }>('get_claude_config_paths'),

  /** 按当前界面语言重建托盘右键菜单 */
  setTrayLabels: (show: string, quit: string) =>
    invoke<void>('set_tray_labels', { show, quit }),

  exportSessionMarkdown: (path: string, outputPath: string) =>
    invoke<void>('export_session_markdown', { path, outputPath }),

  listRecentProjects: () =>
    invoke<RecentProject[]>('list_recent_projects'),

  watchDirectory: (path: string) =>
    invoke<void>('watch_directory', { path }),

  unwatchDirectory: (path: string) =>
    invoke<void>('unwatch_directory', { path }),

  saveTempFile: (name: string, data: number[], cwd?: string) =>
    invoke<string>('save_temp_file', { name, data, cwd: cwd || null }),

  /** 远程项目里拖入的本机文件：上传到远端 <项目>/.tokenicode/tmp，返回远端路径 */
  uploadTempFileToRemote: (srcPath: string, cwd: string) =>
    invoke<string>('upload_temp_file_to_remote', { srcPath, cwd }),

  /** 会话 JSONL 最后的写入方：'cli'（终端）或 'claudedeck'（本应用，旧版本为 'sdk-cli'），找不到为 null */
  sessionLastEntrypoint: (path: string) =>
    invoke<string | null>('session_last_entrypoint', { path }),

  /** 本机终端里正在运行的 claude 会话 */
  listTerminalSessions: () =>
    invoke<TerminalSessionInfo[]>('list_terminal_sessions'),

  getFileSize: (path: string) =>
    invoke<number>('get_file_size', { path }),

  readFileBase64: (path: string) =>
    invoke<string>('read_file_base64', { path }),

  /** Check if app has file system access to a directory */
  checkFileAccess: (path: string) =>
    invoke<boolean>('check_file_access', { path }),

  // Slash commands
  listSlashCommands: (cwd?: string) =>
    invoke<SlashCommand[]>('list_slash_commands', { cwd }),

  // Skills
  listSkills: (cwd?: string, additionalDirs: string[] = []) =>
    invoke<SkillInfo[]>('list_skills', { cwd, additionalDirs }),

  readSkill: (path: string) =>
    invoke<string>('read_skill', { path }),

  writeSkill: (path: string, content: string) =>
    invoke<void>('write_skill', { path, content }),

  deleteSkill: (path: string) =>
    invoke<void>('delete_skill', { path }),

  toggleSkillEnabled: (path: string, enabled: boolean) =>
    invoke<void>('toggle_skill_enabled', { path, enabled }),

  translateSkillMetadata: (
    items: SkillTranslationItem[],
    providerId?: string | null,
    config?: SkillTranslationConfig | null,
  ) =>
    invoke<SkillTranslation[]>('translate_skill_metadata', {
      items,
      providerId: providerId || null,
      config: config || null,
    }),

  translateSkillMarkdown: (content: string, config: SkillTranslationConfig) =>
    invoke<string>('translate_skill_markdown', { content, config }),

  loadSkillTranslationConfig: () =>
    invoke<SkillTranslationConfig | null>('load_skill_translation_config'),

  saveSkillTranslationConfig: (config: SkillTranslationConfig) =>
    invoke<void>('save_skill_translation_config', { config }),

  // Unified commands (commands + skills)
  listAllCommands: (cwd?: string, additionalDirs: string[] = []) =>
    invoke<UnifiedCommand[]>('list_all_commands', { cwd, additionalDirs }),

  // Git commands (safe, allowlisted operations only)
  runGitCommand: (cwd: string, args: string[]) =>
    invoke<string>('run_git_command', { cwd, args }),

  // 项目 Git 信息与 gh 登录状态（ssh:// 项目在远端采集）
  getGitInfo: (cwd: string) =>
    invoke<GitInfo>('get_git_info', { cwd }),

  // Rewind files via SDK control protocol (fast, in-process) with CLI spawn fallback
  rewindFiles: (stdinId: string, userMessageId: string, sessionId: string, cwd: string) =>
    invoke<void>('send_control_request', {
      sessionId: stdinId,
      subtype: 'rewind_files',
      payload: { user_message_id: userMessageId },
    }).catch(() =>
      // Fallback: spawn new CLI process if stdin pipe not available
      invoke<string>('rewind_files', { sessionId, checkpointUuid: userMessageId, cwd }),
    ),


  // Run a Claude CLI subcommand as a one-shot process (e.g. `claude doctor`)
  runClaudeCommand: (subcommand: string, cwd?: string) =>
    invoke<string>('run_claude_command', { subcommand, cwd }),

  runClaudePluginCommand: (args: string[], cwd?: string) =>
    invoke<string>('run_claude_plugin_command', { args, cwd }),

  listClaudePlugins: async (includeAvailable = true, cwd?: string) => {
    const args = includeAvailable
      ? ['list', '--json', '--available']
      : ['list', '--json'];
    const output = await invoke<string>('run_claude_plugin_command', { args, cwd });
    return JSON.parse(output || '{"installed":[],"available":[]}') as ClaudePluginListResult;
  },

  installClaudePlugin: (pluginId: string, scope: 'user' | 'project' | 'local' = 'user', cwd?: string) =>
    invoke<string>('run_claude_plugin_command', {
      args: ['install', pluginId, '--scope', scope],
      cwd,
    }),

  enableClaudePlugin: (pluginId: string, cwd?: string) =>
    invoke<string>('run_claude_plugin_command', { args: ['enable', pluginId], cwd }),

  disableClaudePlugin: (pluginId: string, cwd?: string) =>
    invoke<string>('run_claude_plugin_command', { args: ['disable', pluginId], cwd }),

  updateClaudePlugin: (pluginId: string, cwd?: string) =>
    invoke<string>('run_claude_plugin_command', { args: ['update', pluginId], cwd }),

  uninstallClaudePlugin: (pluginId: string, cwd?: string) =>
    invoke<string>('run_claude_plugin_command', { args: ['uninstall', pluginId], cwd }),

  // Setup: CLI detection, installation & login
  checkClaudeCli: () =>
    invoke<CliStatus>('check_claude_cli'),

  /** Scan all CLI installations with version/issues for diagnostic UI */
  diagnoseCli: () =>
    invoke<CliCandidate[]>('diagnose_cli'),

  /** Remove selected CLI installations (only auto-deletes app-local tier) */
  cleanupOldCli: (targets: string[]) =>
    invoke<CleanupResult>('cleanup_old_cli', { targets }),

  pinCli: (path: string) => invoke<void>('pin_cli', { path }),
  unpinCli: () => invoke<void>('unpin_cli'),
  getPinnedCli: () => invoke<string | null>('get_pinned_cli'),
  injectCliPath: (path: string) => invoke<string>('inject_cli_path', { path }),
  deleteCli: (path: string) => invoke<string>('delete_cli', { path }),

  installClaudeCli: () =>
    invoke<void>('install_claude_cli'),

  /** Update CLI to latest version via npm (bypasses "already installed" skip) */
  updateClaudeCli: () =>
    invoke<string>('update_claude_cli'),

  /** Check if a newer CLI version is available */
  checkCliUpdate: () =>
    invoke<{ current: string | null; latest: string | null; update_available: boolean }>('check_cli_update'),

  /** 网络与安全状态：代理、系统代理、防火墙覆盖情况、经代理访问 Anthropic 的结果 */
  getNetGuardStatus: () => invoke<NetGuardStatus>('get_net_guard_status').then(localizeNetStatus),

  /** 远程主机的网络与安全状态（经 ssh 在远端只读检测） */
  getRemoteNetStatus: (hostId: string) =>
    invoke<NetGuardStatus>('get_remote_net_status', { hostId }).then(localizeNetStatus),

  /** 远程主机的出口 IP：用户点按钮才查，走与访问 Anthropic 相同的路；没有可用代理时不查（checked 为 false） */
  getRemoteEgress: (hostId: string) => invoke<RemoteEgress>('get_remote_egress', { hostId }),

  /** 重建「ClaudeDeck 防泄漏」防火墙规则（会弹出 UAC），返回写入的规则数 */
  repairFirewallRules: () => invoke<number>('repair_firewall_rules'),

  /** 同步代理策略到后端：指定地址（空串为自动探测），以及代理不可用时是否禁止直连 */
  setProxyPolicy: (url: string, strict: boolean) =>
    invoke<void>('set_proxy_policy', { url: url || null, strict }),

  /** 应用更新环境：更新方式（MSI 安装版 / 免安装版 / 开发版），以及可用的 HTTP 代理 */
  getUpdateEnv: () =>
    invoke<{ mode: 'msi' | 'portable' | 'dev'; proxy: string | null }>('get_update_env'),

  /** 发送一条 Windows 系统通知（开发版显示为 PowerShell 的名称和图标） */
  sendNotification: (title: string, body: string) =>
    invoke<void>('send_notification', { title, body }),

  /** 免安装版：下载新 exe 并校验签名，保存在当前 exe 旁边 */
  downloadPortableUpdate: (
    url: string,
    signature: string,
    onProgress: (p: { downloaded: number; total: number }) => void,
  ) => {
    const channel = new Channel<{ downloaded: number; total: number }>();
    channel.onmessage = onProgress;
    return invoke<void>('download_portable_update', { url, signature, onProgress: channel });
  },

  /** 免安装版：用已下载的新 exe 替换当前程序，启动新版本后退出 */
  applyPortableUpdate: () => invoke<void>('apply_portable_update'),

  checkNodeEnv: () =>
    invoke<NodeEnvStatus>('check_node_env'),

  installNodeEnv: () =>
    invoke<void>('install_node_env'),

  checkLocalModelService: () =>
    invoke<LocalModelServiceStatus>('check_local_model_service'),

  listLocalModels: () =>
    invoke<LocalModelInfo[]>('list_local_models'),

  pullLocalModel: (model: string) =>
    invoke<void>('pull_local_model', { model }),

  startClaudeLogin: () =>
    invoke<void>('start_claude_login'),

  checkClaudeAuth: () =>
    invoke<AuthStatus>('check_claude_auth'),

  openTerminalLogin: () =>
    invoke<void>('open_terminal_login'),

  /** 本机 CLI 的登录信息（claude auth status） */
  getClaudeAccount: () =>
    invoke<ClaudeAccount>('get_claude_account'),

  /** Open a folder in the default terminal application (Windows Terminal on Windows) */
  openFolderInTerminal: (path: string) =>
    invoke<void>('open_folder_in_terminal', { path }),

  /** Open a folder in terminal as Administrator (Windows only) */
  openFolderInTerminalAdmin: (path: string) =>
    invoke<void>('open_folder_in_terminal_admin', { path }),

  // Session custom names (persisted to ~/.claude/tokenicode_session_names.json)
  loadCustomPreviews: () =>
    invoke<Record<string, string>>('load_custom_previews'),

  saveCustomPreviews: (data: Record<string, string>) =>
    invoke<void>('save_custom_previews', { data }),

  // 置顶会话（保存在 <数据目录>/config/pinned.json）
  loadPinnedSessions: () =>
    invoke<string[] | null>('load_pinned_sessions').catch(() => null),

  savePinnedSessions: (data: string[]) =>
    invoke<void>('save_pinned_sessions', { data }).catch(() => {}),

  // 归档会话（保存在 <数据目录>/config/archived.json）
  loadArchivedSessions: () =>
    invoke<string[] | null>('load_archived_sessions').catch(() => null),

  saveArchivedSessions: (data: string[]) =>
    invoke<void>('save_archived_sessions', { data }).catch(() => {}),

  // 项目备注（保存在各主机 CLI 配置目录的 claudedeck_project_notes.json，只发改动项，空字符串表示删除）
  loadProjectNotes: () => invoke<Record<string, string>>('load_project_notes'),
  mergeProjectNotes: (patch: Record<string, string>) => invoke<void>('merge_project_notes', { patch }),
  loadRemoteProjectNotes: (hostId: string) =>
    invoke<Record<string, string>>('load_remote_project_notes', { hostId }),
  mergeRemoteProjectNotes: (hostId: string, patch: Record<string, string>) =>
    invoke<void>('merge_remote_project_notes', { hostId, patch }),

  // 本机隐藏的项目（保存在 <数据目录>/config/hidden_projects.json，只属于本客户端）
  loadHiddenProjects: () =>
    invoke<string[] | null>('load_hidden_projects').catch(() => null),

  saveHiddenProjects: (data: string[]) =>
    invoke<void>('save_hidden_projects', { data }).catch(() => {}),

  /** 读取远程主机自己保存的归档会话 ID 列表——远程主机是归档状态的源端 */
  loadRemoteArchivedSessions: (hostId: string) =>
    invoke<string[]>('load_remote_archived_sessions', { hostId }),
  /** 把归档状态写回远程主机自己的文件，让它保持源端 */
  /** 把归档改动并进远端的归档文件（会话 ID → true 归档 / false 取消归档） */
  mergeRemoteArchivedSessions: (hostId: string, patch: Record<string, boolean>) =>
    invoke<void>('merge_remote_archived_sessions', { hostId, patch }),

  // AI title generation (spawns separate CLI process, no channel interference)
  generateSessionTitle: (userMessage: string, assistantMessage: string, providerId?: string, cwd?: string) =>
    invoke<string>('generate_session_title', { userMessage, assistantMessage, providerId: providerId || null, cwd: cwd || null }),

  // --- Provider Management ---

  loadProviders: () =>
    invoke<ProvidersFile>('load_providers'),

  saveProviders: (data: ProvidersFile) =>
    invoke<void>('save_providers', { data }),

  testProviderConnection: (baseUrl: string, apiFormat: string, apiKey: string, model: string, proxyUrl?: string) =>
    invoke<ConnectionTestResult>('test_provider_connection', { baseUrl, apiFormat, apiKey, model, proxyUrl: proxyUrl || null }),


  // --- SDK Control Protocol ---

  /** Respond to a structured permission request from CLI。setMode：允许的同时切换 CLI 权限模式（如批准计划后进入 acceptEdits） */
  respondPermission: async (sessionId: string, requestId: string, allow: boolean, message?: string, toolUseId?: string, updatedInput?: Record<string, unknown>, setMode?: string) => {
    await invoke<void>('respond_permission', { sessionId, requestId, allow, message: message ?? null, toolUseId: toolUseId ?? null, updatedInput: updatedInput ?? null, setMode: setMode ?? null });
    permissionAnsweredHook?.(sessionId);
  },

  /** Send a runtime control command to change permission mode without restart */
  setPermissionMode: (sessionId: string, mode: string) =>
    invoke<void>('send_control_request', { sessionId, subtype: 'set_permission_mode', payload: { mode } }),

  /** Send a runtime control command to change model without restart */
  setModel: (sessionId: string, model: string | null) =>
    invoke<void>('send_control_request', { sessionId, subtype: 'set_model', payload: { model } }),

  /** Send a runtime interrupt command */
  interruptSession: (sessionId: string) =>
    invoke<void>('send_control_request', { sessionId, subtype: 'interrupt', payload: {} }),
};

// --- SDK Control Protocol Types ---

export interface PermissionRequest {
  request_id: string;
  tool_name: string;
  input: Record<string, unknown>;
  description?: string;
  tool_use_id?: string;
}

// --- Event Listeners ---

/** Listen for structured permission requests from the SDK control protocol.
 *  @param stdinId - Desk-generated process key (NOT the CLI session UUID) */
export function onPermissionRequest(
  stdinId: string,
  callback: (req: PermissionRequest) => void,
): Promise<UnlistenFn> {
  const channel = `claude:permission_request:${stdinId}`;
  return listen<PermissionRequest>(
    channel,
    (event) => callback(event.payload),
  );
}

/** Listen for NDJSON stream events from a Claude CLI process.
 *  @param stdinId - Desk-generated process key (NOT the CLI session UUID) */
export function onClaudeStream(
  stdinId: string,
  callback: (message: any) => void,
): Promise<UnlistenFn> {
  const channel = `claude:stream:${stdinId}`;
  console.log('[bridge] registering stream listener:', channel);
  return listen<any>(
    channel,
    (event) => {
      // Diagnostic: log first event received to confirm the IPC bridge is working
      if (!window.__tcFirstEventLogged?.[stdinId]) {
        if (!window.__tcFirstEventLogged) window.__tcFirstEventLogged = {};
        window.__tcFirstEventLogged[stdinId] = true;
        console.log('[bridge] first stream event received on:', channel, 'type:', event.payload?.type);
      }
      callback(event.payload);
    },
  );
}

/** Listen for stderr output from a Claude CLI process.
 *  @param stdinId - Desk-generated process key (NOT the CLI session UUID) */
export function onClaudeStderr(
  stdinId: string,
  callback: (line: string) => void,
): Promise<UnlistenFn> {
  return listen<string>(
    `claude:stderr:${stdinId}`,
    (event) => callback(event.payload),
  );
}

/** Listen for process exit events.
 *  @param stdinId - Desk-generated process key (NOT the CLI session UUID) */
export function onSessionExit(
  stdinId: string,
  callback: (code: number | null) => void,
): Promise<UnlistenFn> {
  return listen<number | null>(
    `claude:exit:${stdinId}`,
    (event) => callback(event.payload),
  );
}

export function onSetupInstallOutput(
  callback: (event: SetupOutputEvent) => void,
): Promise<UnlistenFn> {
  return listen<SetupOutputEvent>(
    'setup:install:output',
    (event) => callback(event.payload),
  );
}

export function onSetupInstallExit(
  callback: (event: SetupExitEvent) => void,
): Promise<UnlistenFn> {
  return listen<SetupExitEvent>(
    'setup:install:exit',
    (event) => callback(event.payload),
  );
}

export function onSetupLoginOutput(
  callback: (event: SetupOutputEvent) => void,
): Promise<UnlistenFn> {
  return listen<SetupOutputEvent>(
    'setup:login:output',
    (event) => callback(event.payload),
  );
}

export function onSetupLoginExit(
  callback: (event: SetupExitEvent) => void,
): Promise<UnlistenFn> {
  return listen<SetupExitEvent>(
    'setup:login:exit',
    (event) => callback(event.payload),
  );
}

export function onDownloadProgress(
  callback: (event: DownloadProgressEvent) => void,
): Promise<UnlistenFn> {
  return listen<DownloadProgressEvent>(
    'setup:download:progress',
    (event) => callback(event.payload),
  );
}

export function onLocalModelPullProgress(
  callback: (event: LocalModelPullEvent) => void,
): Promise<UnlistenFn> {
  return listen<LocalModelPullEvent>(
    'local-model:pull-progress',
    (event) => callback(event.payload),
  );
}

/** CLI 会话目录中的 jsonl 发生变化（含终端里直接运行的 claude），paths 为变化的文件路径 */
export function onCliSessionsChanged(
  callback: (paths: string[]) => void,
): Promise<UnlistenFn> {
  return listen<{ paths: string[] }>(
    'cli-sessions:changed',
    (event) => callback(event.payload?.paths ?? []),
  );
}

export function onFileChange(
  callback: (event: FileChangeEvent) => void,
): Promise<UnlistenFn> {
  return listen<FileChangeEvent>(
    'fs:change',
    (event) => callback(event.payload),
  );
}
