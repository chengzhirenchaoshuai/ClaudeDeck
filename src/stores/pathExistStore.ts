/**
 * 会话消息里文件链接指向的路径是否存在（本机与远程 ssh:// 路径都支持）。
 *
 * - 链接渲染时登记路径，50ms 内登记的合并成一次后端查询（远程按主机各走一次 ssh）
 * - 查询结果回来之前、查询失败时都视为存在：界面照常显示成链接，宁可漏标也不误标
 * - 会改文件的工具执行完、窗口重新获得焦点、本机文件监听报告新建/删除时，重新确认
 *   标成不存在的路径，文件生成后链接自动恢复可点击
 */
import { create } from 'zustand';
import { useEffect } from 'react';
import { bridge, onFileChange } from '../lib/tauri-bridge';
import { comparablePath } from '../lib/path-compare';

/** 缓存键：统一正斜杠、去掉末尾斜杠；Linux 远端区分大小写，其余忽略大小写（见 comparablePath） */
export function pathKey(path: string): string {
  return comparablePath(path);
}

interface PathExistState {
  /** 缓存键 → 是否存在；没有记录表示还没查过 */
  exists: Record<string, boolean>;
}

export const usePathExistStore = create<PathExistState>(() => ({ exists: {} }));

/** 缓存键 → 查询时用的原始路径 */
const originals = new Map<string, string>();
/** 等待合并查询的缓存键 */
const queued = new Set<string>();
/** 正在查询中的缓存键，避免重复查询 */
const inflight = new Set<string>();
let flushTimer: ReturnType<typeof setTimeout> | null = null;

async function flush() {
  flushTimer = null;
  const keys = [...queued].filter((k) => !inflight.has(k));
  queued.clear();
  if (keys.length === 0) return;
  keys.forEach((k) => inflight.add(k));
  try {
    const flags = await bridge.pathsExist(keys.map((k) => originals.get(k) ?? k));
    const patch: Record<string, boolean> = {};
    keys.forEach((k, i) => { patch[k] = flags[i] ?? true; });
    usePathExistStore.setState((s) => ({ exists: { ...s.exists, ...patch } }));
  } catch {
    // 查询失败不标记：保持“视为存在”
  } finally {
    keys.forEach((k) => inflight.delete(k));
  }
}

function enqueue(key: string) {
  queued.add(key);
  if (!flushTimer) flushTimer = setTimeout(flush, 50);
}

let listenersReady = false;
/** 第一次登记路径时挂上监听：窗口重新获得焦点时重查，本机文件监听报告新建/删除时更新 */
function ensureListeners() {
  if (listenersReady || typeof window === 'undefined') return;
  listenersReady = true;
  window.addEventListener('focus', recheckMissingPaths);
  onFileChange((event) => {
    if (event.kind !== 'created' && event.kind !== 'removed') return;
    for (const p of event.paths) notePathChanged(p, event.kind);
  }).catch(() => {});
}

/** 登记一个路径：还没查过时排队查询 */
export function requestPathExist(path: string) {
  ensureListeners();
  const key = pathKey(path);
  if (!originals.has(key)) originals.set(key, path);
  if (key in usePathExistStore.getState().exists || inflight.has(key)) return;
  enqueue(key);
}

/** 直接查一次（点击不存在的链接时用），返回最新结果；查询失败返回 true */
export async function checkPathNow(path: string): Promise<boolean> {
  const key = pathKey(path);
  try {
    const [exists] = await bridge.pathsExist([path]);
    const value = exists ?? true;
    usePathExistStore.setState((s) => ({ exists: { ...s.exists, [key]: value } }));
    return value;
  } catch {
    return true;
  }
}

/** 重新确认所有标成不存在的路径 */
export function recheckMissingPaths() {
  const { exists } = usePathExistStore.getState();
  for (const [key, value] of Object.entries(exists)) {
    if (!value) enqueue(key);
  }
}

let recheckTimer: ReturnType<typeof setTimeout> | null = null;
/** 防抖地重新确认（并行工具连续完成时合并成一次） */
export function scheduleRecheckMissingPaths() {
  if (recheckTimer) return;
  recheckTimer = setTimeout(() => {
    recheckTimer = null;
    recheckMissingPaths();
  }, 300);
}

/** 本机文件监听报告的新建/删除：只更新已经查过的路径，没查过的不必记 */
export function notePathChanged(path: string, kind: string) {
  const key = pathKey(path);
  const { exists } = usePathExistStore.getState();
  if (!(key in exists)) return;
  if (kind === 'created' && !exists[key]) {
    usePathExistStore.setState((s) => ({ exists: { ...s.exists, [key]: true } }));
  } else if (kind === 'removed' && exists[key]) {
    // 删除事件也可能是重命名、原子写入的中间态，重新查一次再定
    enqueue(key);
  }
}

/**
 * 路径是否存在：false 表示确认不存在；查询前、查询失败时为 true。
 * path 为空时不查询，直接返回 true。
 */
export function usePathExists(path: string | null | undefined): boolean {
  useEffect(() => {
    if (path) requestPathExist(path);
  }, [path]);
  return usePathExistStore((s) => (path ? s.exists[pathKey(path)] !== false : true));
}

/** 仅供测试：清空缓存与队列 */
export function __resetPathExistForTest() {
  originals.clear();
  queued.clear();
  inflight.clear();
  if (flushTimer) clearTimeout(flushTimer);
  if (recheckTimer) clearTimeout(recheckTimer);
  flushTimer = null;
  recheckTimer = null;
  usePathExistStore.setState({ exists: {} });
}
