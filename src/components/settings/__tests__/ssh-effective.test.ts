import { describe, expect, it } from 'vitest';
import { summarizeEffective } from '../SshEffectiveHint';
import type { SshEffective } from '../../../lib/tauri-bridge';

const alias: SshEffective = {
  hostname: '127.0.0.1',
  user: 'abc',
  port: 2222,
  identityFiles: ['~/.ssh/id_gc'],
  proxyJump: null,
};

describe('summarizeEffective', () => {
  it('别名：端口、私钥都来自 ssh 配置', () => {
    expect(summarizeEffective(alias, '', '')).toEqual({
      target: 'abc@127.0.0.1:2222',
      identities: ['~/.ssh/id_gc'],
      overriddenPort: null,
      proxyJump: null,
    });
  });

  it('表单填了不同端口：以表单为准并提示覆盖了配置', () => {
    const s = summarizeEffective(alias, '2200', '');
    expect(s.target).toBe('abc@127.0.0.1:2200');
    expect(s.overriddenPort).toBe(2222);
    // 填得和配置一样不提示
    expect(summarizeEffective(alias, '2222', '').overriddenPort).toBeNull();
  });

  it('配置里没写端口（默认 22）时填端口不算覆盖；端口不合法时按配置', () => {
    const plain = { ...alias, port: 22 };
    expect(summarizeEffective(plain, '2200', '').overriddenPort).toBeNull();
    expect(summarizeEffective(plain, 'abc', '').target).toBe('abc@127.0.0.1:22');
  });

  it('表单的私钥排在前面并去重', () => {
    expect(summarizeEffective(alias, '', ' C:/k/id ').identities).toEqual(['C:/k/id', '~/.ssh/id_gc']);
    expect(summarizeEffective(alias, '', '~/.ssh/id_gc').identities).toEqual(['~/.ssh/id_gc']);
    expect(summarizeEffective({ ...alias, identityFiles: [] }, '', '').identities).toEqual([]);
  });
});
