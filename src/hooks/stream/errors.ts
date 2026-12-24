// 流消息里的错误文案：命中已知类别时显示友好提示，原始错误放进可折叠的详情里。
import { t } from '../../lib/i18n';
import { explainRemoteError } from '../../lib/remote-error';
import { firstBackendErrorText, localizeBackendError } from '../../lib/backend-error';

const ERROR_CATEGORIES: ReadonlyArray<{ pattern: RegExp; i18nKey: string }> = [
  { pattern: /40[13]|unauthorized|invalid.*key|api.key.*invalid/i, i18nKey: 'error.invalidKey' },
  { pattern: /429|rate.limit|too.many.request/i, i18nKey: 'error.rateLimit' },
  { pattern: /quota|insufficient.*balance|credit|billing/i, i18nKey: 'error.quotaExceeded' },
  { pattern: /model.*not.found|invalid.*model|not_found.*model/i, i18nKey: 'error.modelNotFound' },
  { pattern: /timeout|timed?.out|ECONNREFUSED|ECONNRESET|ENOTFOUND/i, i18nKey: 'error.networkError' },
  { pattern: /network|fetch.failed|dns/i, i18nKey: 'error.networkError' },
  { pattern: /permission.denied|operation.not.permitted|access.denied|forbidden/i, i18nKey: 'error.permissionDenied' },
  { pattern: /overloaded|capacity|503|service.unavailable/i, i18nKey: 'error.serviceUnavailable' },
  { pattern: /not.installed|command.not.found/i, i18nKey: 'error.cliNotInstalled' },
  { pattern: /token.*limit|context.*length|too.long/i, i18nKey: 'error.tokenLimit' },
];

/**
 * remote：远程会话的报错先按 ssh / 远端 shell 的常见原因识别（连不上、缺 claude、目录不存在等）。
 * 报错里带后端错误码（如远端启动脚本输出的 ERR:proxy_blocked_none）时，直接用它的译文作提示，详情里也换成译文。
 */
export function formatErrorForUser(rawInput: string, remote = false): string {
  if (!rawInput || rawInput.length < 10) return localizeBackendError(rawInput ?? '');
  const coded = firstBackendErrorText(rawInput);
  const raw = localizeBackendError(rawInput);
  const remoteKey = remote && !coded ? explainRemoteError(raw, { launch: true }) : null;
  const match = ERROR_CATEGORIES.find((c) => c.pattern.test(raw));
  const friendly = coded ?? (remoteKey ? t(remoteKey) : match ? t(match.i18nKey) : t('error.genericFallback'));
  return `${friendly}\n\n<details>\n<summary>${t('error.showDetails')}</summary>\n\n\`\`\`\n${raw}\n\`\`\`\n\n</details>`;
}
