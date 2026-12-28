// 顶部栏的 Git 小标签：当前分支 + 未提交改动数 + 未推送提交数，gh 登录有问题时标出提醒色；点击展开详情，
// 详情里的未提交改动可再展开为文件列表。
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useSettingsStore } from '../../stores/settingsStore';
import { useSessionStore } from '../../stores/sessionStore';
import { bridge } from '../../lib/tauri-bridge';
import { useT } from '../../lib/i18n';
import { finishedSessionIds } from '../../lib/session-finish';
import {
  changeKind, ghHintKey, ghNeedsAttention, shortRemote, showsGh, splitChangedPath,
  type ChangeKind, type ChangedFile, type GitInfo,
} from '../../lib/git-info';

const LOGIN_CMD = 'gh auth login -h github.com --web --git-protocol https';

// 按项目路径缓存，切换标签页时先显示上次结果，避免闪烁
const cache = new Map<string, GitInfo>();

function useGitInfo(cwd: string) {
  const [info, setInfo] = useState<GitInfo | null>(() => (cwd ? cache.get(cwd) ?? null : null));
  const [loading, setLoading] = useState(false);
  const cwdRef = useRef(cwd);
  cwdRef.current = cwd;

  const refresh = useCallback(async () => {
    const target = cwdRef.current;
    if (!target) return;
    setLoading(true);
    try {
      const result = await bridge.getGitInfo(target);
      cache.set(target, result);
      // 读取期间已切换到其他项目时丢弃结果
      if (cwdRef.current === target) setInfo(result);
    } catch (e) {
      console.warn('[ClaudeDeck] get_git_info failed:', e);
      if (cwdRef.current === target) setInfo(null);
    } finally {
      if (cwdRef.current === target) setLoading(false);
    }
  }, []);

  useEffect(() => {
    setInfo(cwd ? cache.get(cwd) ?? null : null);
    setLoading(false);
    void refresh();
    // 一轮对话结束后分支和改动可能变化，稍等片刻再刷新
    const unsubscribe = useSessionStore.subscribe((state, prev) => {
      if (state.runningSessions === prev.runningSessions) return;
      if (finishedSessionIds(prev.runningSessions, state.runningSessions).length > 0) {
        setTimeout(() => { void refresh(); }, 1500);
      }
    });
    return unsubscribe;
  }, [cwd, refresh]);

  return { info, loading, refresh };
}

function Row({ label, title, children }: { label: string; title?: string; children: ReactNode }) {
  return (
    <div className="flex gap-3 py-1" title={title}>
      <span className="w-20 flex-shrink-0 text-text-tertiary">{label}</span>
      <div className="min-w-0 flex-1 text-text-primary break-all">{children}</div>
    </div>
  );
}

// 每类改动的标记字母与颜色（与 VS Code 源代码管理的习惯一致）
const KIND_MARK: Record<ChangeKind, { letter: string; cls: string }> = {
  modified: { letter: 'M', cls: 'text-warning' },
  added: { letter: 'A', cls: 'text-success' },
  untracked: { letter: 'U', cls: 'text-success' },
  deleted: { letter: 'D', cls: 'text-red-500' },
  renamed: { letter: 'R', cls: 'text-accent' },
  conflict: { letter: '!', cls: 'text-red-500' },
};

/** 未提交文件列表：文件名在前，所在目录浅色跟在后面；放不下时目录先被省略，悬停看完整路径 */
function ChangedFileList({ files, total, t }: { files: ChangedFile[]; total: number; t: (k: string) => string }) {
  return (
    <ul className="mt-1 mb-1 max-h-60 overflow-y-auto rounded-lg border border-border-subtle bg-bg-secondary/40 px-2 py-1">
      {files.map((f) => {
        const kind = changeKind(f.status);
        const mark = KIND_MARK[kind];
        const { name, dir } = splitChangedPath(f.path);
        // 第一位（暂存区）有状态说明已 git add，未跟踪的 ?? 除外
        const staged = f.status[0] !== ' ' && f.status[0] !== '?';
        const title = [
          t(`git.change.${kind}`) + (staged ? ` · ${t('git.change.staged')}` : ''),
          f.orig_path ? `${f.orig_path} → ${f.path}` : f.path,
        ].join('\n');
        return (
          <li key={f.path} className="flex items-center gap-2 py-0.5 min-w-0" title={title}>
            <span className={`w-3 flex-shrink-0 text-center font-mono ${mark.cls}`}>{mark.letter}</span>
            <span className={`flex-shrink-0 max-w-[65%] truncate text-text-primary
              ${kind === 'deleted' ? 'line-through opacity-70' : ''}`}>{name}</span>
            {dir && <span className="min-w-0 truncate text-text-tertiary">{dir}</span>}
          </li>
        );
      })}
      {total > files.length && (
        <li className="py-0.5 text-text-tertiary">
          {t('git.moreFiles').replace('{n}', String(total - files.length))}
        </li>
      )}
    </ul>
  );
}

