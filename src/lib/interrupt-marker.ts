/** CLI 在回合被中断时写入的用户记录（不是用户输入） */
const MARKER_RE = /^\[Request interrupted by user( for tool use)?\]$/;

export function isInterruptMarker(content: unknown): boolean {
  const text = typeof content === 'string'
    ? content
    : Array.isArray(content) && content.length === 1
      ? (content[0] as { text?: unknown } | null)?.text
      : undefined;
  return typeof text === 'string' && MARKER_RE.test(text.trim());
}
