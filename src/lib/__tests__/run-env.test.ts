import { beforeEach, describe, expect, it, vi } from 'vitest';

const memoryStorage = () => {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => { m.set(k, v); },
    removeItem: (k: string) => { m.delete(k); },
  };
};
vi.stubGlobal('sessionStorage', memoryStorage());
vi.stubGlobal('localStorage', memoryStorage());

const { envForMode, envOfPath, isInEnv, runModeOf } = await import('../run-env');
const { switchEnv } = await import('../remote');
const { useSettingsStore } = await import('../../stores/settingsStore');
const { useSessionStore } = await import('../../stores/sessionStore');

describe('环境归属', () => {
  it('按路径判断所属环境，残缺的 ssh:// 路径不算本机', () => {
    expect(envOfPath('F:\\AI\\p')).toBe('local');
    expect(envOfPath('ssh://gc/workspace/p')).toBe('gc');
    expect(envOfPath('ssh://gc')).toBeNull();
    expect(envOfPath('ssh://gc/')).toBeNull();
  });

  it('会话没有 host 就是本机会话', () => {
    expect(isInEnv({}, 'local')).toBe(true);
    expect(isInEnv({}, 'gc')).toBe(false);
    expect(isInEnv({ host: 'gc' }, 'gc')).toBe(true);
    expect(isInEnv({ host: 'gc' }, 'local')).toBe(false);
  });
});

describe('运行模式', () => {
  const hosts = [{ id: 'gc', kind: 'container' as const }, { id: 'pc', kind: 'remote' as const }, { id: 'old' }, { id: 'gc2', kind: 'container' as const }];

  it('由环境推导；旧主机没有类型、主机不在配置里都按远程主机，不当成直装', () => {
    expect(['local', 'gc', 'pc', 'old', 'deleted'].map((e) => runModeOf(e, hosts)))
      .toEqual(['native', 'container', 'remote', 'remote', 'remote']);
  });

  it('切换模式进入同类里最近用过的主机，都没用过取第一台，没有这类主机返回 null', () => {
    expect(envForMode('native', hosts, {})).toBe('local');
    expect(envForMode('container', hosts, {})).toBe('gc');
    expect(envForMode('container', hosts, { gc: { leftAt: 1 }, gc2: { leftAt: 2 }, pc: { leftAt: 9 } })).toBe('gc2');
    expect(envForMode('container', [{ id: 'old' }], {})).toBeNull();
  });
});

describe('工作目录必须属于当前环境', () => {
  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    useSettingsStore.setState({ activeEnv: 'gc', workingDirectory: 'ssh://gc/workspace/a' });
  });

  it('在容器里设成本机目录或别的主机的目录：清空，发不出消息', () => {
    for (const dir of ['F:\\AI\\p', 'ssh://other/workspace/p', 'ssh://gc']) {
      useSettingsStore.setState({ workingDirectory: 'ssh://gc/workspace/a' });
      useSettingsStore.getState().setWorkingDirectory(dir);
      expect(useSettingsStore.getState().workingDirectory).toBe('');
    }
  });

  it('属于当前环境的目录正常写入', () => {
    useSettingsStore.getState().setWorkingDirectory('ssh://gc/workspace/b');
    expect(useSettingsStore.getState().workingDirectory).toBe('ssh://gc/workspace/b');
  });
});

describe('switchEnv', () => {
  it('切换环境后 Ctrl+Tab 没有可跳回的会话，不会跳到上一个环境', () => {
    vi.spyOn(useSessionStore.getState(), 'fetchRemoteSessions').mockResolvedValue(undefined);
    useSettingsStore.setState({ activeEnv: 'gc' });
    useSessionStore.setState({ selectedSessionId: 's1', previousSessionId: 's0' });
    switchEnv('local');
    expect(useSessionStore.getState()).toMatchObject({ selectedSessionId: null, previousSessionId: null });
  });
});
