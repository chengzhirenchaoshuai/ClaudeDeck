import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { useSessionStore } from '../../stores/sessionStore';
import { useSettingsStore } from '../../stores/settingsStore';
import { findPathsBySuffix, isBareFileName, isForeignDrivePath, isRelativePath, parseInlineDirPath, parseInlineFilePath, parseInlineRelativeDirPath, parsePathListBlock, resolveSessionPath, wrapBareFilePaths } from '../file-path-link';

describe('parseInlineFilePath', () => {
  it('识别原先漏掉的路径（例子取自真实会话）', () => {
    expect(parseInlineFilePath('scripts/gen-icons.py')).toEqual({ path: 'scripts/gen-icons.py' });
    expect(parseInlineFilePath('F:\\AI\\mywork\\ClaudeDock\\src\\App.tsx')?.path).toBe('F:\\AI\\mywork\\ClaudeDock\\src\\App.tsx');
    expect(parseInlineFilePath('src\\lib\\i18n.ts')?.path).toBe('src\\lib\\i18n.ts');
    expect(parseInlineFilePath('qt/pages/mod.py:921')).toEqual({ path: 'qt/pages/mod.py', line: 921 });
    expect(parseInlineFilePath('src/App.tsx:12-30')).toEqual({ path: 'src/App.tsx', line: 12 });
    expect(parseInlineFilePath('docs/说明文档.md')?.path).toBe('docs/说明文档.md');
    expect(parseInlineFilePath('/f/AI/mywork/a.ts')?.path).toBe('/f/AI/mywork/a.ts');
  });

  it('原先能识别的仍然能识别', () => {
    expect(parseInlineFilePath('src/stores/settingsStore.ts')?.path).toBe('src/stores/settingsStore.ts');
    expect(parseInlineFilePath('CLAUDE.md')?.path).toBe('CLAUDE.md');
    expect(parseInlineFilePath('./a/b.rs')?.path).toBe('./a/b.rs');
    expect(parseInlineFilePath('/etc/sudoers.d')?.path).toBe('/etc/sudoers.d');
  });

  it('带盘符的绝对路径可以含空格（例子取自真实会话）', () => {
    const p = 'F:\\AI\\mywork\\GaussDB\\专题\\261028-cgroup挂载方式差异验证\\TPOPS agent线程进组-问题说明.md';
    expect(parseInlineFilePath(p)?.path).toBe(p);
    expect(parseInlineFilePath('C:/Program Files/app/a b.txt:12')).toEqual({ path: 'C:/Program Files/app/a b.txt', line: 12 });
  });

  it('带盘符的绝对路径可以含中英文括号等符号（例子取自真实会话）', () => {
    const p = 'F:\\AI\\mywork\\GaussDB\\官方文档\\DRS-26.861.0\\通信矩阵\\HCS Data Replicate Software 26.861.0-LTS 通信矩阵（for DRS轻量化部署形态）01.md';
    expect(parseInlineFilePath(p)?.path).toBe(p);
    expect(parseInlineFilePath('C:\\Program Files (x86)\\app\\readme.txt')?.path).toBe('C:\\Program Files (x86)\\app\\readme.txt');
    expect(parseInlineFilePath('F:\\资料\\【汇总】报告《第2版》.docx')?.path).toBe('F:\\资料\\【汇总】报告《第2版》.docx');
  });

  it('括号只对带盘符的绝对路径放开，相对路径和代码不受影响', () => {
    for (const s of ['fn(a.ts)', 'src/(group)/page.tsx', 'C:\\a.exe (参数)', 'C:\\a|b.txt', 'C:\\a?.txt']) {
      expect(parseInlineFilePath(s), s).toBeNull();
    }
  });

  it('含空格的命令行和相对路径不算文件', () => {
    for (const s of ['C:\\python.exe run.py', 'C:\\tools\\a.exe --config b.json', 'C:\\a\\b -x c.txt', 'cat a.md', 'npm run x.ts', 'docs/a b.md', '/bin/sh run.sh']) {
      expect(parseInlineFilePath(s), s).toBeNull();
    }
  });

  it('不把普通代码当成文件', () => {
    for (const s of ['1.2.3', 'v1.2', 'a.b', 'foo.bar()', 'npm run dev', 'https://x.com/a.js', 'react-dom/client', 'obj.method', 'x.unknownext/y.zz']) {
      expect(parseInlineFilePath(s), s).toBeNull();
    }
  });
});

