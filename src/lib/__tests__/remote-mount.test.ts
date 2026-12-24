import { describe, expect, it } from 'vitest';
import { localToRemote, remoteToLocal } from '../remote-mount';

const mounts = [
  { local: 'F:/AI/mywork', remote: '/workspace/code' },
  { local: 'F:/AI/mywork/Games', remote: '/games' },
];

describe('localToRemote', () => {
  it('本机路径不区分大小写，换算成远端路径', () => {
    expect(localToRemote(mounts, 'f:\\ai\\MyWork\\ClaudeDock\\src')).toBe('/workspace/code/ClaudeDock/src');
    expect(localToRemote(mounts, 'F:\\AI\\mywork')).toBe('/workspace/code');
    expect(localToRemote(mounts, 'F:\\AI\\mywork\\')).toBe('/workspace/code');
  });

  it('多条命中取最长前缀', () => {
    expect(localToRemote(mounts, 'F:\\AI\\mywork\\Games\\a')).toBe('/games/a');
  });

  it('映射以外、前缀相同但不是子目录、含 .. 的路径不映射', () => {
    expect(localToRemote(mounts, 'F:\\AI\\other')).toBeNull();
    expect(localToRemote(mounts, 'F:\\AI\\mywork2\\x')).toBeNull();
    expect(localToRemote(mounts, 'F:\\AI\\mywork\\..\\x')).toBeNull();
    expect(localToRemote(undefined, 'F:\\AI\\mywork')).toBeNull();
  });

  it('Windows 远端', () => {
    expect(localToRemote([{ local: 'D:/share', remote: 'C:/data' }], 'd:\\share\\p')).toBe('C:/data/p');
  });
});

describe('remoteToLocal', () => {
  it('Linux 远端区分大小写', () => {
    expect(remoteToLocal(mounts, '/workspace/code/ClaudeDock', true)).toBe('F:\\AI\\mywork\\ClaudeDock');
    expect(remoteToLocal(mounts, '/Workspace/code/ClaudeDock', true)).toBeNull();
  });

  it('Windows 远端不区分大小写', () => {
    const m = [{ local: 'D:/share', remote: 'C:/Data' }];
    expect(remoteToLocal(m, 'c:/data/x', false)).toBe('D:\\share\\x');
    expect(remoteToLocal(m, 'C:\\Data', false)).toBe('D:\\share');
  });
});
