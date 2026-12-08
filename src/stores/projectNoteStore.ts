// 项目备注：在会话列表里替换项目的文件夹名显示。
// 存在各主机自己的 CLI 配置目录（claudedeck_project_notes.json）：本机项目读写本机的文件，
// 远程项目经 ssh 读写远端的文件，远程主机是源端，连到同一台主机的客户端看到同一份备注。
// localStorage 只做启动时的快速缓存；没能写回远端的改动记下来，下次拉取前补推。
import { create } from 'zustand';
import { bridge } from '../lib/tauri-bridge';
import { showToast } from '../components/shared/Toast';
import { t } from '../lib/i18n';

const CACHE_KEY = 'claudedeck_project_notes';
const PENDING_KEY = 'claudedeck_pending_project_notes';
/** 本机项目在缓存和待推名单里的主机键 */
const LOCAL = '';

type NoteMap = Record<string, string>;
/** 主机 id（本机为空字符串）→ 路径键 → 备注 */
type NotesByHost = Record<string, NoteMap>;

/** 解析项目路径：ssh://<主机>/<远端路径> 拆成主机和远端路径，本机路径主机为空 */
function splitProjectPath(projectPath: string): { host: string; path: string } {
  const m = projectPath.match(/^ssh:\/\/([^/]+)\/(.*)$/);
  return m ? { host: m[1], path: m[2] } : { host: LOCAL, path: projectPath };
}

/**
 * 备注文件里的路径键：斜杠统一为 /、去掉末尾斜杠、转小写（只支持 Windows，路径不区分大小写）。
 * 本机和远程用同一套换算，远程主机就是本机时两边的键一致。
 */
export function projectNoteKey(path: string): string {
  return path.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

/** 从备注表里取项目的备注；没有时返回空字符串 */
export function noteFor(notes: NotesByHost, projectPath: string): string {
  const { host, path } = splitProjectPath(projectPath);
  return notes[host]?.[projectNoteKey(path)] ?? '';
}

function readJson<T>(key: string, fallback: T): T {
  try {
    return JSON.parse(localStorage.getItem(key) || '') as T;
  } catch {
    return fallback;
  }
}

function writeJson(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // 本地存储不可用时只影响启动时的缓存
  }
}

/** 记下没写回去的改动（多窗口共用，每次现读现写） */
function markPending(host: string, key: string, note: string) {
  const pending = readJson<NotesByHost>(PENDING_KEY, {});
  pending[host] = { ...pending[host], [key]: note };
  writeJson(PENDING_KEY, pending);
}

/** 推送成功后清掉；推送期间又改过的（值不同）留着下次再推 */
function clearPending(host: string, pushed: NoteMap) {
  const pending = readJson<NotesByHost>(PENDING_KEY, {});
  const entries = pending[host];
  if (!entries) return;
  for (const [key, note] of Object.entries(pushed)) {
    if (entries[key] === note) delete entries[key];
  }
  if (Object.keys(entries).length === 0) delete pending[host];
  writeJson(PENDING_KEY, pending);
}

function pushPatch(host: string, patch: NoteMap): Promise<void> {
  return host === LOCAL ? bridge.mergeProjectNotes(patch) : bridge.mergeRemoteProjectNotes(host, patch);
}

interface ProjectNoteState {
  notes: NotesByHost;
  /** 项目的备注；没有时返回空字符串 */
  getNote: (projectPath: string) => string;
  /** 设置备注，空字符串表示删除 */
  setNote: (projectPath: string, note: string) => Promise<void>;
  /** 重新读取本机的备注文件（启动、窗口重新获得焦点时） */
  loadLocal: () => Promise<void>;
  /** 拉取这些远程主机的备注文件（刷新远程列表时）；先补推上次没推上去的 */
  loadRemote: (hostIds: string[]) => Promise<void>;
}

export const useProjectNoteStore = create<ProjectNoteState>()((set, get) => {
  const replaceHost = (host: string, map: NoteMap) => {
    // 还没推上去的改动以本机为准，不让源端的旧值盖回去
    const pending = readJson<NotesByHost>(PENDING_KEY, {})[host] ?? {};
    const merged = { ...map };
    for (const [key, note] of Object.entries(pending)) {
      if (note) merged[key] = note;
      else delete merged[key];
    }
    const notes = { ...get().notes, [host]: merged };
    writeJson(CACHE_KEY, notes);
    set({ notes });
  };

  const flushPending = async (host: string) => {
    const patch = readJson<NotesByHost>(PENDING_KEY, {})[host];
    if (!patch || Object.keys(patch).length === 0) return;
    await pushPatch(host, patch);
    clearPending(host, patch);
  };

  return {
    notes: readJson<NotesByHost>(CACHE_KEY, {}),

    getNote: (projectPath) => noteFor(get().notes, projectPath),

    setNote: async (projectPath, rawNote) => {
      const note = rawNote.trim();
      const { host, path } = splitProjectPath(projectPath);
      const key = projectNoteKey(path);
      if ((get().notes[host]?.[key] ?? '') === note) return;
      const hostNotes = { ...get().notes[host] };
      if (note) hostNotes[key] = note;
      else delete hostNotes[key];
      const notes = { ...get().notes, [host]: hostNotes };
      writeJson(CACHE_KEY, notes);
      set({ notes });
      // 先记下待推再推：推送途中退出应用，下次也会补推
      markPending(host, key, note);
      try {
        await pushPatch(host, { [key]: note });
        clearPending(host, { [key]: note });
      } catch (err) {
        showToast(
          t('conv.projectNoteSyncFailed').replace('{host}', host || t('conv.localHost')).replace('{error}', String(err)),
          'error',
        );
      }
    },

    loadLocal: async () => {
      try {
        await flushPending(LOCAL).catch(() => {});
        replaceHost(LOCAL, (await bridge.loadProjectNotes()) ?? {});
      } catch {
        // 读不到时沿用缓存
      }
    },

    loadRemote: async (hostIds) => {
      await Promise.allSettled(hostIds.map(async (host) => {
        await flushPending(host).catch(() => {});
        replaceHost(host, (await bridge.loadRemoteProjectNotes(host)) ?? {});
      }));
    },
  };
});
