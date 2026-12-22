import { BadRequestException } from '@nestjs/common';
import { z } from 'zod';
import type { ToolAnnotations } from '@modelcontextprotocol/sdk/types.js';
// Types only: mcp-tools.ts imports this file, so a value import back would be a cycle.
import type { McpToolDefinition } from './mcp-tools';
import { ProjectActivityKind } from '../projects/project-activity.service';
import { splitStatements } from '../sql/sql-lexer';
import { findTransactionControl } from '../sql/sql-transaction-control';

/**
 * Migration tools of the MCP server. They keep the same record as `basefyio migration up` (packages/cli,
 * commands/migration.ts): one row per applied file in the project's own `_bf_migrations` table. A migration an
 * agent applies is therefore "applied" for the CLI as well, as long as the file is saved under the same name.
 *
 * Listing needs `sql:read`. Applying and rolling back run the caller's SQL as the database owner, so they need
 * `sql:run`, the scope run_sql needs: any narrower scope would be a way around it.
 */

const TRACKING_TABLE = '_bf_migrations';
/** Letters, digits, dot, dash and underscore only: the name is written into the script as a literal. */
const MIGRATION_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*\.sql$/;
const MAX_MIGRATION_CHARS = 200_000;

const READ: ToolAnnotations = { readOnlyHint: true, openWorldHint: false };
const WRITE: ToolAnnotations = { readOnlyHint: false, destructiveHint: true, openWorldHint: false };

const projectId = z.string().uuid().describe('Project id (a UUID), as returned by list_projects.');
const migrationName = z
  .string()
  .max(200)
  .regex(MIGRATION_NAME_RE, 'use a file name such as 20261222093000_add_orders.sql')
  .describe('File name of the migration, e.g. "20261222093000_add_orders.sql" (UTC time, then a short description).');

/** The `-- up` / `-- down` sections of a CLI migration file; `up` is null when only a down section is marked. */
export function migrationSections(sql: string): { up: string | null; down: string | null } {
  const upAt = /^[ \t]*--[ \t]*up[ \t]*\r?$/im.exec(sql);
  const downAt = /^[ \t]*--[ \t]*down[ \t]*\r?$/im.exec(sql);
  const after = (m: RegExpExecArray) => m.index + m[0].length;
  if (upAt && downAt) {
    return upAt.index < downAt.index
      ? { up: sql.slice(after(upAt), downAt.index).trim(), down: sql.slice(after(downAt)).trim() }
      : { up: sql.slice(after(upAt)).trim(), down: sql.slice(after(downAt), upAt.index).trim() };
  }
  if (upAt) return { up: sql.slice(after(upAt)).trim(), down: null };
  if (downAt) return { up: null, down: sql.slice(after(downAt)).trim() };
  return { up: sql.trim(), down: null };
}

/** `ALTER COLUMN c DROP NOT NULL` and the like loosen a column; they remove no object and no data. */
const HARMLESS_DROPS = new Set(['NOT', 'DEFAULT', 'IDENTITY', 'EXPRESSION']);

/**
 * What in a script removes data or objects, as short labels. A check against accidents, not a security boundary
 * (sql:run already allows all of it): a function the script calls is not looked into.
 */
export function destructiveOperations(sql: string): string[] {
  const found = new Set<string>();
  for (const statement of splitStatements(sql)) {
    const words = statement.tokens.filter((t) => t.type === 'word').map((t) => t.upper);
    const [first, second] = words;
    if (first === 'DROP') found.add(`DROP ${second ?? ''}`.trim());
    if (first === 'TRUNCATE') found.add('TRUNCATE');
    if (first === 'DO') found.add('DO block (its contents are not checked)');
    if (first === 'ALTER' && words.some((w, i) => w === 'DROP' && !HARMLESS_DROPS.has(words[i + 1] ?? ''))) {
      found.add(`ALTER ${second ?? ''} ... DROP`);
    }
    if (first !== 'CREATE' && !words.includes('WHERE')) {
      if (words.some((w, i) => w === 'DELETE' && words[i + 1] === 'FROM')) found.add('DELETE without WHERE');
      if (first === 'UPDATE') found.add('UPDATE without WHERE');
    }
  }
  return [...found];
}

function assertRunnable(sql: string | null, what: string): string {
  if (!sql || splitStatements(sql).length === 0) throw new BadRequestException(`The ${what} has no SQL to run.`);
  const control = findTransactionControl(sql);
  if (control) {
    throw new BadRequestException(
      `Remove ${control} from the ${what}: it already runs in one transaction together with its record, so it is applied whole or not at all.`,
    );
  }
  return sql;
}

/**
 * The record comes first and the caller's SQL last. The script goes out as one implicit transaction, so both are
 * kept or neither is; a trailing comment in the caller's SQL cannot swallow the record, and a second call for the
 * same name fails before it touches the schema.
 */
export function applyScript(name: string, up: string): string {
  return `CREATE TABLE IF NOT EXISTS "${TRACKING_TABLE}" (id SERIAL PRIMARY KEY, name TEXT UNIQUE NOT NULL, applied_at TIMESTAMPTZ DEFAULT NOW());
DO $bf$ BEGIN
  INSERT INTO "${TRACKING_TABLE}" (name) VALUES ('${name}') ON CONFLICT (name) DO NOTHING;
  IF NOT FOUND THEN RAISE EXCEPTION 'migration ${name} is already applied'; END IF;
END $bf$;
${up}`;
}

