/**
 * 会话消息里的文件路径：识别哪些行内代码是文件路径（渲染成可点击的文件链接），
 * 以及点击后实际要读取的路径。助手消息（MarkdownRenderer）和用户消息（UserMessage）共用。
 */
import { isLinuxHost, mapDrivePath, remoteHostOf, toSessionFilePath } from './remote';

/** 已知的代码 / 配置 / 文档类扩展名：相对路径和裸文件名只在扩展名属于这些时才算文件 */
export const KNOWN_FILE_EXTENSIONS = new Set([
  'md', 'mdx', 'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'json', 'jsonl',
  'toml', 'yaml', 'yml', 'py', 'pyi', 'rs', 'go', 'html', 'htm', 'css',
  'scss', 'sass', 'less', 'vue', 'svelte', 'sh', 'bash', 'zsh', 'fish',
  'env', 'conf', 'cfg', 'ini', 'xml', 'sql', 'graphql', 'gql', 'proto',
  'lock', 'log', 'txt', 'csv', 'tsv', 'rb', 'php', 'java', 'kt', 'kts', 'swift', 'c',
  'cpp', 'h', 'hpp', 'cs', 'r', 'lua', 'zig', 'ex', 'exs', 'erl', 'ml',
  'mli', 'tf', 'hcl', 'dockerfile', 'makefile', 'png', 'jpg', 'jpeg',
  'gif', 'svg', 'webp', 'ico', 'wasm', 'map', 'ps1', 'bat', 'cmd',
  'gradle', 'dart', 'scala', 'pdf', 'csproj', 'sln', 'vbs',
]);

/** 路径里允许的字符：字母（含中文等）、数字、下划线和 . @ + - 以及两种分隔符 */
const PATH_BODY = /^[\p{L}\p{N}_.@+\-/\\]+$/u;
/**
 * 带盘符的绝对路径额外允许文件名里常见的括号和符号（如 “通信矩阵（for DRS）01.md”、
 * “Program Files (x86)”）。相对路径不放开，否则 fn(a.ts) 这类代码会被当成文件。
 * Windows 文件名不允许的 < > : " | ? * 仍然排除。
 */
