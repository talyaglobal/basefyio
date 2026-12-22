import { PlatformStatusService } from './platform-status.service';

const NOW = new Date('2026-12-23T12:00:00Z');
const minutes = (n: number) => new Date(NOW.getTime() - n * 60_000);

function world(o: { incidents?: any[]; samples?: any[]; windows?: any[] } = {}) {
  const incidents: any[] = (o.incidents ?? []).map((i) => ({
    title: 'T', status: 'INVESTIGATING', impact: 'MINOR', components: ['api'], startedAt: minutes(60), resolvedAt: null,
    updates: [], postmortem: null, excludedFromSlo: false, createdBy: 'u1', autoKey: null, ...i,
  }));
  const one = (where: any) => incidents.find((i) => Object.entries(where).every(([k, v]) => i[k] === v)) ?? null;
  const prisma: any = {
    platformProbeSample: { createMany: jest.fn(async () => undefined), findMany: jest.fn(async ({ where }: any) => (o.samples ?? []).filter((s) => s.ts >= where.ts.gte && (!where.ts.lt || s.ts < where.ts.lt))) },
    platformSloWindow: { findMany: jest.fn(async () => o.windows ?? []), upsert: jest.fn(async () => undefined) },
    platformSloMonth: { findMany: jest.fn(async () => []), upsert: jest.fn(), updateMany: jest.fn() },
    platformIncident: {
      findUnique: jest.fn(async ({ where }: any) => (one(where) ? { ...one(where) } : null)),
      findMany: jest.fn(async () => incidents),
      create: jest.fn(async ({ data }: any) => {
        const row = { id: `i${incidents.length + 1}`, resolvedAt: null, postmortem: null, excludedFromSlo: false, ...data };
        incidents.push(row);
        return row;
      }),
      update: jest.fn(async ({ where, data }: any) => Object.assign(one(where), data)),
    },
  };
  const redis: any = { get: jest.fn(async () => null), set: jest.fn(async () => undefined), del: jest.fn(async () => undefined) };
  const subscriptions: any = { notifyIncident: jest.fn(async () => 0) };
  const service = new PlatformStatusService(prisma, redis, {} as any, {} as any, subscriptions);
  return { service, prisma, redis, subscriptions, incidents };
}

describe('recordSamples', () => {
  it('keeps only known probes with a valid time, and bounds the text', async () => {
    const w = world();
    const n = await w.service.recordSamples('external', [
      { probe: 'api', ok: true, latencyMs: 12.6, detail: 'x'.repeat(900) },
      { probe: 'nope', ok: true },
      { probe: 'auth', ok: false, ts: 'not a date' },
    ]);
    expect(n).toBe(1);
    const [row] = w.prisma.platformProbeSample.createMany.mock.calls[0][0].data;
    expect(row).toMatchObject({ probe: 'api', latencyMs: 13 });
    expect(row.detail).toHaveLength(300);
  });

  it('needs a vantage', async () => {
    await expect(world().service.recordSamples('  ', [])).rejects.toMatchObject({ status: 400 });
  });
});

describe('incidents', () => {
  it('opens one automatic incident per probe and resolves it once', async () => {
    const w = world();
    expect(await w.service.openAutoIncident('api', NOW)).toMatchObject({ impact: 'CRITICAL', auto: true });
    expect(await w.service.openAutoIncident('api', NOW)).toBeNull();
    expect(await w.service.resolveAutoIncident('api', NOW)).toMatchObject({ status: 'RESOLVED' });
    expect(await w.service.resolveAutoIncident('api', NOW)).toBeNull();
    expect(w.subscriptions.notifyIncident.mock.calls.map((c: any[]) => c[1])).toEqual(['opened', 'resolved']);
    // The key is free again: the next outage opens a new incident.
    expect(await w.service.openAutoIncident('api', NOW)).not.toBeNull();
  });

  it('reopening clears the resolution time and tells subscribers', async () => {
    const w = world({ incidents: [{ id: 'i1', status: 'RESOLVED', resolvedAt: minutes(10) }] });
    const view = await w.service.updateIncident('i1', { status: 'MONITORING' }, 'u1');
    expect(view).toMatchObject({ status: 'MONITORING', resolvedAt: null });
    expect(w.subscriptions.notifyIncident).toHaveBeenCalledWith(expect.anything(), 'updated', expect.anything());
  });

  it('editing the title mails nobody', async () => {
    const w = world({ incidents: [{ id: 'i1' }] });
    await w.service.updateIncident('i1', { title: 'New' }, 'u1');
    expect(w.subscriptions.notifyIncident).not.toHaveBeenCalled();
  });

  it('drops unknown components and refuses a title that is too short', async () => {
    const w = world();
    await expect(w.service.createIncident({ title: 'Slow API', components: ['api', 'evil'] }, 'u1')).resolves.toMatchObject({ components: ['api'] });
    await expect(w.service.createIncident({ title: 'x' }, 'u1')).rejects.toMatchObject({ status: 400 });
    await expect(w.service.updateIncident('missing', {}, 'u1')).rejects.toMatchObject({ status: 404 });
  });
});

describe('the public page', () => {
  const sample = (probe: string, ago: number, ok: boolean) => ({ ts: minutes(ago), probe, vantage: 'external', ok, latencyMs: 20 });

  it('shows a failing probe as down and a silent one as unknown', async () => {
    const w = world({ samples: [sample('api', 2, true), sample('auth', 1, false), sample('api', 1, true)] });
    const s = await w.service.buildPublic(NOW);
    const state = (p: string) => s.components.find((c) => c.probe === p)!.state;
    expect([state('api'), state('auth'), state('storage'), s.overall]).toEqual(['operational', 'down', 'unknown', 'down']);
  });

  it('never calls old measurements live', async () => {
    const s = await world({ samples: [sample('api', 9, true)] }).service.buildPublic(NOW);
    expect(s.live).toBe(false);
    expect(s.overall).toBe('unknown');
  });

  it('lists maintenance apart from incidents', async () => {
    const w = world({ incidents: [{ id: 'm', excludedFromSlo: true }, { id: 'o' }, { id: 'r', status: 'RESOLVED', resolvedAt: minutes(5) }] });
    const s = await w.service.buildPublic(NOW);
    expect([s.maintenance, s.incidents.open, s.incidents.recent].map((l) => l.map((i) => i.id))).toEqual([['m'], ['o'], ['r']]);
  });

  it('answers without Redis and refuses a future month', async () => {
    const w = world();
    w.redis.get.mockRejectedValue(new Error('down'));
    w.redis.set.mockRejectedValue(new Error('down'));
    await expect(w.service.publicStatus()).resolves.toMatchObject({ overall: 'unknown' });
    await expect(w.service.history('2099-01')).rejects.toMatchObject({ status: 400 });
  });
});

it('minutes inside announced maintenance do not count as downtime', async () => {
  const samples = [30, 29, 28].map((ago) => ({ ts: minutes(ago), probe: 'api', vantage: 'external', ok: false, latencyMs: null }));
  const down = async (incidents: any[]) => {
    const w = world({ samples, incidents });
    await w.service.rollUp(NOW);
    return w.prisma.platformSloWindow.upsert.mock.calls.map((c: any[]) => c[0].create.downMinutes);
  };
  expect(await down([])).toContain(3);
  expect(await down([{ id: 'm', excludedFromSlo: true, startedAt: minutes(60) }])).toEqual([]);
});
