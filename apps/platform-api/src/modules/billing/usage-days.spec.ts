import { UsageDaysService } from './usage-days.service';
import { addDays, parseDayCounters, splitByMonth, utcDay } from './usage-days';
import { UsageService } from './usage.service';

const day = (d: Date) => d.toISOString().slice(0, 10);

/** Redis and the two usage tables in memory; a transaction that throws leaves the tables as they were. */
function world(project = { id: 'p1', teamId: 't1' }) {
  const hashes = new Map<string, Record<string, string>>();
  const plain = new Map<string, number>();
  const counters: any = {
    get: async (k: string) => (plain.has(k) ? String(plain.get(k)) : null),
    mget: async (...ks: string[]) => ks.map((k) => (plain.has(k) ? String(plain.get(k)) : null)),
    getdel: async (k: string) => {
      const v = plain.has(k) ? String(plain.get(k)) : null;
      plain.delete(k);
      return v;
    },
    incr: async (k: string) => counters.incrby(k, 1),
    incrby: async (k: string, n: number) => plain.set(k, (plain.get(k) ?? 0) + n).get(k),
    expire: async () => undefined,
    hincrby: async (k: string, f: string, n: number) => {
      const h = hashes.get(k) ?? {};
      h[f] = String(Number(h[f] ?? 0) + n);
      hashes.set(k, h);
      return Number(h[f]);
    },
    takeHash: async (k: string) => {
      const h = hashes.get(k) ?? {};
      hashes.delete(k);
      return h;
    },
    hashes: async (ks: string[]) => ks.map((k) => ({ ...(hashes.get(k) ?? {}) })),
  };
  type Month = { projectId: string; teamId: string; apiRequestsMonth: number; bandwidthMonth: bigint; storageBytes: bigint; dbSizeBytes: bigint; periodStart: Date };
  let months: Month[] = [];
  let days: { projectId: string; teamId: string; day: string; api: number; bw: number }[] = [];
  let records: { projectId?: string; metric: string; value: bigint; periodStart: Date }[] = [];
  const failNext = { days: false, records: false };
  const isOf = (m: Month, where: any) =>
    (where.projectId === undefined || m.projectId === where.projectId) &&
    (where.periodStart === undefined || (where.periodStart.lt ? m.periodStart < where.periodStart.lt : +m.periodStart === +where.periodStart)) &&
    (where.apiRequestsMonth === undefined || m.apiRequestsMonth === where.apiRequestsMonth);
  const prisma: any = {
    project: { findMany: async () => [project] },
    teamUsage: { count: async () => 0, findMany: async () => [] },
    projectUsage: {
      findUnique: async ({ where }: any) => months.find((m) => isOf(m, where)) ?? null,
      findMany: async ({ where }: any) => months.filter((m) => isOf(m, where)).map((m) => ({ ...m })),
      count: async ({ where }: any) => months.filter((m) => isOf(m, where)).length,
      updateMany: async ({ where, data }: any) => {
        const hit = months.filter((m) => isOf(m, where));
        months = months.map((m) => {
          if (!hit.includes(m)) return m;
          const api = data.apiRequestsMonth;
          const bw = data.bandwidthMonth;
          return {
            ...m,
            apiRequestsMonth: typeof api === 'number' ? api : m.apiRequestsMonth + api.increment,
            bandwidthMonth: typeof bw === 'bigint' ? bw : m.bandwidthMonth + bw.increment,
            periodStart: data.periodStart ?? m.periodStart,
          };
        });
        return { count: hit.length };
      },
      upsert: async ({ create }: any) => {
        months = [...months, { storageBytes: BigInt(0), dbSizeBytes: BigInt(0), periodStart: new Date(), ...create }];
      },
    },
    projectUsageDay: {
      upsert: async ({ where, update, create }: any) => {
        if (failNext.days) {
          failNext.days = false;
          throw new Error('db down');
        }
        const key = where.projectId_date;
        const row = days.find((d) => d.projectId === key.projectId && d.day === day(key.date));
        days = row
          ? days.map((d) => (d === row ? { ...d, teamId: update.teamId, api: d.api + Number(update.apiRequests.increment), bw: d.bw + Number(update.bandwidthBytes.increment) } : d))
          : [...days, { projectId: key.projectId, teamId: create.teamId, day: day(key.date), api: Number(create.apiRequests), bw: Number(create.bandwidthBytes) }];
      },
    },
    usageRecord: {
      createMany: async ({ data }: any) => {
        if (failNext.records) {
          failNext.records = false;
          throw new Error('db down');
        }
        records = [...records, ...data];
      },
    },
    $transaction: async (fn: any) => {
      const before = [months, days, records] as const;
      try {
        return await fn(prisma);
      } catch (err) {
        [months, days, records] = before as any;
        throw err;
      }
    },
  };
  const usage = new UsageService(prisma, { durable: () => counters } as any, { get: () => undefined } as any);
  for (const level of ['log', 'warn', 'error'] as const) jest.spyOn((usage as any).logger, level).mockImplementation(() => undefined);
  return {
    usage,
    project,
    failNext,
    plain,
    month: () => months[0],
    startMonth: (iso: string) => {
      months = [{ projectId: project.id, teamId: project.teamId, apiRequestsMonth: 0, bandwidthMonth: BigInt(0), storageBytes: BigInt(0), dbSizeBytes: BigInt(0), periodStart: new Date(iso) }];
    },
    days: () => Object.fromEntries(days.map((d) => [d.day, d.api])),
    dayRows: () => days,
    recorded: (metric: string) => records.filter((r) => r.metric === metric).map((r) => Number(r.value)),
    waiting: async () => (await usage.pendingProjectDays([project.id])).get(project.id)!,
  };
}

