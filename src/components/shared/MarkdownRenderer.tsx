import React, { memo, useState, useCallback, useMemo, useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';
import Markdown, { defaultUrlTransform } from 'react-markdown';
import rehypeRaw from 'rehype-raw';
import rehypeHighlight from 'rehype-highlight';
import rehypeSanitize, { defaultSchema } from 'rehype-sanitize';
import { openUrl } from '@tauri-apps/plugin-opener';
import { useLightboxStore } from './ImageLightbox';
import { useSettingsStore } from '../../stores/settingsStore';
import { useFileStore } from '../../stores/fileStore';
import { bridge } from '../../lib/tauri-bridge';
import { rehypeKatexFix } from '../../lib/rehype-katex-fix';
import remarkCjkAutolink from '../../lib/remark-cjk-autolink';
import { isLocalSessionFile, toSessionFilePath } from '../../lib/remote';
import { KNOWN_FILE_EXTENSIONS, isBareFileMissing, parseInlineDirPath, parseInlineFilePath, parsePathListBlock, resolveSessionPath, type PathListLine } from '../../lib/file-path-link';
import { InlineDirChip } from './InlineDirChip';
import { handleFileLinkContextMenu } from './FileLinkMenu';
import { MISSING_PATH_CLASS, openIfExists } from './missing-path';
import { usePathExists } from '../../stores/pathExistStore';
import { showToast } from './Toast';
import { useT } from '../../lib/i18n';

/* ================================================================
   AsyncImage — loads local files via Rust base64 bridge
   ================================================================ */
function isLocalPath(src: string): boolean {
  return (
    src.startsWith('file://') ||
    // 远程项目里拼出来的 ssh:// 路径：同样经后端读取，不能直接当 <img> 地址
    src.startsWith('ssh://') ||
    src.startsWith('/') ||
    /^[A-Za-z]:[/\\]/.test(src)
  );
}

function AsyncImage({ src, alt }: { src: string; alt?: string }) {
  const t = useT();
  const [dataUrl, setDataUrl] = useState<string | null>(null);
  const [error, setError] = useState(false);
  const showThumbnails = useSettingsStore((s) => s.showImageThumbnails);

  // 远程项目里的绝对路径（C:\x\a.png）转成 ssh:// 经远端读取
  // file://C:/x 和 file:///C:/x 都还原成 C:/x
  const filePath = toSessionFilePath(src.replace(/^file:\/\/(\/(?=[A-Za-z]:))?/i, ''));

  useEffect(() => {
    bridge.readFileBase64(filePath).then(setDataUrl).catch(() => setError(true));
  }, [filePath]);

  const fileName = filePath.split(/[\\/]/).pop() || filePath;

  const handleClick = useCallback((e: React.MouseEvent) => {
    if ((e.ctrlKey || e.metaKey) && useSettingsStore.getState().ctrlClickOpenExternally && isLocalSessionFile(filePath)) {
      bridge.openWithDefaultApp(filePath);
    } else {
      useLightboxStore.getState().openFile(filePath, alt);
    }
  }, [filePath, alt]);

  if (error) {
    return (
      <div className="my-3 rounded-xl overflow-hidden border border-border-subtle
        inline-block max-w-full">
        <div className="flex items-center justify-center gap-2 py-6 px-4
          text-xs text-text-muted bg-bg-secondary">
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none"
            stroke="currentColor" strokeWidth="1.5">
            <rect x="1" y="2" width="14" height="12" rx="2" />
            <circle cx="5" cy="6" r="1.5" />
            <path d="M1 11l4-4 3 3 2-2 5 5" />
          </svg>
          {t('msg.imgError')}
        </div>
        {alt && (
          <div className="px-3 py-1.5 text-xs text-text-muted bg-bg-secondary
            border-t border-border-subtle">{alt}</div>
        )}
      </div>
    );
  }

  if (!dataUrl) {
    return (
      <div className="my-3 rounded-xl overflow-hidden border border-border-subtle
        inline-block bg-bg-secondary px-6 py-4">
        <span className="w-4 h-4 border-2 border-accent/30 border-t-accent
          rounded-full animate-spin inline-block" />
      </div>
    );
  }

  // Thumbnail mode: compact preview card
  if (showThumbnails) {
    return (
      <div className="my-2 rounded-lg overflow-hidden border border-border-subtle
        shadow-sm inline-block max-w-[240px] group cursor-pointer
        hover:border-accent/40 hover:shadow-md transition-all duration-200"
        onClick={handleClick}
        title={t('msg.clickToEnlarge') + (useSettingsStore.getState().ctrlClickOpenExternally ? ' — ' + t('msg.ctrlClickToOpenExternally') : '')}
      >
        <div className="relative bg-bg-secondary/50">
          <img
            src={dataUrl}
            alt={alt || ''}
            className="w-full h-36 object-cover"
          />
          {/* Hover overlay */}
          <div className="absolute inset-0 bg-black/0 group-hover:bg-black/20
            transition-colors duration-200 flex items-center justify-center">
            <svg width="20" height="20" viewBox="0 0 20 20" fill="none"
              stroke="white" strokeWidth="1.5"
              className="opacity-0 group-hover:opacity-80 transition-opacity drop-shadow-sm">
              <circle cx="8" cy="8" r="5" />
              <path d="M12 12l5 5M8 5.5v5M5.5 8h5" />
            </svg>
          </div>
        </div>
        <div className="px-2.5 py-1.5 flex items-center gap-1.5">
          <span className="text-[10px]">🖼️</span>
          <span className="text-[11px] text-text-muted truncate flex-1">
            {alt || fileName}
          </span>
          <span className="text-[10px] text-text-tertiary opacity-0
            group-hover:opacity-100 transition-opacity">
            {t('msg.clickToView')}
          </span>
        </div>
      </div>
    );
  }

  // Full-size mode (original behavior)
  return (
    <div className="my-3 rounded-xl overflow-hidden border border-border-subtle
      shadow-sm inline-block max-w-full">
      <img
        src={dataUrl}
        alt={alt || ''}
        className="max-w-full max-h-96 object-contain cursor-zoom-in"
        onClick={handleClick}
      />
      {alt && (
        <div className="px-3 py-1.5 text-xs text-text-muted bg-bg-secondary
          border-t border-border-subtle">{alt}</div>
      )}
    </div>
  );
}

/* ================================================================
   CopyButton — hover-reveal copy for code blocks
   ================================================================ */
export function CopyButton({ text }: { text: string }) {
  const t = useT();
  const [copied, setCopied] = useState(false);

  const handleCopy = useCallback(() => {
    navigator.clipboard.writeText(text).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  }, [text]);

  return (
    <button
      onClick={handleCopy}
      className="absolute top-2 right-2 px-2 py-1 rounded-md text-[10px]
        font-medium opacity-0 group-hover:opacity-100 transition-smooth
        bg-bg-tertiary/80 text-text-muted hover:text-text-primary
        hover:bg-bg-tertiary border border-border-subtle"
    >
      {copied ? t('msg.copied') : t('msg.copyCode')}
    </button>
  );
}

/** Extract plain text from nested React nodes (for copy button) */
function extractText(node: ReactNode): string {
  if (typeof node === 'string') return node;
  if (Array.isArray(node)) return node.map(extractText).join('');
  if (node && typeof node === 'object' && 'props' in node) {
    return extractText((node as any).props.children);
  }
  return '';
}

/**
 * Pre-process markdown to wrap bare file paths in backticks so the existing
 * `code` component handler can make them clickable.
 *
 * Only processes text outside fenced code blocks and inline code.
 * Matches absolute paths (/..., C:\..., C:/...), relative (./..., ../...), and
 * common project-relative paths (src/..., lib/..., etc.).
 */
const BARE_PATH_RE = /(^|[^`\w:@#/\\])((?:[a-zA-Z]:[\\/][\w.@+\\/-]+\.\w{1,10}|(?:\/|\.\.?\/)[\w.@/+-]+\.\w{1,10}|(?:src|lib|components|stores|hooks|utils|tests|__tests__|app|pages|public|assets|styles|config|scripts|docs)\/[\w.@/+-]+\.\w{1,10}))(?![`\w])/g;

/**
 * 正文里的裸目录路径：只认带盘符、以斜杠结尾的（F:\a\b\），不含空格，
 * 后面紧跟空白、标点或行尾。不以斜杠结尾的在正文里很难和普通文字区分，只在行内代码里识别。
 */
const BARE_DIR_RE = /(^|[^`\w:@#/\\])([a-zA-Z]:[\\/](?:[\p{L}\p{N}_.@+-]+[\\/])*)(?=$|[\s，。、；：！？）》」,;:!?)\]])/gmu;

function wrapBareFilePaths(content: string): string {
  // Split by fenced code blocks (``` ... ```) — don't touch code blocks
  const fenced = content.split(/(```[\s\S]*?```)/g);
  return fenced.map((part, i) => {
    if (i % 2 === 1) return part; // inside fenced code block
    // Split by inline code (` ... `) — don't double-wrap
    const inlined = part.split(/(`[^`\n]+`)/g);
    return inlined.map((seg, j) => {
      if (j % 2 === 1) return seg; // inside inline code
      // Also skip markdown link targets: [text](url)
      return seg.replace(BARE_PATH_RE, (match, prefix, path, offset, str) => {
        const pathStart = offset + prefix.length;
        // Don't wrap if inside a markdown link target: ...](path)
        if (pathStart > 0 && str[pathStart - 1] === '(') return match;
        // Don't wrap if preceded by ]( (markdown link)
        const before = str.slice(Math.max(0, pathStart - 2), pathStart);
        if (before.endsWith('](')) return match;
        // TK-323: Only wrap if extension is a known code/config file type
        const ext = path.split('.').pop()?.toLowerCase();
        if (!ext || !KNOWN_FILE_EXTENSIONS.has(ext)) return match;
        return `${prefix}\`${path}\``;
      }).replace(BARE_DIR_RE, (match, prefix, path, offset, str) => {
        const before = str.slice(Math.max(0, offset + prefix.length - 2), offset + prefix.length);
        if (before.endsWith('(')) return match;
        return `${prefix}\`${path}\``;
      });
    }).join('');
  }).join('');
}

