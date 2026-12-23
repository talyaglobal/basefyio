import chalk from 'chalk';
import { apiClient, handleApiError, type SqlHistoryEntry } from '../lib/api.js';
import { getProjectConfig, isLoggedIn, NOT_LINKED_MESSAGE } from '../lib/config.js';
import { error, printHeader, createSpinner } from '../lib/ui.js';

interface LogsOptions {
  tail?: string;
}

/** The newest `tail` runs, oldest first, so the latest one is next to the prompt. */
export function lastRuns(newestFirst: SqlHistoryEntry[], tail: number): SqlHistoryEntry[] {
  return newestFirst.slice(0, tail).reverse();
}

export async function logsCommand(options: LogsOptions) {
  const config = await getProjectConfig();
  if (!config?.projectId) {
    error(NOT_LINKED_MESSAGE);
    process.exit(1);
  }

  if (!isLoggedIn()) {
    error('Not logged in. Run:  basefyio login');
    process.exit(1);
  }

  const tail = Number(options.tail ?? 50);
  if (!Number.isInteger(tail) || tail < 1) {
    error('--tail must be a whole number of at least 1');
    process.exit(1);
  }

  const spinner = createSpinner('Fetching your SQL runs…');
  try {
    const runs = lastRuns(await apiClient.sqlHistory(config.projectId), tail);
    spinner.stop();

    if (!runs.length) {
      console.log(chalk.gray('  You have not run any SQL on this project yet.'));
      return;
    }

    printHeader('SQL Logs');
    console.log();
    for (const r of runs) {
      const badge = r.error ? chalk.red('ERR') : chalk.green('OK ');
      const duration = r.duration != null ? `${r.duration}ms` : '';
      console.log(`  ${chalk.gray(new Date(r.createdAt).toLocaleString())}  ${badge}  ${chalk.gray(duration)}`);
      console.log(`  ${chalk.cyan(truncate(r.query, 100))}`);
      if (r.error) console.log(`  ${chalk.red(r.error)}`);
      else if (r.rowCount != null) console.log(chalk.gray(`  ${r.rowCount} row(s)`));
      console.log();
    }
    console.log(chalk.gray(`  ${runs.length} run(s) by you, from the CLI and the dashboard`));
  } catch (err) {
    spinner.fail('Could not fetch logs');
    await handleApiError(err);
  }
}

function truncate(s: string, max: number): string {
  const oneLine = s.replace(/\s+/g, ' ').trim();
  return oneLine.length > max ? oneLine.slice(0, max - 1) + '…' : oneLine;
}
