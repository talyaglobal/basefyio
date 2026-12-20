import { channelAllows, channelPatternMatches, firstDenied, parseChannelAccessInput } from './realtime-channel-access';

/**
 * #587: `broadcast:qa-private-*` (send: service) refused `qa-private-x` but let a signed-in user
 * send to `QA-PRIVATE-X`, which fell through to the default. A rule now governs every letter case
 * of the channels it names, and folding case never loosens what the exact-case rules decide.
 */

const settings = (rules: unknown[], def?: unknown) =>
  parseChannelAccessInput({ enabled: true, rules, ...(def ? { default: def } : {}) });

const serviceOnly = { join: ['service'], send: ['service'], presence: ['service'] };
const everyone = { join: ['service', 'authenticated', 'anon'], send: ['service', 'authenticated', 'anon'], presence: ['service', 'authenticated', 'anon'] };

describe('channelPatternMatches ignoreCase', () => {
  it('matches with case by default and without it on request', () => {
    expect(channelPatternMatches('broadcast:qa-private-*', 'broadcast:QA-PRIVATE-X')).toBe(false);
    expect(channelPatternMatches('broadcast:qa-private-*', 'broadcast:QA-PRIVATE-X', true)).toBe(true);
    expect(channelPatternMatches('broadcast:Room-*', 'broadcast:room-1', true)).toBe(true);
    expect(channelPatternMatches('broadcast:room-*', 'broadcast:lobby', true)).toBe(false);
  });
});

describe('#587 case variants are governed by the rule', () => {
  const s = settings([{ pattern: 'broadcast:qa-private-*', ...serviceOnly }], everyone);

  it.each(['broadcast:qa-private-x', 'broadcast:QA-PRIVATE-X', 'broadcast:Qa-Private-x'])(
    'a signed-in user may not send to %s',
    (channel) => {
      expect(channelAllows(s, 'authenticated', 'send', channel)).toBe(false);
      expect(channelAllows(s, 'anon', 'join', channel)).toBe(false);
      expect(channelAllows(s, 'authenticated', 'presence', channel)).toBe(false);
    },
  );

  it('the service key still may', () => {
    expect(channelAllows(s, 'service', 'send', 'broadcast:QA-PRIVATE-X')).toBe(true);
  });

  it('channels the rule does not name keep the default', () => {
    expect(channelAllows(s, 'anon', 'send', 'broadcast:lobby')).toBe(true);
  });

  it('a subscription listing a case variant is refused on join', () => {
    expect(firstDenied(s, 'authenticated', 'join', ['broadcast:lobby', 'broadcast:QA-PRIVATE-X'])).toBe('broadcast:QA-PRIVATE-X');
  });

  it('a mixed-case rule governs the lower-case channel too', () => {
    const m = settings([{ pattern: 'broadcast:Private-*', ...serviceOnly }], everyone);
    expect(channelAllows(m, 'authenticated', 'send', 'broadcast:private-1')).toBe(false);
    expect(channelAllows(m, 'authenticated', 'send', 'broadcast:Private-1')).toBe(false);
  });
});

describe('#587 folding case never loosens a rule', () => {
  // An open rule listed first that, folded, also covers the restricted channels after it.
  const s = settings(
    [
      { pattern: 'broadcast:Public-*', ...everyone },
      { pattern: 'broadcast:public-secret-*', ...serviceOnly },
    ],
    serviceOnly,
  );

  it('the exact-case restricted channel stays restricted', () => {
    expect(channelAllows(s, 'anon', 'send', 'broadcast:public-secret-x')).toBe(false);
  });

  it('the exact-case open channel stays open', () => {
    expect(channelAllows(s, 'anon', 'send', 'broadcast:Public-room')).toBe(true);
  });

  it('a case variant passes only when both readings allow it', () => {
    // Exact case: no rule matches, the (service-only) default refuses.
    expect(channelAllows(s, 'anon', 'send', 'broadcast:PUBLIC-ROOM')).toBe(false);
  });

  it('first-match order is kept: a specific open rule before a broad closed one still opens its channel', () => {
    const o = settings(
      [
        { pattern: 'broadcast:room-public', ...everyone },
        { pattern: 'broadcast:room-*', ...serviceOnly },
      ],
      everyone,
    );
    expect(channelAllows(o, 'anon', 'send', 'broadcast:room-public')).toBe(true);
    expect(channelAllows(o, 'anon', 'send', 'broadcast:ROOM-PUBLIC')).toBe(true);
    expect(channelAllows(o, 'anon', 'send', 'broadcast:ROOM-7')).toBe(false);
  });

  it('the switch off still allows everything', () => {
    expect(channelAllows(null, 'anon', 'send', 'broadcast:QA-PRIVATE-X')).toBe(true);
  });
});
