/**
 * 消息里的目录路径：渲染成可点击的目录链接，点击在资源管理器中打开。
 * 助手消息（MarkdownRenderer）和用户消息（UserMessage）共用；只用于本机路径，调用方先判断。
 * 相对目录按 base 找不到时在目录树里按结尾匹配（见 useResolvedLink）；
 * 目录还不存在时弱化显示，点击先重新确认；匹配到多个时点击弹出候选列表。
 */
import { bridge } from '../../lib/tauri-bridge';
import { useT } from '../../lib/i18n';
import { openCandidatesMenu } from './FileLinkMenu';
import { MISSING_PATH_CLASS, openIfExists } from './missing-path';
import { useResolvedLink } from './useResolvedLink';
import { showToast } from './Toast';

/** 助手消息里的样式；用户气泡底色是强调色，用白色半透明 */
const STYLES = {
  assistant: 'bg-accent/10 border-accent/25 text-accent hover:bg-accent/20 hover:border-accent/40',
  user: 'bg-white/15 border-white/25 hover:bg-white/25 hover:border-white/40',
};

export function InlineDirChip({ path, base, copyText, variant = 'assistant' }: {
  /** 原样的路径（绝对或相对） */
  path: string;
  /** 解析相对路径的基准目录 */
  base: string;
  copyText: string;
  variant?: keyof typeof STYLES;
}) {
  const t = useT();
  const { target, exists, candidates } = useResolvedLink(path, base, 'dir');
  const multiple = candidates.length > 1;
  const name = path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path;
  const hint = multiple ? t('md.multipleMatches') : exists ? t('md.openDirectory') : t('md.pathNotYetExist');
  return (
    <button
      onClick={(e) => {
        e.stopPropagation();
        if (multiple) {
          openCandidatesMenu(e, candidates, true);
          return;
        }
        const open = () => { bridge.openDirectory(target).catch((err) => showToast(String(err), 'error')); };
        if (exists) open();
        else void openIfExists(target, open);
      }}
      className={`inline-flex max-w-full items-center gap-1 px-1.5 py-0.5 mx-0.5
        border rounded-md text-xs font-medium cursor-pointer
        transition-all duration-150 select-none
        align-baseline leading-normal whitespace-nowrap ${STYLES[variant]} ${exists ? '' : MISSING_PATH_CLASS}`}
      title={`${target}\n${hint}`}
      data-copy-text={copyText}
    >
      <span className="text-[10px]">📁</span>
      <span className="min-w-0 truncate">{name}</span>
      {multiple && <span className="text-[10px] opacity-70">×{candidates.length}</span>}
    </button>
  );
}
