import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { useSettingsStore } from '../../stores/settingsStore';
import { useSessionStore } from '../../stores/sessionStore';
import { bridge, type NetGuardStatus } from '../../lib/tauri-bridge';
import { useT } from '../../lib/i18n';
import { LOCAL_ENV } from '../../lib/run-env';
import { Row, Section, Toggle } from './GeneralTab';
import { RemoteErrorText } from './RemoteErrorText';
import { localizeBackendError } from '../../lib/backend-error';
import { EgressCheck } from './EgressCheck';

type T = ReturnType<typeof useT>;

/** 状态圆点 + 文字：ok 绿、warn 琥珀、bad 红 */
function Badge({ level, children }: { level: 'ok' | 'warn' | 'bad'; children: ReactNode }) {
  const color = level === 'ok' ? 'text-green-500' : level === 'warn' ? 'text-amber-500' : 'text-red-500';
  const mark = level === 'ok' ? '✓' : level === 'warn' ? '!' : '✗';
  return <span className={`text-[12px] font-medium ${color}`}>{mark} {children}</span>;
}

/** 不需要用户处理的中性状态 */
function Muted({ children }: { children: ReactNode }) {
  return <span className="text-[12px] text-text-secondary">{children}</span>;
}

/**
 * 把经代理访问 Anthropic 的结果翻译成结论（远程主机页的分步测试也用）。
 * 没有可用代理时不检测；远端有透明代理的迹象（tunnel）就提示改网络方式，而不是只说没有代理。
 */
export function apiVerdict(
  api: NetGuardStatus['api'],
  t: T,
  tunnel?: NetGuardStatus['tunnel'],
): { level: 'ok' | 'warn' | 'bad'; text: string } {
  if (!api && tunnel) {
    const what = tunnel.iface
      ? t('net.tunnelIface').replace('{name}', tunnel.iface)
      : t('net.tunnelProcess').replace('{name}', tunnel.process ?? '');
    return { level: 'warn', text: t('net.apiSkippedTunnel').replace('{what}', what) };
  }
  if (!api) return { level: 'warn', text: t('net.apiSkipped') };
  if (api.status === 403) return { level: 'bad', text: t('net.api403') };
  if (api.status !== null) {
    return { level: 'ok', text: t('net.apiOk').replace('{status}', String(api.status)).replace('{ms}', String(api.millis)) };
  }
  return { level: 'bad', text: `${t('net.apiFailed')}：${api.error ?? ''}` };
}

/** 需要修复的程序：能拦截却没被拦截 */
function uncoveredPrograms(status: NetGuardStatus | null) {
  return status ? status.programs.filter((p) => p.blockable && !p.covered) : [];
}

/** 修复按钮：弹 UAC 重建防火墙规则，完成后回调刷新 */
function RepairButton({ onDone, label }: { onDone: () => void; label: string }) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const repair = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const n = await bridge.repairFirewallRules();
      setMsg({ ok: true, text: t('net.repairDone').replace('{n}', String(n)) });
    } catch (e) {
      setMsg({ ok: false, text: String(e) });
    } finally {
      setBusy(false);
      onDone();
    }
  };
  return (
    <div className="flex flex-col items-end gap-1">
      <button
        onClick={repair}
        disabled={busy}
        className="h-7 px-3 rounded-lg text-[12px] bg-accent text-text-inverse hover:bg-accent-hover
          transition-smooth disabled:opacity-50"
      >
        {busy ? t('net.repairing') : label}
      </button>
      {msg && <span className={`text-[11px] ${msg.ok ? 'text-green-500' : 'text-red-500'}`}>{msg.text}</span>}
    </div>
  );
}

/**
 * CLI 安装/更新完成后显示：新 CLI 不在防火墙规则里时提示一键修复，已覆盖则不显示。
 */
