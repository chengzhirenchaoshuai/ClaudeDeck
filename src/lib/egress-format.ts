// 出口 IP 的显示：默认打码，国家/地区代码按界面语言显示名称。
import type { Locale } from '../stores/settingsStore';

/** 打码：IPv4 保留前两段（43.155.*.*），IPv6 保留前两组（2001:db8:*）；认不出的格式整个打码 */
export function maskIp(ip: string): string {
  const v4 = ip.split('.');
  if (v4.length === 4) return `${v4[0]}.${v4[1]}.*.*`;
  if (ip.includes(':')) {
    const groups = ip.split(':').filter(Boolean);
    return `${groups.slice(0, 2).join(':')}:*`;
  }
  return '***';
}

/** Cloudflare 的 loc 是 ISO 3166 两位代码（KR、US）；转成当前语言的名称，如「韩国（KR）」，认不出时原样返回代码 */
export function regionName(code: string, locale: Locale): string {
  if (!code) return '';
  try {
    const name = new Intl.DisplayNames([locale === 'zh' ? 'zh-CN' : 'en'], { type: 'region' }).of(code.toUpperCase());
    if (name && name !== code.toUpperCase()) {
      return locale === 'zh' ? `${name}（${code}）` : `${name} (${code})`;
    }
  } catch {
    // T1（Tor）、XX 之类不是合法地区代码，DisplayNames 会抛 RangeError
  }
  return code;
}
