import { ask } from '@tauri-apps/plugin-dialog';
import { bridge } from './tauri-bridge';
import { t } from './i18n';
import { useSettingsStore } from '../stores/settingsStore';

/**
 * 在远端目录里新建对话前的检查：目录不存在时询问是否创建，检查不了时询问是否仍然继续。
 * 可以继续返回 null（并记进该主机的最近目录）；不能继续返回错误说明，用户自己取消时为空串。
 */
export async function confirmRemoteDir(hostId: string, path: string): Promise<string | null> {
  let status: Awaited<ReturnType<typeof bridge.remoteDir>> | null = null;
  try {
    status = await bridge.remoteDir(hostId, path, false);
  } catch (e) {
    const go = await ask(t('remote.dir.checkFailed').replace('{error}', String(e)), { kind: 'warning' });
    if (!go) return String(e);
  }
  if (status === 'file') return t('remote.dir.isFile');
  if (status === 'missing') {
    if (!(await ask(t('remote.dir.createConfirm').replace('{path}', path)))) return '';
    try {
      await bridge.remoteDir(hostId, path, true);
    } catch (e) {
      return String(e);
    }
  }
  useSettingsStore.getState().addRecentRemotePath(hostId, path);
  return null;
}
