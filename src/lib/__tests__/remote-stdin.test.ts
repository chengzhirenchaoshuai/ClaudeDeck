import { describe, expect, it } from 'vitest';
import { forgetRemoteStdin, isRemoteStdin, markRemoteStdin, remoteHintOnce } from '../remote-stdin';

describe('remote-stdin', () => {
  it('只记远程 cwd 的进程，退出后清掉', () => {
    markRemoteStdin('desk_a', 'ssh://goldcage/workspace/x');
    markRemoteStdin('desk_b', 'F:\\proj');
    expect(isRemoteStdin('desk_a')).toBe(true);
    expect(isRemoteStdin('desk_b')).toBe(false);
    forgetRemoteStdin('desk_a');
    expect(isRemoteStdin('desk_a')).toBe(false);
  });

  it('同一进程同一原因只提示一次，本机进程不提示', () => {
    markRemoteStdin('desk_c', 'ssh://self/C:/proj');
    // PowerShell 一条报错分成好几行，两行都能认出缺 claude
    expect(remoteHintOnce('desk_c', 'CategoryInfo : ObjectNotFound: (claude:String) [], CommandNotFoundException'))
      .toBe('remote.err.claudeMissing');
    expect(remoteHintOnce('desk_c', '+ FullyQualifiedErrorId : CommandNotFoundException')).toBeNull();
    expect(remoteHintOnce('desk_c', 'some unrelated line')).toBeNull();
    expect(remoteHintOnce('desk_local', "sh: 1: cd: can't cd to /x")).toBeNull();
    // 退出后重新启动同一 id，又能提示
    forgetRemoteStdin('desk_c');
    markRemoteStdin('desk_c', 'ssh://self/C:/proj');
    expect(remoteHintOnce('desk_c', '+ FullyQualifiedErrorId : CommandNotFoundException')).toBe('remote.err.claudeMissing');
  });
});