/* ================================================================
   MarkdownRenderer — shared markdown rendering with syntax highlighting
   ================================================================ */
interface Props {
  content: string;
  className?: string;
  /** Base path for resolving relative image paths (defaults to workingDirectory) */
  basePath?: string;
}

// Sanitize schema: GitHub defaults + className on all elements (needed for highlight.js)
const SANITIZE_SCHEMA = {
  ...defaultSchema,
  attributes: {
    ...defaultSchema.attributes,
    '*': [...(defaultSchema.attributes?.['*'] || []), 'className', 'style', 'ariaHidden'],
  },
  protocols: {
    ...defaultSchema.protocols,
    // file / ssh：本机和远程图片，由 AsyncImage 经后端读取
    src: [...(defaultSchema.protocols?.src || []), 'data', 'file', 'ssh'],
  },
};

/**
 * 图片地址是 Windows 绝对路径（C:\x\a.png、C:/x/a.png）时改写成 file://C:/x/a.png。
 * 否则 C: 会被 rehype-sanitize 和 react-markdown 的 urlTransform 当成未知协议，src 被清空，图片裂掉。
 * 必须放在 rehypeSanitize 之前。
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function rehypeLocalImageSrc() {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const walk = (node: any) => {
    if (node.type === 'element' && node.tagName === 'img') {
      const src = node.properties?.src;
      // remark-rehype 已把地址做了 URL 编码：反斜杠成了 %5C，中文、空格也被编码，要先还原
      if (typeof src === 'string' && /^[A-Za-z]:(\/|\\|%5C)/i.test(src)) {
        let path = src;
        try { path = decodeURIComponent(src); } catch { /* 编码不合法时按原样 */ }
        node.properties.src = `file://${path.replace(/\\/g, '/')}`;
      }
    }
    node.children?.forEach(walk);
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (tree: any) => walk(tree);
}

