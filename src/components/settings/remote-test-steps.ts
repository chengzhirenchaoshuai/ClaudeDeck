// 远程主机「测试连接」的分步结果：把后端返回的结构化结果拆成连接、平台、PowerShell、claude、登录、网络六步，
// 每步给出 ✓ / ! / ✗。第一个失败的步骤带上原始报错（界面用 RemoteErrorText 显示，会补上原因提示）。
import type { NetGuardStatus, RemoteTestResult } from '../../lib/tauri-bridge';
import { apiVerdict } from './NetworkTab';

type T = (key: string) => string;

export type StepLevel = 'ok' | 'warn' | 'bad' | 'skip' | 'pending';

export interface TestStep {
  key: 'ssh' | 'docker' | 'platform' | 'powershell' | 'claude' | 'login' | 'network';
  level: StepLevel;
  /** 结果说明（版本、系统名称等） */
  detail?: string;
  /** 失败时的原始报错，界面按远程报错显示（附原因提示） */
  error?: string;
}

/** claude auth status 从这个版本起才查（见 remote.rs 的 test_remote_connection） */
const AUTH_CHECK_MIN = [2, 1, 325];

function versionAtLeast(version: string, min: number[]): boolean {
  const m = version.match(/^(\d+)\.(\d+)\.(\d+)/);
  if (!m) return false;
  const v = [Number(m[1]), Number(m[2]), Number(m[3])];
  for (let i = 0; i < 3; i++) {
    if (v[i] !== min[i]) return v[i] > min[i];
  }
  return true;
}

/**
 * result：测试连接的结果；调用本身抛错时为报错字符串。
 * docker：主机是 docker 直连，第一步显示为检查容器而不是 SSH 连接。
 * net：网络检测结果；undefined 表示还在检测，字符串表示检测失败。
 */
export function buildTestSteps(
  result: RemoteTestResult | string,
  net: NetGuardStatus | string | undefined,
  t: T,
  docker = false,
): TestStep[] {
  const connect: TestStep['key'] = docker ? 'docker' : 'ssh';
  const skip = (key: TestStep['key']): TestStep => ({ key, level: 'skip' });
  const rest = (from: TestStep['key'][]): TestStep[] => from.map(skip);

  // 1. SSH 连接与认证，或容器是否在运行
  if (typeof result === 'string') {
    return [{ key: connect, level: 'bad', error: result }, ...rest(['platform', 'powershell', 'claude', 'login', 'network'])];
  }
  if (result.errorKind === 'ssh' || result.errorKind === 'docker') {
    return [
      { key: connect, level: 'bad', error: result.message || t('remote.testSshFailed') },
      ...rest(['platform', 'powershell', 'claude', 'login', 'network']),
    ];
  }
  const steps: TestStep[] = [{ key: connect, level: 'ok' }];

  // 2. 识别平台
  if (result.errorKind === 'macos') {
    return [...steps, { key: 'platform', level: 'bad', error: t('remote.testMacos') }, ...rest(['powershell', 'claude', 'login', 'network'])];
  }
  const platform = t(`remote.platform.${result.platform ?? 'windows'}`);
  steps.push({ key: 'platform', level: 'ok', detail: result.os ? `${platform} · ${result.os}` : platform });

  // 3. PowerShell：Windows 必需，Linux 的 pwsh 可选（没有时辅助功能不可用，不算失败）
  const exitText = () => t('remote.testExitCode').replace('{code}', String(result.exitCode ?? ''));
  if (result.errorKind === 'noPowershell') {
    return [
      ...steps,
      { key: 'powershell', level: 'bad', error: result.message || exitText() },
      ...rest(['claude', 'login', 'network']),
    ];
  }
  if (result.pwshVersion) {
    steps.push({ key: 'powershell', level: 'ok', detail: `PowerShell ${result.pwshVersion}` });
  } else {
    steps.push({ key: 'powershell', level: 'warn', detail: t('remote.step.pwshMissing') });
  }

  // 4. claude 及版本
  if (!result.ok) {
    const error = result.message
      || (result.errorKind === 'noVersion' ? t('remote.err.claudeMissing') : exitText());
    return [...steps, { key: 'claude', level: 'bad', error }, ...rest(['login', 'network'])];
  }
  steps.push({ key: 'claude', level: 'ok', detail: result.claudeVersion });

  // 5. 登录状态
  if (result.loggedIn === true) {
    steps.push({ key: 'login', level: 'ok' });
  } else if (result.loggedIn === false) {
    steps.push({ key: 'login', level: 'warn', detail: t('remote.notLoggedIn') });
  } else if (!versionAtLeast(result.claudeVersion, AUTH_CHECK_MIN)) {
    steps.push({ key: 'login', level: 'skip', detail: t('remote.step.loginSkipped') });
  } else {
    steps.push({ key: 'login', level: 'warn', detail: t('remote.step.loginUnknown') });
  }

  // 6. 网络：按主机的网络方式访问 Anthropic（与「网络与安全」页同一套检测）
  if (net === undefined) {
    steps.push({ key: 'network', level: 'pending', detail: t('net.checking') });
  } else if (typeof net === 'string') {
    steps.push({ key: 'network', level: 'bad', error: net });
  } else {
    // 出口 IP 默认不查，测试结果下方另有按钮（EgressCheck）
    const verdict = apiVerdict(net.api, t, net.tunnel);
    steps.push({ key: 'network', level: verdict.level, detail: verdict.text });
  }
  return steps;
}
