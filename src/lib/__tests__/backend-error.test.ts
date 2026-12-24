import { describe, expect, it } from 'vitest';
import { localizeBackendError } from '../backend-error';
import { t } from '../i18n';

describe('localizeBackendError', () => {
  it('错误码换成当前语言的文案并代入参数', () => {
    expect(localizeBackendError('ERR:remote_timeout:30')).toBe(t('backendErr.remote_timeout').replace('{arg}', '30'));
    expect(localizeBackendError('ERR:upload_timeout:20')).toContain('20');
  });

  it('拼在别的报错中间的错误码也替换，其余文字不动', () => {
    const out = localizeBackendError('读取会话列表失败: ERR:remote_timeout:300');
    expect(out.startsWith('读取会话列表失败: ')).toBe(true);
    expect(out).not.toContain('ERR:');
    expect(out).toContain('300');
  });

  it('没有词条的错误码和普通报错原样保留', () => {
    expect(localizeBackendError('ERR:no_such_code:1')).toBe('ERR:no_such_code:1');
    expect(localizeBackendError('ssh: connect to host x port 22: Connection refused'))
      .toBe('ssh: connect to host x port 22: Connection refused');
  });
});
