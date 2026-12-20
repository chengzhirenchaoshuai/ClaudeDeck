import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { useSettingsStore } from '../../stores/settingsStore';
import { bridge, type NetGuardStatus } from '../../lib/tauri-bridge';
import { useT } from '../../lib/i18n';
import { Row, Section, Toggle } from './GeneralTab';

type T = ReturnType<typeof useT>;

/** 状态圆点 + 文字：ok 绿、warn 琥珀、bad 红 */
function Badge({ level, children }: { level: 'ok' | 'warn' | 'bad'; children: ReactNode }) {
  const color = level === 'ok' ? 'text-green-500' : level === 'warn' ? 'text-amber-500' : 'text-red-500';
  const mark = level === 'ok' ? '✓' : level === 'warn' ? '!' : '✗';
  return <span className={`text-[12px] font-medium ${color}`}>{mark} {children}</span>;
}

/** 把经代理访问 Anthropic 的结果翻译成结论 */
function apiVerdict(api: NetGuardStatus['api'], t: T): { level: 'ok' | 'warn' | 'bad'; text: string } {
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

  const [status, setStatus] = useState<NetGuardStatus | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const refresh = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      setStatus(await bridge.getNetGuardStatus());
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }, []);
  // 打开页面和修改代理设置后自动检测一次（设置推送给后端是异步的，稍等再测）
  useEffect(() => {
    const timer = setTimeout(refresh, 300);
    return () => clearTimeout(timer);
  }, [refresh, proxyUrl, proxyStrict]);

  const sourceLabel = (s: NetGuardStatus['proxySource']) => t(`net.source.${s}`);
  const api = status ? apiVerdict(status.api, t) : null;
  const missing = uncoveredPrograms(status);

  return (
    <div className="space-y-6 max-w-[640px]">
      <Section title={t('net.section.proxy')}>
        <Row title={t('settings.proxyUrl')} hint={t('settings.proxyUrlHint')}>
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
        </Row>
        <Row title={t('settings.proxyStrict')} hint={t('settings.proxyStrictHint')}>
          <Toggle on={proxyStrict} onClick={toggleProxyStrict} />
        </Row>
      </Section>

      <section>
        <div className="mb-1.5 flex items-center justify-between">
          <h3 className="text-[12px] font-medium text-text-tertiary">{t('net.section.status')}</h3>
          <button
            onClick={refresh}
            disabled={loading}
            className="text-[12px] text-accent hover:underline disabled:opacity-50"
          >
            {loading ? t('net.checking') : t('net.recheck')}
          </button>
        </div>
        <div className="rounded-xl border border-border-subtle px-4 divide-y divide-border-subtle">
          {error && <div className="py-3 text-[12px] text-red-500">{error}</div>}
          {!status && !error && <div className="py-3 text-[12px] text-text-tertiary">{t('net.checking')}</div>}
          {status && (
            <>
              <Row
                title={t('net.proxy')}
                hint={status.proxyUrl ? `${status.proxyUrl}（${sourceLabel(status.proxySource)}）` : t('net.proxyNone')}
              >
                {status.proxyUrl && status.proxyReachable
                  ? <Badge level="ok">{t('net.reachable')}</Badge>
                  : <Badge level={status.strict ? 'warn' : 'bad'}>
                      {status.strict ? t('net.blockedStrict') : t('net.unreachableDirect')}
                    </Badge>}
              </Row>
              <Row title={t('net.api')} hint={t('net.apiHint')}>
                {api && <Badge level={api.level}>{api.text}</Badge>}
              </Row>
              <Row title={t('net.systemProxy')} hint={t('net.systemProxyHint')}>
                <span className="text-[12px] text-text-secondary">{status.systemProxy ?? t('net.off')}</span>
              </Row>
              <Row
                title={t('net.firewall')}
                hint={status.firewallError ?? t('net.firewallHint')}
                below={(
                  <div className="mt-2 space-y-1">
                    {status.programs.map((p) => (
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
                )}
              >
                {status.firewallEnabled === false
                  ? <Badge level="bad">{t('net.firewallOff')}</Badge>
                  : <RepairButton onDone={refresh} label={missing.length > 0 ? t('net.repair') : t('net.rebuild')} />}
              </Row>
            </>
          )}
        </div>
        <p className="mt-2 text-[11px] text-text-tertiary leading-relaxed">{t('net.clashTip')}</p>
      </section>
    </div>
  );
}
