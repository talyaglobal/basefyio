/**
 * In-memory stand-ins shared by the edge-functions specs: a small Prisma fake (only the calls the
 * module makes), gate doubles and a tar.gz builder. Named *.fakespec.ts so the build skips it
 * (tsconfig.build excludes *spec.ts) and jest does not run it as a suite (it runs *.spec.ts).
 */
import { randomUUID } from 'crypto';
import { gzipSync } from 'zlib';

type Row = Record<string, any>;

const COMPOUND: Record<string, string[]> = {
  projectId_slug: ['projectId', 'slug'],
  projectId_name: ['projectId', 'name'],
  teamId_userId: ['teamId', 'userId'],
  teamId_role: ['teamId', 'role'],
};

function matches(row: Row, where: Row = {}): boolean {
  for (const [k, v] of Object.entries(where)) {
    if (COMPOUND[k]) {
      for (const f of COMPOUND[k]) if (row[f] !== v[f]) return false;
      continue;
    }
    if (v && typeof v === 'object' && !(v instanceof Date)) {
      if ('not' in v && row[k] === v.not) return false;
      if ('lte' in v && !(row[k] !== null && row[k] !== undefined && row[k] <= v.lte)) return false;
      if ('in' in v && !v.in.includes(row[k])) return false;
      continue;
    }
    if (v === null) {
      if (row[k] !== null && row[k] !== undefined) return false;
      continue;
    }
    if (v instanceof Date) {
      if (!(row[k] instanceof Date) || row[k].getTime() !== v.getTime()) return false;
      continue;
    }
    if (row[k] !== v) return false;
  }
  return true;
}

function pick(row: Row | undefined, select?: Row): any {
  if (!row) return null;
  if (!select) return { ...row };
  const out: Row = {};
  for (const k of Object.keys(select)) if (select[k]) out[k] = row[k];
  return out;
}

function sortRows(rows: Row[], orderBy?: Row): Row[] {
  if (!orderBy) return rows;
  const [k, dir] = Object.entries(orderBy)[0];
  return [...rows].sort((a, b) => (a[k] < b[k] ? -1 : a[k] > b[k] ? 1 : 0) * (dir === 'desc' ? -1 : 1));
}

function table(rows: Row[], unique: string[][] = [], defaults: () => Row = () => ({})) {
  const conflict = (candidate: Row, self?: Row) =>
    unique.some((fields) => rows.some((r) => r !== self && fields.every((f) => r[f] === candidate[f])));
  return {
    rows,
    findFirst: jest.fn(async (a: Row = {}) => pick(sortRows(rows.filter((r) => matches(r, a.where)), a.orderBy)[0], a.select)),
    findUnique: jest.fn(async (a: Row = {}) => pick(rows.find((r) => matches(r, a.where)), a.select)),
    findMany: jest.fn(async (a: Row = {}) =>
      sortRows(rows.filter((r) => matches(r, a.where)), a.orderBy)
        .slice(a.skip ?? 0, a.take === undefined ? undefined : (a.skip ?? 0) + a.take)
        .map((r) => pick(r, a.select)),
    ),
    count: jest.fn(async (a: Row = {}) => rows.filter((r) => matches(r, a.where)).length),
    create: jest.fn(async (a: Row) => {
      const row = { id: randomUUID(), createdAt: new Date(), updatedAt: new Date(), ...defaults(), ...a.data };
      if (conflict(row)) throw Object.assign(new Error('Unique constraint failed'), { code: 'P2002' });
      rows.push(row);
      return { ...row };
    }),
    update: jest.fn(async (a: Row) => {
      const row = rows.find((r) => matches(r, a.where));
      if (!row) throw Object.assign(new Error('Record not found'), { code: 'P2025' });
      Object.assign(row, a.data, { updatedAt: new Date() });
      return { ...row };
    }),
    upsert: jest.fn(async (a: Row) => {
      const row = rows.find((r) => matches(r, a.where));
      if (row) {
        Object.assign(row, a.update, { updatedAt: new Date() });
        return { ...row };
      }
      const created = { id: randomUUID(), createdAt: new Date(), updatedAt: new Date(), ...a.create };
      rows.push(created);
      return { ...created };
    }),
    delete: jest.fn(async (a: Row) => {
      const i = rows.findIndex((r) => matches(r, a.where));
      if (i === -1) throw Object.assign(new Error('Record not found'), { code: 'P2025' });
      return rows.splice(i, 1)[0];
    }),
    updateMany: jest.fn(async (a: Row) => {
      let count = 0;
      for (const row of rows) {
        if (!matches(row, a.where)) continue;
        Object.assign(row, a.data, { updatedAt: new Date() });
        count++;
      }
      return { count };
    }),
    deleteMany: jest.fn(async (a: Row = {}) => {
      let count = 0;
      for (let i = rows.length - 1; i >= 0; i--) {
        if (matches(rows[i], a.where)) {
          rows.splice(i, 1);
          count++;
        }
      }
      return { count };
    }),
  };
}

export interface FakeWorld {
  prisma: any;
}

/**
 * Two projects in two teams. `owner-a` owns team A (project A), `owner-b` owns team B (project B),
 * `member-a` is a plain MEMBER of team A (no credentials permission).
 */
