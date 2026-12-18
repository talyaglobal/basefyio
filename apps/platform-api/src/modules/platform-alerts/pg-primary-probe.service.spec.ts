jest.mock('../../prisma/prisma.service', () => ({ PrismaService: class {} }));
import { PlatformAlertsService } from './platform-alerts.service';
import {
  PG_PRIMARY_SETTING_KEY,
  PgObservation,
  PgPrimaryProbeService,
  parseStoredObservation,
  primaryDecision,
} from './pg-primary-probe.service';

const T0 = '2026-12-17T20:00:00.000Z';
const T1 = '2026-12-18T02:10:00.000Z';
const NOW = new Date('2026-12-18T02:11:00.000Z');

const stored: PgObservation = { timeline: '00000001', startedAt: T0, serverAddr: '10.42.1.7', observedAt: T0 };
const row = (tli: string, startedAt: string | Date, addr: string | null = '10.42.1.7') => ({
  tli,
  started_at: startedAt,
  server_addr: addr,
});

describe('primaryDecision', () => {
  it('stores the first observation without an alert', () => {
    const d = primaryDecision(null, row('00000001', new Date(T0)), NOW);
    expect(d).toEqual({
      outcome: 'first',
      store: { timeline: '00000001', startedAt: T0, serverAddr: '10.42.1.7', observedAt: NOW.toISOString() },
    });
  });

  it('is quiet when nothing changed', () => {
    expect(primaryDecision(stored, row('00000001', new Date(T0)), NOW)).toEqual({ outcome: 'unchanged' });
  });

  it('raises a critical pg_primary_changed on the first run that sees a new timeline', () => {
    const d = primaryDecision(stored, row('00000002', new Date(T0), '10.42.2.9'), NOW);
    expect(d.outcome).toBe('primary_changed');
    if (d.outcome !== 'primary_changed') return;
    expect(d.alert).toMatchObject({
      kind: 'pg_primary_changed',
      severity: 'critical',
      title: 'PostgreSQL has a new primary',
      eventId: `pg_primary_changed:00000002:${Date.parse(T0)}`,
    });
    expect(d.alert.detail).toContain('timeline moved from 1 to 2');
    expect(d.alert.detail).toContain('before: 10.42.1.7; now: 10.42.2.9');
    expect(d.alert.detail).toContain(`Noticed at ${NOW.toISOString()}`);
    expect(d.alert.detail).toContain('the primary changed');
    expect(d.alert.detail).not.toContain('start time also changed');
    expect(d.store.timeline).toBe('00000002');
  });

  it('raises a warning pg_restarted when only the start time changed', () => {
    const d = primaryDecision(stored, row('00000001', new Date(T1)), NOW);
    expect(d.outcome).toBe('restarted');
    if (d.outcome !== 'restarted') return;
    expect(d.alert).toMatchObject({ kind: 'pg_restarted', severity: 'warning', title: 'PostgreSQL restarted' });
    expect(d.alert.detail).toContain(`from ${T0} to ${T1}`);
    expect(d.store.startedAt).toBe(T1);
  });

  it('reports both at once as a new primary and mentions the restart', () => {
    const d = primaryDecision(stored, row('0000000A', new Date(T1), '10.42.2.9'), NOW);
    expect(d.outcome).toBe('primary_changed');
    if (d.outcome !== 'primary_changed') return;
    expect(d.alert.detail).toContain('from 1 to 10');
    expect(d.alert.detail).toContain(`start time also changed, from ${T0} to ${T1}`);
  });

  it('treats a malformed row as a failed check', () => {
    for (const bad of [
      row('', new Date(T0)),
      row('0000001', new Date(T0)),
      row('0000000G', new Date(T0)),
      row('00000001', 'yesterday'),
      { tli: 1, started_at: new Date(T0), server_addr: null },
      { tli: '00000001', started_at: null, server_addr: null },
    ]) {
      expect(primaryDecision(stored, bad as any, NOW).outcome).toBe('failed');
    }
    expect(primaryDecision(stored, undefined, NOW)).toEqual({ outcome: 'failed', reason: 'check failed: no row' });
  });

  it('treats a read failure as a failed check (no alert, nothing stored)', () => {
    const d = primaryDecision(stored, new Error('recovery is in progress'), NOW);
    expect(d).toEqual({ outcome: 'failed', reason: 'check failed: recovery is in progress' });
    expect(primaryDecision(null, new Error('down'), NOW).outcome).toBe('failed');
  });

  it('accepts a lowercase timeline and a missing server address', () => {
    const d = primaryDecision(stored, row('00000002', new Date(T0), null), NOW);
    if (d.outcome !== 'primary_changed') throw new Error(d.outcome);
    expect(d.store).toMatchObject({ timeline: '00000002', serverAddr: null });
    expect(d.alert.detail).toContain('now: unknown (local socket)');
    expect(primaryDecision(stored, row('0000000a', new Date(T0)), NOW).outcome).toBe('primary_changed');
  });
});

