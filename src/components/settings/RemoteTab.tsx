import { useCallback, useEffect, useRef, useState } from 'react';
import { ask, open as openDialog } from '@tauri-apps/plugin-dialog';
import { bridge } from '../../lib/tauri-bridge';
import { getHomeDirOnce } from '../../lib/home-dir';
import type {
  RemoteHost, RemoteTransport, RemoteTestResult, RemoteConfig, RemoteNetwork, RemotePlatform, NetGuardStatus, PathMount,
} from '../../lib/tauri-bridge';
import { useSessionStore } from '../../stores/sessionStore';
import { useSettingsStore } from '../../stores/settingsStore';
import { useUsageStore } from '../../stores/usageStore';
import { useRateLimitsStore } from '../../stores/rateLimitsStore';
import { hostSource } from '../../lib/cli-source';
import { LOCAL_ENV, startRemoteProject, switchEnv } from '../../lib/remote';
import { runModeOf, type HostKind } from '../../lib/run-env';
import { confirmRemoteDir } from '../../lib/remote-dir';
import { localMounts, localToRemote } from '../../lib/remote-mount';
import { useT } from '../../lib/i18n';
import { APP_NAME } from '../../lib/edition';
import { showToast } from '../shared/Toast';
import { MODE_STYLE } from '../shared/RunModeBadge';
import { RemoteErrorText } from './RemoteErrorText';
import { buildTestSteps } from './remote-test-steps';
import { SshEffectiveHint } from './SshEffectiveHint';
import { EgressCheck } from './EgressCheck';
import { DockerFields } from './DockerFields';
import { MountsEditor } from './MountsEditor';
import type { StepLevel, TestStep } from './remote-test-steps';

const INPUT_CLS = `w-full px-2.5 py-1.5 rounded border border-border-subtle bg-bg-secondary
  text-xs text-text-primary placeholder:text-text-tertiary outline-none focus:border-accent`;
const BTN_CLS = `px-2.5 py-1.5 rounded border border-border-subtle text-xs text-text-muted
  hover:bg-bg-secondary hover:text-text-primary transition-smooth disabled:opacity-50 disabled:cursor-not-allowed`;

const EMPTY_FORM = {
  id: '',
  destination: '',
  port: '',
  identityFile: '',
  kind: 'remote' as HostKind,
  /** 只有容器能选 docker，见 usesDocker */
  transport: 'ssh' as RemoteTransport,
  container: '',
  containerUser: '',
  dockerPath: '',
  /** 空串表示交给测试连接自动识别 */
  platform: '' as RemotePlatform | '',
  network: 'auto' as RemoteNetwork,
  proxyUrl: '',
  /** 目录映射，每行一条：本机目录 ↔ 远端目录 */
  mounts: [] as PathMount[],
};

const usesDocker = (form: typeof EMPTY_FORM) => form.kind === 'container' && form.transport === 'docker';

const NETWORKS: RemoteNetwork[] = ['auto', 'transparent', 'fixed'];

const STEP_ICON: Record<StepLevel, { icon: string; cls: string }> = {
  ok: { icon: '✓', cls: 'text-green-600' },
  warn: { icon: '!', cls: 'text-amber-600' },
  bad: { icon: '✗', cls: 'text-red-500' },
  skip: { icon: '–', cls: 'text-text-tertiary' },
  pending: { icon: '…', cls: 'text-text-tertiary' },
};

/** 测试连接的分步结果：每步一行，失败的步骤下面显示原始报错和原因提示 */
function TestSteps({ steps }: { steps: TestStep[] }) {
  const t = useT();
  return (
    <div className="space-y-1">
      {steps.map((s) => {
        const { icon, cls } = STEP_ICON[s.level];
        return (
          <div key={s.key} className="text-xs">
            <div className="flex gap-2">
              <span className={`w-3 shrink-0 text-center font-medium ${cls}`}>{icon}</span>
              <span className={s.level === 'skip' ? 'text-text-tertiary' : 'text-text-secondary'}>
                {t(`remote.step.${s.key}`)}
              </span>
              {s.detail && <span className="text-text-muted break-all">{s.detail}</span>}
            </div>
            {s.error && <div className="ml-5 mt-0.5"><RemoteErrorText raw={s.error} /></div>}
          </div>
        );
      })}
    </div>
  );
}

