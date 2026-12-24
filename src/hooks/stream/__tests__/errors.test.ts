import { describe, expect, it } from 'vitest';
import { formatErrorForUser } from '../errors';
import { t } from '../../../lib/i18n';

describe('formatErrorForUser', () => {
  it('远程会话优先按远端原因提示，原始报错留在详情里', () => {
    const raw = 'CLI error: sh: 1: exec: claude: not found';
    const out = formatErrorForUser(raw, true);
    expect(out.startsWith(t('remote.err.claudeMissing'))).toBe(true);
    expect(out).toContain(raw);
  });

  it('本机会话不套用远程提示', () => {
    const out = formatErrorForUser('CLI error: sh: 1: exec: claude: not found');
    expect(out.startsWith(t('remote.err.claudeMissing'))).toBe(false);
  });

  it('远端启动脚本输出的错误码：提示和详情都换成译文', () => {
    const out = formatErrorForUser('CLI error: ERR:proxy_blocked_none', true);
    expect(out.startsWith(t('backendErr.proxy_blocked_none'))).toBe(true);
    expect(out).not.toContain('ERR:');
  });

  it('远程会话里认不出远端原因时退回通用分类', () => {
    const out = formatErrorForUser('CLI error: 429 Too Many Requests', true);
    expect(out.startsWith(t('error.rateLimit'))).toBe(true);
  });
});
