/**
 * 消息里的文件路径链接：助手消息（MarkdownRenderer）和用户消息（UserMessage）共用。
 * - 指向哪里由 useResolvedLink 决定：相对路径（含裸文件名）按 base 找不到时，在目录树里按结尾匹配
 * - 不存在（比如“计划会写到 xxx”）时弱化显示，点击先重新确认
 * - 目录树里匹配到多个时，点击弹出候选列表
 * 单独做成组件、自己订阅目录树：目录树刷新时只重绘链接本身，不重建整条消息的 Markdown。
 */
import { bridge } from '../../lib/tauri-bridge';
import { isLocalSessionFile } from '../../lib/remote';
import { useT } from '../../lib/i18n';
import { useFileStore } from '../../stores/fileStore';
import { useSettingsStore } from '../../stores/settingsStore';
import { handleFileLinkContextMenu, openCandidatesMenu } from './FileLinkMenu';
import { MISSING_PATH_CLASS, openIfExists } from './missing-path';
import { useResolvedLink } from './useResolvedLink';

/** 助手消息里用强调色；用户气泡底色是强调色，用白色半透明 */
const STYLES = {
  assistant: 'bg-accent/10 border-accent/25 text-accent hover:bg-accent/20 hover:border-accent/40',
  user: 'bg-white/15 border-white/25 hover:bg-white/25 hover:border-white/40',
};

export function FileChip({ path, line, base, copyText, variant = 'assistant' }: {
  /** 原样的路径（不含行号） */
  path: string;
  line?: number;
  /** 解析相对路径的基准目录 */
  base: string;
  /** 复制消息时还原成的文字 */
  copyText: string;
  variant?: keyof typeof STYLES;
}) {
  const t = useT();
  const { target, exists, candidates } = useResolvedLink(path, base, 'file');
  const fileName = (path.split(/[\\/]/).pop() || path) + (line ? `:${line}` : '');
  const multiple = candidates.length > 1;

  const onClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (multiple) {
      openCandidatesMenu(e, candidates);
      return;
    }
    const external = (e.ctrlKey || e.metaKey) && useSettingsStore.getState().ctrlClickOpenExternally && isLocalSessionFile(target);
    const open = () => {
      if (external) bridge.openWithDefaultApp(target);
      else useFileStore.getState().selectFile(target);
    };
    if (exists) open();
    else void openIfExists(target, open);
  };

  const hint = multiple ? t('md.multipleMatches') : exists ? '' : t('md.pathNotYetExist');
  return (
    <button
      onClick={onClick}
      onContextMenu={(e) => (multiple ? openCandidatesMenu(e, candidates) : handleFileLinkContextMenu(e, target))}
      className={`inline-flex max-w-full items-center gap-1 px-1.5 py-0.5 mx-0.5
        border rounded-md text-xs font-medium cursor-pointer
        transition-all duration-150 select-none
        align-baseline leading-normal whitespace-nowrap ${STYLES[variant]} ${exists ? '' : MISSING_PATH_CLASS}`}
      title={hint ? `${target}\n${hint}` : target}
      data-copy-text={copyText}
    >
      <span className="text-[10px]">📄</span>
      <span className={`min-w-0 truncate ${variant === 'user' ? 'max-w-[180px]' : ''}`}>{fileName}</span>
      {multiple && <span className="text-[10px] opacity-70">×{candidates.length}</span>}
    </button>
  );
}
