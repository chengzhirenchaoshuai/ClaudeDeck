// 聊天区通用的显示格式化：模型名、token 数、耗时。
import { MODEL_OPTIONS } from '../../stores/settingsStore';
import { displayProviderModelName } from '../../lib/deepseek-models';

/** Map raw model ID to friendly display name */
export function getModelDisplayName(modelId: string): string {
  const option = MODEL_OPTIONS.find((m) => modelId === m.id);
  if (option) return option.short;
  // 列表里还没收录的官方模型（CLI 比应用先更新）：claude-opus-5-6[1m] → Opus 5.6 1M
  const m = modelId.match(/^claude-(fable|opus|sonnet|haiku)-(\d{1,2})(?:-(\d{1,2}))?(?:-\d{8})?(\[1m\])?$/);
  if (m) return `${m[1][0].toUpperCase()}${m[1].slice(1)} ${m[2]}${m[3] ? `.${m[3]}` : ''}${m[4] ? ' 1M' : ''}`;
  return displayProviderModelName(modelId);
}

/** Format token count: "3.2k" for >=1000, raw number for <1000 */
export function formatTokens(n: number): string {
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

/** Format elapsed seconds into "Xm Ys" or "Xs" */
export function formatElapsed(ms: number): string {
  const totalSec = Math.floor(ms / 1000);
  if (totalSec < 60) return `${totalSec}s`;
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${m}m ${s}s`;
}
