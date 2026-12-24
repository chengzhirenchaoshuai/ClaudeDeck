// 远程主机的出口 IP：默认不查，点按钮才向 api.anthropic.com 查一次（走与访问 Anthropic 相同的路）。
// 只在有可用的路（透明代理或可用的代理）时由父组件渲染；后端没有可用代理时也不会查。
// IP 默认打码（截图分享时不带出代理节点地址），点一下显示完整地址。
import { useState } from 'react';
import { bridge, type RemoteEgress } from '../../lib/tauri-bridge';
import { useT } from '../../lib/i18n';
import { useSettingsStore } from '../../stores/settingsStore';
import { maskIp, regionName } from '../../lib/egress-format';
import { RemoteErrorText } from './RemoteErrorText';

export function EgressCheck({ hostId }: { hostId: string }) {
  const t = useT();
  const locale = useSettingsStore((s) => s.locale);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<RemoteEgress | null>(null);
  const [error, setError] = useState('');
  const [revealed, setRevealed] = useState(false);

  const check = async () => {
    setBusy(true);
    setError('');
    setRevealed(false);
    try {
      setResult(await bridge.getRemoteEgress(hostId));
    } catch (e) {
      setResult(null);
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const egress = result?.checked ? result.egress : null;
  const note = !result ? null : !result.checked ? t('net.egressNoRoute') : !egress ? t('net.egressUnknown') : null;

  return (
    <span className="inline-flex flex-wrap items-center gap-2 text-[12px]">
      {note && <span className="text-text-secondary">{note}</span>}
      {egress && (
        <>
          <button
            onClick={() => setRevealed((v) => !v)}
            title={t(revealed ? 'net.egressHide' : 'net.egressReveal')}
            className="font-mono text-text-secondary break-all hover:text-text-primary"
          >
            {revealed ? egress.ip : maskIp(egress.ip)}
          </button>
          {egress.loc && <span className="text-text-secondary">{regionName(egress.loc, locale)}</span>}
        </>
      )}
      <button
        onClick={check}
        disabled={busy}
        className="text-accent hover:underline disabled:opacity-50"
      >
        {busy ? t('net.egressChecking') : result ? t('net.egressRecheck') : t('net.egressCheck')}
      </button>
      {error && <RemoteErrorText raw={error} className="text-[12px]" />}
    </span>
  );
}
