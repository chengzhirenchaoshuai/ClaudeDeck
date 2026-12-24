// 主机表单里「连接目标」下方的提示：用 ssh -G 展开 ssh 配置，显示实际会连到的用户、主机、端口和私钥。
// 填的是 ~/.ssh/config 里的别名时，能直接看到别名对应的端口、私钥，避免重复填写或填错。
import { useEffect, useState } from 'react';
import { bridge } from '../../lib/tauri-bridge';
import type { SshEffective } from '../../lib/tauri-bridge';
import { useT } from '../../lib/i18n';
import { localizeBackendError } from '../../lib/backend-error';

export interface EffectiveSummary {
  /** user@host:port（表单里填了端口时以表单为准，ssh 的 -p 会覆盖配置） */
  target: string;
  /** 表单里的私钥在前（ssh 的 -i 会先于配置里的私钥尝试），配置里的在后，去重 */
  identities: string[];
  /** 表单填的端口与 ssh 配置里的不同时，为配置里的端口 */
  overriddenPort: number | null;
  proxyJump: string | null;
}

export function summarizeEffective(eff: SshEffective, formPort: string, formIdentity: string): EffectiveSummary {
  const port = Number(formPort.trim());
  const usePort = Number.isInteger(port) && port > 0 ? port : eff.port;
  const identities = [formIdentity.trim(), ...eff.identityFiles].filter(
    (v, i, all) => v && all.indexOf(v) === i,
  );
  return {
    target: `${eff.user ? `${eff.user}@` : ''}${eff.hostname}:${usePort}`,
    identities,
    overriddenPort: usePort !== eff.port && eff.port !== 22 ? eff.port : null,
    proxyJump: eff.proxyJump,
  };
}

export function SshEffectiveHint({ destination, port, identityFile }: {
  destination: string;
  port: string;
  identityFile: string;
}) {
  const t = useT();
  const [eff, setEff] = useState<SshEffective | string | null>(null);

  useEffect(() => {
    const dest = destination.trim();
    if (!dest) {
      setEff(null);
      return;
    }
    // 输入停顿后再查，丢弃过期的结果
    let stale = false;
    const timer = setTimeout(() => {
      bridge.resolveSshDestination(dest)
        .then((r) => { if (!stale) setEff(r); })
        .catch((e) => { if (!stale) setEff(String(e)); });
    }, 400);
    return () => { stale = true; clearTimeout(timer); };
  }, [destination]);

  if (!eff) return null;
  if (typeof eff === 'string') {
    return <div className="mt-1 text-[11px] text-red-500 break-all">{localizeBackendError(eff)}</div>;
  }
  const s = summarizeEffective(eff, port, identityFile);
  return (
    <div className="mt-1 space-y-0.5 text-[11px] text-text-tertiary break-all">
      <div>
        {t('remote.effective.target')}{s.target}
        {s.proxyJump && ` · ${t('remote.effective.jump')}${s.proxyJump}`}
      </div>
      <div>
        {t('remote.effective.identity')}
        {s.identities.length > 0 ? s.identities.join(', ') : t('remote.effective.noIdentity')}
      </div>
      {s.overriddenPort !== null && (
        <div className="text-amber-600">
          {t('remote.effective.portOverride').replace('{port}', String(s.overriddenPort))}
        </div>
      )}
    </div>
  );
}