describe('usage per day', () => {
  beforeEach(() => jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] }));
  afterEach(() => jest.useRealTimers());

  const requests = async (w: ReturnType<typeof world>, at: string, n: number) => {
    jest.setSystemTime(new Date(at));
    for (let i = 0; i < n; i++) {
      await w.usage.trackApiRequest('t1', 'p1');
      await w.usage.trackBandwidth('t1', 100, 'p1');
    }
  };

  it('a flush after midnight still knows which day a request belongs to', async () => {
    const w = world();
    w.startMonth('2026-12-01T00:00:00Z');
    await requests(w, '2026-12-23T23:59:59Z', 3);
    await requests(w, '2026-12-24T00:00:01Z', 2);
    await w.usage.flushProjectCounters();
    expect(w.days()).toEqual({ '2026-12-23': 3, '2026-12-24': 2 });
    expect(w.month().apiRequestsMonth).toBe(5);
    expect(w.month().bandwidthMonth).toBe(BigInt(500));
    expect(w.dayRows().map((d) => d.bw)).toEqual([300, 200]);
  });

  it('a failed write changes nothing in the database and is counted once by the next flush', async () => {
    const w = world();
    w.startMonth('2026-12-01T00:00:00Z');
    await requests(w, '2026-12-23T12:00:00Z', 4);
    await requests(w, '2026-12-24T12:00:00Z', 1);
    w.failNext.days = true;
    await expect(w.usage.flushProjectCounters()).rejects.toThrow('db down');
    expect(w.month().apiRequestsMonth).toBe(0);
    expect(w.days()).toEqual({});
    await w.usage.flushProjectCounters();
    await w.usage.flushProjectCounters();
    expect(w.days()).toEqual({ '2026-12-23': 4, '2026-12-24': 1 });
    expect(w.month().apiRequestsMonth).toBe(5);
  });

  it('the days of a closed month add up to its record, the new month starts with its own', async () => {
    const w = world();
    w.startMonth('2026-12-01T00:00:00Z');
    await requests(w, '2026-12-30T10:00:00Z', 2);
    await w.usage.flushProjectCounters();
    await requests(w, '2026-12-31T23:59:00Z', 3);
    await requests(w, '2027-01-01T00:00:02Z', 4);
    // The six-hourly flush and the close run at the same moment; here the flush is first.
    await w.usage.flushProjectCounters();
    expect(w.month().apiRequestsMonth).toBe(5); // the four of January wait
    expect((await w.waiting()).get('2027-01-01')?.api).toBe(4);
    await w.usage.resetMonthlyCounters(new Date('2027-01-01T00:00:03Z'));
    await w.usage.flushProjectCounters();
    expect(w.recorded('api_requests')).toEqual([5]);
    expect(w.month()).toMatchObject({ apiRequestsMonth: 4, periodStart: new Date('2027-01-01T00:00:00Z') });
    expect(w.days()).toEqual({ '2026-12-30': 2, '2026-12-31': 3, '2027-01-01': 4 });
  });

  it('closing the month first writes what was still in Redis to its days', async () => {
    const w = world();
    w.startMonth('2026-12-01T00:00:00Z');
    await requests(w, '2026-12-31T23:59:00Z', 3);
    await requests(w, '2027-01-01T00:00:02Z', 4);
    w.failNext.records = true;
    await w.usage.resetMonthlyCounters(new Date('2027-01-01T00:00:03Z'));
    expect(w.recorded('api_requests')).toEqual([]);
    expect(w.days()).toEqual({});
    await expect(w.usage.catchUpMonthlyReset(new Date('2027-01-01T01:00:00Z'))).resolves.toBe(true);
    expect(w.recorded('api_requests')).toEqual([3]);
    expect(w.recorded('bandwidth')).toEqual([300]);
    expect(w.days()).toEqual({ '2026-12-31': 3 });
    await w.usage.flushProjectCounters();
    expect(w.days()).toEqual({ '2026-12-31': 3, '2027-01-01': 4 });
    expect(w.month().apiRequestsMonth).toBe(4);
  });

  it('a request of a closed month counts in the running month, on its first day', async () => {
    const w = world();
    w.startMonth('2027-01-01T00:00:00Z');
    await requests(w, '2026-12-31T23:59:59Z', 1);
    await requests(w, '2027-01-02T10:00:00Z', 2);
    await w.usage.flushProjectCounters();
    expect(w.month().apiRequestsMonth).toBe(3);
    expect(w.days()).toEqual({ '2027-01-01': 1, '2027-01-02': 2 });
  });

  it('what the previous version counted goes to the month, never to a guessed day', async () => {
    const w = world();
    w.startMonth('2026-12-01T00:00:00Z');
    w.plain.set('usage:api_requests:project:p1', 7);
    await requests(w, '2026-12-24T10:00:00Z', 1);
    expect((await w.usage.getLiveProjectCounters(['p1'])).get('p1')).toEqual({ apiRequests: 8, bandwidthBytes: 100 });
    await w.usage.flushProjectCounters();
    expect(w.month().apiRequestsMonth).toBe(8);
    expect(w.days()).toEqual({ '2026-12-24': 1 });
    expect(w.plain.has('usage:api_requests:project:p1')).toBe(false);
  });

  it('a moved project: the day of the move goes with it, earlier days stay with the old organization', async () => {
    const w = world();
    w.startMonth('2026-12-01T00:00:00Z');
    await requests(w, '2026-12-23T10:00:00Z', 1);
    await w.usage.flushProjectCounters();
    await requests(w, '2026-12-24T10:00:00Z', 1);
    w.project.teamId = 't2';
    await w.usage.flushProjectCounters();
    expect(w.dayRows().map((d) => [d.day, d.teamId])).toEqual([['2026-12-23', 't1'], ['2026-12-24', 't2']]);
  });
});