describe('resolveSessionPath', () => {
  beforeEach(() => {
    useSettingsStore.setState({ workingDirectory: 'F:/AI/proj' });
  });

  it('本机：相对路径拼到项目目录，反斜杠统一，.. 规整掉', () => {
    expect(resolveSessionPath('src\\lib\\a.ts', 'F:/AI/proj')).toBe('F:/AI/proj/src/lib/a.ts');
    expect(resolveSessionPath('../other/b.md', 'F:/AI/proj')).toBe('F:/AI/other/b.md');
    expect(resolveSessionPath('./c.ts', 'F:/AI/proj/')).toBe('F:/AI/proj/c.ts');
  });

  it('Git Bash 风格路径转成盘符路径', () => {
    expect(resolveSessionPath('/f/AI/x.ts', 'F:/AI/proj')).toBe('F:/AI/x.ts');
  });

  it('远程项目：绝对路径和相对路径都走 ssh://', () => {
    useSettingsStore.setState({ workingDirectory: 'ssh://h/C:/p' });
    expect(resolveSessionPath('C:\\p\\src\\a.ts', 'ssh://h/C:/p')).toBe('ssh://h/C:/p/src/a.ts');
    expect(resolveSessionPath('src\\a.ts', 'ssh://h/C:/p')).toBe('ssh://h/C:/p/src/a.ts');
    expect(resolveSessionPath('../q/b.ts', 'ssh://h/C:/p')).toBe('ssh://h/C:/q/b.ts');
  });
});

describe('findPathsBySuffix', () => {
  // 本机目录树的节点路径是 Windows 原生写法（反斜杠）；测试里用 / 书写，构造节点时再换成 \
  const BS = '\\';
  const root = String.raw`F:\AI\mywork\ClaudeDock`;
  const full = (rel: string) => `${root}${BS}${rel.split('/').join(BS)}`;
  type Node = { name: string; path: string; is_dir: boolean; children: Node[] | null };
  const n = (rel: string, is_dir = false, children: Node[] | null = null): Node => ({
    name: rel.split('/').pop()!, path: full(rel), is_dir, children,
  });
  // 例子取自本项目：src-tauri/src/lib.rs 与 src/lib 同时存在，plan.md 在 docs 下
  const nodes = [
    n('src', true, [n('src/lib', true, [n('src/lib/remote.ts')]), n('src/App.tsx')]),
    n('src-tauri', true, [n('src-tauri/src', true, [n('src-tauri/src/lib.rs'), n('src-tauri/src/commands', true, [n('src-tauri/src/commands/files.rs')])])]),
    n('docs', true, [n('docs/plan.md'), n('docs/old', true, [n('docs/old/plan.md')])]),
    n('xremote.ts'),
  ];
  const tree = { rootPath: root, nodes };

  it('cd 到子目录后说的相对路径：按结尾匹配到唯一的文件', () => {
    expect(findPathsBySuffix('src/commands/files.rs', 'file', root, tree)).toEqual([full('src-tauri/src/commands/files.rs')]);
    expect(findPathsBySuffix(`src${BS}lib.rs`, 'file', root, tree)).toEqual([full('src-tauri/src/lib.rs')]);
    expect(findPathsBySuffix('./lib/remote.ts', 'file', root, tree)).toEqual([full('src/lib/remote.ts')]);
  });

  it('按段比较，不会把 xremote.ts 当成 remote.ts', () => {
    expect(findPathsBySuffix('remote.ts', 'file', root, tree)).toEqual([full('src/lib/remote.ts')]);
  });

  it('匹配到多个时全部返回；区分文件和目录', () => {
    expect(findPathsBySuffix('plan.md', 'file', root, tree)).toHaveLength(2);
    expect(findPathsBySuffix('src/lib', 'dir', root, tree)).toEqual([full('src/lib')]);
    expect(findPathsBySuffix('src/lib', 'file', root, tree)).toEqual([]);
  });

  it('base 在项目里的子目录也可以（预览中的 md 文件）；目录树属于别的项目或没加载时不找', () => {
    expect(findPathsBySuffix('plan.md', 'file', full('docs/old'), tree)).toHaveLength(2);
    expect(findPathsBySuffix('plan.md', 'file', `${root}Other`, tree)).toEqual([]);
    expect(findPathsBySuffix('plan.md', 'file', root, { rootPath: root, nodes: [] })).toEqual([]);
  });
});

