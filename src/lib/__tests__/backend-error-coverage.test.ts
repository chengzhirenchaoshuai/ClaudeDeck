import { describe, expect, it } from 'vitest';
import zh from '../i18n/zh/common';
import en from '../i18n/en/common';
// 后端新加错误码时容易忘了加词条：扫描全部 Rust 源码里用到的错误码和参数名，逐个核对中英文词条
const RUST_FILES = import.meta.glob<string>('../../../src-tauri/src/**/*.rs', { query: '?raw', import: 'default', eager: true });
const RUST_SOURCES = Object.values(RUST_FILES);

/**
 * 后端正式代码里允许保留的中文（其余给用户看的文字都要走错误码或前端 i18n）：
 * - 托盘菜单在前端加载前的默认文字（加载后由前端按语言重建）
 * - 启动阶段的报错，不经 invoke，前端翻译不到
 * - 防火墙规则组名：已写进 Windows 防火墙的标识，改名会认不出旧规则
 * - 生成的防火墙脚本里的注释、配置查看器里遮盖密钥的显示值
 */
const CHINESE_ALLOWED = [
  '"显示 ClaudeDeck"',
  '"退出"',
  '"tauri.conf.json 中缺少主窗口配置"',
  '"ClaudeDeck 防泄漏"',
  '# ClaudeDeck 生成：',
  '"***（已设置）"',
];

/** 正式代码（不含注释、测试模块、日志和 panic 信息）里含中文、又不在白名单内的行 */
function chineseInCode(): string[] {
  const hits: string[] = [];
  for (const [file, src] of Object.entries(RUST_FILES)) {
    const name = file.replace('../../../src-tauri/src/', '');
    const lines = src.split('\n');
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      // 测试模块按惯例放在文件末尾，从 #[cfg(test)] 往后都不算
      if (/^\s*#\[cfg\(test\)\]/.test(line)) break;
      // Rust 注释，以及嵌在字符串里的 PowerShell / sh 脚本注释
      if (/^\s*(\/\/|#\s|#$)/.test(line)) continue;
      // 日志和 panic 信息只给开发看
      if (/eprintln!|println!|\.expect\(|panic!|unreachable!/.test(line)) continue;
      // 行尾注释（`//` 前面是空白；ssh:// 这类网址前面不是空白，不会被误删）
      const code = line.replace(/\s\/\/\s.*$/, '');
      if (!/[\u4e00-\u9fff]/.test(code)) continue;
      if (CHINESE_ALLOWED.some((a) => code.includes(a))) continue;
      hits.push(`${name}:${i + 1}: ${line.trim()}`);
    }
  }
  return hits;
}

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
  // 经变量传进 err_code! 的参数名：merge_remote_string_map 的 what（names / notes）、
  // control_success 的 what（read_task_output / stop_task）
  for (const r of ['names', 'notes', 'read_task_output', 'stop_task']) resources.add(r);
  return { codes, resources };
}

describe('后端错误码词条', () => {
  const { codes, resources } = usedCodes();

  it('扫描到了全部后端源码和错误码', () => {
    expect(RUST_SOURCES.length).toBeGreaterThan(20);
    expect(codes.size).toBeGreaterThan(100);
  });

  it.each([...codes])('backendErr.%s 中英文都有', (code) => {
    expect(zh).toHaveProperty([`backendErr.${code}`]);
    expect(en).toHaveProperty([`backendErr.${code}`]);
  });

  it.each([...resources])('backendErr.res.%s 中英文都有', (res) => {
    expect(zh).toHaveProperty([`backendErr.res.${res}`]);
    expect(en).toHaveProperty([`backendErr.res.${res}`]);
  });

  it('后端正式代码里没有写死的中文文案（报错请用 err_code!，见 src-tauri/src/errors.rs）', () => {
    expect(chineseInCode()).toEqual([]);
  });
});
