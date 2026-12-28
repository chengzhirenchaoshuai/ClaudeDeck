import { expect, it } from 'vitest';

const FILES = import.meta.glob<string>(['../../**/*.{ts,tsx}', '!../../**/__tests__/**'], { query: '?raw', import: 'default', eager: true });

// Tauri 的对话框插件把 window.confirm 换成了异步函数：返回的 Promise 恒为真，
// `if (!confirm(...)) return` 拦不住，会不等用户回答就往下执行。要用 plugin-dialog 的 ask 并 await
it('不使用原生 confirm()', () => {
  const hits = Object.entries(FILES).flatMap(([file, src]) =>
    src.split('\n').flatMap((line, i) =>
      /(^|[^.\w])(window\.)?confirm\(/.test(line) && !/^\s*(\/\/|\*)/.test(line) ? [`${file}:${i + 1}`] : []));
  expect(Object.keys(FILES).length).toBeGreaterThan(50);
  expect(hits).toEqual([]);
});
