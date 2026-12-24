import { AnnouncementMailService } from './announcement-mail.service';
import {
  ChangelogListEntry,
  announceableEntries,
  entriesForUser,
  isExcludedEmail,
  parseExcludeList,
  renderDigest,
  unsubscribeHeaders,
} from './announcement-content';
import { signUnsubscribeToken, unsubscribeSigningKey, verifyUnsubscribeToken } from './announcement-token';

const NOW = new Date('2026-12-08T07:00:00Z');

const CHANGELOG: ChangelogListEntry[] = [
  { slug: 'release-5-2-2', date: '2026-12-08', title: 'A tidier project setup', kind: 'bugfix', version: 'v5.2.2', summary: 'fixes' },
  { slug: 'release-5-2-1', date: '2026-12-07', title: 'Edge Functions', kind: 'feature', version: 'v5.2.1', summary: 'Run code at the edge.' },
  { slug: 'release-5-2-0', date: '2026-12-06', title: 'Faster SQL editor', kind: 'improvement', version: 'v5.2.0', summary: 'Quicker.' },
  { slug: 'release-5-1-0', date: '2026-12-02', title: 'Breaking internal', kind: 'breaking', version: 'v5.1.0', summary: '' },
  { slug: 'release-4-0-0', date: '2026-10-01', title: 'Too old', kind: 'feature', version: 'v4.0.0', summary: '' },
  { slug: 'release-9-9-9', date: '2027-01-01', title: 'Future', kind: 'feature', version: 'v9.9.9', summary: '' },
];

describe('unsubscribe token', () => {
  const key = 'k'.repeat(32);

  it('round-trips the user id', () => {
    const t = signUnsubscribeToken('user-123', key);
    expect(t.startsWith('v1.')).toBe(true);
    expect(verifyUnsubscribeToken(t, key)).toBe('user-123');
  });

  it('rejects a tampered id, a tampered mac, another key and another version', () => {
    const t = signUnsubscribeToken('user-123', key);
    const [v, id, mac] = t.split('.');
    const otherId = Buffer.from('user-999').toString('base64url');
    expect(verifyUnsubscribeToken(`${v}.${otherId}.${mac}`, key)).toBeNull();
    expect(verifyUnsubscribeToken(`${v}.${id}.${mac.slice(0, -2)}xx`, key)).toBeNull();
    expect(verifyUnsubscribeToken(t, 'another-key')).toBeNull();
    expect(verifyUnsubscribeToken(`v2.${id}.${mac}`, key)).toBeNull();
    expect(verifyUnsubscribeToken('', key)).toBeNull();
    expect(verifyUnsubscribeToken(t, null)).toBeNull();
  });

  it('has no expiry: an old link still verifies', () => {
    const t = signUnsubscribeToken('u1', key);
    jest.useFakeTimers().setSystemTime(new Date('2030-01-01'));
    expect(verifyUnsubscribeToken(t, key)).toBe('u1');
    jest.useRealTimers();
  });

  it('prefers the explicit secret and derives a separate key from DB_CRED_ENC_KEY', () => {
    expect(unsubscribeSigningKey('explicit', 'db')).toBe('explicit');
    const derived = unsubscribeSigningKey('', 'db-key');
    expect(derived).toBeTruthy();
    expect(derived).not.toBe('db-key');
    expect(unsubscribeSigningKey('', '')).toBeNull();
  });
});

describe('exclusion list', () => {
  it('drops test accounts, placeholders and the env list', () => {
    const extra = parseExcludeList('vip@corp.com, @internal.test ,example.org');
    expect(isExcludedEmail('a@asd.com')).toBe(true);
    expect(isExcludedEmail('a@fxc.oij')).toBe(true);
    expect(isExcludedEmail('e2e-123@gmail.com')).toBe(true);
    expect(isExcludedEmail('abcd1234@basefyio.local')).toBe(true);
    expect(isExcludedEmail('not-an-address')).toBe(true);
    expect(isExcludedEmail('VIP@corp.com', extra)).toBe(true);
    expect(isExcludedEmail('x@internal.test', extra)).toBe(true);
    expect(isExcludedEmail('x@example.org', extra)).toBe(true);
    expect(isExcludedEmail('other@corp.com', extra)).toBe(false);
    expect(isExcludedEmail('customer@gmail.com', extra)).toBe(false);
  });
});

