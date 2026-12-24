/**
 * 后端错误码翻译：Rust 侧返回 `ERR:<代码>[:<参数>...]`（如 `ERR:read_failed:usage:1`），
 * 这里换成 `backendErr.<代码>` 词条，参数依次替换 `{0}` `{1}`；参数本身有 `backendErr.res.<参数>` 词条的
 * 先翻译（usage → 用量）。错误码后面可能跟着 `: <原始详情>`（stderr、解析错误），详情原样保留。
 * 错误码也可能拼在别的报错中间，按全文替换；没有对应词条的原样保留。
 */
import { t } from './i18n';
import { setErrorLocalizer } from './tauri-bridge';

const ERR_CODE_RE = /ERR:([a-z_]+)((?::[\w.-]+)*)/g;

/** 词条存在时返回译文，否则返回 null（translate 找不到词条时返回 key 本身） */
function lookup(key: string): string | null {
  const text = t(key);
  return text === key ? null : text;
}

export function localizeBackendError(message: string): string {
  return message.replace(ERR_CODE_RE, (whole, code: string, rawArgs: string) => {
    const template = lookup(`backendErr.${code}`);
    if (!template) return whole;
    const args = rawArgs ? rawArgs.slice(1).split(':') : [];
    return args.reduce(
      (text, arg, i) => text.split(`{${i}}`).join(lookup(`backendErr.res.${arg}`) ?? arg),
      template,
    );
  });
}

/** 文本里第一个认得出的错误码的译文（不含前后其他文字）；没有时返回 null */
export function firstBackendErrorText(message: string): string | null {
  for (const m of message.matchAll(ERR_CODE_RE)) {
    const text = localizeBackendError(m[0]);
    if (text !== m[0]) return text;
  }
  return null;
}

/** 启动时调用一次（main.tsx） */
export function installBackendErrorLocalizer(): void {
  setErrorLocalizer(localizeBackendError);
}
