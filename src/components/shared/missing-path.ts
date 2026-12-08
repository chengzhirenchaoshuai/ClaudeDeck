/**
 * 消息里指向尚不存在文件的链接：弱化样式 + 点击时重新确认。
 * 文件链接（MarkdownRenderer、UserMessage）、目录链接（InlineDirChip）、纯路径清单共用。
 */
import { t } from '../../lib/i18n';
import { checkPathNow } from '../../stores/pathExistStore';
import { showToast } from './Toast';

/** 叠加在原链接样式上：虚线边框、半透明，深浅主题和用户气泡里都适用 */
export const MISSING_PATH_CLASS = 'border-dashed opacity-55';

/**
 * 点击不存在的链接：重新查一次，已经生成就照常打开，否则提示还不存在。
 * 返回 Promise 便于调用方忽略。
 */
export async function openIfExists(path: string, open: () => void): Promise<void> {
  if (await checkPathNow(path)) open();
  else showToast(t('md.pathStillMissing').replace('{path}', path), 'info');
}
