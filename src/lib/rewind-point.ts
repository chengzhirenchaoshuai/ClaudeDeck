import { bridge } from './tauri-bridge';
import { useSessionStore } from '../stores/sessionStore';
import { isInterruptMarker } from './interrupt-marker';
import type { Turn } from './turns';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * 回退点对应的 JSONL 用户记录 uuid：
 * 实时会话取流里的 checkpointUuid；从磁盘加载的会话，消息 ID 本身就是记录 uuid。
 */
export function recordUuidOf(turn: Turn): string {
  const id = turn.checkpointUuid || turn.userMessageId;
  if (!UUID_RE.test(id)) throw new Error('该消息没有可用的记录 ID');
  return id;
}

/** CLI 是否已记录这一轮的用户消息（能取到记录 uuid） */
export function hasRecordUuid(turn: Turn): boolean {
  return UUID_RE.test(turn.checkpointUuid || turn.userMessageId);
}

/** 在会话列表里找到该会话的 JSONL 路径；还没出现时刷新列表再找（新会话文件可能刚写入） */
async function findSessionPath(sessionId: string): Promise<string | null> {
  const find = () =>
    useSessionStore.getState().sessions.find((s) => s.id === sessionId && s.path)?.path ?? null;
  let path = find();
  if (path) return path;
  await useSessionStore.getState().fetchSessions();
  path = find();
  if (path) return path;
  // 远程会话不在本机列表里，再刷新一次远程列表
  await useSessionStore.getState().fetchRemoteSessions();
  return find();
}

/**
 * 计算回退到某一轮时，CLI 应该续接到哪条消息（--resume-session-at 的参数）：
 * 即该轮用户消息之前、最近的一条助手消息的 uuid。
 * 返回 null 表示回退到第一轮（之前没有任何历史），应当开启全新会话。
 * 找不到会话文件或消息链不完整时抛出错误，调用方应中止回退，而不是悄悄丢掉全部上下文。
 */
export async function resolveResumeAt(sessionId: string, userRecordUuid: string): Promise<string | null> {
  const records = await loadRecords(sessionId);
  const start = records.find((r) => r.uuid === userRecordUuid);
  if (!start) throw new Error('会话文件里没有该消息');
  return walkToAssistant(records, start);
}

/**
 * 最后一轮刚发出、CLI 还没回显记录 uuid 时的定位（例如进程还在启动，或回显还没到）。
 * 调用前必须先结束 CLI 进程，保证会话文件不再变化。
 * prevRecordUuid 是上一轮用户消息的记录 uuid，没有上一轮时直接返回 null（开新会话）。
 * - 文件里最后一条用户输入就是上一轮那条：CLI 还没写入这条消息，续接到文件末尾最后一条助手消息；
 * - 否则最后一条用户输入就是这条消息（或 CLI 自动补发的），从它往前找。
 */
export async function resolveResumeAtForLatest(sessionId: string, prevRecordUuid: string | null): Promise<string | null> {
  if (!prevRecordUuid) return null;
  const records = (await loadRecords(sessionId)).filter((r) => !r.isSidechain);
  let lastPrompt: Record<string, unknown> | undefined;
  let last: Record<string, unknown> | undefined;
  for (const r of records) {
    if (isPromptRecord(r)) lastPrompt = r;
    if (r.type === 'user' || r.type === 'assistant') last = r;
  }
  if (!lastPrompt) throw new Error('会话文件里没有用户消息');
  if (lastPrompt.uuid === prevRecordUuid) {
    const anchor = walkToAssistant(records, { parentUuid: last?.uuid });
    if (!anchor) throw new Error('会话文件里没有助手消息');
    return anchor;
  }
  return walkToAssistant(records, lastPrompt);
}

/** 用户真正输入的消息记录（排除工具结果、系统注入和压缩摘要） */
function isPromptRecord(r: Record<string, unknown>): boolean {
  if (r.type !== 'user' || r.isMeta || r.isCompactSummary) return false;
  const content = (r.message as { content?: unknown } | undefined)?.content;
  if (isInterruptMarker(content)) return false;
  if (typeof content === 'string') return true;
  return Array.isArray(content)
    && !content.some((b) => (b as { type?: string } | null)?.type === 'tool_result');
}

async function loadRecords(sessionId: string): Promise<Array<Record<string, unknown>>> {
  const path = await findSessionPath(sessionId);
  if (!path) throw new Error('找不到会话文件');
  return (await bridge.loadSession(path)) as Array<Record<string, unknown>>;
}

/** 助手消息是否有正文或工具调用：同一条回复会拆成多条记录，按 message.id 合起来看 */
function messageIdsWithOutput(records: Array<Record<string, unknown>>): Set<unknown> {
  const ids = new Set<unknown>();
  for (const r of records) {
    if (r.type === 'assistant' && hasOutput(r)) ids.add((r.message as { id?: unknown }).id);
  }
  ids.delete(undefined);
  return ids;
}

function hasOutput(r: Record<string, unknown>): boolean {
  const content = (r.message as { content?: unknown } | undefined)?.content;
  return !Array.isArray(content)
    || content.some((b) => !['thinking', 'redacted_thinking'].includes((b as { type?: string } | null)?.type ?? ''));
}

/**
 * 从某条用户记录沿 parentUuid 往前，找到最近的助手消息；一直找不到返回 null（回到第一轮）。
 * 只有思考内容的回复（思考时被终止）不能作为回退点：CLI 加载历史时会丢掉它，
 * 以它续接会报 No message found 并退出。这时改用它后面的中断标记或前面的用户消息（实测 CLI 都接受）。
 */
function walkToAssistant(records: Array<Record<string, unknown>>, start: Record<string, unknown>): string | null {
  const byUuid = new Map<string, Record<string, unknown>>();
  for (const r of records) {
    if (typeof r.uuid === 'string') byUuid.set(r.uuid, r);
  }

  const withOutput = messageIdsWithOutput(records);
  let nearestUser: string | undefined;
  let skippedThinking = false;
  const seen = new Set<string>();
  let parent = start.parentUuid;
  while (typeof parent === 'string' && parent && !seen.has(parent)) {
    seen.add(parent);
    const record = byUuid.get(parent);
    if (!record) throw new Error('消息链不完整');
    if (record.type === 'assistant') {
      const id = (record.message as { id?: unknown } | undefined)?.id;
      if (hasOutput(record) || withOutput.has(id)) return record.uuid as string;
      if (nearestUser) return nearestUser;
      skippedThinking = true;
    } else if (record.type === 'user' && !record.isMeta) {
      if (skippedThinking) return record.uuid as string;
      nearestUser ??= record.uuid as string;
    }
    parent = record.parentUuid;
  }
  return null;
}