describe('digest content selection', () => {
  it('keeps feature and improvement entries inside the window, newest first', () => {
    const picked = announceableEntries(CHANGELOG, NOW, 14).map((e) => e.slug);
    expect(picked).toEqual(['release-5-2-1', 'release-5-2-0']);
  });

  it('skips what the user already got and what predates their account', () => {
    const entries = announceableEntries(CHANGELOG, NOW, 14);
    expect(entriesForUser(entries, new Set(['release-5-2-1']), new Date('2026-01-01')).map((e) => e.slug)).toEqual(['release-5-2-0']);
    expect(entriesForUser(entries, new Set(), new Date('2026-12-07T09:00:00Z')).map((e) => e.slug)).toEqual(['release-5-2-1']);
  });

  it('renders the entries, the changelog link and a visible unsubscribe link', () => {
    const entries = announceableEntries(CHANGELOG, NOW, 14);
    const { subject, html } = renderDigest({
      entries,
      firstName: 'Ada <script>',
      appUrl: 'https://app.basefyio.com/',
      unsubscribeUrl: 'https://app.basefyio.com/unsubscribe?token=abc',
    });
    expect(subject).toBe('New in basefyio: Edge Functions and 1 more update');
    expect(html).toContain('https://app.basefyio.com/changelog/release-5-2-1');
    expect(html).toContain('https://app.basefyio.com/changelog"');
    expect(html).toContain('https://app.basefyio.com/unsubscribe?token=abc');
    expect(html).toContain('Unsubscribe from product news');
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('A tidier project setup');
  });

  it('builds the one-click headers', () => {
    expect(unsubscribeHeaders('https://api.x/api/mail/unsubscribe?token=t')).toEqual({
      'List-Unsubscribe': '<https://api.x/api/mail/unsubscribe?token=t>',
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    });
  });
});

// ── The service, over an in-memory Prisma double ─────────────

type U = { id: string; email: string; firstName: string | null; createdAt: Date; marketingOptOutAt: Date | null; marketingConsentAt: Date | null; marketingConsentSource?: string | null };

function makeService(settings: Record<string, unknown>, users: U[], log: { userId: string; entrySlug: string }[] = []) {
  const prisma = {
    user: {
      count: jest.fn(async ({ where }: any) => users.filter((u) => (where.marketingOptOutAt?.not === null ? u.marketingOptOutAt : !u.marketingOptOutAt)).length),
      findMany: jest.fn(async () => users.filter((u) => !!u.marketingConsentAt && !u.marketingOptOutAt)),
      findUnique: jest.fn(async ({ where }: any) => users.find((u) => u.id === where.id) ?? null),
      findFirst: jest.fn(async ({ where }: any) => users.find((u) => u.email.toLowerCase() === String(where.email.equals).toLowerCase()) ?? null),
      updateMany: jest.fn(async ({ where, data }: any) => {
        for (const u of users) {
          if (u.id !== where.id) continue;
          if (where.marketingOptOutAt === null && u.marketingOptOutAt) continue;
          if ('marketingOptOutAt' in data) u.marketingOptOutAt = data.marketingOptOutAt;
          if ('marketingConsentAt' in data) u.marketingConsentAt = data.marketingConsentAt;
          if ('marketingConsentSource' in data) u.marketingConsentSource = data.marketingConsentSource;
        }
        return { count: 1 };
      }),
    },
    announcementMailLog: {
      findMany: jest.fn(async ({ where }: any) => log.filter((l) => where.entrySlug.in.includes(l.entrySlug))),
      createMany: jest.fn(async ({ data }: any) => {
        const fresh = data.filter((d: any) => !log.some((l) => l.userId === d.userId && l.entrySlug === d.entrySlug));
        log.push(...fresh);
        return { count: fresh.length };
      }),
      updateMany: jest.fn(async ({ where, data }: any) => {
        for (const l of log) if (l.userId === where.userId && where.entrySlug.in.includes(l.entrySlug)) Object.assign(l, data);
      }),
      deleteMany: jest.fn(async ({ where }: any) => {
        for (let i = log.length - 1; i >= 0; i--) if (log[i].userId === where.userId && where.entrySlug.in.includes(log[i].entrySlug)) log.splice(i, 1);
      }),
    },
  };
  const email = { sendAnnouncement: jest.fn(async () => ({ id: 'msg-1' })), languageFor: jest.fn(async () => 'en') };
  const values: Record<string, unknown> = {
    appUrl: 'https://app.basefyio.com',
    publicApiUrl: 'https://api.basefyio.com',
    announcementMail: { enabled: true, mode: 'live', paceMs: 0, maxPerRun: 200, lookbackDays: 14, unsubscribeSecret: 'secret', ...settings },
  };
  const config = { get: (k: string) => values[k] };
  const svc = new AnnouncementMailService(prisma as any, email as any, config as any);
  return { svc, prisma, email, log };
}

