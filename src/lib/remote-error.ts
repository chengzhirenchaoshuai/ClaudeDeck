/**
 * 远程错误提示：按 ssh / 远端 shell 的原始报错（多为英文或远端系统语言）匹配常见原因，
 * 返回 i18n 词条 key。界面上提示和原始报错一起显示，原始报错不丢。
 */

export type RemoteErrorKey =
  | 'remote.err.dockerDaemon'
  | 'remote.err.dockerNoContainer'
  | 'remote.err.dockerNotRunning'
  | 'remote.err.dockerNoUser'
  | 'remote.err.passphrase'
  | 'remote.err.publickey'
  | 'remote.err.hostKeyChanged'
  | 'remote.err.hostKeyUnknown'
  | 'remote.err.refused'
  | 'remote.err.resolve'
  | 'remote.err.timeout'
  | 'remote.err.pwshMissing'
  | 'remote.err.powershellMissing'
  | 'remote.err.claudeMissing'
  | 'remote.err.cdFailed';

/** 按顺序匹配，先匹配 docker、ssh 自身的错误，再匹配远端命令的错误 */
const RULES: [RegExp, RemoteErrorKey][] = [
  [/No such container/i, 'remote.err.dockerNoContainer'],
  [/container \S+ is (not running|paused)/i, 'remote.err.dockerNotRunning'],
  [/unable to find user/i, 'remote.err.dockerNoUser'],
  [/docker daemon|docker API|error during connect|pipe\/docker/i, 'remote.err.dockerDaemon'],
  [/passphrase/i, 'remote.err.passphrase'],
  [/REMOTE HOST IDENTIFICATION HAS CHANGED/i, 'remote.err.hostKeyChanged'],
  [/Host key verification failed|No .* host key is known/i, 'remote.err.hostKeyUnknown'],
  [/Permission denied \(/i, 'remote.err.publickey'],
  [/Connection refused/i, 'remote.err.refused'],
  [/Could not resolve hostname|Name or service not known/i, 'remote.err.resolve'],
  // 只认 ssh 自己的连接超时；远端命令超时（backendErr.remote_timeout）是连上之后的事，不是主机不可达
  [/Connection timed out|Operation timed out/i, 'remote.err.timeout'],
  // sh：「pwsh: not found」「sh: 1: pwsh: not found」；bash：「pwsh: command not found」
  [/\bpwsh\b[^\n]*not found/i, 'remote.err.pwshMissing'],
  [/\bpowershell\b[^\n]*not found/i, 'remote.err.powershellMissing'],
  // PowerShell 的报错正文随系统语言变化，中文 Windows 上经 ssh 传回来还是 GBK，本端按 UTF-8 解码后是乱码；
  // 「(claude:String) [], CommandNotFoundException」这类分类信息不随语言变化，靠它识别
  [
    /\bclaude: [^\n]*not found|\(claude:String\)[^\n]*CommandNotFoundException|The term 'claude' is not recognized|'claude' is not recognized/i,
    'remote.err.claudeMissing',
  ],
  [/can't cd|cd: [^\n]*(No such file or directory|Permission denied|Not a directory)|PathNotFound,Microsoft\.PowerShell\.Commands\.SetLocationCommand/i, 'remote.err.cdFailed'],
];

/**
 * 认得出原因时返回词条 key，否则返回 null。
 * launch：报错来自启动远程会话。对话里只留了 stderr 的最后一行，PowerShell 报错的最后一行是
 * 「FullyQualifiedErrorId : CommandNotFoundException」，不带命令名；启动脚本里只调用 claude 这一个外部命令，
 * 这种情况就是远端找不到 claude。
 */
export function explainRemoteError(
  raw: string | null | undefined,
  opts: { launch?: boolean } = {},
): RemoteErrorKey | null {
  if (!raw) return null;
  for (const [re, key] of RULES) {
    if (re.test(raw)) return key;
  }
  if (opts.launch && /FullyQualifiedErrorId\s*:\s*CommandNotFoundException/.test(raw)) return 'remote.err.claudeMissing';
  return null;
}