export function FirewallCoverageNotice() {
  const t = useT();
  const [status, setStatus] = useState<NetGuardStatus | null>(null);
  const load = useCallback(() => {
    bridge.getNetGuardStatus().then(setStatus).catch(() => setStatus(null));
  }, []);
  useEffect(load, [load]);
  const missing = uncoveredPrograms(status);
  if (missing.length === 0) return null;
  return (
    <div className="py-2 px-3 rounded-lg bg-amber-500/10 flex items-center justify-between gap-3">
      <div className="min-w-0 text-[12px] text-amber-600">
        {t('net.noticeUncovered')}
        {missing.map((p) => (
          <div key={p.path} className="truncate text-[11px] text-text-tertiary" title={p.path}>{p.path}</div>
        ))}
      </div>
      <RepairButton onDone={load} label={t('net.repair')} />
    </div>
  );
}

/** 防火墙一行下方的程序列表 */
function ProgramList({ programs }: { programs: NetGuardStatus['programs'] }) {
  const t = useT();
  return (
    <div className="mt-2 space-y-1">
      {programs.map((p) => (
        <div key={p.path} className="flex items-center justify-between gap-3 text-[11px]">
          <span className="min-w-0 truncate text-text-tertiary" title={p.path}>
            {p.kind === 'app' ? 'ClaudeDeck' : 'CLI'}{p.inUse ? `（${t('net.inUse')}）` : ''} · {p.path}
          </span>
          <span className="shrink-0">
            {!p.blockable
              ? <Badge level="warn">{t('net.notBlockable')}</Badge>
              : p.covered
                ? <Badge level="ok">{t('net.covered')}</Badge>
                : <Badge level="bad">{t('net.uncovered')}</Badge>}
          </span>
        </div>
      ))}
    </div>
  );
}

/**
 * 一台机器（本机或远程主机）的连接状态。
 * 本机没装 CLI、只用容器 / 远程主机时，没有代理是正常情况，只作中性提示。
 */