/** 图片的 file:// 和 ssh:// 地址保留（AsyncImage 经后端读取），其余仍按 react-markdown 默认规则过滤 */
function urlTransform(url: string, key: string): string {
  if (key === 'src' && /^(file|ssh):\/\//i.test(url)) return url;
  return defaultUrlTransform(url);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type RemarkPlugin = any;

const EMPTY_REMARK_PLUGINS: RemarkPlugin[] = [];
let cachedRemarkPlugins: RemarkPlugin[] | null = null;
let remarkPluginsPromise: Promise<RemarkPlugin[]> | null = null;
let warnedAboutGfmFallback = false;

function supportsRemarkGfmRegex(): boolean {
  try {
    // remark-gfm's autolink-literal dependency uses this exact regex shape.
    // Older WebKit parses `(?<=` as an invalid group specifier and crashes
    // during module evaluation, so we gate the import on syntax support.
    void new RegExp(
      '(?<=^|\\s|\\p{P}|\\p{S})([-.\\w+]+)@([-\\w]+(?:\\.[-\\w]+)+)',
      'gu',
    );
    return true;
  } catch {
    return false;
  }
}

async function loadRemarkPlugins(): Promise<RemarkPlugin[]> {
  if (cachedRemarkPlugins) return cachedRemarkPlugins;

  if (!supportsRemarkGfmRegex()) {
    if (!warnedAboutGfmFallback) {
      warnedAboutGfmFallback = true;
      console.warn('[ClaudeDeck] remark-gfm disabled: current JS runtime does not support its regex syntax');
    }
    cachedRemarkPlugins = EMPTY_REMARK_PLUGINS;
    return cachedRemarkPlugins;
  }

  if (!remarkPluginsPromise) {
    remarkPluginsPromise = Promise.all([
      import('remark-gfm'),
      import('remark-cjk-friendly'),
      import('remark-math'),
    ])
      .then(([gfmMod, cjkMod, mathMod]) => {
        // remarkCjkAutolink 要在 remark-gfm 之后，截断它识别出的裸网址
        cachedRemarkPlugins = [gfmMod.default, cjkMod.default, mathMod.default, remarkCjkAutolink];
        return cachedRemarkPlugins;
      })
      .catch((error) => {
        console.warn('[ClaudeDeck] failed to load remark plugins, falling back to basic markdown', error);
        cachedRemarkPlugins = EMPTY_REMARK_PLUGINS;
        return cachedRemarkPlugins;
      });
  }

  return remarkPluginsPromise;
}

// --- KaTeX 按需加载：rehype-katex 与样式表约 600KB，只在内容出现公式时才加载 ---
// 加载完成后缓存“基础插件 + rehype-katex”的完整数组，所有气泡共用同一个引用
let cachedKatexPlugins: any[] | null = null;
let katexPluginsPromise: Promise<any[] | null> | null = null;

function loadKatexPlugins(): Promise<any[] | null> {
  if (!katexPluginsPromise) {
    katexPluginsPromise = Promise.all([
      import('rehype-katex'),
      import('katex/dist/katex.min.css'),
    ])
      .then(([mod]) => {
        cachedKatexPlugins = [...BASE_REHYPE_PLUGINS, mod.default];
        return cachedKatexPlugins;
      })
      .catch((error) => {
        console.warn('[ClaudeDeck] failed to load KaTeX, math will be shown as plain text', error);
        return null;
      });
  }
  return katexPluginsPromise;
}

/** remark-math 只识别 $...$ / $$...$$，没有 $ 就不会有公式节点 */
function mayContainMath(content: string): boolean {
  return content.includes('$');
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
// Pipeline order is critical:
//  1. rehypeRaw       — parse raw HTML in markdown
//  2. rehypeKatexFix  — fix common LaTeX syntax before sanitize
//  3. rehypeSanitize   — sanitize with KaTeX-friendly schema
//  4. rehypeHighlight — highlight code blocks (not math)
//  5. rehypeKatex     — render KaTeX math nodes LAST（按需加载，加载完成前公式显示为原文）
const BASE_REHYPE_PLUGINS: any[] = [
  rehypeRaw,
  rehypeKatexFix,
  rehypeLocalImageSrc,
  [rehypeSanitize, SANITIZE_SCHEMA],
  rehypeHighlight,
];

/** 文字的显示宽度：中日韩等全角字符按 2 计，其余按 1 计 */
function displayWidth(text: string): number {
  let width = 0;
  for (const ch of text.trim()) {
    width += /[\u2E80-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF\uFF00-\uFFEF]/.test(ch) ? 2 : 1;
  }
  return width;
}

/**
 * Markdown 表格：表头与单元格默认居中；某一列正文普遍较长（如“说明”列）时，该列单元格改为居左。
 * 渲染后按列测量文字宽度，给长文字列的单元格加 md-cell-left。
 */
function MdTable({ children }: { children?: ReactNode }) {
  const ref = useRef<HTMLTableElement>(null);
  useLayoutEffect(() => {
    const table = ref.current;
    if (!table) return;
    const rows = Array.from(table.tBodies).flatMap((body) => Array.from(body.rows));
    const widths: number[][] = [];
    for (const row of rows) {
      Array.from(row.cells).forEach((cell, i) => {
        (widths[i] ??= []).push(displayWidth(cell.textContent || ''));
      });
    }
    const leftCols = new Set<number>();
    widths.forEach((col, i) => {
      const avg = col.reduce((sum, w) => sum + w, 0) / col.length;
      if (avg >= 16 || Math.max(...col) >= 30) leftCols.add(i);
    });
    for (const row of rows) {
      Array.from(row.cells).forEach((cell, i) => {
        cell.classList.toggle('md-cell-left', leftCols.has(i));
      });
    }
  });
  return (
    <div className="md-table-wrap">
      <table ref={ref} className="md-table">{children}</table>
    </div>
  );
}

/** Error boundary scoped to a single markdown block.
 *  A malformed message (e.g. truncated table from rate-limit) crashes only
 *  its own bubble, not the entire app. */
class MarkdownErrorBoundary extends React.Component<
  { children: ReactNode; fallback: string },
  { hasError: boolean }
> {
  constructor(props: { children: ReactNode; fallback: string }) {
    super(props);
    this.state = { hasError: false };
  }
  static getDerivedStateFromError() {
    return { hasError: true };
  }
  componentDidCatch(error: Error) {
    console.warn('[MarkdownRenderer] render failed, falling back to plain text:', error.message);
  }
  render() {
    if (this.state.hasError) {
      return (
        <pre className="whitespace-pre-wrap break-words text-xs text-text-secondary">
          {this.props.fallback}
        </pre>
      );
    }
    return this.props.children;
  }
}

/**
 * 行内代码里的文件路径，渲染成可点击的文件链接。
 * 只有文件名、而项目根目录里没有这个文件时（例如 Claude 说的是临时目录里的文件）显示成灰色，不可点击。
 * 其余路径查一下是否存在：不存在（比如“计划会写到 xxx”）时弱化显示，点击先重新确认。
 * 单独做成组件、自己订阅目录树：目录树刷新时只重绘链接本身，不重建整条消息的 Markdown。
 */
function InlineFileChip({ path, line, base, copyText }: { path: string; line?: number; base: string; copyText: string }) {
  const t = useT();
  const missing = useFileStore((s) => isBareFileMissing(path, base, { rootPath: s.rootPath, nodes: s.tree }));
  const resolved = resolveSessionPath(path, base);
  const exists = usePathExists(missing ? null : resolved);
  const fileName = (path.split(/[\\/]/).pop() || path) + (line ? `:${line}` : '');

  if (missing) {
    return (
      <span
        className="inline-flex max-w-full items-center gap-1 px-1.5 py-0.5 mx-0.5
          bg-bg-secondary border border-border-subtle rounded-md
          text-xs text-text-muted font-medium cursor-default
          align-baseline leading-normal whitespace-nowrap"
        title={`${fileName}\n${t('md.fileNotInProject')}`}
        data-copy-text={copyText}
      >
        <span className="text-[10px] opacity-60">📄</span>
        <span className="min-w-0 truncate">{fileName}</span>
      </span>
    );
  }

  return (
    <button
      onClick={(e) => {
        const external = (e.ctrlKey || e.metaKey) && useSettingsStore.getState().ctrlClickOpenExternally && isLocalSessionFile(resolved);
        const open = () => {
          if (external) bridge.openWithDefaultApp(resolved);
          else useFileStore.getState().selectFile(resolved);
        };
        if (exists) open();
        else void openIfExists(resolved, open);
      }}
      onContextMenu={(e) => handleFileLinkContextMenu(e, resolved)}
      className={`inline-flex max-w-full items-center gap-1 px-1.5 py-0.5 mx-0.5
        bg-accent/10 border border-accent/25 rounded-md
        text-xs text-accent font-medium cursor-pointer
        hover:bg-accent/20 hover:border-accent/40
        transition-all duration-150 select-none
        align-baseline leading-normal whitespace-nowrap ${exists ? '' : MISSING_PATH_CLASS}`}
      title={exists ? resolved : `${resolved}\n${t('md.pathNotYetExist')}`}
      data-copy-text={copyText}
    >
      <span className="text-[10px]">📄</span>
      <span className="min-w-0 truncate">{fileName}</span>
    </button>
  );
}

/** 不算「标了语言」的代码块语言名：没写语言或写的是纯文本 */
const PLAIN_LANGS = new Set(['', 'text', 'txt', 'plain', 'plaintext']);

type PathListItem = PathListLine & { resolved: string };

/**
 * 代码块是不是本机的纯路径清单：没标语言（或标的纯文本），每行都是本机绝对路径。
 * 是则返回各行（含解析后的路径），否则 null。远程会话里的路径不处理。
 */
function toPathList(codeText: string, lang: string, base: string): PathListItem[] | null {
  if (!PLAIN_LANGS.has(lang)) return null;
  const parsed = parsePathListBlock(codeText);
  if (!parsed) return null;
  const lines = parsed.map((l) => ({ ...l, resolved: resolveSessionPath(l.path, base) }));
  return lines.every((l) => isLocalSessionFile(l.resolved)) ? lines : null;
}

/**
 * 纯路径清单的代码块：文字和整块复制照旧，
 * 每行悬停时行尾出现预览 / 打开按钮，右键弹出文件链接菜单（复制路径、另存为等）。
 */
function PathListBlock({ codeText, lines }: { codeText: string; lines: PathListItem[] }) {
  return (
    <div className="relative group my-3">
      <CopyButton text={codeText} />
      <pre className="bg-bg-secondary rounded-xl p-4 border border-border-subtle overflow-x-auto">
        <code>
          {lines.map((l, i) => <PathListRow key={i} line={l} />)}
        </code>
      </pre>
    </div>
  );
}

/** 纯路径清单的一行：路径不存在时文字变淡、按钮改成虚线，点击先重新确认 */
function PathListRow({ line: l }: { line: PathListItem }) {
  const t = useT();
  const exists = usePathExists(l.resolved);

  const onOpen = (e: React.MouseEvent) => {
    e.stopPropagation();
    const external = (e.ctrlKey || e.metaKey) && useSettingsStore.getState().ctrlClickOpenExternally;
    const open = () => {
      if (l.kind === 'dir') {
        bridge.openDirectory(l.resolved).catch((err) => showToast(String(err), 'error'));
      } else if (external) {
        bridge.openWithDefaultApp(l.resolved);
      } else {
        useFileStore.getState().selectFile(l.resolved);
      }
    };
    if (exists) open();
    else void openIfExists(l.resolved, open);
  };

  return (
    <div
      className="group/line flex items-center gap-2 -mx-1.5 px-1.5 rounded
        hover:bg-accent/10 transition-colors duration-150"
      onContextMenu={(e) => handleFileLinkContextMenu(e, l.resolved, l.kind === 'dir')}
      title={`${l.path}\n${exists ? t('md.pathLineHint') : t('md.pathNotYetExist')}`}
    >
      <span className={`whitespace-pre ${exists ? '' : 'opacity-55'}`}>{l.path}</span>
      <button
        onClick={onOpen}
        className={`flex-shrink-0 px-1.5 rounded text-[10px] font-sans leading-5
          text-accent bg-accent/10 border border-accent/25 cursor-pointer select-none
          opacity-0 group-hover/line:opacity-100 hover:bg-accent/20 transition-opacity
          ${exists ? '' : 'border-dashed'}`}
      >
        {l.kind === 'dir' ? t('files.openInFileManager') : t('files.preview')}
      </button>
    </div>
  );
}

export const MarkdownRenderer = memo(function MarkdownRenderer({ content, className, basePath }: Props) {
  const t = useT();
  const workingDirectory = useSettingsStore((s) => s.workingDirectory);
  const resolveBase = basePath || workingDirectory || '';
  const [remarkPlugins, setRemarkPlugins] = useState<RemarkPlugin[]>(() => cachedRemarkPlugins ?? EMPTY_REMARK_PLUGINS);

  useEffect(() => {
    if (cachedRemarkPlugins !== null) return;

    let cancelled = false;
    loadRemarkPlugins().then((plugins) => {
      if (!cancelled) setRemarkPlugins(plugins);
    });

    return () => {
      cancelled = true;
    };
  }, []);

  // Pre-process: wrap bare file paths in backticks so `code` handler makes them clickable
  const processedContent = useMemo(() => wrapBareFilePaths(content), [content]);

  const needsMath = mayContainMath(processedContent);
  const [katexPlugins, setKatexPlugins] = useState<any[] | null>(() => cachedKatexPlugins);
  useEffect(() => {
    if (!needsMath || katexPlugins) return;
    let cancelled = false;
    loadKatexPlugins().then((plugins) => {
      if (!cancelled && plugins) setKatexPlugins(plugins);
    });
    return () => {
      cancelled = true;
    };
  }, [needsMath, katexPlugins]);
  const rehypePlugins = katexPlugins ?? BASE_REHYPE_PLUGINS;

  // 脚注区标题与返回箭头的文字
  const remarkRehypeOptions = useMemo(() => ({
    footnoteLabel: t('md.footnotes'),
    footnoteBackLabel: t('md.footnoteBack'),
  }), [t]);

  // Stable components object — only recreated if `t` or resolveBase changes
  const components = useMemo(() => ({
    // 表格样式见 App.css 的 .md-table。th / td 不接收 Markdown 的列对齐（:--- 等），统一由 MdTable 决定
    table: ({ children }: { children?: ReactNode }) => <MdTable>{children}</MdTable>,
    th: ({ children }: { children?: ReactNode }) => <th>{children}</th>,
    td: ({ children }: { children?: ReactNode }) => <td>{children}</td>,
    a: ({ href, children }: { href?: string; children?: ReactNode }) => {
      // Detect false-positive autolinks: remark-gfm treats file-like text
      // (e.g. AGENTS.md, config.rs) as URLs because some extensions are
      // valid TLDs (.md = Moldova, .rs = Serbia, .sh = St. Helena, etc.)
      const childText = typeof children === 'string' ? children : '';
      const FILE_EXT_RE = /\.(md|txt|json|ts|tsx|js|jsx|py|rs|go|toml|yaml|yml|html|css|sh|log|env|cfg|ini|xml|csv|sql|lock|swift|kt|java|c|h|cpp|hpp|rb|lua|zig|vue|svelte)$/i;
      if (
        href &&
        FILE_EXT_RE.test(childText) &&
        (href === `http://${childText}` || href === `https://${childText}`)
      ) {
        return <code className="rounded bg-black/[0.06] px-1 py-0.5 text-[0.9em] dark:bg-white/[0.08]">{children}</code>;
      }

      // 页内锚点（脚注编号与脚注末尾的返回箭头）：在本条消息内滚动到目标并短暂高亮，不当作外部链接打开。
      // sanitize 会给 id 加 user-content- 前缀，两种写法都试一下
      if (href?.startsWith('#')) {
        return (
          <a
            href={href}
            onClick={(e) => {
              e.preventDefault();
              const id = decodeURIComponent(href.slice(1));
              const root = e.currentTarget.closest('.prose');
              const target = root?.querySelector(`[id="${CSS.escape(id)}"]`)
                || root?.querySelector(`[id="${CSS.escape(`user-content-${id}`)}"]`);
              if (!target) return;
              target.scrollIntoView({ behavior: 'smooth', block: 'center' });
              target.classList.add('md-footnote-flash');
              window.setTimeout(() => target.classList.remove('md-footnote-flash'), 1200);
            }}
            className="text-accent cursor-pointer no-underline hover:underline"
          >
            {children}
          </a>
        );
      }

      return (
        <a
          href={href}
          onClick={(e) => {
            e.preventDefault();
            if (href) openUrl(href);
          }}
          className="text-accent hover:underline inline-flex items-center
            gap-0.5 cursor-pointer"
          title={href}
        >
          {children}
          <svg width="10" height="10" viewBox="0 0 12 12" fill="none"
            stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"
            className="flex-shrink-0 opacity-60">
            <path d="M4.5 1.5h6v6M10.5 1.5L4 8" />
          </svg>
        </a>
      );
    },
    img: ({ src, alt }: { src?: string; alt?: string }) => {
      // Resolve relative paths against the working directory
      let resolvedSrc = src || '';
      if (
        resolvedSrc &&
        !resolvedSrc.startsWith('file://') &&
        !resolvedSrc.startsWith('/') &&
        !resolvedSrc.startsWith('data:') &&
        !resolvedSrc.startsWith('http://') &&
        !resolvedSrc.startsWith('https://') &&
        !/^[A-Za-z]:[/\\]/.test(resolvedSrc) &&
        resolveBase
      ) {
        const base = resolveBase.endsWith('/') ? resolveBase : resolveBase + '/';
        resolvedSrc = `${base}${resolvedSrc}`;
      }

      // Local files: load via Rust base64 bridge (file:// URLs don't work in Tauri webview)
      if (isLocalPath(resolvedSrc)) {
        return <AsyncImage src={resolvedSrc} alt={alt || undefined} />;
      }

      // Remote URLs & data URIs: render directly
      return (
      <div className="my-3 rounded-xl overflow-hidden border border-border-subtle
        shadow-sm inline-block max-w-full">
        <img
          src={resolvedSrc}
          alt={alt || ''}
          className="max-w-full max-h-96 object-contain cursor-zoom-in"
          onClick={() => {
            if (!resolvedSrc) return;
            if (resolvedSrc.startsWith('data:')) {
              useLightboxStore.getState().open(resolvedSrc, undefined, alt);
            } else {
              openUrl(resolvedSrc);
            }
          }}
          onError={(e) => {
            const el = e.currentTarget;
            el.style.display = 'none';
            const placeholder = el.nextElementSibling;
            if (placeholder) (placeholder as HTMLElement).style.display = 'flex';
          }}
        />
        <div className="hidden items-center justify-center gap-2 py-6 px-4
          text-xs text-text-muted bg-bg-secondary">
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none"
            stroke="currentColor" strokeWidth="1.5">
            <rect x="1" y="2" width="14" height="12" rx="2" />
            <circle cx="5" cy="6" r="1.5" />
            <path d="M1 11l4-4 3 3 2-2 5 5" />
          </svg>
          {t('msg.imgError')}
        </div>
        {alt && (
          <div className="px-3 py-1.5 text-xs text-text-muted bg-bg-secondary
            border-t border-border-subtle">
            {alt}
          </div>
        )}
      </div>
      );
    },
    pre: ({ children }: { children?: ReactNode }) => {
      const codeText = extractText(children);
      // 纯路径清单：每行可预览 / 打开、右键有菜单
      const codeClass: string = (React.isValidElement(children) && (children.props as { className?: string }).className) || '';
      const lang = codeClass.match(/language-([\w+-]+)/)?.[1]?.toLowerCase() ?? '';
      const pathList = toPathList(codeText, lang, resolveBase);
      if (pathList) return <PathListBlock codeText={codeText} lines={pathList} />;
      return (
        <div className="relative group my-3">
          <CopyButton text={codeText} />
          <pre className="bg-bg-secondary rounded-xl p-4
            border border-border-subtle overflow-x-auto">
            {children}
          </pre>
        </div>
      );
    },
    code: ({ children, className }: { children?: ReactNode; className?: string }) => {
      // Fenced code blocks (language-xxx) — don't intercept, let <pre> handle them
      if (className) return <code className={className}>{children}</code>;

      const text = extractText(children).trim();
      const filePath = parseInlineFilePath(text);
      if (filePath) {
        return <InlineFileChip path={filePath.path} line={filePath.line} base={resolveBase} copyText={text} />;
      }
      // 本机目录路径：点击在资源管理器中打开（远程会话里的路径在远端，不处理）
      const dirPath = parseInlineDirPath(text);
      if (dirPath) {
        const resolved = resolveSessionPath(dirPath, resolveBase);
        if (isLocalSessionFile(resolved)) return <InlineDirChip path={resolved} copyText={text} />;
      }
      return <code>{children}</code>;
    },
  }), [t, resolveBase]);

  return (
    <div className={`prose prose-sm max-w-none
      prose-code:bg-bg-secondary prose-code:px-1.5 prose-code:py-0.5
      prose-code:rounded-md prose-code:text-sm prose-code:text-accent
      prose-pre:bg-bg-secondary prose-pre:rounded-xl prose-pre:p-4
      prose-pre:border prose-pre:border-border-subtle
      prose-headings:text-text-primary prose-a:text-accent
      prose-strong:text-text-primary ${className || ''}`}>
      <MarkdownErrorBoundary fallback={content}>
        <Markdown
          remarkPlugins={remarkPlugins}
          rehypePlugins={rehypePlugins}
          remarkRehypeOptions={remarkRehypeOptions}
          urlTransform={urlTransform}
          components={components}
        >
          {processedContent}
        </Markdown>
      </MarkdownErrorBoundary>
    </div>
  );
});
