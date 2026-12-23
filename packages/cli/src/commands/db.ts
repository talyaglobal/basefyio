import inquirer from 'inquirer';
import chalk from 'chalk';
import { createPool } from '../lib/pg.js';
import fs from 'fs/promises';
import path from 'path';
import { apiClient, handleApiError } from '../lib/api.js';
import { getProjectConfig, getLocalEnv, NOT_LINKED_MESSAGE } from '../lib/config.js';
import { loadSchema, schemaToSql } from '../lib/schema.js';
import { success, error, warning, info, createSpinner } from '../lib/ui.js';

export async function dbCommand() {
  console.log(chalk.bold.cyan('Database Management\n'));
  info('Use db subcommands: push, pull, reset, seed, diff');
}

export async function dbPush() {
  console.log(chalk.bold.cyan('Push Database Schema\n'));

  const config = await getProjectConfig();
  if (!config) {
    error(NOT_LINKED_MESSAGE);
    process.exit(1);
  }

  const spinner = createSpinner('Analyzing schema changes...');

  try {
    const env = await getLocalEnv();
    const schemaPath = await findSchemaFile();

    if (!schemaPath) {
      spinner.fail('No schema file found');
      error('Could not find prisma/schema.prisma, db/schema.sql, or schema.sql');
      console.log('');
      console.log('  To push SQL directly use:  basefyio db execute --file <file>');
      console.log('  To apply migrations use:   basefyio migration up');
      process.exit(1);
    }

    spinner.text = 'Pushing schema to database...';

    // If Prisma schema exists, use Prisma
    if (schemaPath.endsWith('.prisma')) {
      const { execa } = await import('execa');
      await execa('npx', ['prisma', 'db', 'push'], {
        stdio: 'inherit',
        env: {
          ...process.env,
          DATABASE_URL: env.DATABASE_URL,
        },
      });
    } else {
      // Execute SQL file
      const sql = await fs.readFile(schemaPath, 'utf-8');
      await apiClient.executeSQL(config.projectId!, sql);
    }

    spinner.succeed('Schema pushed successfully');
    success('Database is up to date');
  } catch (err) {
    spinner.fail('Failed to push schema');
    await handleApiError(err);
  }
}

export async function dbPull() {
  console.log(chalk.bold.cyan('Pull Database Schema\n'));

  const config = await getProjectConfig();
  if (!config) {
    error(NOT_LINKED_MESSAGE);
    process.exit(1);
  }

  const spinner = createSpinner('Pulling schema from database...');

  try {
    const env = await getLocalEnv();

    if (!env.DATABASE_URL && !env.BASEFYIO_DATABASE_URL && !env.KOLAYBASE_DATABASE_URL) {
      spinner.fail('DATABASE_URL not found');
      error('Run  basefyio link  to refresh credentials');
      process.exit(1);
    }

    // BASEFYIO_DATABASE_URL is primary; KOLAYBASE_DATABASE_URL is the legacy fallback.
    const dbUrl = env.DATABASE_URL || env.BASEFYIO_DATABASE_URL || env.KOLAYBASE_DATABASE_URL;

    const usesPrisma = await fs.access(path.join(process.cwd(), 'prisma', 'schema.prisma')).then(() => true, () => false);
    if (usesPrisma) {
      const { execa } = await import('execa');
      await execa('npx', ['prisma', 'db', 'pull'], {
        stdio: 'inherit',
        env: {
          ...process.env,
          DATABASE_URL: dbUrl,
        },
      });
      spinner.succeed('Schema pulled successfully');
      return;
    }

    const sql = schemaToSql(await loadSchema(dbUrl));
    await fs.mkdir('db', { recursive: true });
    await fs.writeFile('db/schema.sql', sql);
    spinner.succeed('Schema pulled successfully');
    info('Schema saved to db/schema.sql');
  } catch (err) {
    spinner.fail('Failed to pull schema');
    await handleApiError(err);
  }
}

interface ResetOptions {
  force?: boolean;
}

export async function dbReset(options: ResetOptions) {
  console.log(chalk.bold.cyan('Reset Database\n'));

  const config = await getProjectConfig();
  if (!config) {
    error(NOT_LINKED_MESSAGE);
    process.exit(1);
  }

  console.log(chalk.yellow('⚠ WARNING: This will delete all data in the database!'));
  console.log();

  if (!options.force) {
    const answers = await inquirer.prompt([
      {
        type: 'confirm',
        name: 'confirm',
        message: 'Are you sure you want to reset the database?',
        default: false,
      },
    ]);

    if (!answers.confirm) {
      info('Reset cancelled');
      return;
    }
  }

  const spinner = createSpinner('Resetting database...');

  try {
    const env = await getLocalEnv();
    const pool = await createPool(env.DATABASE_URL!);

    const client = await pool.connect();

    try {
      // Get all tables
      const { rows } = await client.query(`
        SELECT tablename 
        FROM pg_tables 
        WHERE schemaname = 'public'
      `);

      // Drop all tables
      for (const row of rows) {
        await client.query(`DROP TABLE IF EXISTS "${row.tablename}" CASCADE`);
      }

      spinner.succeed('Database reset successfully');
      success('All tables dropped');
      
      console.log();
      info('To recreate schema, run: basefyio db push');
    } finally {
      client.release();
      await pool.end();
    }
  } catch (err) {
    spinner.fail('Failed to reset database');
    await handleApiError(err);
  }
}

