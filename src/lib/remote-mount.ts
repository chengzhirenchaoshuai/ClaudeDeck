import type { PathMount } from './tauri-bridge';

/**
 * 远程主机的目录映射（本机目录已挂进远端，如 Docker 容器的挂载），规则与后端 remote_mount.rs 一致：
 * 本机路径和 Windows 远端路径不区分大小写，Linux 远端路径区分；多条命中取最长前缀；
 * 剩余部分含 `..` 不映射。
 * 标了 linkOnly 的映射，本机目录在别的电脑上：只用于把会话里的路径换算成远端路径，不换算回本机。
 */

/** 统一成正斜杠、去掉末尾斜杠（盘符根目录 C:/ 保留斜杠） */
function norm(p: string): string {
  const s = p.trim().replace(/\\/g, '/');
  if (/^[a-zA-Z]:\/?$/.test(s)) return `${s.slice(0, 2)}/`;
  return s.replace(/\/+$/, '');
}

/** p 在目录 dir 之内时返回剩余部分（不带开头斜杠，等于 dir 时为空串），否则返回 null */
function stripDir(p: string, dir: string, ignoreCase: boolean): string | null {
  const a = ignoreCase ? p.toLowerCase() : p;
  const b = ignoreCase ? dir.toLowerCase() : dir;
  if (a === b) return '';
  const prefix = b.endsWith('/') ? b : `${b}/`;
  if (!a.startsWith(prefix)) return null;
  const rest = p.slice(prefix.length);
  if (rest.split('/').some((seg) => seg === '..')) return null;
  return rest;
}

function join(dir: string, rest: string): string {
  if (!rest) return dir;
  return dir.endsWith('/') ? `${dir}${rest}` : `${dir}/${rest}`;
}

/** 这台电脑上真有本机目录的映射（填完整、没标 linkOnly）：选本机文件夹时用 */
export function localMounts(mounts: PathMount[] | null | undefined): PathMount[] {
  return (mounts ?? []).filter((m) => m.local && m.remote && !m.linkOnly);
}

/** 本机路径 → 远端原生路径（正斜杠）；不在任何映射里返回 null */
export function localToRemote(mounts: PathMount[] | null | undefined, localPath: string): string | null {
  const p = norm(localPath);
  let best: { len: number; remote: string } | null = null;
  for (const m of mounts ?? []) {
    const local = norm(m.local);
    if (!local || !m.remote.trim()) continue;
    const rest = stripDir(p, local, true);
    if (rest === null) continue;
    if (!best || local.length > best.len) best = { len: local.length, remote: join(norm(m.remote), rest) };
  }
  return best?.remote ?? null;
}

/** 远端原生路径（C:/a 或 /a）→ 本机路径（反斜杠）；不在任何映射里、或映射标了 linkOnly 时返回 null */
export function remoteToLocal(
  mounts: PathMount[] | null | undefined,
  remotePath: string,
  linux: boolean,
): string | null {
  const p = norm(remotePath);
  let best: { len: number; local: string; linkOnly?: boolean } | null = null;
  for (const m of mounts ?? []) {
    const remote = norm(m.remote);
    if (!remote || !m.local.trim()) continue;
    const rest = stripDir(p, remote, !linux);
    if (rest === null) continue;
    if (!best || remote.length > best.len) best = { len: remote.length, local: join(norm(m.local), rest), linkOnly: m.linkOnly };
  }
  return best && !best.linkOnly ? best.local.replace(/\//g, '\\') : null;
}
