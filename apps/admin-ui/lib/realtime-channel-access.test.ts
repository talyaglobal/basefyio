import { describe, expect, it } from 'vitest';
import { createTranslator } from 'next-intl';
import realtime from '../messages/en/realtime.json';
import { channelPatternProblem, newChannelRule, toggleActor } from './realtime-channel-access';

const t = createTranslator({ locale: 'en', namespace: 'realtime.access.problem', messages: { realtime } });
/** The sentence the card shows. */
const problem = (pattern: string) => {
  const found = channelPatternProblem(pattern);
  return found && t(found.key, found.values);
};

describe('channel access helpers (#437)', () => {
  it('accepts the patterns the server accepts', () => {
    for (const p of ['*', 'broadcast:*', 'broadcast:private-*', 'table:orders', 'collection:posts', 'broadcast:a:b']) {
      expect(channelPatternProblem(p)).toBeNull();
    }
  });

  it('refuses regular expressions, bare names and too many wildcards', () => {
    expect(problem('')).toMatch(/Enter/);
    expect(problem('broadcast:(a|b)')).toMatch(/only/);
    expect(problem('room-*')).toMatch(/Start with/);
    expect(problem('broadcast:')).toMatch(/Start with/);
    expect(problem('broadcast:*a*b*c*')).toMatch(/wildcards/);
    expect(problem('broadcast:a**')).toMatch(/single/);
    expect(problem(`broadcast:${'x'.repeat(140)}`)).toMatch(/140/);
  });

  it('takes table:public.x as table:x and refuses other schemas', () => {
    expect(channelPatternProblem('table:public.orders')).toBeNull();
    expect(channelPatternProblem('collection:nosql.posts')).toBeNull();
    expect(problem('table:auth.users')).toMatch(/without a schema/);
    expect(problem('collection:my-posts')).toMatch(/without a schema/);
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

});