const user = (id: string, email: string, extra: Partial<U> = {}): U => ({
  id,
  email,
  firstName: null,
  createdAt: new Date('2026-01-01'),
  marketingOptOutAt: null,
  // The default test user has opted in; consent-less users are built explicitly.
  marketingConsentAt: new Date('2026-12-17'),
  ...extra,
});

describe('AnnouncementMailService', () => {
  it('is off by default: no settings means no send', async () => {
    const { svc, email } = makeService({ enabled: false, mode: 'off' }, [user('u1', 'a@gmail.com')]);
    const r = await svc.run({ now: NOW, changelog: CHANGELOG });
    expect(r.skipped).toMatch(/disabled/);
    expect(email.sendAnnouncement).not.toHaveBeenCalled();
  });

  it('skips opted-out and excluded users, sends from noreply with the one-click headers', async () => {
    const users = [
      user('u1', 'a@gmail.com'),
      user('u2', 'b@gmail.com', { marketingOptOutAt: new Date() }),
      user('u3', 'test@asd.com'),
      user('u4', 'e2e-1@gmail.com'),
      user('u5', 'skip@corp.com'),
    ];
    const { svc, email } = makeService({ exclude: 'skip@corp.com' }, users);
    const r = await svc.run({ now: NOW, changelog: CHANGELOG });
    expect(r.sent).toBe(1);
    expect(r.optedOut).toBe(1);
    expect(r.excluded).toBe(3);
    expect(email.sendAnnouncement).toHaveBeenCalledTimes(1);
    const call = (email.sendAnnouncement.mock.calls[0] as any[])[0];
    expect(call.to).toBe('a@gmail.com');
    expect(call.from).toBe('basefyio <noreply@basefyio.com>');
    expect(call.headers['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
    expect(call.headers['List-Unsubscribe']).toMatch(/^<https:\/\/api\.basefyio\.com\/api\/mail\/unsubscribe\?token=v1\./);
    expect(call.html).toContain('https://app.basefyio.com/unsubscribe?token=v1.');
  });

  it('sends nothing when the send cannot be recorded, so nobody gets the same digest twice', async () => {
    const { svc, email, prisma } = makeService({}, [user('u1', 'a@gmail.com')]);
    prisma.announcementMailLog.createMany.mockRejectedValueOnce(new Error('database unavailable'));
    await expect(svc.run({ now: NOW, changelog: CHANGELOG })).rejects.toThrow('database unavailable');
    expect(email.sendAnnouncement).not.toHaveBeenCalled();
  });

  it('skips a person another run has just recorded', async () => {
    const { svc, email, prisma } = makeService({}, [user('u1', 'a@gmail.com')]);
    prisma.announcementMailLog.createMany.mockResolvedValueOnce({ count: 0 });
    expect((await svc.run({ now: NOW, changelog: CHANGELOG })).sent).toBe(0);
    expect(email.sendAnnouncement).not.toHaveBeenCalled();
  });

  it('forgets a failed send, so the next run tries again', async () => {
    const { svc, email, log } = makeService({}, [user('u1', 'a@gmail.com')]);
    email.sendAnnouncement.mockResolvedValueOnce(null as any);
    expect(await svc.run({ now: NOW, changelog: CHANGELOG })).toMatchObject({ sent: 0, failed: 1 });
    expect(log).toHaveLength(0);
    expect((await svc.run({ now: NOW, changelog: CHANGELOG })).sent).toBe(1);
  });

  it('is idempotent: a second run sends nothing new', async () => {
    const { svc, email, log } = makeService({}, [user('u1', 'a@gmail.com'), user('u2', 'b@gmail.com')]);
    const first = await svc.run({ now: NOW, changelog: CHANGELOG });
    expect(first.sent).toBe(2);
    expect(log).toHaveLength(4);
    const second = await svc.run({ now: NOW, changelog: CHANGELOG });
    expect(second.sent).toBe(0);
    expect(second.recipients).toBe(0);
    expect(email.sendAnnouncement).toHaveBeenCalledTimes(2);
  });

  it('only sends the entries a user has not had', async () => {
    const { svc, email } = makeService({}, [user('u1', 'a@gmail.com')], [{ userId: 'u1', entrySlug: 'release-5-2-1' }]);
    await svc.run({ now: NOW, changelog: CHANGELOG });
    const call = (email.sendAnnouncement.mock.calls[0] as any[])[0];
    expect(call.html).toContain('Faster SQL editor');
    expect(call.html).not.toContain('Edge Functions');
  });

  it('caps a run and lets the next run continue', async () => {
    const users = Array.from({ length: 5 }, (_, i) => user(`u${i}`, `c${i}@gmail.com`));
    const { svc, email } = makeService({ maxPerRun: 2 }, users);
    const r1 = await svc.run({ now: NOW, changelog: CHANGELOG });
    expect(r1.recipients).toBe(5);
    expect(r1.sent).toBe(2);
    const r2 = await svc.run({ now: NOW, changelog: CHANGELOG });
    expect(r2.recipients).toBe(3);
    expect(r2.sent).toBe(2);
    expect(email.sendAnnouncement).toHaveBeenCalledTimes(4);
  });

  it('dry run counts and renders without sending or logging, even when off', async () => {
    const { svc, email, log } = makeService({ enabled: false, mode: 'off' }, [user('u1', 'a@gmail.com'), user('u2', 'b@gmail.com')]);
    const r = await svc.run({ dryRun: true, now: NOW, changelog: CHANGELOG });
    expect(r.recipients).toBe(2);
    expect(r.sample?.html).toContain('Edge Functions');
    expect(email.sendAnnouncement).not.toHaveBeenCalled();
    expect(log).toHaveLength(0);
  });

  it('preview mode sends only to the preview address and logs nothing', async () => {
    const { svc, email, log } = makeService({ mode: 'preview', previewTo: 'owner@example.test' }, [user('u1', 'a@gmail.com')]);
    const r = await svc.run({ now: NOW, changelog: CHANGELOG });
    expect(r.sent).toBe(1);
    expect(email.sendAnnouncement).toHaveBeenCalledTimes(1);
    expect((email.sendAnnouncement.mock.calls[0] as any[])[0].to).toBe('owner@example.test');
    expect(log).toHaveLength(0);
  });

  it('the token unsubscribes and resubscribes the user it was made for', async () => {
    const users = [user('u1', 'a@gmail.com')];
    const { svc } = makeService({}, users);
    const token = signUnsubscribeToken('u1', 'secret');
    expect(await svc.unsubscribeByToken(token)).toBe(true);
    expect(users[0].marketingOptOutAt).toBeInstanceOf(Date);
    expect(await svc.unsubscribeByToken(token + 'x')).toBe(false);
    expect(await svc.resubscribeByToken(token)).toBe(true);
    expect(users[0].marketingOptOutAt).toBeNull();
    expect(users[0].marketingConsentSource).toBe('resubscribe_link');
  });

  it('never mails a user who has not opted in (no consent record = no marketing)', async () => {
    const users = [user('u1', 'a@gmail.com', { marketingConsentAt: null }), user('u2', 'b@gmail.com')];
    const { svc, email } = makeService({}, users);
    const r = await svc.run({ now: NOW, changelog: CHANGELOG });
    expect(r.sent).toBe(1);
    expect((email.sendAnnouncement.mock.calls[0] as any[])[0].to).toBe('b@gmail.com');
  });

  it('reports subscribed only with a recorded, unwithdrawn consent', async () => {
    const users = [
      user('u1', 'a@gmail.com', { marketingConsentAt: null }),
      user('u2', 'b@gmail.com'),
      user('u3', 'c@gmail.com', { marketingOptOutAt: new Date() }),
    ];
    const { svc } = makeService({}, users);
    expect(await svc.getPreference('u1')).toEqual({ productNews: false });
    expect(await svc.getPreference('u2')).toEqual({ productNews: true });
    expect(await svc.getPreference('u3')).toEqual({ productNews: false });
  });

  it('the account toggle records consent with its source, and turning it off withdraws', async () => {
    const users = [user('u1', 'a@gmail.com', { marketingConsentAt: null })];
    const { svc } = makeService({}, users);
    expect(await svc.setPreference('u1', true)).toEqual({ productNews: true });
    expect(users[0].marketingConsentSource).toBe('account_settings');
    expect(users[0].marketingConsentAt).toBeInstanceOf(Date);
    expect(await svc.setPreference('u1', false)).toEqual({ productNews: false });
    expect(users[0].marketingOptOutAt).toBeInstanceOf(Date);
  });
});
