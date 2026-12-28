import { describe, expect, it } from 'vitest';
import { windowTitle } from '../useWindowTitle';

describe('windowTitle', () => {
  it('写明模式和项目名，没有的部分省略', () => {
    expect(windowTitle('容器 · gc', 'ssh://gc/workspace/proj')).toMatch(/^容器 · gc · proj - ClaudeDeck/);
    expect(windowTitle('直装', 'F:\\AI\\proj\\')).toMatch(/^直装 · proj - ClaudeDeck/);
    expect(windowTitle('', 'F:/AI/proj')).toMatch(/^proj - ClaudeDeck/);
    expect(windowTitle('', '')).toMatch(/^ClaudeDeck/);
  });
});
