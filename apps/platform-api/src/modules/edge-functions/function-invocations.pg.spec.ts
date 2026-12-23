/**
 * The invocation and log tables against a real Postgres with the migrations applied. Runs only with
 * FN_PG_TEST_URL set (an empty throwaway database after `prisma migrate deploy`), e.g.
 *   docker run -d --rm -e POSTGRES_PASSWORD=pw -p 55439:5432 postgres:16
 *   DATABASE_URL=postgresql://postgres:pw@127.0.0.1:55439/postgres npx prisma migrate deploy
 *   FN_PG_TEST_URL=postgresql://postgres:pw@127.0.0.1:55439/postgres npx jest function-invocations.pg
 */
import { randomUUID } from 'crypto';
import { PrismaClient } from '@prisma/client';
import { FunctionInvocationsService } from './function-invocations.service';

const url = process.env.FN_PG_TEST_URL;
const d = url ? describe : describe.skip;

d('function_invocations / function_logs on Postgres', () => {
  let prisma: PrismaClient;
  let svc: FunctionInvocationsService;
  const gates = { serverEnabled: () => true } as any;

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url } } });
    svc = new FunctionInvocationsService(prisma as any, gates);
  });
  afterAll(async () => {
    await prisma.$disconnect();
  });

  it('rows land in the DEFAULT partition first and move to the day partition when it is created; partitions are UNLOGGED', async () => {
    const now = new Date();
    const id = randomUUID();
    await svc.record({ id, projectId: 'p1', functionId: 'f1', slug: 'hello', versionId: 'v1', status: 'ok', httpStatus: 200, durationMs: 12.4, trigger: 'http', startedAt: now, error: null });
    await svc.ingest({ events: [{ type: 'log', project: 'p1', slug: 'hello', ts: now.toISOString(), level: 'info', message: 'hi', invocationId: id }] });

    const out = await svc.maintainPartitions(now);
    expect(out.created).toHaveLength(8);
    const day = now.toISOString().slice(0, 10).replace(/-/g, '');
    const where = (await prisma.$queryRawUnsafe(`SELECT tableoid::regclass::text AS part FROM function_invocations WHERE id = $1::uuid`, id)) as any[];
    expect(where[0].part).toBe(`function_invocations_p${day}`);
    const logPart = (await prisma.$queryRawUnsafe(`SELECT tableoid::regclass::text AS part FROM function_logs WHERE invocation_id = $1`, id)) as any[];
    expect(logPart[0].part).toBe(`function_logs_p${day}`);
    const persistence = (await prisma.$queryRawUnsafe(`SELECT relname, relpersistence FROM pg_class WHERE relkind = 'r' AND relname ~ '^function_(invocations|logs)_(p[0-9]{8}|default)$'`)) as any[];
    expect(persistence.length).toBeGreaterThanOrEqual(10);
    for (const r of persistence) expect(r.relpersistence).toBe('u');

    // Idempotent.
    expect((await svc.maintainPartitions(now)).created).toEqual([]);

    // CPU time arrives later and is bound to the project.
    await svc.ingest({ events: [{ type: 'end', project: 'other', slug: 'hello', ts: now.toISOString(), invocationId: id, cpuMs: 99 }] });
    await svc.ingest({ events: [{ type: 'end', project: 'p1', slug: 'hello', ts: now.toISOString(), invocationId: id, cpuMs: 7 }] });
    const got = await svc.get('p1', 'hello', id);
    expect(got).toMatchObject({ id, status: 'ok', httpStatus: 200, durationMs: 12, cpuMs: 7 });
    expect(got!.logs).toEqual([{ ts: expect.any(String), level: 'info', message: 'hi' }]);
    expect(await svc.get('p2', 'hello', id)).toBeNull();

    const list = await svc.list('p1', 'hello', { limit: 10 });
    expect(list.items.map((i) => i.id)).toEqual([id]);
    const logs = await svc.logs('p1', 'hello', { since: new Date(now.getTime() - 60_000).toISOString() });
    expect(logs.items.map((l) => l.message)).toEqual(['hi']);
    expect((await svc.logs('p2', 'hello', {})).items).toEqual([]);

    // One project's binary output does not cost another project the lines of the same batch.
    const line = (project: string, message: string) => ({ type: 'log', project, slug: 'hello', ts: now.toISOString(), level: 'info', message });
    expect(await svc.ingest({ events: [line('p3', 'a\u0000\ud83d'), line('p2', 'kept')] })).toMatchObject({ logs: 2 });
    expect((await svc.logs('p2', 'hello', {})).items.map((l) => l.message)).toEqual(['kept']);
    expect((await svc.logs('p3', 'hello', {})).items.map((l) => l.message)).toEqual(['a\ufffd\ufffd']);
  });

  it('drops partitions past retention and removes a project', async () => {
    const later = new Date(Date.now() + 30 * 86_400_000);
    const out = await svc.maintainPartitions(later);
    expect(out.dropped.length).toBeGreaterThanOrEqual(8);
    await svc.removeProject('p1');
    const n = (await prisma.$queryRawUnsafe(`SELECT count(*)::int AS n FROM function_invocations WHERE project_id = 'p1'`)) as any[];
    expect(n[0].n).toBe(0);
  });
});