export function rollbackScript(name: string, down: string): string {
  return `DO $bf$ BEGIN
  DELETE FROM "${TRACKING_TABLE}" WHERE name = '${name}';
  IF NOT FOUND THEN RAISE EXCEPTION 'migration ${name} is not recorded as applied'; END IF;
END $bf$;
${down}`;
}

/** Notices of the caller's SQL, without the one about our own tracking table. */
const ownNotices = (notices: Array<{ message: string }> | undefined) =>
  (notices ?? []).filter((n) => !n.message.includes(`"${TRACKING_TABLE}"`));

export const MIGRATION_TOOLS: McpToolDefinition[] = [
  {
    name: 'list_migrations',
    title: 'List applied migrations',
    scope: 'sql:read',
    description:
      'List the SQL migrations recorded as applied to a project, newest first: file name and time. Covers migrations applied with apply_migration and with `basefyio migration up` (CLI); schema changes made any other way are not recorded.',
    input: {
      projectId,
      limit: z.number().int().min(1).max(200).optional().describe('Migrations per page, 1-200. Default 100.'),
      page: z.number().int().min(1).optional().describe('Page number, starting at 1. Default 1.'),
    },
    annotations: READ,
    run: async (args, c) => {
      const read = (query: string, opts: { page?: number; limit?: number } = {}) =>
        c.deps.sql.execute(args.projectId, query, c.userId, { ...opts, readOnly: true });
      // Asked first: a project without any migration has no table, and that is an answer, not an error.
      const table = await read(`SELECT to_regclass('"${TRACKING_TABLE}"') IS NOT NULL AS present`);
      if (!table.rows[0]?.present) return { migrations: [], page: 1 };
      const r = await read(`SELECT name, applied_at FROM "${TRACKING_TABLE}" ORDER BY applied_at DESC, id DESC`, {
        page: args.page,
        limit: args.limit ?? 100,
      });
      return { migrations: r.rows, page: r.page };
    },
  },
  {
    name: 'apply_migration',
    title: 'Apply a migration',
    scope: 'sql:run',
    description:
      "Apply a SQL migration as the project's database owner and record it under `name`, in one transaction: if any statement fails, nothing is kept. A name that is already recorded is refused. `sql` may be a CLI migration file; only its `-- up` section runs. A script that drops, truncates, or deletes or updates every row is refused unless `confirm` is true; ask the user first. Save the same SQL as migrations/<name> in the repository so the CLI sees it as applied.",
    input: {
      projectId,
      name: migrationName,
      sql: z.string().min(1).max(MAX_MIGRATION_CHARS).describe('The migration SQL. No BEGIN or COMMIT.'),
      confirm: z.boolean().optional().describe('Set to true to run a script that removes data or objects, after the user agreed.'),
    },
    annotations: WRITE,
    run: async (args, c) => {
      const { up, down } = migrationSections(args.sql);
      if (up === null && down !== null) {
        throw new BadRequestException('The SQL has a "-- down" section but no "-- up" section; mark the part to apply with "-- up".');
      }
      const sql = assertRunnable(up, 'migration');
      const destructive = destructiveOperations(sql);
      if (destructive.length && args.confirm !== true) {
        throw new BadRequestException(
          `Nothing was run. This migration can remove data or objects (${destructive.join(', ')}). Check with the user, then call again with confirm: true.`,
        );
      }
      const r = await c.deps.sql.execute(args.projectId, applyScript(args.name, sql), c.userId, {});
      await c.deps.activity.append(args.projectId, {
        userId: c.userId,
        kind: ProjectActivityKind.SQL_CHANGED,
        title: `Migration applied: ${args.name}`,
        detail: 'via MCP',
      });
      return { applied: args.name, durationMs: r.duration, notices: ownNotices(r.notices) };
    },
  },
  {
    name: 'rollback_migration',
    title: 'Roll back a migration',
    scope: 'sql:run',
    description:
      "Undo an applied migration: run the SQL that reverses it as the project's database owner and remove its record, in one transaction. The server does not keep the reverse SQL, so pass it (a CLI migration file works; only its `-- down` section runs). Always needs `confirm: true`, because it usually drops tables or columns with their data; ask the user first.",
    input: {
      projectId,
      name: migrationName,
      sql: z.string().min(1).max(MAX_MIGRATION_CHARS).describe('The SQL that reverses the migration. No BEGIN or COMMIT.'),
      confirm: z.boolean().optional().describe('Must be true. Set it only after the user agreed.'),
    },
    annotations: WRITE,
    run: async (args, c) => {
      const { up, down } = migrationSections(args.sql);
      // An "-- up" marker without a "-- down" one is the forward migration: running it here would be wrong.
      if (down === null && up !== args.sql.trim()) {
        throw new BadRequestException('The SQL has an "-- up" section but no "-- down" section; nothing to roll back with.');
      }
      const sql = assertRunnable(down ?? up, 'rollback');
      if (args.confirm !== true) {
        const destructive = destructiveOperations(sql);
        throw new BadRequestException(
          `Nothing was run. A rollback${destructive.length ? ` (${destructive.join(', ')})` : ''} needs the user's agreement; then call again with confirm: true.`,
        );
      }
      const r = await c.deps.sql.execute(args.projectId, rollbackScript(args.name, sql), c.userId, {});
      await c.deps.activity.append(args.projectId, {
        userId: c.userId,
        kind: ProjectActivityKind.SQL_CHANGED,
        title: `Migration rolled back: ${args.name}`,
        detail: 'via MCP',
      });
      return { rolledBack: args.name, durationMs: r.duration, notices: ownNotices(r.notices) };
    },
  },
];