export async function dbSeed() {
  console.log(chalk.bold.cyan('Seed Database\n'));

  const config = await getProjectConfig();
  if (!config) {
    error(NOT_LINKED_MESSAGE);
    process.exit(1);
  }

  const spinner = createSpinner('Looking for seed file...');

  try {
    const seedPaths = [
      'prisma/seed.ts',
      'prisma/seed.js',
      'db/seed.sql',
      'seeds/seed.sql',
    ];

    let seedPath: string | null = null;

    for (const p of seedPaths) {
      try {
        await fs.access(p);
        seedPath = p;
        break;
      } catch {
        // Continue searching
      }
    }

    if (!seedPath) {
      spinner.fail('No seed file found');
      warning('Create a seed file at prisma/seed.ts or db/seed.sql');
      return;
    }

    spinner.text = 'Running seed...';

    if (seedPath.endsWith('.sql')) {
      const sql = await fs.readFile(seedPath, 'utf-8');
      await apiClient.executeSQL(config.projectId!, sql);
    } else {
      const { execa } = await import('execa');
      await execa('npx', ['prisma', 'db', 'seed'], {
        stdio: 'inherit',
      });
    }

    spinner.succeed('Database seeded successfully');
  } catch (err) {
    spinner.fail('Failed to seed database');
    await handleApiError(err);
  }
}

export async function dbDiff() {
  console.log(chalk.bold.cyan('Database Schema Diff\n'));

  const config = await getProjectConfig();
  if (!config) {
    error(NOT_LINKED_MESSAGE);
    process.exit(1);
  }

  const env = await getLocalEnv();
  const dbUrl = env.DATABASE_URL || env.BASEFYIO_DATABASE_URL || env.KOLAYBASE_DATABASE_URL;

  info('Checking for schema differences...');

  try {
    const { execa } = await import('execa');
    await execa('npx', ['prisma', 'migrate', 'diff', '--from-schema-datasource', 'prisma/schema.prisma', '--to-url', dbUrl || ''], {
      stdio: 'inherit',
    });
  } catch {
    warning('Could not generate diff. Make sure Prisma is configured and DATABASE_URL is set.');
  }
}

/** The API sends at most this many rows of one result. */
const EXECUTE_MAX_ROWS = 1000;

/** Header, divider and one line per row; json and arrays as JSON, NULL as an empty cell. */
export function resultLines(rows: Record<string, unknown>[]): string[] {
  const cols = Object.keys(rows[0]);
  const text = (v: unknown) => (v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v));
  const cells = rows.map((r) => cols.map((c) => text(r[c])));
  const widths = cols.map((c, i) => cells.reduce((w, r) => Math.max(w, r[i].length), c.length));
  const line = (values: string[]) => values.map((v, i) => v.padEnd(widths[i])).join('  ');
  return [line(cols), widths.map((w) => '─'.repeat(w)).join('  '), ...cells.map(line)];
}

interface ExecuteOptions {
  file?: string;
  query?: string;
}

export async function dbExecute(options: ExecuteOptions) {
  console.log(chalk.bold.cyan('Execute SQL\n'));

  const config = await getProjectConfig();
  if (!config?.projectId) {
    error(NOT_LINKED_MESSAGE);
    process.exit(1);
  }

  if (!options.file && !options.query) {
    error('Provide --file <path> or --query <sql>');
    process.exit(1);
  }

  let sql: string;

  if (options.file) {
    try {
      sql = await fs.readFile(options.file, 'utf-8');
      info(`Executing ${chalk.cyan(options.file)}…`);
    } catch {
      error(`Could not read file: ${options.file}`);
      process.exit(1);
    }
  } else {
    sql = options.query!;
    info('Executing query…');
  }

  const spinner = createSpinner('Running…');

  try {
    const result = await apiClient.executeSQL(config.projectId, sql, { limit: EXECUTE_MAX_ROWS });
    spinner.succeed('Done');

    if (result?.rows?.length) {
      console.log();
      const [header, ...rows] = resultLines(result.rows);
      console.log('  ' + chalk.bold(header));
      console.log('  ' + chalk.gray(rows.shift()));
      for (const line of rows) console.log('  ' + line);
      console.log();
      console.log(chalk.gray(`  ${result.rows.length} row(s)`));
      if (result.rows.length >= EXECUTE_MAX_ROWS) {
        warning(`Only the first ${EXECUTE_MAX_ROWS} rows are shown. Add LIMIT and OFFSET to the query to see others.`);
      }
    } else {
      success(`Query executed. ${result?.rowCount ?? 0} row(s) affected.`);
    }
  } catch (err) {
    spinner.fail('Execution failed');
    await handleApiError(err);
  }
}

interface DumpOptions {
  output?: string;
}

export async function dbDump(options: DumpOptions) {
  console.log(chalk.bold.cyan('Dump Database Schema\n'));

  const config = await getProjectConfig();
  if (!config) {
    error(NOT_LINKED_MESSAGE);
    process.exit(1);
  }

  const spinner = createSpinner('Dumping schema…');

  try {
    const env = await getLocalEnv();
    const sql = schemaToSql(await loadSchema(env.DATABASE_URL!));
    const outFile = options.output || 'schema.sql';
    await fs.writeFile(outFile, sql);
    spinner.succeed(`Schema dumped to ${chalk.cyan(outFile)}`);
  } catch (err) {
    spinner.fail('Failed to dump schema');
    await handleApiError(err);
  }
}

async function findSchemaFile(): Promise<string | null> {
  const paths = [
    'prisma/schema.prisma',
    'db/schema.sql',
    'schema.sql',
  ];

  for (const p of paths) {
    try {
      const stat = await fs.stat(p);
      if (stat.isFile()) return p;
    } catch {
      // not found, continue
    }
  }

  return null;
}
