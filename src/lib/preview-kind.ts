// 文件预览的类型判断，fileStore（决定怎么读）和 FilePreview（决定怎么显示）共用

export const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'ico']);
export const VIDEO_EXTS = new Set(['mp4', 'webm', 'mov', 'avi']);
export const AUDIO_EXTS = new Set(['mp3', 'wav', 'ogg', 'aac', 'm4a']);
export const PDF_EXT = 'pdf';

/** 已知无法预览的格式：不读内容。没列到的格式按文本读，读到二进制内容再判定为无法预览 */
const UNSUPPORTED_EXTS = new Set([
  'zip', 'tar', 'gz', 'tgz', 'bz2', 'xz', 'rar', '7z', 'jar', 'war',
  'exe', 'dll', 'msi', 'sys', 'com', 'dmg', 'pkg', 'apk', 'iso', 'img', 'so', 'o', 'obj', 'lib', 'pdb',
  'woff', 'woff2', 'ttf', 'otf', 'eot',
  'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'db', 'sqlite', 'class', 'pyc',
]);

export function getExt(path: string): string {
  const name = path.split(/[\\/]/).pop() ?? '';
  const dot = name.lastIndexOf('.');
  return dot >= 0 ? name.slice(dot + 1).toLowerCase() : '';
}

/** 以 base64 data URL 读取并渲染的格式 */
export function isDataUrlPreview(ext: string): boolean {
  return IMAGE_EXTS.has(ext) || VIDEO_EXTS.has(ext) || AUDIO_EXTS.has(ext) || ext === PDF_EXT;
}

export function isUnsupportedExt(ext: string): boolean {
  return UNSUPPORTED_EXTS.has(ext);
}

/** 按文本读出来的内容其实是二进制：文本文件里不会有空字符 */
export function looksBinary(content: string): boolean {
  return content.includes('\0');
}
