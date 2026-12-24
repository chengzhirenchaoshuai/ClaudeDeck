// 远程主机的出口 IP：默认不查，点按钮才向 api.anthropic.com 查一次（走与访问 Anthropic 相同的路）。
// 只在有可用的路（透明代理或可用的代理）时由父组件渲染；后端没有可用代理时也不会查。
import { useState } from 'react';
import { bridge, type RemoteEgress } from '../../lib/tauri-bridge';
import { useT } from '../../lib/i18n';
import { RemoteErrorText } from './RemoteErrorText';

/** 出口 IP 和国家/地区代码，如 `203.0.113.5 · KR` */
export function egressText(egress: NonNullable<RemoteEgress['egress']>): string {
  return [egress.ip, egress.loc].filter(Boolean).join(' · ');
}

export function EgressCheck({ hostId }: { hostId: string }) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<RemoteEgress | null>(null);
  const [error, setError] = useState('');

  const check = async () => {
    setBusy(true);
    setError('');
    try {
      setResult(await bridge.getRemoteEgress(hostId));
    } catch (e) {
      setResult(null);
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const text = !result
    ? null
    : !result.checked
      ? t('net.egressNoRoute')
      : result.egress
        ? egressText(result.egress)
        : t('net.egressUnknown');

  return (
    <span className="inline-flex flex-wrap items-center gap-2 text-[12px]">
      {text && <span className="text-text-secondary break-all">{text}</span>}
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