describe('parseInlineRelativeDirPath', () => {
  it('以斜杠结尾的相对路径是目录', () => {
    expect(parseInlineRelativeDirPath('src/components/')).toBe('src/components/');
    expect(parseInlineRelativeDirPath('docs\\设计\\')).toBe('docs\\设计\\');
    expect(parseInlineRelativeDirPath('./scripts/')).toBe('./scripts/');
  });

  it('不以斜杠结尾、绝对路径、纯数字和代码不算', () => {
    for (const s of ['src/components', 'F:\\AI\\', '/usr/bin/', '1/2/', 'a b/', 'https://a.com/', '../']) {
      expect(parseInlineRelativeDirPath(s), s).toBeNull();
    }
  });
});

describe('isRelativePath', () => {
  it('盘符、斜杠开头和 ssh:// 不是相对路径', () => {
    expect(isRelativePath('src/a.ts')).toBe(true);
    expect(isRelativePath('plan.md')).toBe(true);
    expect(isRelativePath('../a.md')).toBe(true);
    expect(isRelativePath(String.raw`F:\a.md`)).toBe(false);
    expect(isRelativePath('/f/a.md')).toBe(false);
    expect(isRelativePath('ssh://h/C:/a.md')).toBe(false);
  });
});

describe('wrapBareFilePaths', () => {
  it('正文里带一级以上目录的相对路径都识别，不再限定 src/ docs/ 等目录名', () => {
    expect(wrapBareFilePaths('改了 src-tauri/src/lib.rs 和 crates/core/a.rs')).toBe('改了 `src-tauri/src/lib.rs` 和 `crates/core/a.rs`');
    expect(wrapBareFilePaths('见src/App.tsx的第 3 行')).toBe('见`src/App.tsx`的第 3 行');
    expect(wrapBareFilePaths('(详见 docs/plan.md)')).toBe('(详见 `docs/plan.md`)');
    expect(wrapBareFilePaths('(docs/plan.md)')).toBe('(`docs/plan.md`)');
    expect(wrapBareFilePaths('配置在 .github/workflows/ci.yml 里')).toBe('配置在 `.github/workflows/ci.yml` 里');
    expect(wrapBareFilePaths('版本目录 v1.2/a.ts')).toBe('版本目录 `v1.2/a.ts`');
  });

  it('网址、链接目标、未知扩展名、反引号和代码块里的不处理', () => {
    for (const s of [
      '访问 https://x.com/a/b.js',
      '看 x.com/a/b.js',
      '主页 user.github.io/app/main.js',
      '[说明](docs/plan.md)',
      '比例 1/2.5',
      'a/b.unknownext',
      '`src/a.ts`',
      '```\nsrc/a.ts\n```',
    ]) {
      expect(wrapBareFilePaths(s), s).toBe(s);
    }
  });
});

describe('parseInlineDirPath', () => {
  it('以斜杠结尾的绝对路径是目录', () => {
    expect(parseInlineDirPath('F:\\AI\\mywork\\WeiXinText\\private\\tmp\\voices\\')).toBe('F:\\AI\\mywork\\WeiXinText\\private\\tmp\\voices\\');
    expect(parseInlineDirPath('F:/AI/my work/')).toBe('F:/AI/my work/');
    expect(parseInlineDirPath('C:\\')).toBe('C:\\');
    expect(parseInlineDirPath('/f/AI/mywork/')).toBe('/f/AI/mywork/');
    expect(parseInlineDirPath('F:\\AI\\版本 v1.2\\')).toBe('F:\\AI\\版本 v1.2\\');
    expect(parseInlineDirPath('F:\\官方文档\\扩容指南（for DRS）\\')).toBe('F:\\官方文档\\扩容指南（for DRS）\\');
    expect(parseInlineDirPath('C:\\Program Files (x86)')).toBe('C:\\Program Files (x86)');
  });

  it('不以斜杠结尾时，最后一段没有扩展名才算目录', () => {
    expect(parseInlineDirPath('F:\\AI\\mywork\\ClaudeDock')).toBe('F:\\AI\\mywork\\ClaudeDock');
    expect(parseInlineDirPath('C:\\Users\\Administrator\\.claude')).toBe('C:\\Users\\Administrator\\.claude');
    expect(parseInlineDirPath('F:\\AI\\a.md')).toBeNull();
    expect(parseInlineDirPath('F:\\AI\\v1.2')).toBeNull();
  });

  it('相对路径、命令行、普通文字不算', () => {
    expect(parseInlineDirPath('src/components/')).toBeNull();
    expect(parseInlineDirPath('C:')).toBeNull();
    expect(parseInlineDirPath('C:\\tools\\app -v')).toBeNull();
    expect(parseInlineDirPath('/usr/bin')).toBeNull();
    expect(parseInlineDirPath('npm run dev')).toBeNull();
    expect(parseInlineDirPath('https://a.com/')).toBeNull();
  });
});

