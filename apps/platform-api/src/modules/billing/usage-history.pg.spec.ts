/** Usage charts and the overview lists, against a real PostgreSQL with the migrations applied (FN_PG_TEST_URL). */
const url = process.env.FN_PG_TEST_URL;
if (url) process.env.DATABASE_URL = url;

import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { PrismaService } from '../../prisma/prisma.service';
import { ProjectOverviewService } from '../projects/project-overview.service';
import { dayDate } from './usage-days';
import { UsageDaysService } from './usage-days.service';
import { UsageHistoryService } from './usage-history.service';

const NOW = new Date('2026-12-24T15:00:00Z');
const GB = 1024 ** 3;

(url ? describe : describe.skip)('usage history in the real tables', () => {
  let prisma: PrismaService;
  const id = randomUUID().slice(0, 8);
  const [user, stranger] = [`u-${id}`, `s-${id}`];
  const [t1, t2, t3] = [`t1-${id}`, `t2-${id}`, `t3-${id}`];
  const p = (n: string) => `${n}-${id}`;
  let denied: string[] = [];
  let pending: Record<string, Record<string, { api: number; bw: bigint }>> = {};
  let live: Record<string, { apiRequests: number; bandwidthBytes: number }> = {};
  let functions: Record<string, string> = {};
  let scans: Record<string, string> = {};

  const billing: any = {
    getUserActiveTeamId: async () => t1,
    verifyCanViewBilling: async (teamId: string, userId: string) => {
      const m = await prisma.teamMember.findUnique({ where: { teamId_userId: { teamId, userId } } });
      if (!m || denied.includes(teamId)) throw new ForbiddenException();
    },
  };
  const usage: any = {
    pendingProjectDays: async (ids: string[]) => new Map(ids.map((i) => [i, new Map(Object.entries(pending[i] ?? {}))])),
    getLiveTeamCounters: async (ids: string[]) => new Map(ids.filter((i) => live[i]).map((i) => [i, live[i]])),
  };
  const redis: any = {
    durable: () => ({ mget: async (...keys: string[]) => keys.map((k) => functions[k] ?? null) }),
    mget: async (...keys: string[]) => keys.map((k) => scans[k] ?? null),
  };
  /** A new instance per call: `dailySince` is remembered for ten minutes. */
  const service = () => new UsageHistoryService(prisma, billing, usage, new UsageDaysService(prisma), redis);
  const overview = () => new ProjectOverviewService(prisma, redis);

  const project = (name: string, teamId: string, over: object = {}) =>
    prisma.project.create({
      data: {
        id: p(name), name, slug: p(name), dbName: p(name), dbUser: 'u', dbPassword: 'x', keycloakRealm: p(name), anonKey: p(`a-${name}`), serviceKey: p(`s-${name}`), teamId, ...over,
      } as any,
    });
  const day = (name: string, teamId: string, date: string, apiRequests: number, over: object = {}) =>
    prisma.projectUsageDay.create({
      data: { projectId: p(name), teamId, date: dayDate(date), apiRequests: BigInt(apiRequests), bandwidthBytes: BigInt(apiRequests * 10), ...over },
    });
  const record = (teamId: string, projectId: string | null, metric: string, value: number, month: string) =>
    prisma.usageRecord.create({ data: { teamId, projectId, metric, value: BigInt(value), periodStart: new Date(`${month}-01T00:00:00Z`), periodEnd: NOW } });

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    await prisma.projectUsageDay.deleteMany({});
    for (const u of [user, stranger]) await prisma.user.create({ data: { id: u, email: `${u}@example.test`, firstName: 'Ada' } });
    for (const t of [t1, t2, t3]) await prisma.team.create({ data: { id: t, name: t, slug: t } });
    for (const t of [t1, t2]) await prisma.teamMember.create({ data: { teamId: t, userId: user, role: 'OWNER' } as any });
    await prisma.teamMember.create({ data: { teamId: t3, userId: stranger, role: 'OWNER' } as any });
  });
  beforeEach(async () => {
    denied = [];
    pending = {};
    live = {};
    functions = {};
    scans = {};
    await prisma.project.deleteMany({ where: { teamId: { in: [t1, t2, t3] } } });
    await prisma.usageRecord.deleteMany({ where: { teamId: { in: [t1, t2, t3] } } });
    await prisma.teamUsage.deleteMany({ where: { teamId: { in: [t1, t2, t3] } } });
    await project('a', t1);
    await project('b', t1);
    await project('other', t3);
  });
  afterAll(async () => {
    await prisma?.project.deleteMany({ where: { teamId: { in: [t1, t2, t3] } } });
    await prisma?.team.deleteMany({ where: { id: { in: [t1, t2, t3] } } });
    await prisma?.usageRecord.deleteMany({ where: { teamId: { in: [t1, t2, t3] } } });
    await prisma?.user.deleteMany({ where: { id: { in: [user, stranger] } } });
    await prisma?.$disconnect();
  });

  it('adds stored days, the running day in Redis, and compares whole days only', async () => {
    // Daily figures since the 1st; 7 days: Dec 18 to 24, compared with Dec 12 to 17.
    await day('a', t1, '2026-12-01', 1);
    for (const d of ['12', '13', '14', '15', '16', '17']) await day('a', t1, `2026-12-${d}`, 10);
    for (const d of ['18', '19', '20', '21', '23']) await day('a', t1, `2026-12-${d}`, 18);
    await day('b', t1, '2026-12-24', 5);
    await day('other', t3, '2026-12-20', 1000);
    pending = { [p('a')]: { '2026-12-24': { api: 7, bw: BigInt(70) } } };

    const h = await service().history(user, { teamId: t1, range: '7d' }, NOW);
    expect(h.periods).toEqual(['2026-12-18', '2026-12-19', '2026-12-20', '2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24']);
    expect(h).toMatchObject({ range: '7d', unit: 'day', dailySince: '2026-12-01', hiddenOrganizations: 0 });
    expect(h.metrics.requests).toMatchObject({
      total: 102,
      values: [18, 18, 18, 18, 0, 18, 12],
      // 90 on Dec 18 to 23 against 60 on Dec 12 to 17.
      change: { percent: 50, from: '2026-12-18', to: '2026-12-23', previousFrom: '2026-12-12', previousTo: '2026-12-17' },
      projects: [{ name: 'a', total: 97, values: [18, 18, 18, 18, 0, 18, 7] }, { name: 'b', total: 5 }],
      other: null,
    });
    expect(h.metrics.traffic.total).toBe(1020);
  });

  it('leaves days before the first figure empty and does not compare with them', async () => {
    await day('a', t1, '2026-12-20', 4);
    const h = await service().history(user, { teamId: t1, range: '7d' }, NOW);
    expect(h.metrics.requests.values).toEqual([null, null, 4, 0, 0, 0, 0]);
    expect(h.metrics.requests).toMatchObject({ total: 4, change: null });
    expect(h.metrics.database).toMatchObject({ total: null, values: Array(7).fill(null) });
    // The first day is not a full one, so a period that starts on it is not compared with either.
    const from12 = await prisma.projectUsageDay.create({ data: { projectId: p('a'), teamId: t1, date: dayDate('2026-12-12'), apiRequests: BigInt(9) } });
    expect(from12.apiRequests).toBe(BigInt(9));
    expect((await service().history(user, { teamId: t1, range: '7d' }, NOW)).metrics.requests.change).toBeNull();
  });

  it('a size is its latest value, never a sum, and today is what Billing shows', async () => {
    await day('a', t1, '2026-12-10', 0, { dbSizeBytes: BigInt(GB), storageBytes: null });
    await day('a', t1, '2026-12-17', 0, { dbSizeBytes: BigInt(2 * GB) });
    await day('a', t1, '2026-12-24', 0, { dbSizeBytes: BigInt(9 * GB) });
    await prisma.projectUsage.create({ data: { projectId: p('a'), teamId: t1, dbSizeBytes: BigInt(3 * GB), dbSizeCalculatedAt: NOW } });
    const h = await service().history(user, { teamId: t1, range: '7d' }, NOW);
    expect(h.metrics.database).toMatchObject({
      total: 3 * GB,
      month: 3 * GB,
      values: [null, null, null, null, null, null, 3 * GB],
      change: { percent: 50, previousTo: '2026-12-17' },
    });
    expect(h.metrics.storage.total).toBeNull();
  });

  it('the hourly copy stores what Billing holds, once per project and day', async () => {
    await prisma.projectUsage.create({ data: { projectId: p('a'), teamId: t1, dbSizeBytes: BigInt(5), dbSizeCalculatedAt: NOW } });
    await prisma.projectUsage.create({ data: { projectId: p('b'), teamId: t1, dbSizeBytes: BigInt(6), storageBytes: BigInt(7), storageCalculatedAt: NOW, dbSizeCalculatedAt: NOW } });
    await prisma.project.update({ where: { id: p('b') }, data: { status: 'DELETED' } });
    await day('a', t1, '2026-12-24', 3);
    const days = new UsageDaysService(prisma);
    await days.snapshotSizes(NOW);
    await prisma.projectUsage.update({ where: { projectId: p('a') }, data: { dbSizeBytes: BigInt(8) } });
    await days.snapshotSizes(NOW);
    const rows = await prisma.projectUsageDay.findMany({ where: { projectId: { in: [p('a'), p('b')] } } });
    expect(rows).toEqual([expect.objectContaining({ projectId: p('a'), apiRequests: BigInt(3), dbSizeBytes: BigInt(8), storageBytes: null })]);
  });

  it('the year is made of closed months and the running one', async () => {
    for (const [month, value] of [['2026-10', 100], ['2026-11', 200]] as const) {
      await record(t1, null, 'api_requests', value, month);
      await record(t1, p('a'), 'api_requests', value - 10, month);
    }
    await record(t1, null, 'api_requests', 0, '2026-11'); // the same month closed twice by an older version
    await prisma.teamUsage.create({ data: { teamId: t1, apiRequestsMonth: 40, periodStart: new Date('2026-12-01T00:00:00Z') } });
    await prisma.projectUsage.create({ data: { projectId: p('a'), teamId: t1, apiRequestsMonth: 30, periodStart: new Date('2026-12-01T00:00:00Z') } });
    pending = { [p('a')]: { '2026-12-24': { api: 5, bw: BigInt(0) } } };
    live = { [t1]: { apiRequests: 5, bandwidthBytes: 0 } };
    const h = await service().history(user, { teamId: t1, range: '12m' }, NOW);
    expect(h.unit).toBe('month');
    expect(h.periods[0]).toBe('2026-01-01');
    expect(h.metrics.requests).toMatchObject({ total: 345, month: 45, change: null, other: 30 });
    expect(h.metrics.requests.values).toEqual([...Array(9).fill(null), 100, 200, 45]);
    expect(h.metrics.requests.projects[0]).toMatchObject({ name: 'a', total: 90 + 190 + 35 });
  });

  it('compares a year with a year only when both were recorded', async () => {
    const months = Array.from({ length: 24 }, (_, i) => new Date(Date.UTC(2026, 10 - i, 1)).toISOString().slice(0, 7));
    for (const [i, m] of months.entries()) await record(t1, null, 'api_requests', i < 11 ? 20 : 10, m);
    const h = await service().history(user, { teamId: t1, range: '12m' }, NOW);
    expect(h.metrics.requests.change).toEqual({ percent: 100, from: '2026-01-01', to: '2026-11-01', previousFrom: '2025-01-01', previousTo: '2025-11-01' });
  });

  it('without a range: the closed months until there is a week of days, then thirty days', async () => {
    expect((await service().history(user, { teamId: t1 }, NOW)).range).toBe('30d');
    await record(t1, null, 'api_requests', 1, '2026-11');
    expect((await service().history(user, { teamId: t1 }, NOW)).range).toBe('12m');
    await day('a', t1, '2026-12-18', 1);
    expect((await service().history(user, { teamId: t1 }, NOW)).range).toBe('30d');
  });

  it('a project keeps its history when it moves; a trashed one counts but is not named', async () => {
    await day('a', t1, '2026-12-20', 4);
    await day('b', t1, '2026-12-20', 6);
    await prisma.project.update({ where: { id: p('a') }, data: { teamId: t2 } });
    await prisma.project.update({ where: { id: p('b') }, data: { status: 'DELETED' } });
    const old = await service().history(user, { teamId: t1, range: '7d' }, NOW);
    expect(old.metrics.requests).toMatchObject({ total: 10, projects: [], other: null });
    const moved = await service().history(user, { projectId: p('a'), range: '7d' }, NOW);
    expect(moved.metrics.requests).toMatchObject({ total: 4, projects: [] });
    // Its rows go with the project.
    await prisma.project.delete({ where: { id: p('b') } });
    expect(await prisma.projectUsageDay.count({ where: { teamId: t1 } })).toBe(1);
  });

  it('follows the permission of the usage page', async () => {
    await day('a', t1, '2026-12-20', 4);
    await expect(service().history(user, { teamId: t3 }, NOW)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service().history(user, { projectId: p('other') }, NOW)).rejects.toBeInstanceOf(NotFoundException);
    await expect(service().history(user, { teamId: { not: 'x' } as any }, NOW)).rejects.toThrow();
    await expect(service().history(user, { teamId: t1, range: '1y' }, NOW)).rejects.toThrow('range must be 7d, 30d, 90d or 12m');
    denied = [t1];
    await expect(service().history(user, { teamId: t1 }, NOW)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service().history(user, { projectId: p('a') }, NOW)).rejects.toBeInstanceOf(ForbiddenException);
    const all = await service().history(user, { teamId: 'all', range: '7d' }, NOW);
    expect(all).toMatchObject({ hiddenOrganizations: 1, metrics: { requests: { total: 0 } } });
    denied = [t1, t2];
    await expect(service().history(user, { teamId: 'all' }, NOW)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service().planUsage(user, { teamId: 'all' }, NOW)).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('plan usage: the stored figures plus what is still in Redis, limits of zero read as none', async () => {
    const plan = await prisma.plan.create({
      data: { name: p('plan'), displayName: 'Pro', maxProjects: 10, maxStorageBytes: BigInt(GB), maxDbSizeBytes: BigInt(0), maxApiRequests: 1000 } as any,
    });
    await prisma.subscription.create({ data: { teamId: t1, planId: plan.id } });
    await prisma.teamUsage.create({ data: { teamId: t1, apiRequestsMonth: 600, mauCount: 3 } });
    await prisma.projectUsage.create({ data: { projectId: p('a'), teamId: t1, storageBytes: BigInt(100), dbSizeBytes: BigInt(50) } });
    live = { [t1]: { apiRequests: 79, bandwidthBytes: 9 } };
    const u = await service().planUsage(user, { teamId: 'all' }, NOW);
    expect(u.resetsAt).toBe('2027-01-01T00:00:00.000Z');
    expect(u.organizations.map((o) => o.name)).toEqual([t1, t2]);
    expect(Object.fromEntries(u.organizations[0].items.map((i) => [i.metric, [i.used, i.limit]]))).toEqual({
      api_requests: [679, 1000], bandwidth: [9, null], database: [50, null], storage: [100, GB], mau: [3, null], projects: [2, 10], members: [1, null],
    });
    expect(u.organizations[1].planName).toBeNull();
    await prisma.subscription.delete({ where: { teamId: t1 } });
    await prisma.plan.delete({ where: { id: plan.id } });
  });

  it('functions: the month is the quota counter, the days are rows', async () => {
    await day('a', t1, '2026-12-23', 0, { functionInvocations: BigInt(12) });
    functions = { [`fn:usage:${p('a')}:202612:inv`]: '40' };
    const h = await service().history(user, { teamId: t1, range: '7d' }, NOW);
    expect(h.metrics.functions).toMatchObject({ total: 12, month: 40, projects: [{ name: 'a', total: 12 }] });
  });

  describe('overview lists', () => {
    const log = (name: string, kind: string, title: string, at: string, userId: string | null = null) =>
      prisma.projectActivityLog.create({ data: { projectId: p(name), kind, title, createdAt: new Date(at), userId } });

    it('lists only failures that still stand', async () => {
      await log('a', 'project_export.started', 'Daily auto-backup failed', '2026-12-22T03:00:00Z');
      await log('a', 'project_export.started', 'Daily auto-backup completed', '2026-12-23T03:00:00Z');
      await log('b', 'project_export.started', 'Daily auto-backup failed', '2026-12-24T03:00:00Z');
      await log('a', 'mysql_migration.failed', 'MySQL import failed', '2026-12-23T10:00:00Z');
      await log('b', 'data_import.failed', 'Import failed', '2026-12-10T10:00:00Z'); // too long ago
      scans = { [`advisors:last:${p('a')}`]: JSON.stringify({ at: '2026-12-24T10:00:00.000Z', errors: 2 }), [`advisors:last:${p('b')}`]: JSON.stringify({ at: '2026-12-24T10:00:00.000Z', errors: 0 }) };
      await project('gone_deleted', t1, { status: 'DELETED', deletedAt: new Date('2026-12-24T12:00:00Z') });
      const { items, total } = await overview().attention(user, 'all', NOW);
      expect(total).toBe(4);
      expect(items.map((i) => [i.kind, i.projectName, i.count])).toEqual([
        ['backup_failed', 'b', undefined], ['import_failed', 'a', undefined], ['advisor_errors', 'a', 2], ['trash', 'gone', undefined],
      ]);
      expect(items[3].at).toBe('2026-12-25T12:00:00.000Z');
      await expect(overview().attention(user, t3, NOW)).rejects.toBeInstanceOf(ForbiddenException);
      expect(await overview().attention(user, t2, NOW)).toEqual({ items: [], total: 0 });
    });

    it('lists changes across the projects, newest first, without reads and the nightly routine', async () => {
      await log('a', 'table.created', 'Table created: todos', '2026-12-23T10:00:00Z', user);
      await log('a', 'sql.executed', 'SQL executed', '2026-12-24T10:00:00Z', user);
      await log('b', 'project_export.started', 'Daily auto-backup completed', '2026-12-24T03:00:00Z');
      await log('b', 'project.updated', 'Project updated', '2026-12-24T09:00:00Z');
      await log('b', 'project.updated', 'Project updated', '2026-10-01T09:00:00Z');
      await log('other', 'project.updated', 'Project updated', '2026-12-24T09:00:00Z');
      const { items } = await overview().activity(user, 'all', 8, NOW);
      expect(items.map((i) => [i.projectName, i.title, i.actorName])).toEqual([['b', 'Project updated', null], ['a', 'Table created: todos', 'Ada']]);
      expect((await overview().activity(user, t1, 1, NOW)).items).toHaveLength(1);
    });
  });
});
