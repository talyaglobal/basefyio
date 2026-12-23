/**
 * Simultaneous agent requests against a real Postgres. Runs only with FN_PG_TEST_URL set (the test lab
 * sets it). Works in a schema of its own with the tables, types and indexes of the migration file but
 * without its foreign keys, so it needs no team or project rows.
 */
import { randomUUID } from 'crypto';
import { readFileSync } from 'fs';
import { join } from 'path';
import { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { AgentCreationRepository, isUniqueViolation } from './agent-creation.repository';
import { AgentCreationService } from './agent-creation.service';

const url = process.env.FN_PG_TEST_URL;
const WANTED =
  /^CREATE (TYPE "public"\."agent_|TABLE IF NOT EXISTS "(agents|agent_versions|agent_runs)"|UNIQUE INDEX IF NOT EXISTS "(agents|agent_versions)_)/;
const d = url ? describe : describe.skip;

d('agents on Postgres', () => {
  const schema = `agents_${randomUUID().slice(0, 8)}`;
  let admin: Pool;
  let pool: Pool;
  let repo: AgentCreationRepository;
  let service: AgentCreationService;

  beforeAll(async () => {
    admin = new Pool({ connectionString: url });
    await admin.query(`CREATE SCHEMA "${schema}"`);
    pool = new Pool({ connectionString: url, options: `-c search_path=${schema}`, max: 10 });
    const ddl = readFileSync(join(__dirname, '../../db/drizzle/migrations/0000_sleepy_rafael_vega.sql'), 'utf8');
    for (const statement of ddl.split('--> statement-breakpoint')) {
      if (WANTED.test(statement.trim())) await pool.query(statement.replaceAll('"public".', `"${schema}".`));
    }
    repo = new AgentCreationRepository(drizzle(pool) as any);
    const prisma: any = { project: { findFirst: async () => ({ id: 'p1', teamId: 't1' }) } };
    service = new AgentCreationService(prisma, repo, { append: async () => undefined } as any);
  });
  afterAll(async () => {
    await pool?.end();
    await admin.query(`DROP SCHEMA "${schema}" CASCADE`);
    await admin.end();
  });

  it('gives five versions saved at once five different numbers', async () => {
    const agent = await repo.createAgent({ projectId: 'p1', teamId: 't1', name: 'A', slug: 'a' });
    const saved = await Promise.all(
      Array.from({ length: 5 }, () =>
        service.createVersion('p1', undefined, agent.id, { systemPrompt: 's', model: 'm' } as any),
      ),
    );
    expect(saved.map((v) => v.version).sort()).toEqual([1, 2, 3, 4, 5]);
  });

  it('lets one of several requests have a slug and answers the others with 409', async () => {
    const results = await Promise.allSettled(
      Array.from({ length: 6 }, () => service.createAgent('p1', undefined, { name: 'B', slug: 'b' } as any)),
    );
    const refused = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect(refused).toHaveLength(5);
    expect(refused.map((r) => r.reason.status)).toEqual([409, 409, 409, 409, 409]);
    await expect(
      repo.createAgent({ projectId: 'p1', teamId: 't1', name: 'B', slug: 'b' }).catch((e) => isUniqueViolation(e)),
    ).resolves.toBe(true);
  });

  it('ends a run once when a cancel and a finish arrive together', async () => {
    for (let i = 0; i < 10; i++) {
      const run = await repo.createRun({ agentId: 'a', agentVersionId: 'v', projectId: 'p1' });
      const [cancelled, completed] = await Promise.all([
        repo.finishRun(run.id, { status: 'cancelled' }),
        repo.finishRun(run.id, { status: 'completed', stepCount: 1 }),
      ]);
      expect([cancelled, completed].filter(Boolean)).toHaveLength(1);
      const row = await repo.getRun('p1', run.id);
      expect(row!.status).toBe(cancelled ? 'cancelled' : 'completed');
      expect(row!.finishedAt).toBeInstanceOf(Date);
    }
  });
});
