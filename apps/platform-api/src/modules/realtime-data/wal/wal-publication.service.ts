import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Client } from 'pg';
import { PrismaService } from '../../../prisma/prisma.service';
import { withAdmin, type AdminTarget } from './wal-admin';
import { WalGatesService } from './wal-gates.service';
import { WAL_PUBLICATION, WAL_PUBLICATION_INSERT_ONLY, WAL_SCHEMA_KIND } from './wal.constants';

/**
 * The two publications in a switched-on project database (plan 2.3), created and owned by the platform
 * superuser, so a project login can neither drop nor alter them:
 *
 *   bf_realtime      insert, update, delete, truncate   tables with a usable replica identity
 *   bf_realtime_ins  insert only                        tables without one (hazard R1)
 *
 * Never `FOR ALL TABLES`: a published table without a replica identity rejects the customer's own UPDATE
 * and DELETE. Membership is the project's bound entities in `public` and `nosql`, listed explicitly, and
 * is reconciled on every binding change, before a stream starts and every 60 s while it runs.
 */

export interface TableFacts {
  schema: string;
  name: string;
  /** pg_class.relreplident: d default (primary key), n nothing, f full, i index. */
  replident: string;
  hasPk: boolean;
  hasIdentityIndex: boolean;
}

export interface PublicationPlan {
  full: string[];
  insertOnly: string[];
  /** Bound entities that do not exist as tables (yet). */
  missing: string[];
}

const qualified = (schema: string, name: string) => `${schema}.${name}`;
const quoteIdent = (s: string) => `"${s.replace(/"/g, '""')}"`;
const quoteQualified = (q: string) => {
  const i = q.indexOf('.');
  return `${quoteIdent(q.slice(0, i))}.${quoteIdent(q.slice(i + 1))}`;
};

/** Whether UPDATE and DELETE keep working on this table once it publishes them. */
export function hasUsableReplicaIdentity(t: TableFacts): boolean {
  if (t.replident === 'f') return true;
  if (t.replident === 'd') return t.hasPk;
  if (t.replident === 'i') return t.hasIdentityIndex;
  return false;
}

/** Pure: which bound tables go to which publication. */
export function planPublications(bound: { schema: string; name: string }[], tables: TableFacts[]): PublicationPlan {
  const byName = new Map(tables.map((t) => [qualified(t.schema, t.name), t]));
  const full: string[] = [];
  const insertOnly: string[] = [];
  const missing: string[] = [];
  for (const b of bound) {
    if (!Object.prototype.hasOwnProperty.call(WAL_SCHEMA_KIND, b.schema)) continue;
    const q = qualified(b.schema, b.name);
    const t = byName.get(q);
    if (!t) missing.push(q);
    else if (hasUsableReplicaIdentity(t)) full.push(q);
    else insertOnly.push(q);
  }
  return { full: [...new Set(full)].sort(), insertOnly: [...new Set(insertOnly)].sort(), missing };
}

@Injectable()
export class WalPublicationService {
  private readonly logger = new Logger(WalPublicationService.name);
  private readonly pending = new Map<string, Promise<void>>();

  constructor(
    private readonly config: ConfigService,
    private readonly prisma: PrismaService,
    private readonly gates: WalGatesService,
  ) {}

  private admin(): AdminTarget {
    return {
      host: this.config.get<string>('database.host')!,
      port: Number(this.config.get<number>('database.port')),
      user: this.config.get<string>('database.user')!,
      password: this.config.get<string>('database.password')!,
    };
  }

  /**
   * A binding changed: reconcile in the background when the project streams from the log. Never fails
   * the caller, and with REALTIME_WAL_MODE=off it returns at once without any I/O.
   */
  requestReconcile(projectId: string): void {
    if (!this.gates.modeOn()) return;
    if (this.pending.has(projectId)) return;
    const run = (async () => {
      try {
        const cap = await this.gates.evaluate(projectId);
        if (!cap.available) return;
        const p = await this.prisma.project.findFirst({ where: { id: projectId, status: 'ACTIVE' }, select: { dbName: true } });
        if (p) await this.reconcile(projectId, p.dbName);
      } catch (err: any) {
        this.logger.warn(`publication reconcile for ${projectId} failed: ${err?.message ?? err}`);
      } finally {
        this.pending.delete(projectId);
      }
    })();
    this.pending.set(projectId, run);
  }

  /** Bound entities of the project, as schema-qualified tables. */
  async boundTables(projectId: string): Promise<{ schema: string; name: string }[]> {
    const rows = await this.prisma.realtimeBinding.findMany({ where: { projectId }, select: { kind: true, entity: true } });
    return rows.map((r) => ({ schema: r.kind === 'collection' ? 'nosql' : 'public', name: r.entity }));
  }

