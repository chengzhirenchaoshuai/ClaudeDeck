import { describe, expect, it } from 'vitest';
import { envActivities, topActivity } from '../env-activity';

describe('各环境的会话动态', () => {
  const sessions = [{ id: 'a' }, { id: 'b' }, { id: 'c', host: 'gc' }, { id: 'd', host: 'gc' }, { id: 'e', host: 'pc' }];
  const state = (awaiting: string[], running: string[], unread: string[]) =>
    ({ awaiting: new Set(awaiting), running: new Set(running), unread: new Set(unread) });

  it('按环境归类，同一环境取最需要留意的；没有动态的环境不出现', () => {
    expect(envActivities(sessions, state(['d'], ['c', 'd', 'b'], ['a', 'b'])))
      .toEqual({ local: 'running', gc: 'awaiting' });
    expect(envActivities(sessions, state([], [], ['e']))).toEqual({ pc: 'unread' });
    expect(envActivities(sessions, state([], [], ['已删除的会话']))).toEqual({});
  });

  it('多个环境合并', () => {
    expect(topActivity([undefined, 'unread', 'running'])).toBe('running');
    expect(topActivity([undefined])).toBeUndefined();
  });
});