describe('parsePathListBlock', () => {
  it('识别纯路径清单（例子取自真实会话）', () => {
    const text = [
      'F:\\AI\\mywork\\GaussDB\\专题\\261202-Gsglms回切事务影响排查\\Gsglms回切事务影响-分析报告-v0.1.docx',
      'F:\\AI\\mywork\\GaussDB\\专题\\261202-Gsglms回切事务影响排查\\Gsglms回切事务影响-分析报告.md',
      'F:\\AI\\mywork\\GaussDB\\专题\\261202-Gsglms回切事务影响排查\\脚本\\截图\\',
      '',
    ].join('\n');
    expect(parsePathListBlock(text)?.map((l) => l.kind)).toEqual(['file', 'file', 'dir']);
    expect(parsePathListBlock(text)?.[2].path).toBe('F:\\AI\\mywork\\GaussDB\\专题\\261202-Gsglms回切事务影响排查\\脚本\\截图\\');
    expect(parsePathListBlock('C:/Program Files/app/a b.txt\r\nC:\\tmp')).toEqual([
      { path: 'C:/Program Files/app/a b.txt', kind: 'file' },
      { path: 'C:\\tmp', kind: 'dir' },
    ]);
  });

  it('混有代码、命令、相对路径或行号时不算', () => {
    for (const s of [
      '',
      'cd F:\\AI\\x',
      'F:\\AI\\a.md\necho hi',
      'F:\\AI\\a.md\nsrc/b.ts',
      'F:\\AI\\a.ts:12',
      '/f/AI/a.md',
      'C:\\tools\\a.exe --config b.json',
      Array.from({ length: 51 }, (_, i) => `F:\\a\\${i}.md`).join('\n'),
    ]) {
      expect(parsePathListBlock(s), s).toBeNull();
    }
  });
});

describe('不当成链接的路径', () => {
  it('isBareFileName 只认不带目录的文件名', () => {
    expect(isBareFileName('CLAUDE.md')).toBe(true);
    for (const p of ['./CLAUDE.md', 'docs/a.md', 'docs\\a.md', '/tmp/a.md', 'F:\\a.md']) {
      expect(isBareFileName(p), p).toBe(false);
    }
  });

  describe('Linux 远端会话里的 Windows 盘符路径', () => {
    const base = 'ssh://gc/workspace/code/P';
    const mount = { local: 'F:/AI/mywork', remote: '/workspace/code' };
    const setHost = (platform: 'linux' | 'windows', mounts = [mount]) => {
      useSettingsStore.setState({ workingDirectory: base });
      useSessionStore.setState({ remoteHosts: [{ id: 'gc', destination: 'gc', platform, mounts }] });
    };
    afterEach(() => useSessionStore.setState({ remoteHosts: [] }));

    it('落在目录映射里：换算成远端路径，仍是链接；linkOnly 的映射也一样', () => {
      for (const linkOnly of [false, true]) {
        setHost('linux', [{ ...mount, linkOnly } as typeof mount]);
        const p = 'F:\\AI\\mywork\\P\\release\\a.zip';
        expect(isForeignDrivePath(p, base)).toBe(false);
        expect(resolveSessionPath(p, base)).toBe('ssh://gc/workspace/code/P/release/a.zip');
      }
    });

    it('不在映射里：不当成会话文件', () => {
      setHost('linux');
      expect(isForeignDrivePath('F:\\other\\a.md', base)).toBe(true);
      expect(isForeignDrivePath('/config/.claude/CLAUDE.md', base)).toBe(false);
      expect(isForeignDrivePath('CLAUDE.md', base)).toBe(false);
    });

    it('Windows 远端和本机会话的盘符路径照旧，不换算', () => {
      setHost('windows');
      expect(isForeignDrivePath('F:\\AI\\mywork\\a.md', base)).toBe(false);
      expect(resolveSessionPath('F:\\AI\\mywork\\a.md', base)).toBe('ssh://gc/F:/AI/mywork/a.md');
      expect(isForeignDrivePath('F:\\AI\\mywork\\a.md', 'F:/AI/mywork')).toBe(false);
    });
  });
});