describe('usage day helpers', () => {
  it('reads only what it wrote', () => {
    const days = parseDayCounters({ '2026-12-24:api': '3', '2026-12-24:bw': '10', '2026-12-23:api': '0', junk: '4', '2026-12-22:api': 'x' });
    expect([...days]).toEqual([['2026-12-24', { api: 3, bw: BigInt(10) }]]);
  });

  it('days cross months and years', () => {
    expect(addDays('2027-01-01', -1)).toBe('2026-12-31');
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
    expect(utcDay(new Date('2026-12-24T23:59:59.999Z'))).toBe('2026-12-24');
  });

  it('December ends with the year', () => {
    const { due, later } = splitByMonth(new Map([['2026-12-31', { api: 1, bw: BigInt(0) }], ['2027-01-01', { api: 2, bw: BigInt(0) }]]), new Date('2026-12-01T00:00:00Z'));
    expect([...due.keys()]).toEqual(['2026-12-31']);
    expect([...later.keys()]).toEqual(['2027-01-01']);
  });
});

describe('UsageDaysService', () => {
  it('keeps thirteen months', async () => {
    const deleteMany = jest.fn().mockResolvedValue({ count: 2 });
    const s = new UsageDaysService({ projectUsageDay: { deleteMany } } as any);
    await expect(s.removeOld(new Date('2026-12-24T03:50:00Z'))).resolves.toBe(2);
    expect(deleteMany).toHaveBeenCalledWith({ where: { date: { lt: new Date('2025-11-24T00:00:00Z') } } });
  });
});