function CommandLine({ command, t }: { command: string; t: (k: string) => string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="mt-1.5 flex items-center gap-1.5">
      <code className="flex-1 min-w-0 px-2 py-1 rounded bg-bg-tertiary text-text-primary break-all select-text">
        {command}
      </code>
      <button
        onClick={() => navigator.clipboard.writeText(command).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        }, () => {})}
        className="flex-shrink-0 px-2 py-1 rounded border border-border-subtle bg-bg-card
          hover:bg-accent/10 hover:text-accent transition-smooth"
      >
        {copied ? t('git.copied') : t('git.copy')}
      </button>
    </div>
  );
}

/** 标签上的数量：窗口够宽时写文字，较窄时缩成符号，避免挤到项目名 */
function ChipCount({ cls, short, full }: { cls: string; short: string; full: string }) {
  return (
    <>
      <span className="hidden xl:inline opacity-50">·</span>
      <span className={`hidden xl:inline ${cls}`}>{full}</span>
      <span className={`xl:hidden ${cls}`}>{short}</span>
    </>
  );
}

export function GitChip() {
  const t = useT();
  const cwd = useSettingsStore((s) => s.workingDirectory) ?? '';
  const { info, loading, refresh } = useGitInfo(cwd);
  const [open, setOpen] = useState(false);
  // 未提交文件列表是否展开；关掉弹层再打开时保持上次的选择
  const [showFiles, setShowFiles] = useState(false);
  // 弹层经 Portal 挂到 body 并按按钮位置 fixed 定位：顶栏所在的祖先形成了层叠上下文，
  // 留在顶栏里的弹层无论 z-index 多大都会被消息区里的代码片段、气泡等盖住
  const buttonRef = useRef<HTMLButtonElement>(null);
  const [pos, setPos] = useState({ top: 0, right: 0 });

  if (!info?.is_repo) return null;

  const isRemote = cwd.startsWith('ssh://');
  const hintKey = ghHintKey(info, isRemote);
  const attention = ghNeedsAttention(info);
  // 署名来自哪一级 git 配置（local / global）平时用不到，悬停时看
  const scope = (s: string | null) => (s ? `（${t('git.scope').replace('{scope}', s)}）` : '');
  const authorTitle = [
    info.user_name && `user.name${scope(info.user_name_scope)}`,
    info.user_email && `user.email${scope(info.user_email_scope)}`,
    t('git.commitAsHint'),
  ].filter(Boolean).join('\n');
  const ghState = info.gh_status === 'authenticated' && info.gh_token_invalid
    ? t('git.gh.tokenInvalid')
    : t(`git.gh.${info.gh_status}`);

  const chipTitle = [
    `${t('git.branch')}: ${info.branch}`,
    info.changed_files > 0 && t('git.chipChangesTip').replace('{n}', String(info.changed_files)),
    !!info.unpushed && t('git.chipUnpushedTip').replace('{n}', String(info.unpushed)),
  ].filter(Boolean).join('\n');

  const toggle = () => {
    if (!open) {
      void refresh();
      const rect = buttonRef.current?.getBoundingClientRect();
      if (rect) setPos({ top: rect.bottom + 6, right: window.innerWidth - rect.right });
    }
    setOpen(!open);
  };

  return (
    <div className="relative hidden md:block">
      <button
        ref={buttonRef}
        onClick={toggle}
        className="inline-flex items-center gap-1.5 h-6 px-2 rounded-lg whitespace-nowrap
          bg-bg-secondary/60 border border-border-subtle text-[10px] text-text-tertiary
          hover:text-text-primary hover:bg-bg-secondary transition-smooth"
        title={chipTitle}
      >
        <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor"
          strokeWidth="1.6" strokeLinecap="round">
          <circle cx="4.5" cy="3.5" r="1.5" />
          <circle cx="4.5" cy="12.5" r="1.5" />
          <circle cx="11.5" cy="5.5" r="1.5" />
          <path d="M4.5 5v6M11.5 7c0 2.5-3 3-7 4" />
        </svg>
        <span className="max-w-[140px] truncate">{info.branch}</span>
        {info.changed_files > 0 && (
          <ChipCount cls="text-warning" short={`●${info.changed_files}`}
            full={t('git.chipChanges').replace('{n}', String(info.changed_files))} />
        )}
        {!!info.unpushed && (
          <ChipCount cls="text-accent" short={`↑${info.unpushed}`}
            full={t('git.chipUnpushed').replace('{n}', String(info.unpushed))} />
        )}
        {attention && <span className="w-1.5 h-1.5 rounded-full bg-warning" />}
      </button>

      {open && createPortal(
        <>
          <div className="fixed inset-0 z-[9998]" onClick={() => setOpen(false)} />
          <div className="fixed z-[9999] w-96 max-h-[70vh] overflow-y-auto p-3 rounded-xl
            border border-border-subtle bg-bg-primary shadow-lg text-[11px] animate-fade-in"
            style={{ top: pos.top, right: pos.right }}>
            <div className="flex items-center mb-1.5">
              <span className="font-medium text-text-primary">{t('git.title')}</span>
              <button
                onClick={() => void refresh()}
                disabled={loading}
                className="ml-auto px-2 py-0.5 rounded text-text-tertiary hover:text-accent
                  hover:bg-accent/10 transition-smooth disabled:opacity-50"
              >
                {loading ? t('git.loading') : t('git.refresh')}
              </button>
            </div>

            <Row label={t('git.branch')}>{info.branch}</Row>
            {info.main_branch !== info.branch && <Row label={t('git.mainBranch')}>{info.main_branch}</Row>}
            <Row label={t('git.changes')}>
              {info.changed_files > 0 ? (
                <button
                  onClick={() => setShowFiles(!showFiles)}
                  className="inline-flex items-center gap-1 text-warning hover:text-accent transition-smooth"
                  aria-expanded={showFiles}
                >
                  {t('git.changesCount').replace('{n}', String(info.changed_files))}
                  <svg width="9" height="9" viewBox="0 0 10 10" fill="none" stroke="currentColor"
                    strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"
                    className={`transition-transform ${showFiles ? 'rotate-90' : ''}`}>
                    <path d="M3.5 2l3 3-3 3" />
                  </svg>
                </button>
              ) : t('git.clean')}
            </Row>
            {showFiles && info.changed_files > 0 && (
              // 旧版本后端没有 changed_list 字段时不显示列表
              <ChangedFileList files={info.changed_list ?? []} total={info.changed_files} t={t} />
            )}
            {info.unpushed != null && (
              <Row label={t('git.unpushed')} title={t('git.unpushedHint')}>
                {info.unpushed > 0
                  ? <span className="text-accent">{t('git.unpushedCount').replace('{n}', String(info.unpushed))}</span>
                  : t('git.clean')}
              </Row>
            )}
            <Row label={t('git.commitAs')} title={authorTitle}>
              {info.user_name ?? <span className="text-text-tertiary">{t('git.notSet')}</span>}
              {info.user_email && <span className="ml-1.5 text-text-tertiary">{info.user_email}</span>}
            </Row>
            {info.remote_url && (
              <Row label={t('git.remoteUrl')} title={info.remote_url}>{shortRemote(info.remote_url)}</Row>
            )}
            {showsGh(info) && (
              <Row label={t('git.ghAccount')} title={t('git.ghAccountHint')}>
                {info.gh_account && <span>{info.gh_account} · </span>}
                <span className={attention ? 'text-warning' : 'text-success'}>{ghState}</span>
              </Row>
            )}

            {hintKey && (
              <div className="mt-2 p-2 rounded-lg bg-warning/10 text-text-secondary">
                <div>{t(hintKey)}</div>
                {hintKey === 'git.hint.ghUnknown' && info.gh_error && (
                  <div className="mt-1 text-text-tertiary break-all">{info.gh_error}</div>
                )}
                {(hintKey === 'git.hint.ghLogin' || hintKey === 'git.hint.tokenInvalid') && (
                  <CommandLine command={LOGIN_CMD} t={t} />
                )}
                {hintKey === 'git.hint.sshKeyring' && (
                  <CommandLine command={`${LOGIN_CMD} --insecure-storage`} t={t} />
                )}
              </div>
            )}
          </div>
        </>,
        document.body,
      )}
    </div>
  );
}
