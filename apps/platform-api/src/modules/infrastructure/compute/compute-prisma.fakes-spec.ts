import { randomUUID } from 'crypto';

/**
 * An in-memory stand-in for the parts of PrismaService the compute code uses: the
 * `compute_jobs` table with the filters the queue writes, plus `project` and
 * `projectInfrastructure` lookups. Test-only (the `fakes-spec` suffix keeps it out of the build).
 */
type Row = Record<string, any>;

function matchValue(v: any, cond: any): boolean {
  if (cond === null) return v === null || v === undefined;
  if (cond instanceof Date) return v instanceof Date && v.getTime() === cond.getTime();
  if (typeof cond === 'object') {
    if ('startsWith' in cond || 'endsWith' in cond) {
      return typeof v === 'string' && v.startsWith(cond.startsWith ?? '') && v.endsWith(cond.endsWith ?? '');
    }
    if ('in' in cond) return cond.in.includes(v);
    if ('notIn' in cond) return !cond.notIn.includes(v);
    if ('lt' in cond) return v instanceof Date && v.getTime() < cond.lt.getTime();
    if ('gte' in cond) return v instanceof Date && v.getTime() >= cond.gte.getTime();
    if ('not' in cond) return cond.not === null ? v !== null && v !== undefined : v !== cond.not;
    if ('equals' in cond) return v === cond.equals;
  }
  return v === cond;
}

export function matches(row: Row, where: Row = {}): boolean {
  return Object.entries(where).every(([k, cond]) => {
    if (k === 'OR') return (cond as Row[]).some((w) => matches(row, w));
    if (k === 'AND') return (cond as Row[]).every((w) => matches(row, w));
    return matchValue(row[k], cond);
  });
}

function pick(row: Row | undefined, select?: Row) {
  if (!row) return null;
  const copy = { ...row };
  if (!select) return copy;
  return Object.fromEntries(Object.keys(select).filter((k) => select[k]).map((k) => [k, copy[k]]));
}

function apply(row: Row, data: Row) {
  for (const [k, v] of Object.entries(data)) {
    if (v && typeof v === 'object' && 'increment' in v) row[k] = (row[k] ?? 0) + (v as any).increment;
    else row[k] = v;
  }
  row.updatedAt = new Date();
}

export class FakeComputePrisma {
  readonly jobs: Row[] = [];
  readonly projects: Row[] = [];
  readonly infrastructure: Row[] = [];
  /** Lets a spec make a write fail. */
  failNextCreate: Error | null = null;

  computeJob = {
    create: async ({ data }: { data: Row }) => {
      if (this.failNextCreate) {
        const e = this.failNextCreate;
        this.failNextCreate = null;
        throw e;
      }
      if (data.idempotencyKey && this.jobs.some((j) => j.idempotencyKey === data.idempotencyKey)) {
        throw Object.assign(new Error('Unique constraint failed on idempotency_key'), { code: 'P2002' });
      }
      const now = new Date(Date.now() + this.jobs.length); // keeps creation order strict
      const row: Row = {
        id: randomUUID(),
        payload: {},
        status: 'queued',
        attempts: 0,
        result: null,
        secret: null,
        error: null,
        workerId: null,
        heartbeatAt: null,
        startedAt: null,
        finishedAt: null,
        idempotencyKey: null,
        createdAt: now,
        updatedAt: now,
        ...data,
      };
      this.jobs.push(row);
      return { ...row };
    },
    findUnique: async ({ where, select }: { where: Row; select?: Row }) => pick(this.jobs.find((j) => matches(j, where)), select),
    findFirst: async ({ where, orderBy }: { where?: Row; orderBy?: Row }) => {
      const rows = this.jobs.filter((j) => matches(j, where));
      if (orderBy?.createdAt) {
        const dir = orderBy.createdAt === 'desc' ? -1 : 1;
        rows.sort((a, b) => dir * (a.createdAt.getTime() - b.createdAt.getTime()));
      }
      return pick(rows[0]);
    },
    findMany: async ({ where, select }: { where?: Row; select?: Row } = {}) =>
      this.jobs.filter((j) => matches(j, where)).map((j) => pick(j, select)),
    update: async ({ where, data }: { where: Row; data: Row }) => {
      const row = this.jobs.find((j) => matches(j, where));
      if (!row) throw Object.assign(new Error('Record not found'), { code: 'P2025' });
      apply(row, data);
      return { ...row };
    },
    updateMany: async ({ where, data }: { where: Row; data: Row }) => {
      const rows = this.jobs.filter((j) => matches(j, where));
      for (const r of rows) apply(r, data);
      return { count: rows.length };
    },
    count: async ({ where }: { where?: Row } = {}) => this.jobs.filter((j) => matches(j, where)).length,
  };

  project = {
    findUnique: async ({ where, select }: { where: Row; select?: Row }) => pick(this.projects.find((p) => matches(p, where)), select),
  };

  projectInfrastructure = {
    findFirst: async ({ where, select }: { where: Row; select?: Row }) =>
      pick(this.infrastructure.find((p) => matches(p, where)), select),
    findMany: async ({ where, select }: { where?: Row; select?: Row } = {}) =>
      this.infrastructure.filter((p) => matches(p, where)).map((p) => pick(p, select)),
    updateMany: async ({ where, data }: { where: Row; data: Row }) => {
      const rows = this.infrastructure.filter((r) => matches(r, where));
      for (const r of rows) apply(r, data);
      return { count: rows.length };
    },
  };

  $executeRawUnsafe = async () => 0;
  $queryRawUnsafe = async () => [{ '?column?': 1 }];
  $transaction = async <T>(fn: (tx: this) => Promise<T>): Promise<T> => fn(this);
}
