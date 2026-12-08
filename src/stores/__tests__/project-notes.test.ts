// 项目备注：路径键换算、本机/远程分开存取、写回失败时记下补推，拉取时不被源端旧值盖回
import { beforeEach, describe, expect, it, vi } from 'vitest';

const memoryStorage = () => {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => { m.set(k, v); },
    removeItem: (k: string) => { m.delete(k); },
    clear: () => m.clear(),
  };
};
vi.stubGlobal('localStorage', memoryStorage());
vi.stubGlobal('sessionStorage', memoryStorage());
vi.mock('../../components/shared/Toast', () => ({ showToast: vi.fn() }));

const { bridge } = await import('../../lib/tauri-bridge');
const { useProjectNoteStore, projectNoteKey, noteFor } = await import('../projectNoteStore');

const store = () => useProjectNoteStore.getState();

describe('项目备注', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    (localStorage as unknown as { clear: () => void }).clear();
    useProjectNoteStore.setState({ notes: {} });
  });

  it('路径键：斜杠统一、去掉末尾斜杠、不分大小写', () => {
    expect(projectNoteKey('F:\\AI\\mywork\\GaussDB\\')).toBe('f:/ai/mywork/gaussdb');
    expect(projectNoteKey('F:/AI/mywork/GaussDB')).toBe('f:/ai/mywork/gaussdb');
  });

  it('本机项目写本机文件，远程项目按主机写远端，键用远端路径', async () => {
    const local = vi.spyOn(bridge, 'mergeProjectNotes').mockResolvedValue();
    const remote = vi.spyOn(bridge, 'mergeRemoteProjectNotes').mockResolvedValue();
    await store().setNote(String.raw`F:\AI\GaussDB`, ' 客户A ');
    await store().setNote('ssh://mylocal/F:/AI/GaussDB', '客户B');
    expect(local).toHaveBeenCalledWith({ 'f:/ai/gaussdb': '客户A' });
    expect(remote).toHaveBeenCalledWith('mylocal', { 'f:/ai/gaussdb': '客户B' });
    expect(store().getNote('F:/ai/gaussdb')).toBe('客户A');
    expect(noteFor(store().notes, String.raw`ssh://mylocal/F:\AI\GaussDB`)).toBe('客户B');
    expect(localStorage.getItem('claudedeck_pending_project_notes')).toBe('{}');
  });

  it('清空备注即删除', async () => {
    vi.spyOn(bridge, 'mergeProjectNotes').mockResolvedValue();
    await store().setNote('F:/p', '备注');
    await store().setNote('F:/p', '   ');
    expect(bridge.mergeProjectNotes).toHaveBeenLastCalledWith({ 'f:/p': '' });
    expect(store().getNote('F:/p')).toBe('');
  });

  it('写回远端失败：界面照常显示，下次拉取前补推，且不被远端旧值盖回', async () => {
    const merge = vi.spyOn(bridge, 'mergeRemoteProjectNotes').mockRejectedValueOnce('ssh 断开');
    await store().setNote('ssh://h/F:/p', '新备注');
    expect(store().getNote('ssh://h/F:/p')).toBe('新备注');

    // 补推也失败时：远端还是旧值，界面仍以本机为准
    merge.mockRejectedValueOnce('仍然断开');
    vi.spyOn(bridge, 'loadRemoteProjectNotes').mockResolvedValue({ 'f:/p': '旧备注', 'f:/q': '别处改的' });
    await store().loadRemote(['h']);
    expect(store().getNote('ssh://h/F:/p')).toBe('新备注');
    expect(store().getNote('ssh://h/F:/q')).toBe('别处改的');

    // 连上之后补推成功，待推名单清空
    merge.mockResolvedValue();
    await store().loadRemote(['h']);
    expect(merge).toHaveBeenLastCalledWith('h', { 'f:/p': '新备注' });
    expect(JSON.parse(localStorage.getItem('claudedeck_pending_project_notes') || '{}')).toEqual({});
  });
});