function StatusSection({ title, load, recheckKey, hostId, hasRemoteHosts = false }: {
  title: string;
  /** 远程主机编号；本机检测不传 */
  hostId?: string;
  load: () => Promise<NetGuardStatus>;
  /** 变化时自动重新检测 */
  recheckKey: string;
  hasRemoteHosts?: boolean;
}) {
  const t = useT();
  const remote = !!hostId;
  const [status, setStatus] = useState<NetGuardStatus | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  // 每次重新检测加一，出口 IP 的查询结果随之清掉（代理可能已经变了）
  const [runs, setRuns] = useState(0);
  const refresh = useCallback(async () => {
    setLoading(true);
    setError('');
    setRuns((n) => n + 1);
    try {
      setStatus(await load());
    } catch (e) {
      // 清掉旧结果，避免连不上时还显示上一次的“可用”
      setStatus(null);
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }, [load]);
  // 打开页面和修改代理设置后自动检测一次（设置推送给后端是异步的，稍等再测）
  useEffect(() => {
    const timer = setTimeout(refresh, 300);
    return () => clearTimeout(timer);
  }, [refresh, recheckKey]);

  const api = status ? apiVerdict(status.api, t, status.tunnel) : null;
  const proxyOk = !!status?.proxyUrl && status.proxyReachable;
  // 远程主机的网络方式为透明代理：不用代理，直接访问；Linux 主机没有 Windows 系统代理和防火墙这两项
  const transparent = remote && status?.network === 'transparent';
  const linux = remote && status?.platform === 'linux';
  const localUnused = !remote && !!status && !status.proxyUrl
    && hasRemoteHosts && !status.programs.some((p) => p.kind === 'cli');

  return (
    <section>
      <div className="mb-1.5 flex items-center justify-between gap-3">
        <h3 className="min-w-0 truncate text-[12px] font-medium text-text-tertiary">{title}</h3>
        <button
          onClick={refresh}
          disabled={loading}
          className="shrink-0 text-[12px] text-accent hover:underline disabled:opacity-50"
        >
          {loading ? t('net.checking') : t('net.recheck')}
        </button>
      </div>
      <div className="rounded-xl border border-border-subtle px-4 divide-y divide-border-subtle">
        {error && (remote
          ? <RemoteErrorText raw={error} className="py-3 text-[12px]" />
          : <div className="py-3 text-[12px] text-red-500 break-words">{localizeBackendError(error)}</div>)}
        {!status && !error && <div className="py-3 text-[12px] text-text-tertiary">{t('net.checking')}</div>}
        {status && (
          <>
            <Row
              title={t('net.proxy')}
              hint={transparent
                ? t('net.transparent')
                : status.proxyUrl ? `${status.proxyUrl}（${t(`net.source.${status.proxySource}`)}）` : t('net.proxyNone')}
            >
              {transparent
                ? <Muted>{t('net.source.transparent')}</Muted>
                : proxyOk
                  ? <Badge level="ok">{t('net.reachable')}</Badge>
                  : localUnused
                    ? <Muted>{t('net.localUnused')}</Muted>
                    : <Badge level={status.strict ? 'warn' : 'bad'}>
                        {status.strict ? t('net.blockedStrict') : t('net.unreachableDirect')}
                      </Badge>}
            </Row>
            <Row
              title={t(transparent ? 'net.apiDirect' : 'net.api')}
              hint={t(transparent ? 'net.apiDirectHint' : 'net.apiHint')}
            >
              {localUnused
                ? <Muted>{t('net.notChecked')}</Muted>
                : api && <Badge level={api.level}>{api.text}</Badge>}
            </Row>
            {/* 出口 IP 只在远程主机上、点按钮才查；没有可用的路时不查，避免直连 */}
            {hostId && (
              <Row title={t('net.egress')} hint={t(transparent ? 'net.egressHint' : 'net.egressProxyHint')}>
                {transparent || proxyOk
                  ? <EgressCheck key={runs} hostId={hostId} />
                  : <Muted>{t('net.egressNoRoute')}</Muted>}
              </Row>
            )}
            <Row title={t('net.systemProxy')} hint={linux ? undefined : t('net.systemProxyHint')}>
              <Muted>{linux ? t('net.notApplicable') : status.systemProxy ?? t('net.off')}</Muted>
            </Row>
            <Row
              title={t('net.firewall')}
              hint={linux
                ? undefined
                : status.firewallError
                  ? localizeBackendError(status.firewallError)
                  : t(remote ? 'net.firewallRemoteHint' : 'net.firewallHint')}
              below={status.programs.length > 0 && !(remote && status.firewallError) && !linux
                ? <ProgramList programs={status.programs} />
                : undefined}
            >
              {linux
                ? <Muted>{t('net.notApplicable')}</Muted>
                : status.firewallEnabled === false
                ? <Badge level="bad">{t('net.firewallOff')}</Badge>
                : !remote
                  ? <RepairButton
                      onDone={refresh}
                      label={uncoveredPrograms(status).length > 0 ? t('net.repair') : t('net.rebuild')}
                    />
                  : status.firewallError
                    ? <Badge level="warn">{t('net.queryFailed')}</Badge>
                    : status.programs.length === 0 && <Badge level="warn">{t('net.remoteCliMissing')}</Badge>}
            </Row>
          </>
        )}
      </div>
    </section>
  );
}

/** 远程主机的连接状态：claude 在那台机器上运行，代理和防火墙都以它为准 */
function RemoteStatusSection({ hostId, recheckKey }: { hostId: string; recheckKey: string }) {
  const t = useT();
  const load = useCallback(() => bridge.getRemoteNetStatus(hostId), [hostId]);
  return (
    <StatusSection
      hostId={hostId}
      title={`${t('net.section.status')} · ${hostId}`}
      load={load}
      recheckKey={recheckKey}
    />
  );
}

/** 只显示当前环境的连接状态：其他主机在「容器与远程」里测试连接，不在这里逐台连一遍 */
export function NetworkTab() {
  const t = useT();
  const proxyUrl = useSettingsStore((s) => s.proxyUrl);
  const setProxyUrl = useSettingsStore((s) => s.setProxyUrl);
  const proxyStrict = useSettingsStore((s) => s.proxyStrict);
  const toggleProxyStrict = useSettingsStore((s) => s.toggleProxyStrict);
  // 代理地址先在本地编辑，失焦或回车时再保存，避免输入一半就同步给后端
  const [proxyDraft, setProxyDraft] = useState(proxyUrl);
  useEffect(() => setProxyDraft(proxyUrl), [proxyUrl]);
  const commitProxyDraft = () => {
    if (proxyDraft.trim() !== proxyUrl) setProxyUrl(proxyDraft);
  };

  const remoteHosts = useSessionStore((st) => st.remoteHosts);
  // 启动时的远程会话列表还没读完时 remoteHosts 可能还空着，打开页面时直接读一次主机配置（不连 ssh）
  useEffect(() => {
    useSessionStore.getState().loadRemoteHosts().catch(() => {});
  }, []);
  const activeEnv = useSettingsStore((st) => st.activeEnv);
  const isLocal = activeEnv === LOCAL_ENV;
  // 修改代理设置后重新检测
  const recheckKey = `${proxyUrl}|${proxyStrict}`;

  const proxyInput = (
    <input
      type="text"
      value={proxyDraft}
      placeholder={t('settings.proxyUrlPlaceholder')}
      onChange={(e) => setProxyDraft(e.target.value)}
      onBlur={commitProxyDraft}
      onKeyDown={(e) => { if (e.key === 'Enter') commitProxyDraft(); }}
      spellCheck={false}
      className="w-56 h-8 px-2 text-[13px] bg-bg-secondary border border-border-subtle
        rounded-lg text-text-primary outline-none focus:border-accent/60"
    />
  );

  return (
    <div className="space-y-6 max-w-[640px]">
      <Section title={t('net.section.guard')}>
        <Row title={t('settings.proxyStrict')} hint={t('settings.proxyStrictHint')}>
          <Toggle on={proxyStrict} onClick={toggleProxyStrict} />
        </Row>
      </Section>

      {isLocal && (
        <Section title={t('net.section.proxy')}>
          <Row title={t('settings.proxyUrl')} hint={t('settings.proxyUrlHint')}>{proxyInput}</Row>
        </Section>
      )}

      {isLocal ? (
        <>
          <StatusSection
            title={t('net.section.status')}
            load={bridge.getNetGuardStatus}
            recheckKey={recheckKey}
            hasRemoteHosts={remoteHosts.length > 0}
          />
          <p className="text-[11px] text-text-tertiary leading-relaxed">{t('net.clashTip')}</p>
        </>
      ) : remoteHosts.some((h) => h.id === activeEnv) && (
        <RemoteStatusSection key={activeEnv} hostId={activeEnv} recheckKey={recheckKey} />
      )}
      {/* 容器 / 远程主机模式下只有应用自己检查更新时才用到，默认收起 */}
      {!isLocal && (
        <details className="group">
          <summary className="flex items-center gap-1.5 w-fit cursor-pointer list-none text-[12px] font-medium
            text-text-tertiary hover:text-text-primary transition-smooth">
            <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5"
              strokeLinecap="round" strokeLinejoin="round" className="transition-transform group-open:rotate-90">
              <path d="M6 4l4 4-4 4" />
            </svg>
            {t('net.section.appProxy')}
          </summary>
          <div className="mt-1.5 rounded-xl border border-border-subtle px-4">
            <Row title={t('settings.proxyUrl')} hint={t('settings.appProxyUrlHint')}>{proxyInput}</Row>
          </div>
        </details>
      )}
    </div>
  );
}
