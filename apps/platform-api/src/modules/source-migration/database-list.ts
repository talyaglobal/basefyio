/**
 * "Which database?" for the migration screen: a validate with no database name connects to the server alone and
 * answers the databases this login can see, so the user picks one instead of having to know its name. One database
 * per migration: the list is a choice, never a run over several.
 *
 * Every source reads the list with its own read-only catalogue query (or REST call) through the same dialer as the
 * rest of its session; this module only shapes what comes back, so a hostile server cannot hand the browser more
 * than MAX_LISTED_DATABASES names of bounded length.
 */

/** The most databases one answer lists; a server with more says so (`moreDatabases`). */
export const MAX_LISTED_DATABASES = 200;

/** The longest name kept (a server that sends longer names is cut out of the list, not truncated). */
export const MAX_LISTED_NAME_LENGTH = 256;

export interface ListedDatabase {
  /** The name to send back as the database (Appwrite: the database ID). */
  name: string;
  /** The size the server reports, in bytes; null when it does not say. */
  sizeBytes: number | null;
  /** A display name when the server keeps one apart from the name (Appwrite). */
  label?: string;
}

/**
 * A validate answer without a database: the user must choose one (`chooseDatabase`), then validate again with it.
 * No tables, sizes of the server as a whole or proposals: nothing of a database was read.
 */
export interface DatabaseListAnswer {
  valid: true;
  chooseDatabase: true;
  host: string;
  user?: string;
  version?: string;
  databases: ListedDatabase[];
  /** The cap the list was cut at. */
  databaseLimit: number;
  /** The server holds more databases than the list shows (the first MAX_LISTED_DATABASES by name are listed). */
  moreDatabases: boolean;
  warnings: string[];
  tls: { verified: boolean };
}

export interface RawListedDatabase {
  name: unknown;
  bytes?: unknown;
  label?: unknown;
}

/** A name a person can pick: a non-empty string of bounded length with no control characters. */
export function plausibleDatabaseName(v: unknown): v is string {
  // eslint-disable-next-line no-control-regex
  return typeof v === 'string' && v.length > 0 && v.length <= MAX_LISTED_NAME_LENGTH && !/[\u0000-\u001f\u007f]/.test(v);
}

function size(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'bigint' ? Number(v) : Number(v);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : null;
}

/**
 * The listed databases: implausible names and `exclude` (system databases, compared without case) left out,
 * duplicates dropped, sorted by name, cut at `limit`. `more` is also set when the source itself read one row past
 * its own cap (`sourceCut`).
 */
export function shapeDatabaseList(
  rows: readonly RawListedDatabase[],
  opts: { exclude?: Iterable<string>; limit?: number; sourceCut?: boolean } = {},
): { databases: ListedDatabase[]; moreDatabases: boolean } {
  const limit = opts.limit ?? MAX_LISTED_DATABASES;
  const exclude = new Set([...(opts.exclude ?? [])].map((s) => s.toLowerCase()));
  const seen = new Set<string>();
  const out: ListedDatabase[] = [];
  for (const r of rows) {
    if (!r || !plausibleDatabaseName(r.name) || exclude.has(r.name.toLowerCase()) || seen.has(r.name)) continue;
    seen.add(r.name);
    const label = plausibleDatabaseName(r.label) && r.label !== r.name ? r.label : undefined;
    out.push({ name: r.name, sizeBytes: size(r.bytes), ...(label ? { label } : {}) });
  }
  out.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return { databases: out.slice(0, limit), moreDatabases: out.length > limit || opts.sourceCut === true };
}

/** The answer for a validate without a database. */
export function databaseListAnswer(opts: {
  host: string;
  user?: string;
  version?: string;
  rows: readonly RawListedDatabase[];
  exclude?: Iterable<string>;
  sourceCut?: boolean;
  warnings?: string[];
  verified: boolean;
}): DatabaseListAnswer {
  const { databases, moreDatabases } = shapeDatabaseList(opts.rows, { exclude: opts.exclude, sourceCut: opts.sourceCut });
  const warnings = [...(opts.warnings ?? [])];
  if (moreDatabases) {
    warnings.push(`The server has more than ${MAX_LISTED_DATABASES} databases this login can see; the first ${MAX_LISTED_DATABASES} by name are listed. Type the name of another one to use it.`);
  }
  return {
    valid: true,
    chooseDatabase: true,
    host: opts.host,
    ...(opts.user !== undefined ? { user: opts.user } : {}),
    ...(opts.version !== undefined ? { version: opts.version } : {}),
    databases,
    databaseLimit: MAX_LISTED_DATABASES,
    moreDatabases,
    warnings,
    tls: { verified: opts.verified },
  };
}

/** The warning every relational source gives for a certificate the user chose to trust. */
export const TRUSTED_CERTIFICATE_WARNING = 'The connection is encrypted, but the certificate was not verified because you chose to trust it.';

/** The message a start without a database answers: the list is only a choice, a run needs one database. */
export const CHOOSE_DATABASE = 'Choose the database to migrate: test the connection to list the databases on the server, then pick one.';
