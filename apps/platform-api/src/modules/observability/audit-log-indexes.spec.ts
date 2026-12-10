import { readFileSync } from 'fs';
import { join } from 'path';
import {
  AUDIT_LOG_BACKGROUND_INDEXES,
  ensureAuditLogIndexes,
  pgConnectionFromPrismaUrl,
} from './audit-log-indexes.service';

/** A fake pg client: answers the lock and the catalog lookup, records every statement. */
function fakeClient(opts: { lock?: boolean; existing?: { valid: boolean; building: boolean } | null }) {
  const sql: string[] = [];
  const client = {
    sql,
    query: jest.fn(async (q: string) => {
      sql.push(q.replace(/\s+/g, ' ').trim());
      if (q.includes('pg_try_advisory_lock')) return { rows: [{ ok: opts.lock ?? true }] };
      if (q.includes('FROM pg_class')) return { rows: opts.existing ? [{ oid: 1, ...opts.existing }] : [] };
      return { rows: [] };
    }),
  };
  return client;
}

describe('ensureAuditLogIndexes (#382)', () => {
  it('builds a missing index concurrently, without a statement timeout, in the right schema', async () => {
    const c = fakeClient({ existing: null });
    const built = await ensureAuditLogIndexes(c, 'public');
    expect(built).toEqual(['audit_logs_severity_created_at_idx']);
    expect(c.sql[0]).toBe('SET statement_timeout = 0');
    expect(c.sql).toContain(
      'CREATE INDEX CONCURRENTLY IF NOT EXISTS "audit_logs_severity_created_at_idx" ON "public"."audit_logs" ("severity", "created_at" DESC)',
    );
    expect(c.sql.some((s) => /^CREATE INDEX (?!CONCURRENTLY)/.test(s))).toBe(false);
    expect(c.sql[c.sql.length - 1]).toContain('pg_advisory_unlock');
  });

  it('does nothing when the index is already valid', async () => {
    const c = fakeClient({ existing: { valid: true, building: false } });
    expect(await ensureAuditLogIndexes(c, 'public')).toEqual([]);
    expect(c.sql.some((s) => s.startsWith('CREATE INDEX') || s.startsWith('DROP INDEX'))).toBe(false);
  });

  it('drops an INVALID leftover of an interrupted build and builds it again', async () => {
    const c = fakeClient({ existing: { valid: false, building: false } });
    await ensureAuditLogIndexes(c, 'tenant');
    const drop = c.sql.findIndex((s) => s === 'DROP INDEX CONCURRENTLY IF EXISTS "tenant"."audit_logs_severity_created_at_idx"');
    const create = c.sql.findIndex((s) => s.startsWith('CREATE INDEX CONCURRENTLY'));
    expect(drop).toBeGreaterThan(-1);
    expect(create).toBeGreaterThan(drop);
  });

  it('leaves an index alone while another session is building it', async () => {
    const c = fakeClient({ existing: { valid: false, building: true } });
    expect(await ensureAuditLogIndexes(c, 'public')).toEqual([]);
    expect(c.sql.some((s) => s.startsWith('CREATE INDEX') || s.startsWith('DROP INDEX'))).toBe(false);
  });

  it('skips when another replica holds the lock', async () => {
    const c = fakeClient({ lock: false, existing: null });
    expect(await ensureAuditLogIndexes(c, 'public')).toEqual([]);
    expect(c.sql.some((s) => s.includes('pg_class'))).toBe(false);
  });

  it('keeps the schema from the Prisma URL and drops options pg does not know', () => {
    const r = pgConnectionFromPrismaUrl('postgresql://u:p@db:5432/app?schema=tenant&connection_limit=5&sslmode=require');
    expect(r.schema).toBe('tenant');
    expect(r.connectionString).toBe('postgresql://u:p@db:5432/app?sslmode=require');
  });

  it('declares every background index in schema.prisma under the same name Prisma would give it', () => {
    const schema = readFileSync(join(__dirname, '../../../prisma/schema.prisma'), 'utf8');
    const model = schema.slice(schema.indexOf('model AuditLog {'));
    const body = model.slice(0, model.indexOf('\n}'));
    expect(AUDIT_LOG_BACKGROUND_INDEXES.map((i) => i.name)).toEqual(['audit_logs_severity_created_at_idx']);
    expect(body).toContain('@@index([severity, createdAt(sort: Desc)])');
  });
});
