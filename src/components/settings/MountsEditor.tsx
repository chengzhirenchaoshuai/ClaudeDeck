// 主机表单里的「目录映射」：本机目录挂进了远端（如 Docker 容器的 bind mount）时登记在这里，
// 落在映射目录里的远程文件由本机直接读写（更快，文件面板也能改文件），也能在侧栏直接选本机文件夹。
// 实际挂载要在远端配置好，这里只登记对应关系。
// 从另一台电脑连进来时，那个目录不在这台电脑上：勾选 linkOnly，只换算会话里的路径，不读写本机。
import { open as openDialog } from '@tauri-apps/plugin-dialog';
import type { PathMount } from '../../lib/tauri-bridge';
import { useT } from '../../lib/i18n';

const INPUT_CLS = `min-w-0 flex-1 px-2.5 py-1.5 rounded border border-border-subtle bg-bg-secondary
  text-xs text-text-primary placeholder:text-text-tertiary outline-none focus:border-accent`;
const BTN_CLS = `px-2.5 py-1.5 rounded border border-border-subtle text-xs text-text-muted whitespace-nowrap
  hover:bg-bg-secondary hover:text-text-primary transition-smooth`;

export function MountsEditor({ mounts, linux, onChange }: {
  mounts: PathMount[];
  linux: boolean;
  onChange: (mounts: PathMount[]) => void;
}) {
  const t = useT();
  const update = (i: number, patch: Partial<PathMount>) =>
    onChange(mounts.map((m, j) => (j === i ? { ...m, ...patch } : m)));

  const pickLocal = async (i: number) => {
    const selected = await openDialog({
      directory: true,
      multiple: false,
      title: t('remote.mounts.pickLocal'),
      defaultPath: mounts[i].local || undefined,
    }).catch(() => null);
    if (typeof selected === 'string') update(i, { local: selected });
  };

  return (
    <div className="space-y-1.5">
      <div className="text-xs text-text-secondary">{t('remote.mounts')}</div>
      {mounts.map((m, i) => (
        <div key={i} className="space-y-1">
          <div className="flex items-center gap-1.5">
            <input className={INPUT_CLS} value={m.local} spellCheck={false}
              placeholder={t(m.linkOnly ? 'remote.mounts.hostPlaceholder' : 'remote.mounts.localPlaceholder')}
              onChange={(e) => update(i, { local: e.target.value })} />
            {!m.linkOnly && (
              <button type="button" className={BTN_CLS} onClick={() => pickLocal(i)}>{t('remote.identityPick')}</button>
            )}
            <span className="text-text-tertiary text-xs">↔</span>
            <input className={INPUT_CLS} value={m.remote} spellCheck={false}
              placeholder={t(linux ? 'remote.mounts.remotePlaceholderLinux' : 'remote.mounts.remotePlaceholder')}
              onChange={(e) => update(i, { remote: e.target.value })} />
            <button type="button" className={BTN_CLS} title={t('remote.delete')}
              onClick={() => onChange(mounts.filter((_, j) => j !== i))}>✕</button>
          </div>
          <label className="flex w-fit items-center gap-1.5 select-none text-[11px] text-text-muted cursor-pointer"
            title={t('remote.mounts.linkOnlyHint')}>
            <input type="checkbox" checked={!!m.linkOnly} onChange={(e) => update(i, { linkOnly: e.target.checked })} />
            {t('remote.mounts.linkOnly')}
          </label>
        </div>
      ))}
      <button type="button" className={BTN_CLS} onClick={() => onChange([...mounts, { local: '', remote: '' }])}>
        {t('remote.mounts.add')}
      </button>
      <div className="text-[11px] text-text-tertiary">{t('remote.mounts.hint')}</div>
    </div>
  );
}
