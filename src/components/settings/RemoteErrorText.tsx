import { useT } from '../../lib/i18n';
import { explainRemoteError } from '../../lib/remote-error';
import { localizeBackendError } from '../../lib/backend-error';

/**
 * 远程报错：认得出原因时先显示提示，报错原文照常显示在下面。
 * 报错里的错误码在渲染时按当前语言翻译（useT 订阅了语言，切换后会重新渲染）
 */
export function RemoteErrorText({ raw, className = 'text-xs' }: { raw: string; className?: string }) {
  const t = useT();
  const text = localizeBackendError(raw);
  const key = explainRemoteError(text);
  return (
    <div className={`${className} text-red-500 break-words space-y-0.5`}>
      {key && <div>{t(key)}</div>}
      <div className={key ? 'opacity-70 whitespace-pre-wrap' : 'whitespace-pre-wrap'}>{text}</div>
    </div>
  );
}
