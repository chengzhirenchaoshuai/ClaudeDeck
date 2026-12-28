import { describe, it, expect } from 'vitest';
import { changeKind, ghHintKey, ghNeedsAttention, shortRemote, showsGh, splitChangedPath, type GitInfo } from '../git-info';

const base: GitInfo = {
  is_repo: true,
  branch: 'main',
  main_branch: 'main',
  user_name: 'chengzhiren66',
  user_name_scope: 'local',
  user_email: null,
  user_email_scope: null,
  remote_url: 'https://github.com/someone/repo.git',
  changed_files: 0,
  changed_list: [],
  unpushed: 0,
  gh_status: 'authenticated',
  gh_error: null,
  gh_account: 'someone',
  gh_token_invalid: false,
};

describe('ghHintKey', () => {
  it('shows no hint when logged in with a valid token', () => {
    expect(ghHintKey(base, false)).toBeNull();
    expect(ghNeedsAttention(base)).toBe(false);
  });

  it('points to the SSH keyring issue when a remote account has no readable token', () => {
    const info = { ...base, gh_status: 'not_authenticated' as const };
    expect(ghHintKey(info, true)).toBe('git.hint.sshKeyring');
    expect(ghHintKey(info, false)).toBe('git.hint.ghLogin');
    expect(ghHintKey({ ...info, gh_account: null }, true)).toBe('git.hint.ghLogin');
    expect(ghNeedsAttention(info)).toBe(true);
  });

  it('covers invalid token and unknown status', () => {
    expect(ghHintKey({ ...base, gh_token_invalid: true }, false)).toBe('git.hint.tokenInvalid');
    expect(ghNeedsAttention({ ...base, gh_token_invalid: true })).toBe(true);
    expect(ghHintKey({ ...base, gh_status: 'unknown' }, false)).toBe('git.hint.ghUnknown');
  });
});

describe('showsGh', () => {
  it('没装 gh、或项目不在 GitHub 上时不显示，也不提醒', () => {
    expect(showsGh(base)).toBe(true);
    for (const info of [
      { ...base, gh_status: 'not_installed' as const },
      { ...base, gh_status: 'not_authenticated' as const, remote_url: 'https://gitlab.com/a/b.git' },
      { ...base, gh_status: 'not_authenticated' as const, remote_url: null },
    ]) {
      expect(showsGh(info)).toBe(false);
      expect(ghNeedsAttention(info)).toBe(false);
      expect(ghHintKey(info, true)).toBeNull();
    }
  });
});

describe('shortRemote', () => {
  it('去掉协议、主机和 .git，认不出的原样返回', () => {
    expect(shortRemote('https://github.com/a/b.git')).toBe('a/b');
    expect(shortRemote('git@github.com:a/b.git')).toBe('a/b');
    expect(shortRemote('ssh://git@host:22/group/sub/b')).toBe('group/sub/b');
    expect(shortRemote('F:\\repos\\b')).toBe('F:\\repos\\b');
  });
});

describe('changeKind', () => {
  it('按暂存区和工作区两位状态归类', () => {
    expect(changeKind(' M')).toBe('modified');
    expect(changeKind('MM')).toBe('modified');
    expect(changeKind('A ')).toBe('added');
    expect(changeKind('??')).toBe('untracked');
    expect(changeKind(' D')).toBe('deleted');
    expect(changeKind('R ')).toBe('renamed');
    expect(changeKind('UU')).toBe('conflict');
    expect(changeKind('AA')).toBe('conflict');
  });
});

describe('splitChangedPath', () => {
  it('拆出文件名和目录，根目录文件的目录为空，未跟踪目录保留结尾的 /', () => {
    expect(splitChangedPath('src/lib/a.ts')).toEqual({ name: 'a.ts', dir: 'src/lib' });
    expect(splitChangedPath('README.md')).toEqual({ name: 'README.md', dir: '' });
    expect(splitChangedPath('assets/new/')).toEqual({ name: 'new/', dir: 'assets' });
  });
});
