import { describe, expect, it } from 'vitest';
import { maskIp, regionName } from '../egress-format';

// 203.0.113.0/24、2001:db8::/32 是文档保留地址段
describe('maskIp', () => {
  it('IPv4 保留前两段', () => {
    expect(maskIp('203.0.113.5')).toBe('203.0.*.*');
  });
  it('IPv6 保留前两组', () => {
    expect(maskIp('2001:db8:85a3::8a2e:370:7334')).toBe('2001:db8:*');
  });
  it('认不出的格式整个打码', () => {
    expect(maskIp('unknown')).toBe('***');
  });
});

describe('regionName', () => {
  it('按界面语言显示国家/地区名称，带上代码', () => {
    expect(regionName('KR', 'zh')).toBe('韩国（KR）');
    expect(regionName('KR', 'en')).toBe('South Korea (KR)');
  });
  it('不是合法地区代码时原样返回', () => {
    expect(regionName('T1', 'zh')).toBe('T1');
    expect(regionName('', 'zh')).toBe('');
  });
});