  /** Bring both publications in line with the bindings. Idempotent. Returns the plan it applied. */
  async reconcile(projectId: string, dbName: string, extra: { schema: string; name: string }[] = []): Promise<PublicationPlan> {
    const bound = [...(await this.boundTables(projectId)), ...extra];
    return withAdmin(this.admin(), dbName, (c) => this.reconcileWith(c, bound));
  }

  /** Same, on an open superuser connection to the project database (tests use it directly). */
  async reconcileWith(c: Client, bound: { schema: string; name: string }[]): Promise<PublicationPlan> {
    await c.query(`SET lock_timeout = '2s'`);
    const facts = await c.query(
      `SELECT n.nspname AS schema, cl.relname AS name, cl.relreplident AS replident,
              EXISTS (SELECT 1 FROM pg_index i WHERE i.indrelid = cl.oid AND i.indisprimary) AS "hasPk",
              EXISTS (SELECT 1 FROM pg_index i WHERE i.indrelid = cl.oid AND i.indisreplident) AS "hasIdentityIndex"
         FROM pg_class cl JOIN pg_namespace n ON n.oid = cl.relnamespace
        WHERE cl.relkind IN ('r', 'p') AND n.nspname = ANY($1::text[])`,
      [Object.keys(WAL_SCHEMA_KIND)],
    );
    const plan = planPublications(bound, facts.rows as TableFacts[]);
    await this.ensure(c);
    // The full publication first: a table that lost its identity leaves it before joining the insert-only one.
    await this.applyMembership(c, WAL_PUBLICATION, plan.full);
    await this.applyMembership(c, WAL_PUBLICATION_INSERT_ONLY, plan.insertOnly);
    return plan;
  }

  private async ensure(c: Client): Promise<void> {
    const r = await c.query(`SELECT pubname FROM pg_publication WHERE pubname = ANY($1::text[])`, [[WAL_PUBLICATION, WAL_PUBLICATION_INSERT_ONLY]]);
    const have = new Set(r.rows.map((x: { pubname: string }) => x.pubname));
    if (!have.has(WAL_PUBLICATION)) {
      await c.query(`CREATE PUBLICATION ${WAL_PUBLICATION} WITH (publish = 'insert, update, delete, truncate')`);
    }
    if (!have.has(WAL_PUBLICATION_INSERT_ONLY)) {
      await c.query(`CREATE PUBLICATION ${WAL_PUBLICATION_INSERT_ONLY} WITH (publish = 'insert')`);
    }
  }

  private async applyMembership(c: Client, pub: string, desired: string[]): Promise<void> {
    const r = await c.query(`SELECT schemaname, tablename FROM pg_publication_tables WHERE pubname = $1`, [pub]);
    const current = new Set(r.rows.map((x: { schemaname: string; tablename: string }) => qualified(x.schemaname, x.tablename)));
    const want = new Set(desired);
    const drop = [...current].filter((q) => !want.has(q));
    const add = [...want].filter((q) => !current.has(q));
    if (drop.length) await c.query(`ALTER PUBLICATION ${pub} DROP TABLE ${drop.map(quoteQualified).join(', ')}`);
    if (add.length) await c.query(`ALTER PUBLICATION ${pub} ADD TABLE ${add.map(quoteQualified).join(', ')}`);
  }

  /** Remove both publications (project switched off, or before a dump that must not carry them). */
  async drop(dbName: string): Promise<void> {
    await withAdmin(this.admin(), dbName, async (c) => {
      await c.query(`DROP PUBLICATION IF EXISTS ${WAL_PUBLICATION}`);
      await c.query(`DROP PUBLICATION IF EXISTS ${WAL_PUBLICATION_INSERT_ONLY}`);
    });
  }

  /**
   * "Previous values" for one table (owner decision W6, exposed in Stage 4): REPLICA IDENTITY FULL, so
   * UPDATE and DELETE events carry the whole old row. Waits at most 2 s for the table lock.
   */
  async setPreviousValues(dbName: string, schema: string, table: string, on: boolean): Promise<void> {
    if (!Object.prototype.hasOwnProperty.call(WAL_SCHEMA_KIND, schema)) throw new Error(`schema ${schema} cannot be published`);
    await withAdmin(this.admin(), dbName, async (c) => {
      await c.query(`SET lock_timeout = '2s'`);
      await c.query(`ALTER TABLE ${quoteIdent(schema)}.${quoteIdent(table)} REPLICA IDENTITY ${on ? 'FULL' : 'DEFAULT'}`);
    });
  }

  /** Bound tables whose replica identity is FULL ("previous values" on), as `schema.table`. */
  async previousValuesTables(dbName: string): Promise<string[]> {
    return withAdmin(this.admin(), dbName, async (c) => {
      const r = await c.query<{ s: string; t: string }>(
        `SELECT n.nspname AS s, c.relname AS t FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE c.relkind IN ('r','p') AND c.relreplident = 'f' AND n.nspname = ANY($1)`,
        [Object.keys(WAL_SCHEMA_KIND)],
      );
      return r.rows.map((x) => `${x.s}.${x.t}`).sort();
    });
  }
}
