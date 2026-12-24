/**
 * 后端错误码翻译：Rust 侧返回 `ERR:<代码>:<参数>`（如 `ERR:remote_timeout:30`），
 * 这里换成 `backendErr.<代码>` 词条，参数替换 `{arg}`。错误码可能被拼在别的报错中间，按全文替换；
 * 没有对应词条的原样保留。
 */
import { t } from './i18n';
import { setErrorLocalizer } from './tauri-bridge';

const ERR_CODE_RE = /ERR:([a-z_]+):([\w.-]*)/g;

export function localizeBackendError(message: string): string {
  return message.replace(ERR_CODE_RE, (whole, code: string, arg: string) => {
    const key = `backendErr.${code}`;
    const text = t(key);
    return text === key ? whole : text.replace('{arg}', arg);
  });
}

/** 启动时调用一次（main.tsx） */
export function installBackendErrorLocalizer(): void {
  setErrorLocalizer(localizeBackendError);
}
