// 文件树：路径比较的大小写规则；读取失败的原因（目录不存在走 directoryMissing，其余记到 treeError）
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bridge } from '../../lib/tauri-bridge';
import type { FileNode } from '../../lib/tauri-bridge';
import { normalizeTreePath, useFileStore } from '../fileStore';

const ROOT = 'ssh://gc/tmp/proj';
const NODE: FileNode = { name: 'a.ts', path: `${ROOT}/a.ts`, is_dir: false } as FileNode;

describe('normalizeTreePath', () => {
  it('本机和 Windows 远端忽略大小写，Linux 远端保留大小写', () => {
    expect(normalizeTreePath('F:\\AI\\Proj\\')).toBe('f:/ai/proj');
    expect(normalizeTreePath('ssh://w/C:/Users/Me')).toBe('ssh://w/c:/users/me');
    expect(normalizeTreePath('ssh://gc/tmp/Proj/README.md')).toBe('ssh://gc/tmp/Proj/README.md');
    // 第二个字符是冒号但不是盘符的 Linux 目录名
    expect(normalizeTreePath('ssh://gc/a:b/X')).toBe('ssh://gc/a:b/X');
  });
});

describe('fileStore.treeError', () => {
  let treeSpy: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    vi.spyOn(bridge, 'getHomeDir').mockResolvedValue('C:\\Users\\me');
    treeSpy = vi.spyOn(bridge, 'readFileTree');
    useFileStore.setState({ tree: [], rootPath: '', treeError: null, directoryMissing: false });
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('加载失败记下原因，成功后清掉', async () => {
    treeSpy.mockRejectedValueOnce('sh: 1: pwsh: not found');
    await useFileStore.getState().loadTree(ROOT);
    expect(useFileStore.getState()).toMatchObject({ treeError: 'sh: 1: pwsh: not found', directoryMissing: false, isLoading: false });

    treeSpy.mockResolvedValueOnce([NODE]);
    await useFileStore.getState().refreshTree();
    expect(useFileStore.getState()).toMatchObject({ treeError: null, tree: [NODE] });
  });

  it('目录不存在不算读取失败', async () => {
    treeSpy.mockRejectedValueOnce('Directory does not exist');
    await useFileStore.getState().loadTree(ROOT);
    expect(useFileStore.getState()).toMatchObject({ treeError: null, directoryMissing: true });
  });

  it('刷新失败保留已有的树，只显示原因；换目录时清掉旧原因', async () => {
    treeSpy.mockResolvedValueOnce([NODE]);
    await useFileStore.getState().loadTree(ROOT);
    treeSpy.mockRejectedValueOnce('ssh: connect to host gc port 22: Connection refused');
    await useFileStore.getState().refreshTree();
    expect(useFileStore.getState().tree).toEqual([NODE]);
    expect(useFileStore.getState().treeError).toContain('Connection refused');

    treeSpy.mockReturnValueOnce(new Promise(() => {}));
    void useFileStore.getState().loadTree('ssh://gc/tmp/other');
    expect(useFileStore.getState().treeError).toBeNull();
  });
});
