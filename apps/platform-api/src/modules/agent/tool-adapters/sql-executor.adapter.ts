import { Injectable, Logger } from '@nestjs/common';
import { Pool, QueryConfig } from 'pg';
import { PrismaService } from '../../../prisma/prisma.service';
import type {
  ToolAdapter,
  ToolAdapterContext,
  ToolAdapterResult,
} from './tool-adapter.interface';
import { platformPgSsl } from '../../../common/pg/pg-ssl';
import { findForbiddenSqlPattern, findNonReadStatement } from '../../sql/sql-guard';

const MAX_ROWS = 200;
const QUERY_TIMEOUT_MS = 10_000;

/** Server functions a READ ONLY transaction does not stop (ending the project's sessions, reading files). */
const ADMIN_FUNCTION =
  /\bpg_(?:terminate_backend|cancel_backend|read_file|read_binary_file|ls_dir|stat_file|reload_conf|rotate_logfile)\b/i;

/**
 * Why the agent may not run `query`, or null. Exactly one SELECT, WITH, VALUES, TABLE or
 * EXPLAIN statement, checked by the platform SQL guard with a browser key's rules: the
 * tool runs on the owner connection, and `SELECT 1; COMMIT; DROP …` used to end the
 * read-only transaction and run the rest as the owner. set_config(), ts_stat() and the
 * other functions that run text as SQL are refused the same way.
 */
export function sqlExecutorRejection(query: string): string | null {
  const notRead = findNonReadStatement(query);
  if (notRead) {
    return `The sql_executor tool runs one SELECT, WITH, VALUES, TABLE or EXPLAIN statement (found ${notRead}).`;
  }
  const forbidden = findForbiddenSqlPattern(query, 'authenticated') ?? ADMIN_FUNCTION.exec(query)?.[0];
  if (forbidden) return `Forbidden SQL operation for the sql_executor tool: ${forbidden}`;
  return null;
}

@Injectable()
export class SqlExecutorAdapter implements ToolAdapter {
  readonly toolId = 'sql_executor';
  private readonly logger = new Logger(SqlExecutorAdapter.name);

  constructor(private readonly prisma: PrismaService) {}

  async execute(
    input: Record<string, unknown>,
    ctx: ToolAdapterContext,
  ): Promise<ToolAdapterResult> {
    const query = typeof input.query === 'string' ? input.query.trim() : '';
    if (!query) {
      return { output: { rows: [], error: 'query is required' } };
    }

    const rejection = sqlExecutorRejection(query);
    if (rejection) {
      return { output: { rows: [], error: rejection } };
    }

    const project = await this.prisma.project.findFirst({
      where: { id: ctx.projectId, status: 'ACTIVE' },
      select: {
        dbHost: true,
        dbPort: true,
        dbUser: true,
        dbPassword: true,
        dbName: true,
      },
    });

    if (!project?.dbHost) {
      return { output: { rows: [], error: 'Project database not provisioned.' } };
    }

    const pool = new Pool({
      host: project.dbHost,
      ssl: platformPgSsl(project.dbHost),
      port: project.dbPort ?? 5432,
      user: project.dbUser ?? undefined,
      password: project.dbPassword ?? undefined,
      database: project.dbName ?? undefined,
      max: 1,
      connectionTimeoutMillis: 5_000,
      statement_timeout: QUERY_TIMEOUT_MS,
    } as ConstructorParameters<typeof Pool>[0]);

    try {
      const client = await pool.connect();
      try {
        // A read-only transaction that is always rolled back: a write hidden in a function still fails.
        // The extended protocol refuses a second statement even if one got past the guard.
        await client.query('BEGIN READ ONLY');
        const result = await client.query({ text: query, queryMode: 'extended' } as QueryConfig);
        await client.query('ROLLBACK');

        const rows = result.rows.slice(0, MAX_ROWS);
        const truncated = result.rows.length > MAX_ROWS;

        this.logger.log(
          `sql_executor: ${rows.length} rows for run ${ctx.runId} (truncated=${truncated})`,
        );

        return {
          output: { rows, truncated, rowCount: rows.length },
          attachments: [
            {
              kind: 'sql_result',
              content: { query, rows, truncated, rowCount: rows.length },
            },
          ],
        };
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(`sql_executor failed for run ${ctx.runId}: ${msg}`);
      return { output: { rows: [], error: msg } };
    } finally {
      await pool.end().catch(() => {});
    }
  }
}
