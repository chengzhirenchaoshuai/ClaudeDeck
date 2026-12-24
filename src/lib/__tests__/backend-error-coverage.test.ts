import { describe, expect, it } from 'vitest';
import zh from '../i18n/zh/common';
import en from '../i18n/en/common';
import remoteRs from '../../../src-tauri/src/commands/remote.rs?raw';
import sessionsRs from '../../../src-tauri/src/commands/sessions.rs?raw';
import filesRs from '../../../src-tauri/src/commands/files.rs?raw';

// 后端新加错误码时容易忘了加词条：扫描 Rust 源码里用到的错误码和参数名，逐个核对中英文词条
const RUST_SOURCES = [remoteRs, sessionsRs, filesRs];

function usedCodes(): { codes: Set<string>; resources: Set<string> } {
  const codes = new Set<string>();
  const resources = new Set<string>();
  for (const src of RUST_SOURCES) {
    for (const m of src.matchAll(/err_code!\("([a-z_]+)"((?:,\s*"[a-z_]+")*)/g)) {
      codes.add(m[1]);
      for (const r of m[2].matchAll(/"([a-z_]+)"/g)) resources.add(r[1]);
    }
    // 远端脚本里直接写出的错误码（如 throw 'ERR:is_directory'）
    // 以 _ 结尾的是拼接用的前缀（见下面的代理报错），不算完整错误码
    for (const m of src.matchAll(/'ERR:([a-z_]*[a-z])'/g)) codes.add(m[1]);
    // 代理报错按原因拼接：'ERR:proxy_blocked_' + 原因
    if (src.includes('ERR:proxy_blocked_')) {
      for (const reason of ['fixed', 'configured', 'none']) codes.add(`proxy_blocked_${reason}`);
    }
  }
  // merge_remote_string_map 的 what 参数（names / notes）也会作为参数名出现
  resources.add('names');
  resources.add('notes');
  return { codes, resources };
}

describe('后端错误码词条', () => {
  const { codes, resources } = usedCodes();

  it('扫描到了错误码', () => {
    expect(codes.size).toBeGreaterThan(30);
  });

  it.each([...codes])('backendErr.%s 中英文都有', (code) => {
    expect(zh).toHaveProperty([`backendErr.${code}`]);
    expect(en).toHaveProperty([`backendErr.${code}`]);
  });

  it.each([...resources])('backendErr.res.%s 中英文都有', (res) => {
    expect(zh).toHaveProperty([`backendErr.res.${res}`]);
    expect(en).toHaveProperty([`backendErr.res.${res}`]);
  });
});
