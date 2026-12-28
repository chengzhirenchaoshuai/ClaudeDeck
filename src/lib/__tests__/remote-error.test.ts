import { describe, expect, it } from 'vitest';
import { explainRemoteError } from '../remote-error';

// 用例里的报错文本取自实测（GoldCage 的 bash/dash、本机 Windows OpenSSH 与 PowerShell 5.1）
describe('explainRemoteError', () => {
  it('ssh 自身的错误', () => {
    expect(explainRemoteError('ssh: connect to host 127.0.0.1 port 1: Connection refused')).toBe('remote.err.refused');
    expect(explainRemoteError('ssh: Could not resolve hostname nonexist.invalid: 不知道这样的主机。')).toBe('remote.err.resolve');
    expect(explainRemoteError('me@host: Permission denied (publickey,password).')).toBe('remote.err.publickey');
    expect(explainRemoteError('Load key "C:/k": incorrect passphrase supplied to decrypt private key')).toBe('remote.err.passphrase');
    expect(explainRemoteError('@@@ WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED! @@@')).toBe('remote.err.hostKeyChanged');
    expect(explainRemoteError('Host key verification failed.')).toBe('remote.err.hostKeyUnknown');
    expect(explainRemoteError('ssh: connect to host 10.0.0.1 port 22: Connection timed out')).toBe('remote.err.timeout');
    // 远端命令超时不是主机不可达
    expect(explainRemoteError('The remote command did not finish within 30 seconds')).toBeNull();
    expect(explainRemoteError('远端命令 30 秒内没有完成')).toBeNull();
  });

  // 报错文本为 docker 客户端 / 引擎的固定英文
  it('docker 直连的错误', () => {
    expect(explainRemoteError('Error response from daemon: No such container: gc')).toBe('remote.err.dockerNoContainer');
    expect(explainRemoteError('Error response from daemon: container 3f2a is not running')).toBe('remote.err.dockerNotRunning');
    expect(explainRemoteError('unable to find user abc: no matching entries in passwd file')).toBe('remote.err.dockerNoUser');
    expect(explainRemoteError('Cannot connect to the Docker daemon at npipe:////./pipe/docker_engine. Is the docker daemon running?'))
      .toBe('remote.err.dockerDaemon');
  });

  it('远端缺命令', () => {
    expect(explainRemoteError('bash: line 1: pwsh: command not found')).toBe('remote.err.pwshMissing');
    expect(explainRemoteError('sh: 1: pwsh: not found')).toBe('remote.err.pwshMissing');
    expect(explainRemoteError('bash: line 1: powershell: command not found')).toBe('remote.err.powershellMissing');
    expect(explainRemoteError('sh: 1: exec: claude: not found')).toBe('remote.err.claudeMissing');
    // 中文 Windows：正文是乱码，只剩分类信息可读
    expect(explainRemoteError('& : \ufffd\ufffdclaude\ufffd\ufffd\n    + CategoryInfo          : ObjectNotFound: (claude:String) [], CommandNotFoundException'))
      .toBe('remote.err.claudeMissing');
    expect(explainRemoteError("The term 'claude' is not recognized as the name of a cmdlet")).toBe('remote.err.claudeMissing');
  });

  it('目录不存在', () => {
    expect(explainRemoteError("sh: 1: cd: can't cd to /nonexist_dir")).toBe('remote.err.cdFailed');
    expect(explainRemoteError('bash: line 1: cd: /x: No such file or directory')).toBe('remote.err.cdFailed');
    expect(explainRemoteError('    + FullyQualifiedErrorId : PathNotFound,Microsoft.PowerShell.Commands.SetLocationCommand'))
      .toBe('remote.err.cdFailed');
  });

  it('启动会话时只剩最后一行的 PowerShell 报错', () => {
    const last = '+ FullyQualifiedErrorId : CommandNotFoundException';
    expect(explainRemoteError(last, { launch: true })).toBe('remote.err.claudeMissing');
    // 不是启动会话时不知道是哪个命令，不下结论
    expect(explainRemoteError(last)).toBeNull();
  });

  it('认不出的报错返回 null', () => {
    expect(explainRemoteError('')).toBeNull();
    expect(explainRemoteError(undefined)).toBeNull();
    expect(explainRemoteError('something else went wrong')).toBeNull();
    // 别的命令找不到不算 claude 缺失
    expect(explainRemoteError('ObjectNotFound: (git:String) [], CommandNotFoundException')).toBeNull();
  });
});
