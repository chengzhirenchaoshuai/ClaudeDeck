import { describe, expect, it } from 'vitest';
import { buildTestSteps } from '../remote-test-steps';
import type { NetGuardStatus, RemoteTestResult } from '../../../lib/tauri-bridge';

// 词条原样返回 key，便于断言用了哪条
const t = (key: string) => key;

const okLinux: RemoteTestResult = {
  ok: true,
  claudeVersion: '2.1.358',
  errorKind: null,
  message: '',
  platform: 'linux',
  os: 'Debian GNU/Linux 13 (trixie)',
  pwshVersion: '7.5.4',
  loggedIn: true,
};

const net = (api: NetGuardStatus['api']): NetGuardStatus => ({
  proxyUrl: null,
  proxySource: 'transparent',
  proxyReachable: false,
  strict: false,
  systemProxy: null,
  firewallEnabled: null,
  programs: [],
  api,
  firewallError: null,
});

const levels = (steps: ReturnType<typeof buildTestSteps>) => steps.map((s) => `${s.key}:${s.level}`);

describe('buildTestSteps', () => {
  it('调用本身抛错：SSH 一步失败，其余跳过', () => {
    const steps = buildTestSteps('ERR:remote_timeout:60', undefined, t);
    expect(levels(steps)).toEqual([
      'ssh:bad', 'platform:skip', 'powershell:skip', 'claude:skip', 'login:skip', 'network:skip',
    ]);
    expect(steps[0].error).toBe('ERR:remote_timeout:60');
  });

  it('ssh 失败没有 stderr 时用默认说明', () => {
    const steps = buildTestSteps({ ...okLinux, ok: false, errorKind: 'ssh', message: '' }, undefined, t);
    expect(steps[0]).toMatchObject({ key: 'ssh', level: 'bad', error: 'remote.testSshFailed' });
  });

  it('docker 直连：第一步是检查容器', () => {
    const failed = buildTestSteps({ ...okLinux, ok: false, errorKind: 'docker', message: 'ERR:container_not_running:exited' }, undefined, t, true);
    expect(levels(failed).slice(0, 2)).toEqual(['docker:bad', 'platform:skip']);
    expect(failed[0].error).toBe('ERR:container_not_running:exited');
    expect(levels(buildTestSteps(okLinux, undefined, t, true))[0]).toBe('docker:ok');
  });

  it('远端是 macOS：平台一步失败', () => {
    const steps = buildTestSteps({ ...okLinux, ok: false, errorKind: 'macos', platform: undefined }, undefined, t);
    expect(levels(steps).slice(0, 3)).toEqual(['ssh:ok', 'platform:bad', 'powershell:skip']);
  });

  it('Windows 没有 PowerShell：PowerShell 一步失败，带上 stderr', () => {
    const steps = buildTestSteps({
      ...okLinux, ok: false, platform: 'windows', os: null, pwshVersion: null,
      errorKind: 'noPowershell', exitCode: 1, message: "'powershell' is not recognized",
    }, undefined, t);
    expect(levels(steps)).toEqual([
      'ssh:ok', 'platform:ok', 'powershell:bad', 'claude:skip', 'login:skip', 'network:skip',
    ]);
    expect(steps[2].error).toBe("'powershell' is not recognized");
  });

  it('Linux 没有 pwsh 只是提醒，不影响后续步骤', () => {
    const steps = buildTestSteps({ ...okLinux, pwshVersion: null }, undefined, t);
    expect(steps[2]).toMatchObject({ key: 'powershell', level: 'warn', detail: 'remote.step.pwshMissing' });
    expect(steps[3]).toMatchObject({ key: 'claude', level: 'ok', detail: '2.1.358' });
  });

  it('平台一步显示系统名称', () => {
    const steps = buildTestSteps(okLinux, undefined, t);
    expect(steps[1].detail).toBe('remote.platform.linux · Debian GNU/Linux 13 (trixie)');
  });

  it('没有 claude：无 stderr 时用缺少 claude 的说明', () => {
    const steps = buildTestSteps({ ...okLinux, ok: false, errorKind: 'noVersion', claudeVersion: '', message: '' }, undefined, t);
    expect(steps[3]).toMatchObject({ key: 'claude', level: 'bad', error: 'remote.err.claudeMissing' });
    expect(levels(steps).slice(4)).toEqual(['login:skip', 'network:skip']);
  });

  it('其他退出码：显示退出码', () => {
    const steps = buildTestSteps({ ...okLinux, ok: false, errorKind: 'exit', exitCode: 3, message: '' }, undefined, t);
    expect(steps[3].error).toBe('remote.testExitCode');
  });

  it('登录状态：未登录提醒；旧版本未检查；新版本查不到为无法确定', () => {
    expect(buildTestSteps({ ...okLinux, loggedIn: false }, undefined, t)[4])
      .toMatchObject({ level: 'warn', detail: 'remote.notLoggedIn' });
    expect(buildTestSteps({ ...okLinux, loggedIn: null, claudeVersion: '2.1.324' }, undefined, t)[4])
      .toMatchObject({ level: 'skip', detail: 'remote.step.loginSkipped' });
    expect(buildTestSteps({ ...okLinux, loggedIn: null, claudeVersion: '2.1.325' }, undefined, t)[4])
      .toMatchObject({ level: 'warn', detail: 'remote.step.loginUnknown' });
    expect(buildTestSteps({ ...okLinux, loggedIn: null, claudeVersion: '2.2.0' }, undefined, t)[4])
      .toMatchObject({ level: 'warn' });
  });

  it('网络：检测中、检测失败、通过（不带出口 IP，出口另有按钮查）、403', () => {
    expect(buildTestSteps(okLinux, undefined, t)[5]).toMatchObject({ level: 'pending', detail: 'net.checking' });
    expect(buildTestSteps(okLinux, 'ERR:remote_timeout:30', t)[5])
      .toMatchObject({ level: 'bad', error: 'ERR:remote_timeout:30' });

    const ok = buildTestSteps(okLinux, net({ status: 200, error: null, millis: 120 }), t)[5];
    expect(ok.level).toBe('ok');
    expect(ok.detail).toBe('net.apiOk');

    expect(buildTestSteps(okLinux, net({ status: 403, error: null, millis: 80 }), t)[5].level).toBe('bad');
    expect(buildTestSteps(okLinux, net(null), t)[5]).toMatchObject({ level: 'warn', detail: 'net.apiSkipped' });
  });

  it('网络：没找到代理但有透明代理迹象时，提示改网络方式', () => {
    const tun = { ...net(null), proxySource: 'none' as const, tunnel: { iface: 'tun0', process: null } };
    expect(buildTestSteps(okLinux, tun, t)[5]).toMatchObject({ level: 'warn', detail: 'net.apiSkippedTunnel' });
    // 有网卡时优先说网卡，只有进程时说进程
    const fmt = (k: string) => (k === 'net.apiSkippedTunnel' ? '[{what}]' : k === 'net.tunnelIface' ? 'nic {name}' : 'proc {name}');
    expect(buildTestSteps(okLinux, { ...tun, tunnel: { iface: 'tun0', process: 'sing-box' } }, fmt)[5].detail).toBe('[nic tun0]');
    expect(buildTestSteps(okLinux, { ...tun, tunnel: { iface: null, process: 'verge-mihomo' } }, fmt)[5].detail).toBe('[proc verge-mihomo]');
  });
});
