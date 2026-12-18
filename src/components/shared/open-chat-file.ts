/**
 * 会话里点击文件链接：图片直接弹出可缩放的大图浮层，其他文件仍在侧边栏预览。
 * 文件块、纯路径清单、工具卡片、压缩提示等会话内的文件入口共用。
 */
import { useFileStore } from '../../stores/fileStore';
import { getExt, IMAGE_EXTS } from '../../lib/preview-kind';
import { useLightboxStore } from './ImageLightbox';

/** 是否按图片弹窗打开（svg 也是图片，后端读取时带 image/svg+xml） */
export function isLightboxImage(path: string): boolean {
  const ext = getExt(path);
  return IMAGE_EXTS.has(ext) || ext === 'svg';
}

/** path 需已是可读取的路径（远程项目里是 ssh:// 形式） */
export function openChatFile(path: string): void {
  if (isLightboxImage(path)) {
    const name = path.split(/[\\/]/).pop() || path;
    useLightboxStore.getState().openFile(path, name);
  } else {
    useFileStore.getState().selectFile(path);
  }
}
