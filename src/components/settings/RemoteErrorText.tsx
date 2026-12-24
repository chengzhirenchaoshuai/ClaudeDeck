import { useT } from '../../lib/i18n';
import { explainRemoteError } from '../../lib/remote-error';

/** 远程报错：认得出原因时先显示中文提示，原始报错照常显示在下面 */
export function RemoteErrorText({ raw, className = 'text-xs' }: { raw: string; className?: string }) {
  const t = useT();
  const key = explainRemoteError(raw);
  return (
    <div className={`${className} text-red-500 break-words space-y-0.5`}>
      {key && <div>{t(key)}</div>}
      <div className={key ? 'opacity-70 whitespace-pre-wrap' : 'whitespace-pre-wrap'}>{raw}</div>
    </div>
  );
}
