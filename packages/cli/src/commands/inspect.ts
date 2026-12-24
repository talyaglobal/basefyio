import chalk from 'chalk';
import type { Pool } from 'pg';
import { createPool } from '../lib/pg.js';
import { getProjectConfig, getLocalEnv, NOT_LINKED_MESSAGE } from '../lib/config.js';
import { error, printHeader, createSpinner } from '../lib/ui.js';
import { rowCounts } from '../lib/inspect-rows.js';

interface InspectOptions {
  table?: string;
}

export async function inspectCommand(options: InspectOptions) {
  const config = await getProjectConfig();
  if (!config?.projectId) {
    error(NOT_LINKED_MESSAGE);
    process.exit(1);
  }

  const env = await getLocalEnv();
  if (!env.DATABASE_URL) {
    error('DATABASE_URL not found in .env — run  basefyio link  to refresh credentials');
    process.exit(1);
  }

  let pool: Pool | undefined;

  try {
    pool = await createPool(env.DATABASE_URL);
    if (options.table) {
      await inspectTable(pool, options.table);
    } else {
      await inspectAll(pool);
    }
  } catch (err: any) {
    error(`Database error: ${err.message}`);
    process.exit(1);
  } finally {
    await pool?.end();
  }
}

async function inspectAll(pool: Pool) {
  const spinner = createSpinner('Querying database…');

  const { rows } = await pool.query(`
    SELECT
      t.table_name,
      pg_total_relation_size(to_regclass(format('public.%I', t.table_name)))  AS total_bytes,
      pg_size_pretty(pg_total_relation_size(to_regclass(format('public.%I', t.table_name)))) AS size,
      (SELECT reltuples::bigint FROM pg_class WHERE oid = to_regclass(format('public.%I', t.table_name))) AS est_rows
    FROM information_schema.tables t
    WHERE t.table_schema = 'public' AND t.table_type = 'BASE TABLE'
    ORDER BY total_bytes DESC
  `);

  const counts = rows.length ? await rowCounts(pool, rows) : [];

  spinner.stop();

  if (!rows.length) {
    console.log(chalk.gray('  No tables found. Push a schema first:  basefyio db push'));
    return;
  }

  printHeader('Tables');
  console.log();

  const nameW = Math.max(10, ...rows.map((r: any) => r.table_name.length));

  console.log(
    `  ${chalk.bold('Table'.padEnd(nameW))}  ${chalk.bold('Rows'.padStart(10))}  ${chalk.bold('Size'.padStart(10))}`,
  );
  console.log(chalk.gray('  ' + '─'.repeat(nameW + 24)));

  for (const [i, r] of rows.entries()) {
    const rowCount = counts[i];
    console.log(
      `  ${chalk.cyan(r.table_name.padEnd(nameW))}  ${rowCount.padStart(10)}  ${String(r.size).padStart(10)}`,
    );
  }

  console.log();
  console.log(chalk.gray(`  ${rows.length} table(s)`));
  console.log(chalk.gray('  Inspect a table:  basefyio inspect --table <name>'));
}

async function inspectTable(pool: Pool, tableName: string) {
  const spinner = createSpinner(`Inspecting ${tableName}…`);

  // Columns
  const { rows: columns } = await pool.query(`
    SELECT
      c.column_name,
      c.data_type,
      c.udt_name,
      c.is_nullable,
      c.column_default,
      c.character_maximum_length
    FROM information_schema.columns c
    WHERE c.table_schema = 'public' AND c.table_name = $1
    ORDER BY c.ordinal_position
  `, [tableName]);

  if (!columns.length) {
    spinner.fail(`Table "${tableName}" not found`);
    process.exit(1);
  }

  // Indexes
  const { rows: indexes } = await pool.query(`
    SELECT indexname, indexdef
    FROM pg_indexes
    WHERE schemaname = 'public' AND tablename = $1
  `, [tableName]);

  // Foreign keys
  const { rows: fkeys } = await pool.query(`
    SELECT a.attname AS column_name,
      CASE WHEN n.nspname = 'public' THEN f.relname ELSE n.nspname || '.' || f.relname END AS foreign_table,
      fa.attname AS foreign_column
    FROM pg_constraint c
    CROSS JOIN LATERAL unnest(c.conkey, c.confkey) WITH ORDINALITY AS k(col, foreign_col, pos)
    JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.col
    JOIN pg_class f ON f.oid = c.confrelid
    JOIN pg_namespace n ON n.oid = f.relnamespace
    JOIN pg_attribute fa ON fa.attrelid = c.confrelid AND fa.attnum = k.foreign_col
    WHERE c.contype = 'f' AND c.conrelid = to_regclass(format('public.%I', $1::text))
    ORDER BY c.conname, k.pos
  `, [tableName]);

  // Row count + size
  const { rows: meta } = await pool.query(`
    SELECT
      pg_size_pretty(pg_total_relation_size(to_regclass(format('public.%I', $1::text)))) AS size,
      (SELECT reltuples::bigint FROM pg_class WHERE oid = to_regclass(format('public.%I', $1::text)))  AS est_rows
  `, [tableName]);

  spinner.stop();

  printHeader(`Table: ${tableName}`);
  console.log();

  if (meta[0]) {
    const [rowCount] = await rowCounts(pool, [{ table_name: tableName, est_rows: meta[0].est_rows }]);
    console.log(`  ${chalk.gray('Rows')}   ${rowCount}`);
    console.log(`  ${chalk.gray('Size')}   ${meta[0].size}`);
    console.log();
  }

  // Columns table
  console.log(chalk.bold('  Columns'));

  const nameW = Math.max(6, ...columns.map((c: any) => c.column_name.length));
  const typeW = Math.max(4, ...columns.map((c: any) => formatType(c).length));

  console.log(
    `  ${chalk.gray('Name'.padEnd(nameW))}  ${chalk.gray('Type'.padEnd(typeW))}  ${chalk.gray('Nullable')}  ${chalk.gray('Default')}`,
  );
  console.log(chalk.gray('  ' + '─'.repeat(nameW + typeW + 24)));

  for (const col of columns) {
    const nullable = col.is_nullable === 'YES' ? chalk.yellow('YES') : chalk.gray('NO ');
    const def = col.column_default ? chalk.gray(truncate(col.column_default, 30)) : '';
    const fk = fkeys.find((f: any) => f.column_name === col.column_name);
    const fkLabel = fk ? chalk.blue(` → ${fk.foreign_table}.${fk.foreign_column}`) : '';

    console.log(
      `  ${chalk.cyan(col.column_name.padEnd(nameW))}  ${formatType(col).padEnd(typeW)}  ${nullable}       ${def}${fkLabel}`,
    );
  }

  // Indexes
  if (indexes.length) {
    console.log();
    console.log(chalk.bold('  Indexes'));
    for (const idx of indexes) {
      console.log(`  ${chalk.gray('•')} ${idx.indexname}`);
    }
  }

  console.log();
}

function formatType(col: any): string {
  let t = col.udt_name || col.data_type;
  if (col.character_maximum_length) t += `(${col.character_maximum_length})`;
  return t;
}

function truncate(s: string, max: number): string {
  return s.length > max ? s.slice(0, max - 1) + '…' : s;
}