describe('parseStoredObservation', () => {
  it('reads a stored observation back and rejects anything else', () => {
    expect(parseStoredObservation(JSON.parse(JSON.stringify(stored)))).toEqual(stored);
    expect(parseStoredObservation(null)).toBeNull();
    expect(parseStoredObservation('x')).toBeNull();
    expect(parseStoredObservation({ ...stored, timeline: 'nope' })).toBeNull();
    expect(parseStoredObservation({ ...stored, startedAt: 'nope' })).toBeNull();
  });
});

/**
 * One database shared by every probe instance, as on production: system_settings (the
 * observation) and platform_alerts (through the real PlatformAlertsService).
 */
function sharedDatabase() {
  const settings = new Map<string, any>();
  const alertRows = new Map<string, any>();
  let current: any = row('00000001', new Date(T0));
  const prisma = {
    settings,
    alertRows,
    setRead(r: any) {
      current = r;
    },
    $queryRaw: jest.fn(async () => {
      if (current instanceof Error) throw current;
      return [current];
    }),
    systemSetting: {
      findUnique: jest.fn(async ({ where }: any) => (settings.has(where.key) ? { key: where.key, value: settings.get(where.key) } : null)),
      upsert: jest.fn(async ({ where, create, update }: any) => {
        settings.set(where.key, JSON.parse(JSON.stringify(settings.has(where.key) ? update.value : create.value)));
        return {};
      }),
    },
    user: {
      findMany: jest.fn(async () => [{ email: 'root1@example.com' }, { email: 'root2@example.com' }]),
    },
    platformAlert: {
      createMany: jest.fn(async ({ data, skipDuplicates }: any) => {
        let count = 0;
        for (const d of data) {
          if (alertRows.has(d.id)) {
            if (!skipDuplicates) throw new Error('unique violation');
            continue;
          }
          alertRows.set(d.id, { acknowledgedAt: null, ...d });
          count++;
        }
        return { count };
      }),
    },
  };
  return prisma;
}

