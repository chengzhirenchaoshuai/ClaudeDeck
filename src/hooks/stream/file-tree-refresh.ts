// 改动文件的工具完成后，防抖刷新文件树，并重新确认消息里标成“不存在”的文件链接。
import { useChatStore } from '../../stores/chatStore';
import { useFileStore } from '../../stores/fileStore';
import { scheduleRecheckMissingPaths } from '../../stores/pathExistStore';

// --- File tree auto-refresh on file-mutating tool completions ---
// Tools that may create/modify/delete files in the working directory.
const FILE_MUTATING_TOOLS = new Set([
  'Write', 'Edit', 'MultiEdit', 'Bash', 'BatchTool',
]);

// Debounce tree refresh to batch rapid tool completions (e.g. parallel agents).
let _fileRefreshTimer: ReturnType<typeof setTimeout> | null = null;

function _scheduleFileTreeRefresh() {
  if (_fileRefreshTimer) return; // already scheduled
  _fileRefreshTimer = setTimeout(() => {
    _fileRefreshTimer = null;
    useFileStore.getState().refreshTree();
  }, 300);
}

/** tool_result 对应的工具是不是可能改动文件的工具（有 tool_name 直接判断，否则查父 tool_use 消息） */
function isFileMutatingTool(tabId: string, toolUseId?: string, toolName?: string): boolean {
  if (toolName && FILE_MUTATING_TOOLS.has(toolName)) return true;
  if (!toolUseId) return false;
  const messages = useChatStore.getState().getTab(tabId)?.messages ?? [];
  const parent = messages.find((m) => m.id === toolUseId);
  return !!parent?.toolName && FILE_MUTATING_TOOLS.has(parent.toolName);
}

/**
 * If the tool_result's parent tool_use was a file-mutating tool,
 * schedule a debounced file tree refresh.
 */
export function maybeRefreshFileTree(tabId: string, toolUseId?: string, toolName?: string) {
  if (isFileMutatingTool(tabId, toolUseId, toolName)) {
    _scheduleFileTreeRefresh();
    scheduleRecheckMissingPaths();
  }
}

/**
 * 改动文件的工具完成后重新确认标成不存在的文件链接（不刷新文件树）。
 * 文件可能写在项目外、远程主机上，本机文件监听收不到，只能靠这里补上
 */
export function maybeRecheckMissingPaths(tabId: string, toolUseId?: string, toolName?: string) {
  if (isFileMutatingTool(tabId, toolUseId, toolName)) scheduleRecheckMissingPaths();
}
