import { FunctionUsageService } from './function-usage.service';

/** The day counter beside the month's, and how it reaches the day rows. */
describe('function calls per day', () => {
  let store: Map<string, string>;
  let ttl: Record<string, number>;
  let rows: Map<string, { teamId: string; functionInvocations: bigint }>;
  let failWrite: boolean;
  const limits = { invocationsMonth: 1000 } as any;

  const make = () => {
    const durable = {
      incr: async (k: string) => {
        store.set(k, String(Number(store.get(k) ?? 0) + 1));
        return Number(store.get(k));
      },
      expire: async (k: string, s: number) => void (ttl[k] = s),
      mget: async (...keys: string[]) => keys.map((k) => store.get(k) ?? null),
      scan: async (pattern: string) => {
        const re = new RegExp(`^${pattern.replace(/\*/g, '.*')}$`);
        return [...store.keys()].filter((k) => re.test(k));
      },
    };
    const prisma = {
      project: {
        findUnique: async ({ where }: any) => (where.id === 'purged' ? null : { teamId: 't1' }),
        findMany: async ({ where }: any) => where.id.in.filter((id: string) => id !== 'purged').map((id: string) => ({ id, teamId: 't1' })),
      },
      projectUsageDay: {
        upsert: async ({ where, update, create }: any) => {
          if (failWrite) throw new Error('database away');
          const { projectId, date } = where.projectId_date;
          const key = `${projectId}|${date.toISOString().slice(0, 10)}`;
          rows.set(key, { ...(rows.get(key) ?? create), ...update });
        },
      },
      projectUsage: { updateMany: async () => ({ count: 1 }) },
      teamUsage: { updateMany: async () => ({ count: 1 }) },
    };
    return new FunctionUsageService(prisma as any, { serverEnabled: () => true } as any, { durable: () => durable } as any);
  };

  beforeEach(() => {
    store = new Map();
    ttl = {};
    rows = new Map();
    failWrite = false;
    jest.useFakeTimers({ now: new Date('2026-12-31T23:59:58Z') });
  });
  afterEach(() => jest.useRealTimers());

  it('counts a call on its UTC day, across midnight, a month and a year', async () => {
    const usage = make();
    await usage.admit('p1', limits);
    await usage.admit('p1', limits);
    jest.setSystemTime(new Date('2027-01-01T00:00:01Z'));
    await usage.admit('p1', limits);
    expect(store.get('fn:usage:p1:20261231:inv')).toBe('2');
    expect(store.get('fn:usage:p1:20270101:inv')).toBe('1');
    expect(ttl['fn:usage:p1:20270101:inv']).toBe(4 * 86_400);

    await usage.flush(new Date());
    expect(rows.get('p1|2026-12-31')?.functionInvocations).toBe(BigInt(2));
    expect(rows.get('p1|2027-01-01')?.functionInvocations).toBe(BigInt(1));
  });

  it('writes the same figure again, and catches up after a failed pass', async () => {
    const usage = make();
    await usage.admit('p1', limits);
    failWrite = true;
    await usage.flush(new Date());
    expect(rows.size).toBe(0);
    failWrite = false;
    await usage.flush(new Date());
    await usage.flush(new Date());
    expect(rows.get('p1|2026-12-31')).toEqual({ projectId: 'p1', date: new Date('2026-12-31T00:00:00Z'), teamId: 't1', functionInvocations: BigInt(1) });
  });

  it('writes nothing for a project that is gone', async () => {
    const usage = make();
    await usage.admit('purged', limits);
    await usage.flush(new Date());
    expect(rows.size).toBe(0);
  });
});
