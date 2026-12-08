/**
 * 消息里文件 / 目录链接最终指向哪里：
 * 1. 按 base（项目目录，或预览中文件所在目录）解析，查一下是否存在
 * 2. 相对路径（含裸文件名）解析出来不存在时，在已加载的目录树里找以它结尾的路径：
 *    只找到一个就直接指向它；找到多个，点击时让用户选；一个都没有才算“尚不存在”
 * 文件链接（MarkdownRenderer、UserMessage）、目录链接（InlineDirChip）共用。
 */
import { useMemo } from 'react';
import { findPathsBySuffix, isRelativePath, resolveSessionPath } from '../../lib/file-path-link';
import { useFileStore } from '../../stores/fileStore';
import { usePathExists } from '../../stores/pathExistStore';

export interface ResolvedLink {
  /** 点击时打开的路径 */
  target: string;
  /** 是否存在：false 时弱化显示，点击先重新确认 */
  exists: boolean;
  /** 目录树里匹配到多个时的候选（此时 target 仍是按 base 解析的路径） */
  candidates: string[];
}

export function useResolvedLink(path: string, base: string, kind: 'file' | 'dir'): ResolvedLink {
  const resolved = resolveSessionPath(path, base);
  const exists = usePathExists(resolved);
  const relative = isRelativePath(path);
  // 只订阅目录树本身（引用稳定），匹配在 useMemo 里算；按 base 解析存在时不必找
  const rootPath = useFileStore((s) => s.rootPath);
  const nodes = useFileStore((s) => s.tree);
  const matches = useMemo(
    () => (exists || !relative ? [] : findPathsBySuffix(path, kind, base, { rootPath, nodes })),
    [exists, relative, path, kind, base, rootPath, nodes],
  );

  if (exists || matches.length === 0) return { target: resolved, exists, candidates: [] };
  if (matches.length === 1) return { target: matches[0], exists: true, candidates: [] };
  return { target: resolved, exists: true, candidates: matches };
}
