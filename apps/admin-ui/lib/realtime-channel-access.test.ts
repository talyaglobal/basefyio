import { describe, expect, it } from 'vitest';
import { channelAccessSavedMessage, channelPatternProblem, newChannelRule, toggleActor } from './realtime-channel-access';

describe('channel access helpers (#437)', () => {
  it('accepts the patterns the server accepts', () => {
    for (const p of ['*', 'broadcast:*', 'broadcast:private-*', 'table:orders', 'collection:posts', 'broadcast:a:b']) {
      expect(channelPatternProblem(p)).toBeNull();
    }
  });

  it('refuses regular expressions, bare names and too many wildcards', () => {
    expect(channelPatternProblem('')).toMatch(/Enter/);
    expect(channelPatternProblem('broadcast:(a|b)')).toMatch(/only/);
    expect(channelPatternProblem('room-*')).toMatch(/Start with/);
    expect(channelPatternProblem('broadcast:')).toMatch(/Start with/);
    expect(channelPatternProblem('broadcast:*a*b*c*')).toMatch(/wildcards/);
    expect(channelPatternProblem('broadcast:a**')).toMatch(/single/);
    expect(channelPatternProblem(`broadcast:${'x'.repeat(140)}`)).toMatch(/140/);
  });

  it('takes table:public.x as table:x and refuses other schemas', () => {
    expect(channelPatternProblem('table:public.orders')).toBeNull();
    expect(channelPatternProblem('collection:nosql.posts')).toBeNull();
    expect(channelPatternProblem('table:auth.users')).toMatch(/without a schema/);
    expect(channelPatternProblem('collection:my-posts')).toMatch(/without a schema/);
  });

  it('toggles one actor of one action and keeps the order', () => {
    const r = newChannelRule();
    expect(r.send).not.toContain('anon');
    const opened = toggleActor(r, 'send', 'anon', true);
    expect(opened.send).toEqual(['service', 'authenticated', 'anon']);
    expect(opened.join).toEqual(r.join);
    expect(toggleActor(opened, 'send', 'service', false).send).toEqual(['authenticated', 'anon']);
    expect(opened.pattern).toBe('broadcast:private-*');
  });

  it('confirms a save, saying whether the rules are on', () => {
    expect(channelAccessSavedMessage(true)).toBe('Channel access saved: rules are enforced.');
    expect(channelAccessSavedMessage(false)).toBe('Channel access saved: rules are off.');
  });
});
