import { beforeEach, describe, expect, it } from 'vitest';
import { useSettingsStore } from '../../stores/settingsStore';
import { isBareFileMissing, parseInlineDirPath, parseInlineFilePath, parsePathListBlock, resolveSessionPath } from '../file-path-link';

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

describe('isBareFileMissing', () => {
  const nodes = [
    { name: 'src', is_dir: true },
    { name: 'README.md', is_dir: false },
  ];
  const root = 'F:\\AI\\mywork\\GaussDB';
  const tree = { rootPath: root, nodes };

  it('项目根目录里没有的裸文件名判为缺失（例子取自真实会话：package.json 实际在临时目录）', () => {
    expect(isBareFileMissing('package.json', root, tree)).toBe(true);
  });

  it('根目录里有的文件不算缺失，大小写和斜杠写法不影响', () => {
    expect(isBareFileMissing('readme.md', 'f:/AI/mywork/GaussDB/', tree)).toBe(false);
  });

  it('带目录的路径、目录树属于别的项目或还没加载时不判断', () => {
    expect(isBareFileMissing('src/a.ts', root, tree)).toBe(false);
    expect(isBareFileMissing('src\\a.ts', root, tree)).toBe(false);
    expect(isBareFileMissing('package.json', 'F:\\AI\\other', tree)).toBe(false);
    expect(isBareFileMissing('package.json', root, { rootPath: root, nodes: [] })).toBe(false);
  });

  it('远程项目同样按目录树判断', () => {
    const remote = { rootPath: 'ssh://mylocal/F:/AI/mywork/GaussDB', nodes };
    expect(isBareFileMissing('package.json', 'ssh://mylocal/F:/AI/mywork/GaussDB', remote)).toBe(true);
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
