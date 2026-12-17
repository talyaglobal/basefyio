/**
 * The fair due-row query of the schedule tick against a real Postgres with the migrations applied (M1). Runs only
 * with FN_PG_TEST_URL set (see function-invocations.pg.spec.ts for the setup).
 */
import { randomUUID } from 'crypto';
import { PrismaClient } from '@prisma/client';
import { FunctionSchedulesService, SCHEDULES_PER_PROJECT_PER_TICK } from './function-schedules.service';

const url = process.env.FN_PG_TEST_URL;
const d = url ? describe : describe.skip;

d('edge_function_schedules due rows on Postgres', () => {
  let prisma: PrismaClient;
  let svc: FunctionSchedulesService;
  const tag = randomUUID().slice(0, 8);

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url } } });
    svc = new FunctionSchedulesService(prisma as any, {} as any, {} as any, {} as any);
  });
  afterAll(async () => {
    await prisma.$executeRawUnsafe(`DELETE FROM "edge_function_schedules" WHERE "project_id" LIKE $1`, `${tag}-%`);
    await prisma.$disconnect();
  });

  it('reads at most the per-project cap of each project, oldest first, so a busy project hides nobody', async () => {
    const now = new Date('2030-01-01T10:00:30Z');
    const old = new Date('2030-01-01T09:00:00Z');
    const rows = [
      ...Array.from({ length: 300 }, (_, i) => ({ p: `${tag}-busy`, at: new Date(old.getTime() + i * 1000) })),
      { p: `${tag}-quiet`, at: new Date('2030-01-01T10:00:00Z') },
      { p: `${tag}-later`, at: new Date('2030-01-01T10:05:00Z') },
    ];
    for (const r of rows) {
      await prisma.$executeRawUnsafe(
        `INSERT INTO "edge_function_schedules" ("id", "project_id", "function_id", "cron", "enabled", "next_run_at", "updated_at") VALUES ($1, $2, 'f', '* * * * *', true, $3, now())`,
        randomUUID(),
        r.p,
        r.at,
      );
    }
    await prisma.$executeRawUnsafe(
      `INSERT INTO "edge_function_schedules" ("id", "project_id", "function_id", "cron", "enabled", "next_run_at", "updated_at") VALUES ($1, $2, 'f', '* * * * *', false, $3, now())`,
      randomUUID(),
      `${tag}-off`,
      old,
    );
    const due = (await svc.dueRows(now)).filter((r) => r.projectId.startsWith(tag));
    const by = due.reduce((m: Record<string, number>, r) => ((m[r.projectId] = (m[r.projectId] ?? 0) + 1), m), {});
    expect(by).toEqual({ [`${tag}-busy`]: SCHEDULES_PER_PROJECT_PER_TICK, [`${tag}-quiet`]: 1 });
    expect(due[0].nextRunAt).toBeInstanceOf(Date);
    expect(due.map((r) => r.nextRunAt!.getTime())).toEqual([...due.map((r) => r.nextRunAt!.getTime())].sort((a, b) => a - b));
  });
});
