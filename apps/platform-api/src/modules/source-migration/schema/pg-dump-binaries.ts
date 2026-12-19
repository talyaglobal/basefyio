import { readdir } from 'fs/promises';
import { join } from 'path';
import { localPgDumpMajor } from './pg-dump-child';

/**
 * Which `pg_dump` binaries this process can run, and which one reads a given source.
 *
 * `pg_dump` refuses a server newer than itself, so a source on PostgreSQL 17 needs a 17 (or newer) client. The api
 * image installs several clients side by side (Alpine: `/usr/libexec/postgresql<NN>/pg_dump`, with the default one
 * linked on PATH). A source is read with the OLDEST installed client that is at least its version: the output is
 * then as close as possible to what the default client wrote before, and a source the default client can read gets
 * exactly that client.
 *
 * MIGRATION_PG_DUMP_BINS (comma-separated paths) replaces the discovery, for development machines and tests.
 */

export interface PgDumpBinary {
  major: number;
  bin: string;
}

/** The oldest source major any client here supports (the migration's own floor). */
export const MIN_SOURCE_MAJOR = 12;

type Probe = (bin: string) => Promise<number | null>;

export interface DiscoverOptions {
  env?: NodeJS.ProcessEnv;
  /** Where versioned clients live (default `/usr/libexec`). */
  libexec?: string;
  probe?: Probe;
  list?: (dir: string) => Promise<string[]>;
}

/** Every distinct client found, by major version, oldest first. The PATH one wins for its own major. */
export async function discoverPgDumps(opts: DiscoverOptions = {}): Promise<PgDumpBinary[]> {
  const env = opts.env ?? process.env;
  const probe = opts.probe ?? ((bin: string) => localPgDumpMajor(bin));
  const list = opts.list ?? ((dir: string) => readdir(dir));
  const configured = String(env.MIGRATION_PG_DUMP_BINS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  let candidates: string[];
  if (configured.length) {
    candidates = configured;
  } else {
    const libexec = opts.libexec ?? '/usr/libexec';
    const versioned = await list(libexec)
      .then((names) => names.filter((n) => /^postgresql\d+$/.test(n)).map((n) => join(libexec, n, 'pg_dump')))
      .catch(() => [] as string[]);
    candidates = ['pg_dump', ...versioned];
  }

  const byMajor = new Map<number, string>();
  for (const bin of candidates) {
    const major = await probe(bin).catch(() => null);
    if (major !== null && Number.isInteger(major) && !byMajor.has(major)) byMajor.set(major, bin);
  }
  return [...byMajor].map(([major, bin]) => ({ major, bin })).sort((a, b) => a.major - b.major);
}

let cached: Promise<PgDumpBinary[]> | null = null;

/** The clients of this process, discovered once. */
export function installedPgDumps(): Promise<PgDumpBinary[]> {
  cached ??= discoverPgDumps();
  return cached;
}

/** The oldest client at least as new as the source, or null when none is. */
export function pickPgDump(installed: readonly PgDumpBinary[], sourceMajor: number): PgDumpBinary | null {
  return installed.find((b) => b.major >= sourceMajor) ?? null;
}

/**
 * For a caller that has always run the default pg_dump (the one on PATH): the installed client for a source newer
 * than that default, else null. A source the default can read keeps exactly the binary and arguments it had, and a
 * source newer than every client gets null too, so the default refuses it as before.
 */
export async function newerPgDumpFor(
  sourceMajor: number,
  deps: { defaultMajor: () => Promise<number | null>; installed: () => Promise<PgDumpBinary[]> } = {
    defaultMajor: () => localPgDumpMajor(),
    installed: installedPgDumps,
  },
): Promise<PgDumpBinary | null> {
  const fallback = await deps.defaultMajor();
  if (fallback === null || !(sourceMajor > fallback)) return null;
  const pick = pickPgDump(await deps.installed(), sourceMajor);
  return pick && pick.major > fallback ? pick : null;
}
