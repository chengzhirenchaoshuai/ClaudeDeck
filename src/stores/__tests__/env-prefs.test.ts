// 每个环境各记各的设置：切换时存下旧环境、恢复新环境，权限模式不串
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

const { useSettingsStore } = await import('../settingsStore');
const { useSessionStore } = await import('../sessionStore');
const { useChatStore } = await import('../chatStore');
const { switchEnv } = await import('../../lib/remote');
const { bridge } = await import('../../lib/tauri-bridge');

const settings = () => useSettingsStore.getState();

beforeEach(() => {
  vi.restoreAllMocks();
  vi.spyOn(useSessionStore.getState(), 'fetchRemoteSessions').mockResolvedValue(undefined);
  useSessionStore.setState({ selectedSessionId: null, previousSessionId: null });
  useChatStore.setState({ tabs: new Map() });
  useSettingsStore.setState({
    activeEnv: 'local', envPrefs: {}, workingDirectory: 'F:\\p', sessionMode: 'ask', followCli: false,
    selectedModel: 'claude-opus-5-5', thinkingLevel: 'high', defaultModel: 'claude-opus-5-5', defaultThinkingLevel: 'high',
  });
});

describe('按环境保存设置', () => {
  it('来回切换：目录、会话、模型、思考档位、权限模式各自恢复', () => {
    useSessionStore.setState({ selectedSessionId: 'local-1' });
    switchEnv('gc');
    expect(settings().workingDirectory).toBe('');

    useSettingsStore.setState({
      workingDirectory: 'ssh://gc/w', sessionMode: 'bypass', selectedModel: 'claude-haiku-5-5', thinkingLevel: 'low',
    });
    switchEnv('local');
    expect(settings()).toMatchObject({
      workingDirectory: 'F:\\p', sessionMode: 'ask', selectedModel: 'claude-opus-5-5', thinkingLevel: 'high',
    });
    expect(settings().envPrefs.local.lastSessionId).toBe('local-1');

    switchEnv('gc');
    expect(settings()).toMatchObject({
      workingDirectory: 'ssh://gc/w', sessionMode: 'bypass', selectedModel: 'claude-haiku-5-5', thinkingLevel: 'low',
    });
  });

  it('第一次进入的环境不沿用「跳过权限」，其他模式沿用', () => {
    useSettingsStore.setState({ sessionMode: 'bypass' });
    switchEnv('gc');
    expect(settings().sessionMode).toBe('code');
    useSettingsStore.setState({ sessionMode: 'plan' });
    switchEnv('other');
    expect(settings().sessionMode).toBe('plan');
  });

  it('跟随 CLI 时按各环境自己的默认模型', () => {
    useSettingsStore.setState({ followCli: true });
    switchEnv('gc');
    settings().setDefaultModel('claude-haiku-5-5');
    switchEnv('local');
    expect(settings()).toMatchObject({ defaultModel: 'claude-opus-5-5', selectedModel: 'claude-opus-5-5' });
    switchEnv('gc');
    expect(settings()).toMatchObject({ defaultModel: 'claude-haiku-5-5', selectedModel: 'claude-haiku-5-5' });
  });

  it('跟随 CLI、1M 上下文、压缩阈值各环境各记各的', () => {
    useSettingsStore.setState({ followCli: false, contextWindowMode: 'default', autoCompactThresholdTokens: 400_000 });
    switchEnv('gc');
    // 第一次进入沿用当前值，之后互不影响
    expect(settings()).toMatchObject({ followCli: false, contextWindowMode: 'default', autoCompactThresholdTokens: 400_000 });
    useSettingsStore.setState({ followCli: true, contextWindowMode: 'large1m', autoCompactThresholdTokens: null });
    switchEnv('local');
    expect(settings()).toMatchObject({ followCli: false, contextWindowMode: 'default', autoCompactThresholdTokens: 400_000 });
    switchEnv('gc');
    expect(settings()).toMatchObject({ followCli: true, contextWindowMode: 'large1m', autoCompactThresholdTokens: null });
  });

  it('从 version 32 升级：已有环境补上原来的全局值，其余不变', async () => {
    const { migrate } = useSettingsStore.persist.getOptions();
    const migrated = await migrate!({
      followCli: false, contextWindowMode: 'large1m', autoCompactThresholdTokens: 800_000,
      envPrefs: { gc: { sessionMode: 'bypass', workingDirectory: 'ssh://gc/w' } },
    }, 32) as unknown as { followCli: boolean; envPrefs: Record<string, object> };
    expect(migrated.followCli).toBe(false);
    expect(migrated.envPrefs.gc).toEqual({
      sessionMode: 'bypass', workingDirectory: 'ssh://gc/w',
      followCli: false, contextWindowMode: 'large1m', autoCompactThresholdTokens: 800_000,
    });
  });

  it('切换环境换了权限模式，不会发给上一个环境里还在运行的进程', () => {
    const setMode = vi.spyOn(bridge, 'setPermissionMode').mockResolvedValue(undefined);
    useChatStore.getState().ensureTab('local-1');
    useChatStore.getState().setSessionMeta('local-1', { stdinId: 'desk_1' });
    useSessionStore.setState({ selectedSessionId: 'local-1' });
    useSettingsStore.setState({ sessionMode: 'bypass' });
    switchEnv('gc');
    expect(settings().sessionMode).toBe('code');
    expect(setMode).not.toHaveBeenCalled();
  });

  it('存下的目录不属于该环境时不恢复', () => {
    switchEnv('gc');
    switchEnv('local');
    useSettingsStore.setState((s) => ({ envPrefs: { ...s.envPrefs, gc: { ...s.envPrefs.gc, workingDirectory: 'F:\\p' } } }));
    switchEnv('gc');
    expect(settings().workingDirectory).toBe('');
  });
});
