import { describe, expect, it } from 'vitest';
import { firstBackendErrorText, localizeBackendError } from '../backend-error';
import { t } from '../i18n';

describe('localizeBackendError', () => {
  it('错误码换成当前语言的文案并代入参数', () => {
    expect(localizeBackendError('ERR:remote_timeout:30')).toBe(t('backendErr.remote_timeout').replace('{0}', '30'));
    expect(localizeBackendError('ERR:upload_timeout:20')).toContain('20');
  });

  it('多个参数依次代入，有词条的参数名再翻译，负数退出码也认', () => {
    const out = localizeBackendError('ERR:read_failed:usage:-1');
    expect(out).toBe(t('backendErr.read_failed').replace('{0}', t('backendErr.res.usage')).replace('{1}', '-1'));
    // 文件名没有词条，原样代入
    expect(localizeBackendError('ERR:read_file_failed:tokenicode_session_names.json:2'))
      .toBe(t('backendErr.read_file_failed').replace('{0}', 'tokenicode_session_names.json').replace('{1}', '2'));
  });

  it('错误码后面的详情原样保留', () => {
    const out = localizeBackendError('ERR:parse_failed:config: expected value at line 1 column 1');
    expect(out).toBe(`${t('backendErr.parse_failed').replace('{0}', t('backendErr.res.config'))}: expected value at line 1 column 1`);
  });

  it('拼在别的报错中间的错误码也替换，其余文字不动', () => {
    const out = localizeBackendError('rewind_files failed: ERR:remote_exit:3');
    expect(out).toBe(`rewind_files failed: ${t('backendErr.remote_exit').replace('{0}', '3')}`);
  });

  it('没有词条的错误码和普通报错原样保留', () => {
    expect(localizeBackendError('ERR:no_such_code:1')).toBe('ERR:no_such_code:1');
    expect(localizeBackendError('ssh: connect to host x port 22: Connection refused'))
      .toBe('ssh: connect to host x port 22: Connection refused');
  });

  it('firstBackendErrorText 只取错误码本身的译文', () => {
    expect(firstBackendErrorText('CLI error: ERR:proxy_blocked_none')).toBe(t('backendErr.proxy_blocked_none'));
    expect(firstBackendErrorText('CLI error: ERR:no_such_code')).toBeNull();
    expect(firstBackendErrorText('plain error')).toBeNull();
  });
});