const ABS_PATH_BODY = /^[\p{L}\p{N}\p{M}_.@+\-/\\()（）[\]【】《》「」{}、，,·&'#~=!$%]+$/u;
/** 结尾的行号：a.ts:12、a.ts:12-30、a.ts:12:5 */
const LINE_SUFFIX = /:(\d+)(?:[-:]\d+)?$/;

export interface InlineFilePath {
  /** 去掉行号后的路径（原样，未解析） */
  path: string;
  line?: number;
}

/**
 * 判断一段行内代码是不是文件路径。
 * - 绝对路径（C:\x、C:/x、/x、/f/x）、./ ../ 开头：扩展名任意
 * - 其余相对路径和裸文件名：扩展名须是已知类型，避免把 a.b、v1.2 之类误认成文件
 */
export function parseInlineFilePath(text: string): InlineFilePath | null {
  let s = text.trim().replace(/^(["'])(.*)\1$/, '$2');
  if (!s || s.length > 400 || s.includes('://')) return null;
  let line: number | undefined;
  const lineMatch = s.match(LINE_SUFFIX);
  if (lineMatch && !/^[a-zA-Z]:\d/.test(s)) {
    line = Number(lineMatch[1]);
    s = s.slice(0, lineMatch.index);
  }
  // 带盘符的绝对路径允许空格（文件夹、文件名常带空格）；相对路径不放开，否则 cat a.md 这类命令会被当成文件。
  // 排除 C:\python.exe run.py、C:\a.exe --x 这类命令行：空格前已出现扩展名，或空格后是选项
  const body = s.replace(/^[a-zA-Z]:/, '');
  const drive = /^[a-zA-Z]:[\\/]/.test(s);
  const spaced = drive && !/\.[a-zA-Z0-9]{1,10} |(^| )-/.test(body);
  if (!(drive ? ABS_PATH_BODY : PATH_BODY).test(spaced ? body.replace(/ /g, '_') : body)) return null;
  const name = s.split(/[\\/]/).pop() ?? '';
  const dot = name.lastIndexOf('.');
  if (dot <= 0 || dot === name.length - 1) return null;
  const ext = name.slice(dot + 1).toLowerCase();
  // 扩展名至少含一个字母：排除 1.2.3 这类版本号
  if (!/^[a-z0-9]{1,10}$/.test(ext) || !/[a-z]/.test(ext)) return null;
  const absolute = /^[a-zA-Z]:[\\/]/.test(s) || s.startsWith('/') || /^\.\.?[\\/]/.test(s);
  if (!absolute && !KNOWN_FILE_EXTENSIONS.has(ext)) return null;
  return { path: s, line };
}

/**
 * 判断一段行内代码是不是目录路径（渲染成可点击打开目录的链接）。
 * 只认带盘符的绝对路径（C:\x、C:/x）和 Git Bash 风格的 /f/x：
 * 以斜杠结尾的一定是目录；不以斜杠结尾时，最后一段没有扩展名才算（有扩展名的交给 parseInlineFilePath）。
 */
export function parseInlineDirPath(text: string): string | null {
  const s = text.trim().replace(/^(["'])(.*)\1$/, '$2');
  if (!s || s.length > 400) return null;
  const m = s.match(/^([a-zA-Z]:|\/[a-zA-Z](?=\/))([\\/].*)?$/);
  if (!m) return null;
  const body = m[2] ?? '';
  // 盘符根目录（C:\）也算；裸盘符（C:）不算
  if (!body) return null;
  // 带盘符的路径允许空格；排除命令行（空格后是选项）
  if (/(^| )-/.test(body) || !ABS_PATH_BODY.test(body.replace(/ /g, '_'))) return null;
  if (/[\\/]$/.test(body)) return s;
  const name = body.split(/[\\/]/).pop() ?? '';
  // .claude、.git 这类以点开头的也是目录
  if (!name || name.slice(1).includes('.')) return null;
  return s;
}

/** 把 a/b/../c、a/./b 规整成 a/c、a/b：本机和远程的读取接口都拒绝含 .. 的路径 */
function normalizeSegments(path: string): string {
  const prefix = path.match(/^(ssh:\/\/[^/]+\/)?([a-zA-Z]:\/|\/)?/)?.[0] ?? '';
  const out: string[] = [];
  for (const seg of path.slice(prefix.length).split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') out.pop();
    else out.push(seg);
  }
  return prefix + out.join('/');
}

/**
 * 点击文件链接时实际读取的路径：
 * - Git Bash 风格的 /f/AI/x 转成 F:/AI/x（本机和 Windows 远端）；Linux 远端上 /f/x 就是真实路径，不转
 * - 相对路径拼到 base（项目目录，远程时为 ssh://主机/...）上
 * - 远程项目里的绝对路径转成 ssh://主机/...（toSessionFilePath）
 */
export function resolveSessionPath(path: string, base: string): string {
  let p = path.replace(/\\/g, '/');
  const msys = p.match(/^\/([a-zA-Z])\/(.*)$/);
  if (msys && !isLinuxHost(remoteHostOf(base))) p = `${msys[1].toUpperCase()}:/${msys[2]}`;
  const absolute = /^[a-zA-Z]:\//.test(p) || p.startsWith('/') || p.startsWith('ssh://');
  if (!absolute && base) p = `${base.replace(/\\/g, '/').replace(/\/+$/, '')}/${p}`;
  return toSessionFilePath(normalizeSegments(p));
}

const normDir = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();

/** 是相对路径（含裸文件名）：不是盘符路径、/ 开头的路径或 ssh:// */
export function isRelativePath(path: string): boolean {
  return !/^[a-zA-Z]:[\\/]/.test(path) && !/^[\\/]/.test(path) && !path.startsWith('ssh://');
}

/** 只有文件名、不带任何目录（CLAUDE.md）：不知道指哪个目录，按 base 拼出来的只是猜测 */
export function isBareFileName(path: string): boolean {
  return !/[\\/]/.test(path);
}

/**
 * Linux 远端会话里出现的 Windows 盘符路径（F:\x\a.md）：说的是别的机器上的文件，
 * 去远端查必然不存在，不能当成会话文件。落在主机目录映射里的除外（能换算成远端路径）。
 */
export function isForeignDrivePath(path: string, base: string): boolean {
  const host = remoteHostOf(base);
  return isLinuxHost(host) && /^[a-zA-Z]:[\\/]/.test(path) && !mapDrivePath(path, host);
}

/**
 * 行内代码里的相对目录：以斜杠结尾、至少两段之一是目录名，如 src/components/、docs\设计\。
 * 不以斜杠结尾的相对路径和普通单词分不开，不认。
 */
export function parseInlineRelativeDirPath(text: string): string | null {
  const s = text.trim().replace(/^(["'])(.*)\1$/, '$2');
  if (!s || s.length > 400 || !/[\\/]$/.test(s) || !isRelativePath(s)) return null;
  const segs = s.replace(/^(\.\.?[\\/])+/, '').split(/[\\/]/).filter(Boolean);
  if (segs.length === 0 || !PATH_BODY.test(s)) return null;
  // 每段至少含一个字母或中文，排除 1/2/ 这种
  if (!segs.every((seg) => /\p{L}/u.test(seg))) return null;
  return s;
}

interface TreeNodeLike {
  name: string;
  path: string;
  is_dir: boolean;
  children: TreeNodeLike[] | null;
}

/** 目录树压平后的 [规范化路径, 原路径, 是否目录]，按树对象缓存，树刷新后自动失效 */
const flatCache = new WeakMap<object, [string, string, boolean][]>();
function flatten(nodes: TreeNodeLike[]): [string, string, boolean][] {
  const cached = flatCache.get(nodes);
  if (cached) return cached;
  const out: [string, string, boolean][] = [];
  const walk = (list: TreeNodeLike[]) => {
    for (const n of list) {
      out.push([normDir(n.path), n.path, n.is_dir]);
      if (n.children) walk(n.children);
    }
  };
  walk(nodes);
  flatCache.set(nodes, out);
  return out;
}

/**
 * 在已加载的目录树里找以这段相对路径结尾的文件（或目录），返回它们的完整路径。
 * 用于相对路径按项目根目录拼出来不存在时兜底：比如 Claude cd 到子目录后说的 src/a.rs、
 * 只给了文件名的 plan.md。开头的 ./ ../ 去掉后再比；按段比较，a.ts 不会匹配 xa.ts。
 * 目录树不是 base 所在项目的（还没加载、或属于别的项目）时返回空。
 */
export function findPathsBySuffix(
  relPath: string,
  kind: 'file' | 'dir',
  base: string,
  tree: { rootPath: string; nodes: TreeNodeLike[] },
): string[] {
  if (!base || !tree.rootPath || tree.nodes.length === 0) return [];
  const root = normDir(tree.rootPath);
  const b = normDir(base);
  if (b !== root && !b.startsWith(root + '/')) return [];
  const suffix = normDir(relPath).replace(/^(\.\.?\/)+/, '');
  if (!suffix || suffix.startsWith('/')) return [];
  const want = kind === 'dir';
  return flatten(tree.nodes)
    .filter(([p, , isDir]) => isDir === want && (p === suffix || p.endsWith('/' + suffix)))
    .map(([, orig]) => orig);
}

export interface PathListLine {
  /** 原样的路径（不含行号） */
  path: string;
  /** 文件还是目录 */
  kind: 'file' | 'dir';
}

/** 纯路径代码块最多认多少行，太长的多半不是交付清单 */
const PATH_LIST_MAX_LINES = 50;

/**
 * 判断代码块是不是「纯路径清单」：每个非空行都是带盘符的本机绝对路径（文件或目录）。
 * 是则逐行返回，否则返回 null。只认盘符路径，/x 这种在远程或 Git Bash 里含义不定，不处理。
 */
export function parsePathListBlock(text: string): PathListLine[] | null {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines.length === 0 || lines.length > PATH_LIST_MAX_LINES) return null;
  const result: PathListLine[] = [];
  for (const line of lines) {
    if (!/^[a-zA-Z]:[\\/]/.test(line)) return null;
    const dir = parseInlineDirPath(line);
    if (dir) {
      result.push({ path: dir, kind: 'dir' });
      continue;
    }
    const file = parseInlineFilePath(line);
    // 带行号的（a.ts:12）是代码引用，不当成交付文件清单
    if (!file || file.line !== undefined) return null;
    result.push({ path: file.path, kind: 'file' });
  }
  return result;
}

/**
 * Pre-process markdown to wrap bare file paths in backticks so the existing
 * `code` component handler can make them clickable.
 *
 * Only processes text outside fenced code blocks and inline code.
 * Matches absolute paths (/..., C:\..., C:/...), relative (./..., ../...), and
 * 至少带一级目录的相对路径（src-tauri/src/lib.rs、crates\a\b.rs）。扩展名须是已知类型（见下方回调）。
 * 正文里的路径各段只认 ASCII：中文紧挨着路径很常见（“修改src/a.ts的…”），放开会把前后文字吞进去；
 * 中文路径需写在反引号里。前一个字符不能是 . ，否则 x.com/a/b.js 这类网址会被截出 com/a/b.js。
 */
const BARE_PATH_RE = /(^|[^`\w:@#/\\.])((?:[a-zA-Z]:[\\/][\w.@+\\/-]+\.\w{1,10}|(?:\/|\.\.?\/)[\w.@/+-]+\.\w{1,10}|\.?[\w@+-][\w.@+-]*[\\/][\w.@\\/+-]+\.\w{1,10}))(?![`\w])/g;
/** 相对路径的第一段像域名（x.com、a.github.io）：多半是没写协议的网址，不当成文件 */
const DOMAIN_LIKE = /^[\w-]+(\.[\w-]+)+$/;

/**
 * 正文里的裸目录路径：只认带盘符、以斜杠结尾的（F:\a\b\），不含空格，
 * 后面紧跟空白、标点或行尾。不以斜杠结尾的在正文里很难和普通文字区分，只在行内代码里识别。
 */
const BARE_DIR_RE = /(^|[^`\w:@#/\\])([a-zA-Z]:[\\/](?:[\p{L}\p{N}_.@+-]+[\\/])*)(?=$|[\s，。、；：！？）》」,;:!?)\]])/gmu;

export function wrapBareFilePaths(content: string): string {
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
        // Markdown 链接目标 [文字](路径) 不处理；普通括号里的 (src/a.ts) 照常识别
        const before = str.slice(Math.max(0, pathStart - 2), pathStart);
        if (before.endsWith('](')) return match;
        const first = path.split(/[\\/]/)[0];
        if (isRelativePath(path) && DOMAIN_LIKE.test(first) && /\.[a-z]{2,}$/i.test(first)) return match;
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