/**
 * `planFeatures` given without `planName` means a plan this code does not know by name (`custom-contract`), so the
 * features map alone decides Functions; without either, the plan is `pro` with an explicit grant.
 */
export function fakePrisma(opts: { modules?: Record<string, unknown>; planFeatures?: Record<string, unknown> | null; planName?: string } = {}) {
  const planName = opts.planName ?? (opts.planFeatures === undefined ? 'pro' : 'custom-contract');
  const modules = opts.modules === undefined ? { edge_functions: true } : opts.modules;
  const project = table([
    { id: 'proj-a', teamId: 'team-a', status: 'ACTIVE', modules },
    { id: 'proj-b', teamId: 'team-b', status: 'ACTIVE', modules },
  ]);
  const teamMember = table([
    { teamId: 'team-a', userId: 'owner-a', role: 'OWNER' },
    { teamId: 'team-a', userId: 'member-a', role: 'MEMBER' },
    { teamId: 'team-b', userId: 'owner-b', role: 'OWNER' },
  ]);
  const prisma: any = {
    project,
    teamMember,
    teamRolePermission: table([]),
    subscription: { findUnique: jest.fn(async () => ({ plan: { name: planName, features: opts.planFeatures === undefined ? { edge_functions: true } : opts.planFeatures } })) },
    edgeFunction: table([], [['projectId', 'slug']], () => ({ authMode: 'key', enabled: true, activeVersionId: null, deletedAt: null, limits: null })),
    edgeFunctionVersion: table([], [['functionId', 'number']], () => ({ bundleKey: null, bundleSha256: null, buildLog: null, builtAt: null })),
    projectFunctionSecret: table([], [['projectId', 'name']]),
    edgeFunctionSchedule: table([], [], () => ({ payload: null, enabled: true, nextRunAt: null, lastRunAt: null, lastStatus: null, createdBy: null })),
    edgeFunctionTrigger: table([], [], () => ({ schemaName: null, tableName: null, bucket: null, keyColumns: [], enabled: true, state: 'pending', stateReason: null, maxAttempts: 5, installedAt: null, lastEventAt: null, createdBy: null })),
    edgeFunctionEvent: table([], [], () => ({ triggerId: null, dedupeKey: null, status: 'pending', attempts: 0, maxAttempts: 5, nextAttemptAt: new Date(), leaseUntil: null, leaseOwner: null, lastHttpStatus: null, lastError: null, lastInvocationId: null, deliveredAt: null })),
    auditLog: table([]),
    systemSetting: { findMany: jest.fn(async () => []) },
  };
  prisma.$transaction = jest.fn(async (ops: Promise<unknown>[]) => Promise.all(ops));
  return prisma;
}

/** Gate doubles: every gate open unless named closed. */
export function gateDeps(closed: Partial<Record<'server' | 'kill_switch', boolean>> = {}) {
  return {
    config: { get: jest.fn((k: string) => (k === 'edgeFunctions.enabled' ? !closed.server : undefined)) },
    flags: { all: jest.fn(async () => ({ edge_functions: !closed.kill_switch })) },
  };
}

// ── tar.gz builder ────────────────────────────────────────────────────────────

export interface TarEntry {
  name: string;
  body?: string | Buffer;
  /** '0' file (default), '5' directory, '2' symlink, '1' hard link, 'x' pax, 'L' GNU long name, ... */
  type?: string;
  linkname?: string;
  /** Header size to write when it should differ from the body length. */
  size?: number;
}

function header(e: TarEntry, size: number): Buffer {
  const h = Buffer.alloc(512, 0);
  h.write(e.name.slice(0, 100), 0, 'utf8');
  h.write('0000644\0', 100, 'ascii');
  h.write('0000000\0', 108, 'ascii');
  h.write('0000000\0', 116, 'ascii');
  h.write(size.toString(8).padStart(11, '0') + '\0', 124, 'ascii');
  h.write('00000000000\0', 136, 'ascii');
  h.write('        ', 148, 'ascii');
  h.write(e.type ?? '0', 156, 'ascii');
  if (e.linkname) h.write(e.linkname, 157, 'utf8');
  h.write('ustar\0', 257, 'ascii');
  h.write('00', 263, 'ascii');
  let sum = 0;
  for (let i = 0; i < 512; i++) sum += h[i];
  h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 'ascii');
  return h;
}

export function tarOf(entries: TarEntry[]): Buffer {
  const parts: Buffer[] = [];
  for (const e of entries) {
    const body = typeof e.body === 'string' ? Buffer.from(e.body) : e.body ?? Buffer.alloc(0);
    parts.push(header(e, e.size ?? body.length));
    parts.push(body);
    const pad = (512 - (body.length % 512)) % 512;
    parts.push(Buffer.alloc(pad, 0));
  }
  parts.push(Buffer.alloc(1024, 0));
  return Buffer.concat(parts);
}

export function tgzOf(entries: TarEntry[]): Buffer {
  return gzipSync(tarOf(entries));
}

export function paxRecord(key: string, value: string): string {
  const body = ` ${key}=${value}\n`;
  let len = body.length + 1;
  while (String(len).length + body.length !== len) len = String(len).length + body.length;
  return `${len}${body}`;
}

export const HELLO = tgzOf([{ name: 'index.ts', body: 'export default { fetch() { return new Response("hello"); } };\n' }]);
