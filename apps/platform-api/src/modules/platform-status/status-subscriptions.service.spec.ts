import { StatusSubscriptionsService, normalizeEmail } from './status-subscriptions.service';

function world(o: { redisDown?: boolean } = {}) {
  const rows: any[] = [];
  const find = (where: any) => rows.find((r) => Object.entries(where).every(([k, v]) => r[k] === v)) ?? null;
  const prisma: any = {
    platformStatusSubscriber: {
      findUnique: jest.fn(async ({ where }: any) => find(where)),
      upsert: jest.fn(async ({ where, create, update }: any) => {
        const row = find(where);
        if (row) return Object.assign(row, update);
        rows.push({ id: `s${rows.length}`, confirmedAt: null, unsubscribedAt: null, ...create });
      }),
      update: jest.fn(async ({ where, data }: any) => Object.assign(find(where), data)),
      updateMany: jest.fn(async () => ({ count: 0 })),
      findMany: jest.fn(async () => rows.filter((r) => r.confirmedAt && !r.unsubscribedAt)),
    },
  };
  const counters = new Map<string, number>();
  const redis: any = {
    hit: jest.fn(async (k: string, _windowSeconds: number) => {
      if (o.redisDown) throw new Error('down');
      counters.set(k, (counters.get(k) ?? 0) + 1);
      return counters.get(k)!;
    }),
  };
  const sendRawHtml = jest.fn(async (..._args: any[]) => undefined);
  const email: any = {
    sendRawHtml,
    sendRendered: jest.fn(async (to: string, _r: unknown, render: (l: string) => { subject: string; html: string }) => {
      const m = render('en');
      return sendRawHtml(to, m.subject, m.html);
    }),
  };
  const service = new StatusSubscriptionsService(prisma, redis, email);
  const incident: any = {
    id: 'i1', title: '<img src=x onerror=1>', status: 'INVESTIGATING', impact: 'MAJOR', components: ['api'],
    startedAt: new Date(0).toISOString(), resolvedAt: null, excludedFromSlo: false, updates: [{ text: '<script>x</script>' }],
  };
  return { service, rows, email, counters, incident, notify: () => service.notifyIncident(incident, 'opened', { api: 'API' }) };
}

const mail = 'person@example.com';

it('mails nobody before the address confirms, and stops after unsubscribe', async () => {
  const w = world();
  await expect(w.service.subscribe(` ${mail.toUpperCase()} `)).resolves.toEqual({ state: 'pending' });
  await expect(w.notify()).resolves.toBe(0);
  await expect(w.service.confirm(w.rows[0].token)).resolves.toBe(true);
  await expect(w.notify()).resolves.toBe(1);
  await expect(w.service.subscribe(mail)).resolves.toEqual({ state: 'already' });
  await expect(w.service.unsubscribe(w.rows[0].token)).resolves.toBe(true);
  await expect(w.notify()).resolves.toBe(0);
});

it('somebody else cannot sign an address up again after it unsubscribed', async () => {
  const w = world();
  await w.service.subscribe(mail);
  await w.service.confirm(w.rows[0].token);
  await w.service.unsubscribe(w.rows[0].token);
  await expect(w.service.subscribe(mail)).resolves.toEqual({ state: 'pending' });
  await expect(w.notify()).resolves.toBe(0);
  await w.service.confirm(w.rows[0].token);
  await expect(w.notify()).resolves.toBe(1);
});

it('a second request keeps the link of the first mail; after an unsubscribe the link is new', async () => {
  const w = world();
  await w.service.subscribe(mail);
  const first = w.rows[0].token;
  await w.service.subscribe(mail);
  expect(w.rows[0].token).toBe(first);
  await expect(w.service.confirm(first)).resolves.toBe(true);
  await w.service.unsubscribe(first);
  await w.service.subscribe(mail);
  expect(w.rows[0].token).not.toBe(first);
});

it('escapes the incident text in the mail', async () => {
  const w = world();
  await w.service.subscribe(mail);
  await w.service.confirm(w.rows[0].token);
  await w.notify();
  const html: string = w.email.sendRawHtml.mock.calls.at(-1)[2];
  expect(html).not.toMatch(/<img src=x|<script>x/);
  expect(html).toContain(`unsubscribe?token=${w.rows[0].token}`);
});

it('answers 429 after three requests for one address, and still works without Redis', async () => {
  const w = world();
  for (let i = 0; i < 3; i++) await w.service.subscribe(mail);
  await expect(w.service.subscribe(mail)).rejects.toMatchObject({ status: 429 });
  expect(w.email.sendRawHtml).toHaveBeenCalledTimes(3);
  await expect(world({ redisDown: true }).service.subscribe(mail)).resolves.toEqual({ state: 'pending' });
});

it.each([undefined, '', 'unknown', ['a', 'b'], { x: 1 }])('token %j is not found, not an error', async (token: any) => {
  const w = world();
  await expect(w.service.confirm(token)).resolves.toBe(false);
  await expect(w.service.unsubscribe(token)).resolves.toBe(false);
});

it.each([null, '', 'a@b', 'a b@c.io', 'x@y.z', 'a@b@c.io', `${'a'.repeat(320)}@b.io`, { a: 1 }])('refuses the address %j', (v) =>
  expect(normalizeEmail(v)).toBeNull());

it('keeps the language of the page: the confirmation states it, incident mails read it from the row', async () => {
  const w = world();
  await w.service.subscribe(mail, { ip: '203.0.113.7', locale: 'tr' });
  expect(w.rows[0].locale).toBe('tr');
  // The language never stands in for the client address in the limit.
  expect([...w.counters.keys()].filter((k) => k.startsWith('pstatus:sub:ip:'))).toEqual(['pstatus:sub:ip:203.0.113.7']);
  expect(w.email.sendRendered.mock.calls[0][1]).toEqual({ locale: 'tr', storedLocale: undefined });
  // Asked again from a page that states none: the stored language stays.
  await w.service.subscribe(mail);
  expect(w.rows[0].locale).toBe('tr');
  await w.service.confirm(w.rows[0].token);
  await w.notify();
  expect(w.email.sendRendered.mock.calls.at(-1)[1]).toEqual({ storedLocale: 'tr' });
});

it('refuses an unknown language before anything is stored or sent', async () => {
  const w = world();
  await expect(w.service.subscribe(mail, { locale: 'xx' })).rejects.toMatchObject({ status: 400 });
  await expect(w.service.subscribe(mail, { locale: ['tr'] })).rejects.toMatchObject({ status: 400 });
  expect(w.rows).toHaveLength(0);
  expect(w.email.sendRendered).not.toHaveBeenCalled();
});

it('stops one client that sends other people mail, without closing the form to everybody else', async () => {
  const w = world();
  for (let i = 0; i < 10; i++) await w.service.subscribe(`p${i}@example.com`, { ip: '203.0.113.7' });
  for (let i = 10; i < 300; i++) {
    await expect(w.service.subscribe(`p${i}@example.com`, { ip: '203.0.113.7' })).rejects.toMatchObject({ status: 429 });
  }
  expect(w.email.sendRawHtml).toHaveBeenCalledTimes(10);
  expect(w.counters.get('pstatus:sub:all')).toBe(10);
  await expect(w.service.subscribe(mail, { ip: '203.0.113.8' })).resolves.toEqual({ state: 'pending' });
});
