import { describe, it, expect } from 'vitest';
import { getExt, isDataUrlPreview, isUnsupportedExt, looksBinary } from '../preview-kind';

describe('文件预览类型判断', () => {
  it('取扩展名只看文件名，不受目录名里的点影响', () => {
    expect(getExt('C:\\a.b\\Makefile')).toBe('');
    expect(getExt('ssh://dev/C:/v1.2/包.ZIP')).toBe('zip');
  });

  it('Word、exe、zip 无法预览，图片和文本可以', () => {
    for (const ext of ['docx', 'exe', 'zip', 'dll']) expect(isUnsupportedExt(ext)).toBe(true);
    for (const ext of ['png', 'ts', 'md', '']) expect(isUnsupportedExt(ext)).toBe(false);
    expect(isDataUrlPreview('png')).toBe(true);
    expect(isDataUrlPreview('docx')).toBe(false);
  });

  it('含空字符的内容判定为二进制', () => {
    expect(looksBinary('MZ\0\0')).toBe(true);
    expect(looksBinary('普通文本\r\n')).toBe(false);
  });
});