/** 切换到该主机（远程模式），在指定远端目录新建对话，并关闭设置面板 */
function startRemoteDraft(hostId: string, remotePath: string) {
  startRemoteProject(hostId, remotePath);
  useSettingsStore.getState().toggleSettings();
}

export function RemoteTab() {
  const t = useT();
  const [hosts, setHosts] = useState<RemoteHost[]>([]);
  const [sshAliases, setSshAliases] = useState<string[]>([]);
  const [form, setForm] = useState<typeof EMPTY_FORM | null>(null);
  // 表单报错：界面校验存词条 key，后端报错存原文，渲染时按当前语言显示
  const [formError, setFormError] = useState<{ key: string } | { raw: string } | null>(null);
  // 正在编辑的主机 id；为空表示新增。名称不可改，因为它是 ssh://<名称>/... 会话路径的一部分
  const [editingId, setEditingId] = useState<string | null>(null);
  const [testing, setTesting] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<Record<string, RemoteTestResult | string>>({});
  // 测试连接里「网络」一步的结果：没有键表示还在检测，字符串表示检测失败
  const [netResults, setNetResults] = useState<Record<string, NetGuardStatus | string>>({});
  const testRuns = useRef<Record<string, number>>({});
  const [paths, setPaths] = useState<Record<string, string>>({});
  const [configs, setConfigs] = useState<Record<string, RemoteConfig | string>>({});
  const [readingConfig, setReadingConfig] = useState<string | null>(null);
  // 新建对话前检查远端目录：正在检查的主机，以及检查不通过的原因
  const [checkingDir, setCheckingDir] = useState<string | null>(null);
  const [dirErrors, setDirErrors] = useState<Record<string, string>>({});
  const recentRemotePaths = useSettingsStore((s) => s.recentRemotePaths);

  const activeEnv = useSettingsStore((s) => s.activeEnv);

  const remoteErrors = useSessionStore((s) => s.remoteErrors);
  const isRemoteLoading = useSessionStore((s) => s.isRemoteLoading);
  const fetchRemoteSessions = useSessionStore((s) => s.fetchRemoteSessions);

  const loadHosts = useCallback(async () => {
    // 经 store 读取，网络页、环境切换等处的主机列表随之更新
    setHosts(await useSessionStore.getState().loadRemoteHosts().catch(() => []));
  }, []);

  useEffect(() => {
    loadHosts();
    bridge.listSshConfigHosts().then(setSshAliases).catch(() => {});
  }, [loadHosts]);

  const handleSave = async () => {
    if (!form) return;
    const port = form.port.trim() ? Number(form.port) : null;
    if (port !== null && (!Number.isInteger(port) || port < 1 || port > 65535)) {
      setFormError({ key: 'remote.portInvalid' });
      return;
    }
    if (form.network === 'fixed' && !form.proxyUrl.trim()) {
      setFormError({ key: 'remote.proxyRequired' });
      return;
    }
    try {
      await bridge.saveRemoteHost({
        id: editingId ?? form.id.trim(),
        destination: form.destination.trim(),
        port,
        identityFile: form.identityFile.trim() || null,
        kind: form.kind,
        transport: usesDocker(form) ? 'docker' : 'ssh',
        // 两种连接方式的设置都保存，来回切换不用重填
        container: form.container.trim() || null,
        containerUser: form.containerUser.trim() || null,
        dockerPath: form.dockerPath.trim() || null,
        // 选“自动识别”时不传，后端保留测试连接识别出的结果
        platform: form.platform || null,
        network: form.network,
        proxyUrl: form.network === 'fixed' ? form.proxyUrl.trim() : null,
        // 两边都空的行由后端丢掉；空数组表示清空映射
        mounts: form.mounts,
      });
      if (editingId) {
        // 连接目标可能已换成另一台机器，之前的测试结果、配置和用量都不再可信
        setTestResults((prev) => { const next = { ...prev }; delete next[editingId]; return next; });
        setNetResults((prev) => { const next = { ...prev }; delete next[editingId]; return next; });
        testRuns.current[editingId] = (testRuns.current[editingId] ?? 0) + 1;
        setConfigs((prev) => { const next = { ...prev }; delete next[editingId]; return next; });
        useUsageStore.getState().clearRemote(editingId);
        useRateLimitsStore.getState().clear(hostSource(editingId));
      }
      setForm(null);
      setEditingId(null);
      setFormError(null);
      await loadHosts();
      fetchRemoteSessions();
    } catch (e) {
      setFormError({ raw: String(e) });
    }
  };

  const openEdit = (host: RemoteHost) => {
    setEditingId(host.id);
    setForm({
      id: host.id,
      destination: host.destination,
      port: host.port ? String(host.port) : '',
      identityFile: host.identityFile ?? '',
      kind: host.kind ?? 'remote',
      transport: host.transport ?? 'ssh',
      container: host.container ?? '',
      containerUser: host.containerUser ?? '',
      dockerPath: host.dockerPath ?? '',
      platform: host.platform ?? '',
      network: host.network ?? 'auto',
      proxyUrl: host.proxyUrl ?? '',
      mounts: host.mounts ?? [],
    });
    setFormError(null);
  };

  const cancelForm = () => {
    setForm(null);
    setEditingId(null);
    setFormError(null);
  };

  const handleDelete = async (id: string) => {
    if (!(await ask(`${t('remote.confirmDelete')}\n${id}`, { title: APP_NAME, kind: 'warning' }))) return;
    try {
      await bridge.deleteRemoteHost(id);
    } catch (e) {
      showToast(String(e), 'error');
      return;
    }
    // 先切走再清记录：切换时会记下离开的环境的设置
    if (useSettingsStore.getState().activeEnv === id) {
      switchEnv(LOCAL_ENV);
      showToast(t('env.switchedToLocal').replace('{host}', id), 'info');
    }
    useSettingsStore.getState().clearRecentRemotePaths(id);
    useSettingsStore.getState().clearEnvPrefs(id);
    await loadHosts();
    fetchRemoteSessions();
  };

  const handleTest = async (id: string) => {
    // 每次测试编号加一；网络检测较慢，结果回来时编号已变（又测了一次或改了主机）就丢弃
    const run = (testRuns.current[id] = (testRuns.current[id] ?? 0) + 1);
    setTesting(id);
    setNetResults((prev) => { const next = { ...prev }; delete next[id]; return next; });
    let result: RemoteTestResult;
    try {
      result = await bridge.testRemoteConnection(id);
      if (testRuns.current[id] !== run) return;
      setTestResults((prev) => ({ ...prev, [id]: result }));
      // 后端已把识别出的平台写回配置；平台变了要重新读主机列表和远程会话（之前按错误的平台读取会失败）
      // 没识别过的主机平台为空：识别出 windows 也要重新读，卡片才会显示平台标签
      const before = hosts.find((h) => h.id === id)?.platform;
      if (result.platform && result.platform !== before) {
        await loadHosts();
        fetchRemoteSessions();
      }
    } catch (e) {
      if (testRuns.current[id] === run) setTestResults((prev) => ({ ...prev, [id]: String(e) }));
      return;
    } finally {
      // 只结束自己这一次的「测试中」状态，别的主机正在测时不清掉
      setTesting((cur) => (cur === id ? null : cur));
    }
    // 前面各步都通过后，再按主机的网络方式检测能否访问 Anthropic
    if (!result.ok) return;
    const net = await bridge.getRemoteNetStatus(id).catch((e) => String(e));
    if (testRuns.current[id] !== run) return;
    setNetResults((prev) => ({ ...prev, [id]: net }));
  };

  /** 选择私钥文件，默认打开 ~/.ssh */
  const pickIdentity = async () => {
    if (!form) return;
    const home = await getHomeDirOnce();
    const selected = await openDialog({
      multiple: false,
      directory: false,
      title: t('remote.identityPick'),
      defaultPath: home ? `${home.replace(/[\\/]+$/, '')}\\.ssh` : undefined,
    }).catch(() => null);
    if (typeof selected === 'string') setForm({ ...form, identityFile: selected });
  };

  /** 新建对话：先确认远端目录存在，不存在时询问是否创建；检查不了时询问是否仍然新建 */
  const handleNewChat = async (hostId: string) => {
    const path = (paths[hostId] || '').trim();
    if (!path) return;
    setCheckingDir(hostId);
    setDirErrors((prev) => { const next = { ...prev }; delete next[hostId]; return next; });
    try {
      const failed = await confirmRemoteDir(hostId, path);
      if (failed) setDirErrors((prev) => ({ ...prev, [hostId]: failed }));
      if (failed !== null) return;
      startRemoteDraft(hostId, path);
    } finally {
      setCheckingDir(null);
    }
  };

  /** 主机配了目录映射时选本机文件夹，换算成远端路径填进路径框 */
  const pickMountedFolder = async (host: RemoteHost) => {
    const mounts = localMounts(host.mounts);
    const selected = await openDialog({
      directory: true,
      multiple: false,
      title: t('remote.mounts.pickFolder'),
      defaultPath: mounts[0]?.local,
    }).catch(() => null);
    if (typeof selected !== 'string') return;
    const remote = localToRemote(mounts, selected);
    if (!remote) {
      setDirErrors((prev) => ({ ...prev, [host.id]: t('remote.mounts.outside') }));
      return;
    }
    setDirErrors((prev) => { const next = { ...prev }; delete next[host.id]; return next; });
    setPaths((prev) => ({ ...prev, [host.id]: remote }));
  };

  const handleReadConfig = async (id: string) => {
    setReadingConfig(id);
    try {
      const config = await bridge.readRemoteConfig(id);
      setConfigs((prev) => ({ ...prev, [id]: config }));
    } catch (e) {
      setConfigs((prev) => ({ ...prev, [id]: String(e) }));
    } finally {
      setReadingConfig(null);
    }
  };

  const renderConfig = (config: RemoteConfig) => (
    <div className="mt-2 space-y-2 text-xs text-text-muted">
      <div>{config.configDir}</div>
      <div>
        <div className="text-text-secondary">{t('remote.configMcp')}</div>
        {config.mcpServers.length === 0
          ? t('remote.none')
          : config.mcpServers.map((m) => (
              <div key={m.name}>{m.name}（{m.type || 'stdio'}）{m.command || m.url}</div>
            ))}
      </div>
      <div>
        <div className="text-text-secondary">{t('remote.configSkills')}</div>
        {config.skills.length ? config.skills.join('、') : t('remote.none')}
      </div>
      <div>
        <div className="text-text-secondary">{t('remote.configCommands')}</div>
        {config.commands.length ? config.commands.join('、') : t('remote.none')}
      </div>
      <div>
        <div className="text-text-secondary">{t('remote.configSettings')}</div>
        <pre className="mt-1 p-2 rounded bg-bg-secondary overflow-auto max-h-48 whitespace-pre-wrap">
          {config.settings ? JSON.stringify(config.settings, null, 2) : t('remote.none')}
        </pre>
      </div>
    </div>
  );

  const renderForm = () => form && (
        <div className="p-3 rounded-lg border border-border-subtle space-y-2">
          {editingId && <div className="text-[13px] font-medium text-text-primary">{t('remote.editing')}</div>}
          <label className="block text-xs text-text-secondary">
            {t('remote.name')}
            <span className="ml-2 text-text-tertiary">{t('remote.nameHint')}</span>
            <input className={`${INPUT_CLS} mt-1 disabled:opacity-60`} value={form.id}
              disabled={!!editingId}
              onChange={(e) => setForm({ ...form, id: e.target.value })} />
            {editingId && <div className="mt-1 text-[11px] text-text-tertiary">{t('remote.nameLocked')}</div>}
          </label>
          <label className="block text-xs text-text-secondary">
            {t('remote.kind')}
            <span className="ml-2 text-text-tertiary">{t('remote.kindHint')}</span>
            <select className={`${INPUT_CLS} mt-1`} value={form.kind}
              onChange={(e) => setForm({ ...form, kind: e.target.value as HostKind })}>
              <option value="container">{t('env.mode.container')}</option>
              <option value="remote">{t('env.mode.remote')}</option>
            </select>
          </label>
          {form.kind === 'container' && (
            <label className="block text-xs text-text-secondary">
              {t('remote.transport')}
              <select className={`${INPUT_CLS} mt-1`} value={form.transport}
                onChange={(e) => setForm({ ...form, transport: e.target.value as RemoteTransport })}>
                <option value="ssh">{t('remote.transport.ssh')}</option>
                <option value="docker">{t('remote.transport.docker')}</option>
              </select>
            </label>
          )}
          {usesDocker(form) ? (
            <DockerFields value={form} inputCls={INPUT_CLS} btnCls={BTN_CLS}
              // 读容器列表是异步的，用函数式更新，不覆盖期间的其他输入
              onChange={(patch) => setForm((prev) => prev && { ...prev, ...patch })} />
          ) : (<>
          <label className="block text-xs text-text-secondary">
            {t('remote.dest')}
            <span className="ml-2 text-text-tertiary">{t('remote.destHint')}</span>
            <input className={`${INPUT_CLS} mt-1`} list="ssh-config-hosts" value={form.destination}
              onChange={(e) => setForm({ ...form, destination: e.target.value })} />
            <datalist id="ssh-config-hosts">
              {sshAliases.map((a) => <option key={a} value={a} />)}
            </datalist>
          </label>
          <SshEffectiveHint destination={form.destination} port={form.port} identityFile={form.identityFile} />
          <div className="grid grid-cols-2 gap-2">
            <label className="block text-xs text-text-secondary">
              {t('remote.port')}
              <input className={`${INPUT_CLS} mt-1`} value={form.port}
                onChange={(e) => setForm({ ...form, port: e.target.value })} />
            </label>
            <label className="block text-xs text-text-secondary">
              {t('remote.identity')}
              <div className="mt-1 flex gap-1">
                <input className={INPUT_CLS} value={form.identityFile} spellCheck={false}
                  onChange={(e) => setForm({ ...form, identityFile: e.target.value })} />
                <button type="button" className={`${BTN_CLS} whitespace-nowrap`} onClick={pickIdentity}>
                  {t('remote.identityPick')}
                </button>
              </div>
            </label>
          </div>
          </>)}
          <div className="grid grid-cols-2 gap-2">
            {!usesDocker(form) && <label className="block text-xs text-text-secondary">
              {t('remote.platform')}
              <select className={`${INPUT_CLS} mt-1`} value={form.platform}
                onChange={(e) => setForm({ ...form, platform: e.target.value as RemotePlatform | '' })}>
                <option value="">{t('remote.platform.auto')}</option>
                <option value="windows">{t('remote.platform.windows')}</option>
                <option value="linux">{t('remote.platform.linux')}</option>
              </select>
            </label>}
            <label className="block text-xs text-text-secondary">
              {t('remote.network')}
              <select className={`${INPUT_CLS} mt-1`} value={form.network}
                onChange={(e) => setForm({ ...form, network: e.target.value as RemoteNetwork })}>
                {NETWORKS.map((n) => <option key={n} value={n}>{t(`remote.network.${n}`)}</option>)}
              </select>
            </label>
          </div>
          <div className="text-[11px] text-text-tertiary">{t(`remote.network.${form.network}Hint`)}</div>
          {form.network === 'fixed' && (
            <label className="block text-xs text-text-secondary">
              {t('remote.proxyUrl')}
              <input className={`${INPUT_CLS} mt-1`} value={form.proxyUrl} spellCheck={false}
                placeholder={t('remote.proxyUrlPlaceholder')}
                onChange={(e) => setForm({ ...form, proxyUrl: e.target.value })} />
            </label>
          )}
          <MountsEditor
            mounts={form.mounts}
            // 平台选了“自动识别”时按已识别的结果给示例
            linux={usesDocker(form) || (form.platform || hosts.find((h) => h.id === editingId)?.platform) === 'linux'}
            onChange={(mounts) => setForm({ ...form, mounts })}
          />
          {formError &&('key' in formError
            ? <div className="text-xs text-red-500">{t(formError.key)}</div>
            : <RemoteErrorText raw={formError.raw} />)}
          <div className="flex gap-2">
            <button className={BTN_CLS} onClick={handleSave}>{t('remote.save')}</button>
            <button className={BTN_CLS} onClick={cancelForm}>{t('remote.cancel')}</button>
          </div>
        </div>
  );

  return (
    <div className="space-y-4">
      <div>
        <h3 className="text-[13px] font-medium text-text-primary">{t('remote.title')}</h3>
        <p className="mt-1 text-xs text-text-tertiary">{t('remote.desc')}</p>
      </div>

      <div className="flex items-center gap-2">
        <button className={BTN_CLS} onClick={() => { setEditingId(null); setForm({ ...EMPTY_FORM }); setFormError(null); }}>
          {t('remote.add')}
        </button>
        <button className={BTN_CLS} disabled={isRemoteLoading} onClick={() => fetchRemoteSessions()}>
          {isRemoteLoading ? t('remote.refreshing') : t('remote.refresh')}
        </button>
      </div>

      {form && !editingId && renderForm()}

      {hosts.length === 0 && !form && (
        <div className="text-xs text-text-tertiary">{t('remote.noHosts')}</div>
      )}

      {/* 当前所在的主机排在最前 */}
      {[...hosts].sort((a, b) => Number(b.id === activeEnv) - Number(a.id === activeEnv)).map((host) => {
        if (editingId === host.id && form) {
          return <div key={host.id}>{renderForm()}</div>;
        }
        const result = testResults[host.id];
        const config = configs[host.id];
        return (
          <div key={host.id} className="p-3 rounded-lg border border-border-subtle space-y-2">
            <div className="space-y-2">
              <div className="break-words leading-6">
                <span className="text-[13px] font-medium text-text-primary">{host.id}</span>
                {host.id === activeEnv && (
                  <span className={`ml-2 inline-block whitespace-nowrap px-1.5 py-0.5 rounded text-[11px]
                    ${MODE_STYLE[runModeOf(host.id, hosts)].active}`}>
                    {t('remote.current')}
                  </span>
                )}
                <span className="ml-2 text-xs text-text-tertiary">
                  {host.transport === 'docker'
                    ? `docker · ${host.containerUser}@${host.container}`
                    : `${host.destination}${host.port ? `:${host.port}` : ''}`}
                </span>
                <span className="ml-2 inline-block whitespace-nowrap px-1.5 py-0.5 rounded bg-bg-secondary text-[11px] text-text-muted">
                  {t(`env.mode.${runModeOf(host.id, hosts)}`)}
                </span>
                {host.platform && (
                  <span className="ml-2 inline-block whitespace-nowrap px-1.5 py-0.5 rounded bg-bg-secondary text-[11px] text-text-muted">
                    {t(`remote.platform.${host.platform}`)}
                  </span>
                )}
                {host.network && host.network !== 'auto' && (
                  <span className="ml-1 inline-block whitespace-nowrap px-1.5 py-0.5 rounded bg-bg-secondary text-[11px] text-text-muted">
                    {t(`remote.network.${host.network}`)}
                  </span>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2 whitespace-nowrap">
                <button className={BTN_CLS} disabled={testing === host.id} onClick={() => handleTest(host.id)}>
                  {testing === host.id ? t('remote.testing') : t('remote.test')}
                </button>
                <button className={BTN_CLS} disabled={readingConfig === host.id} onClick={() => handleReadConfig(host.id)}>
                  {readingConfig === host.id ? t('remote.reading') : t('remote.readConfig')}
                </button>
                <button className={BTN_CLS} onClick={() => openEdit(host)}>{t('remote.edit')}</button>
                <button className={BTN_CLS} onClick={() => handleDelete(host.id)}>{t('remote.delete')}</button>
              </div>
            </div>

            {result && <TestSteps steps={buildTestSteps(result, netResults[host.id], t, host.transport === 'docker')} />}
            {/* 出口 IP 默认不查：有可用的路（透明代理或代理可用）时给个按钮，点了才查 */}
            {(() => {
              const net = netResults[host.id];
              if (typeof net !== 'object' || !(net.network === 'transparent' || (net.proxyUrl && net.proxyReachable))) return null;
              return (
                <div className="flex gap-2 text-xs">
                  <span className="w-3 shrink-0" />
                  <span className="text-text-secondary">{t('net.egress')}</span>
                  <EgressCheck hostId={host.id} />
                </div>
              );
            })()}
            {remoteErrors[host.id] && <RemoteErrorText raw={remoteErrors[host.id]} />}

            <div className="flex items-center gap-2">
              <input className={INPUT_CLS} spellCheck={false}
                placeholder={t(host.platform === 'linux' ? 'remote.pathPlaceholderLinux' : 'remote.pathPlaceholder')}
                value={paths[host.id] || ''}
                onChange={(e) => setPaths({ ...paths, [host.id]: e.target.value })}
                onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) handleNewChat(host.id); }} />
              {localMounts(host.mounts).length > 0 && (
                <button className={`${BTN_CLS} whitespace-nowrap`} onClick={() => pickMountedFolder(host)}>
                  {t('remote.mounts.pickFolder')}
                </button>
              )}
              <button className={`${BTN_CLS} whitespace-nowrap`}
                disabled={!(paths[host.id] || '').trim() || checkingDir === host.id}
                onClick={() => handleNewChat(host.id)}>
                {checkingDir === host.id ? t('remote.dir.checking') : t('remote.newChat')}
              </button>
            </div>
            {dirErrors[host.id] && <RemoteErrorText raw={dirErrors[host.id]} />}
            {(recentRemotePaths[host.id]?.length ?? 0) > 0 && (
              <div className="flex flex-wrap items-center gap-1 text-[11px]">
                <span className="text-text-tertiary">{t('remote.dir.recent')}</span>
                {recentRemotePaths[host.id].map((p) => (
                  <button key={p} title={p}
                    className="max-w-[16rem] truncate px-1.5 py-0.5 rounded bg-bg-secondary text-text-muted hover:text-text-primary"
                    onClick={() => setPaths({ ...paths, [host.id]: p })}>
                    {p}
                  </button>
                ))}
              </div>
            )}
            <div className="text-[11px] text-text-tertiary">{t('remote.notSupportedFiles')}</div>

            {config && (typeof config === 'string'
              ? <RemoteErrorText raw={config} />
              : renderConfig(config))}
          </div>
        );
      })}
    </div>
  );
}