describe('PgPrimaryProbeService', () => {
  const config = (slots = '_cnpg_pg_1|_cnpg_pg_2') => ({ get: () => slots }) as any;
  /** One mail service for every replica, so a test sees the mail of all of them. */
  let email: { sendRawHtml: jest.Mock };
  beforeEach(() => {
    email = { sendRawHtml: jest.fn(async () => ({ id: 'm' })) };
  });
  function replica(db: ReturnType<typeof sharedDatabase>, slots?: string) {
    const alerts = new PlatformAlertsService(db as any, config(slots));
    return new PgPrimaryProbeService(db as any, config(slots), alerts, email as any);
  }
  async function runAndMail(probe: PgPrimaryProbeService) {
    const d = await probe.run();
    await probe.lastMail;
    return d;
  }

  it('checks nothing without PG_STANDBY_SLOTS', async () => {
    const db = sharedDatabase();
    expect(await replica(db, '').run()).toBeNull();
    expect(db.$queryRaw).not.toHaveBeenCalled();
    expect(db.systemSetting.findUnique).not.toHaveBeenCalled();
  });

  it('stores the first observation, then stays quiet and writes nothing while unchanged', async () => {
    const db = sharedDatabase();
    const probe = replica(db);
    expect((await probe.run())?.outcome).toBe('first');
    expect(db.settings.get(PG_PRIMARY_SETTING_KEY)).toMatchObject({ timeline: '00000001', startedAt: T0 });
    expect((await probe.run())?.outcome).toBe('unchanged');
    expect(db.systemSetting.upsert).toHaveBeenCalledTimes(1);
    expect(db.alertRows.size).toBe(0);
  });

  it('raises a restart once and stores the new start time', async () => {
    const db = sharedDatabase();
    const probe = replica(db);
    await probe.run();
    db.setRead(row('00000001', new Date(T1)));
    expect((await probe.run())?.outcome).toBe('restarted');
    expect((await probe.run())?.outcome).toBe('unchanged');
    expect([...db.alertRows.values()].map((a) => [a.kind, a.severity])).toEqual([['pg_restarted', 'warning']]);
    expect(db.settings.get(PG_PRIMARY_SETTING_KEY).startedAt).toBe(T1);
  });

  it('keeps the stored observation through failed reads and still sees the promotion afterwards', async () => {
    const db = sharedDatabase();
    const probe = replica(db);
    await probe.run();
    db.setRead(new Error('terminating connection due to administrator command'));
    expect((await probe.run())?.outcome).toBe('failed');
    db.setRead(new Error('recovery is in progress'));
    expect((await probe.run())?.outcome).toBe('failed');
    expect(db.settings.get(PG_PRIMARY_SETTING_KEY).timeline).toBe('00000001');
    expect(db.alertRows.size).toBe(0);

    db.setRead(row('00000002', new Date(T0), '10.42.2.9'));
    expect((await probe.run())?.outcome).toBe('primary_changed');
    const alerts = [...db.alertRows.values()];
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatchObject({ kind: 'pg_primary_changed', severity: 'critical', source: 'platform-api' });
  });

  it('the stored observation survives a restart and a second replica does not alert again', async () => {
    const db = sharedDatabase();
    await replica(db).run();
    db.setRead(row('00000002', new Date(T0), '10.42.2.9'));
    expect((await replica(db).run())?.outcome).toBe('primary_changed');
    // A fresh process (API restarted) or the other replica reads the stored observation.
    expect((await replica(db).run())?.outcome).toBe('unchanged');
    expect(db.alertRows.size).toBe(1);
  });

  it('two replicas that see the change at the same moment store one alert', async () => {
    const db = sharedDatabase();
    await replica(db).run();
    db.setRead(row('00000002', new Date(T0), '10.42.2.9'));
    // Both read the old observation before either stores the new one.
    const [a, b] = await Promise.all([replica(db).run(), replica(db).run()]);
    expect([a?.outcome, b?.outcome]).toEqual(['primary_changed', 'primary_changed']);
    expect(db.platformAlert.createMany).toHaveBeenCalledTimes(2);
    expect(db.alertRows.size).toBe(1);
  });

  it('a second promotion while the first alert is still open raises its own alert', async () => {
    const db = sharedDatabase();
    const probe = replica(db);
    await probe.run();
    db.setRead(row('00000002', new Date(T0)));
    await probe.run();
    db.setRead(row('00000003', new Date(T1)));
    await probe.run();
    expect([...db.alertRows.values()].map((a) => a.kind)).toEqual(['pg_primary_changed', 'pg_primary_changed']);
  });

  it('keeps the old observation when the alert cannot be stored, so the next run raises it', async () => {
    const db = sharedDatabase();
    const probe = replica(db);
    await probe.run();
    db.setRead(row('00000002', new Date(T0)));
    db.platformAlert.createMany.mockRejectedValueOnce(new Error('connection lost'));
    expect((await probe.run())?.outcome).toBe('primary_changed');
    expect(db.alertRows.size).toBe(0);
    expect(db.settings.get(PG_PRIMARY_SETTING_KEY).timeline).toBe('00000001');
    expect((await probe.run())?.outcome).toBe('primary_changed');
    expect(db.alertRows.size).toBe(1);
    expect(db.settings.get(PG_PRIMARY_SETTING_KEY).timeline).toBe('00000002');
  });

  it('starts over without an alert when the stored value is unreadable', async () => {
    const db = sharedDatabase();
    db.settings.set(PG_PRIMARY_SETTING_KEY, { garbage: true });
    expect((await replica(db).run())?.outcome).toBe('first');
    expect(db.alertRows.size).toBe(0);
  });
  describe('mail to the ROOT users', () => {
    it('mails each ROOT user once on a new primary, with the title as subject and the detail escaped', async () => {
      const db = sharedDatabase();
      const probe = replica(db);
      await runAndMail(probe);
      db.setRead(row('00000002', new Date(T0), '<b>10.42.2.9</b>'));
      await runAndMail(probe);
      expect(email.sendRawHtml).toHaveBeenCalledTimes(2);
      const [to, subject, html] = email.sendRawHtml.mock.calls[0];
      expect(to).toBe('root1@example.com');
      expect(subject).toBe('[ROOT Alert] PostgreSQL has a new primary');
      expect(html).toContain('&lt;b&gt;10.42.2.9&lt;/b&gt;');
      expect(html).not.toContain('<b>10.42.2.9</b>');
      expect(html).toContain('the runbook &quot;the primary changed&quot;');
      expect(email.sendRawHtml.mock.calls[1][0]).toBe('root2@example.com');
    });

    it('mails a restart with its own subject', async () => {
      const db = sharedDatabase();
      const probe = replica(db);
      await runAndMail(probe);
      db.setRead(row('00000001', new Date(T1)));
      await runAndMail(probe);
      expect(email.sendRawHtml.mock.calls.map((c) => c[1])).toEqual([
        '[ROOT Alert] PostgreSQL restarted',
        '[ROOT Alert] PostgreSQL restarted',
      ]);
    });

    it('sends nothing for a first run, an unchanged read or a failed read', async () => {
      const db = sharedDatabase();
      const probe = replica(db);
      expect((await runAndMail(probe))?.outcome).toBe('first');
      expect((await runAndMail(probe))?.outcome).toBe('unchanged');
      db.setRead(new Error('recovery is in progress'));
      expect((await runAndMail(probe))?.outcome).toBe('failed');
      db.setRead(row('', new Date(T0)));
      expect((await runAndMail(probe))?.outcome).toBe('failed');
      expect(email.sendRawHtml).not.toHaveBeenCalled();
      expect(db.user.findMany).not.toHaveBeenCalled();
    });

    it('only the replica whose insert created the alert mails; the duplicate event sends nothing', async () => {
      const db = sharedDatabase();
      await runAndMail(replica(db));
      db.setRead(row('00000002', new Date(T0)));
      const a = replica(db);
      const b = replica(db);
      await Promise.all([a.run(), b.run()]);
      await Promise.all([a.lastMail, b.lastMail]);
      expect(db.alertRows.size).toBe(1);
      expect([a.lastMail, b.lastMail].filter(Boolean)).toHaveLength(1);
      expect(email.sendRawHtml).toHaveBeenCalledTimes(2); // one per ROOT user, from one replica
    });

    it('a duplicate event id raised again later sends nothing', async () => {
      const db = sharedDatabase();
      const probe = replica(db);
      await runAndMail(probe);
      db.setRead(row('00000002', new Date(T0)));
      // The first run stored the alert but not the observation (store failed), so the next run sees the same event.
      db.systemSetting.upsert.mockRejectedValueOnce(new Error('connection lost'));
      await runAndMail(probe);
      expect(email.sendRawHtml).toHaveBeenCalledTimes(2);
      expect((await runAndMail(probe))?.outcome).toBe('primary_changed');
      expect(db.alertRows.size).toBe(1);
      expect(email.sendRawHtml).toHaveBeenCalledTimes(2);
      expect(db.settings.get(PG_PRIMARY_SETTING_KEY).timeline).toBe('00000002');
    });

    it('a throwing or hanging mail service does not stop the observation from being stored', async () => {
      const db = sharedDatabase();
      const probe = replica(db);
      await runAndMail(probe);
      email.sendRawHtml.mockRejectedValue(new Error('smtp down'));
      db.setRead(row('00000002', new Date(T0)));
      expect((await runAndMail(probe))?.outcome).toBe('primary_changed');
      expect(db.settings.get(PG_PRIMARY_SETTING_KEY).timeline).toBe('00000002');

      email.sendRawHtml.mockImplementation(() => new Promise(() => undefined)); // never settles
      db.setRead(row('00000002', new Date(T1)));
      expect((await probe.run())?.outcome).toBe('restarted');
      expect(db.settings.get(PG_PRIMARY_SETTING_KEY).startedAt).toBe(T1);

      db.user.findMany.mockRejectedValueOnce(new Error('db gone'));
      db.setRead(row('00000003', new Date(T1)));
      expect((await runAndMail(probe))?.outcome).toBe('primary_changed');
      expect(db.settings.get(PG_PRIMARY_SETTING_KEY).timeline).toBe('00000003');
    });
  });
});
