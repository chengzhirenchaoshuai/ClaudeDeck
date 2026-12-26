import { describe, expect, it } from 'vitest';
import { localMounts, localToRemote, remoteToLocal } from '../remote-mount';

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

describe('linkOnly：目录在别的电脑上', () => {
  const link = { local: 'F:/AI/mywork', remote: '/workspace/code', linkOnly: true };

  it('能换算成远端路径，但不换算回本机，也不能用来选本机文件夹', () => {
    expect(localToRemote([link], 'F:\\AI\\mywork\\a')).toBe('/workspace/code/a');
    expect(remoteToLocal([link], '/workspace/code/a', true)).toBeNull();
    expect(localMounts([link, mounts[1]])).toEqual([mounts[1]]);
  });

  it('套在普通映射里面时也不读本机', () => {
    const outer = { local: 'E:/ws', remote: '/workspace' };
    expect(remoteToLocal([outer, link], '/workspace/code/a', true)).toBeNull();
    expect(remoteToLocal([outer, link], '/workspace/b', true)).toBe('E:\\ws\\b');
  });
});
