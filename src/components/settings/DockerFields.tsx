// 主机表单里「docker 直连」的几项：容器、容器用户、docker.exe 路径。
// 容器列表从本机 docker 读取，只用来帮忙填写；读不到时照样可以手动输入。
import { useCallback, useEffect, useState } from 'react';
import { open as openDialog } from '@tauri-apps/plugin-dialog';
import { bridge, type DockerContainer } from '../../lib/tauri-bridge';
import { useT } from '../../lib/i18n';
import { RemoteErrorText } from './RemoteErrorText';

export interface DockerForm {
  container: string;
  containerUser: string;
  dockerPath: string;
}

export function DockerFields({ value, onChange, inputCls, btnCls }: {
  value: DockerForm;
  onChange: (patch: Partial<DockerForm>) => void;
  inputCls: string;
  btnCls: string;
}) {
  const t = useT();
  const [containers, setContainers] = useState<DockerContainer[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async (dockerPath: string) => {
    setLoading(true);
    try {
      setContainers(await bridge.listDockerContainers(dockerPath.trim() || null));
      setError(null);
    } catch (e) {
      setContainers([]);
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  // 打开表单时读一次；之后改了路径由用户点「刷新」，避免边输入边启动程序
  useEffect(() => {
    load(value.dockerPath);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [load]);

  const pickDocker = async () => {
    const selected = await openDialog({
      multiple: false,
      directory: false,
      title: t('remote.docker.pathPick'),
      filters: [{ name: 'docker.exe', extensions: ['exe'] }],
    }).catch(() => null);
    if (typeof selected !== 'string') return;
    onChange({ dockerPath: selected });
    load(selected);
  };

  const state = containers.find((c) => c.name === value.container.trim())?.state;

  return (
    <>
      <div className="grid grid-cols-2 gap-2">
        <label className="block text-xs text-text-secondary">
          {t('remote.docker.container')}
          <div className="mt-1 flex gap-1">
            <input className={inputCls} list="docker-containers" value={value.container} spellCheck={false}
              onChange={(e) => onChange({ container: e.target.value })} />
            <button type="button" className={`${btnCls} whitespace-nowrap`} disabled={loading}
              onClick={() => load(value.dockerPath)}>
              {t('remote.docker.reload')}
            </button>
          </div>
          <datalist id="docker-containers">
            {containers.map((c) => <option key={c.name} value={c.name}>{`${c.image} · ${c.state}`}</option>)}
          </datalist>
        </label>
        <label className="block text-xs text-text-secondary">
          {t('remote.docker.user')}
          <input className={`${inputCls} mt-1`} value={value.containerUser} spellCheck={false}
            onChange={(e) => onChange({ containerUser: e.target.value })} />
        </label>
      </div>
      {state && state !== 'running' && (
        <div className="text-[11px] text-amber-600">{t('remote.docker.notRunning').replace('{state}', state)}</div>
      )}
      <div className="text-[11px] text-text-tertiary">{t('remote.docker.userHint')}</div>
      <label className="block text-xs text-text-secondary">
        {t('remote.docker.path')}
        <div className="mt-1 flex gap-1">
          <input className={inputCls} value={value.dockerPath} spellCheck={false}
            placeholder={t('remote.docker.pathPlaceholder')}
            onChange={(e) => onChange({ dockerPath: e.target.value })} />
          <button type="button" className={`${btnCls} whitespace-nowrap`} onClick={pickDocker}>
            {t('remote.identityPick')}
          </button>
        </div>
      </label>
      {error && <RemoteErrorText raw={error} className="text-[11px]" />}
    </>
  );
}
