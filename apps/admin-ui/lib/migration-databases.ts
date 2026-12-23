/**
 * "Which database?" on the migration screen. A source whose database field is left empty is tested against the
 * server alone: the answer lists the databases this login can see (DatabaseListResult) and the person picks one.
 * Picking fills the database and tests again with it, so the tables or the proposal show as usual; "Change database"
 * goes back to the list (kept from the first answer, not asked again). Any edit of the connection drops the list.
 *
 * PostgreSQL, MySQL/MariaDB, SQL Server, MongoDB and Couchbase (buckets) can also tick several: each becomes its own
 * new project, and the dialog starts them one after the other (lib/migration-batch.ts). A MongoDB database or Couchbase
 * bucket in such a run takes the server's proposed layout for every collection, unreviewed; one that would need a
 * person's review is not started (documentBatchProposal). Appwrite keeps its own default: without a database ID every
 * database of the project is copied, and its list offers one instead.
 */
import type { ConsoleEntry } from './migration-console';
import type { DatabaseListResult, ListedDatabase } from './types';
import { formatBytes } from './firestore-migration';

/** The sources whose server can list its databases. PocketBase has one database; Firestore and Supabase have none to pick. */
export type DatabaseListSource = 'postgres' | 'mysql' | 'mssql' | 'mongodb' | 'couchbase' | 'appwrite';

/** The list as the dialog keeps it between the first answer, the pick and a "Change database". */
export interface DatabaseChoice {
  source: DatabaseListSource;
  host: string;
  databases: ListedDatabase[];
  moreDatabases: boolean;
  databaseLimit: number;
  warnings: string[];
  /** The database picked from the list; null while the list waits for a choice (Appwrite: all databases). */
  picked: string | null;
  /** The databases ticked for a run over several (every listing source but Appwrite); see lib/migration-batch.ts. */
  pickedMany: string[];
  /** Appwrite: "All databases" is a choice of its own (the default). */
  allowAll: boolean;
}

/** The database field of PostgreSQL, MySQL/MariaDB and SQL Server: several databases can be ticked, one new project each. */
export const DATABASE_FIELD_HINT =
  'Leave empty to list the databases on the server. Pick one database, or several: each becomes its own new project.';
export const BUCKET_FIELD_HINT =
  'Leave empty to list the buckets on the cluster. Pick one bucket, or several: each becomes its own new project.';
/** The database field of MongoDB (the connection string may name the database instead). */
export const MONGO_DATABASE_FIELD_HINT =
  'The database to copy; empty uses the one in the connection string. With neither, Test connection lists the databases on the server: pick one, or several (each becomes its own new project).';
export const APPWRITE_DATABASE_HINT =
  'Leave empty to copy every database of the project; after Test connection you can pick one of them instead.';

/**
 * The sources whose list can tick several databases. PostgreSQL, MySQL and SQL Server copy every table, with nothing to
 * approve; MongoDB and Couchbase take the server's proposed layout for every collection (documentBatchProposal).
 */
export type BatchSource = 'postgres' | 'mysql' | 'mssql' | 'mongodb' | 'couchbase';
/** The sources of a run over several whose databases come with a proposal (document collections). */
export type DocumentBatchSource = 'mongodb' | 'couchbase';

export function supportsBatch(source: DatabaseListSource): source is BatchSource {
  return source !== 'appwrite';
}

export function isDocumentBatch(source: BatchSource): source is DocumentBatchSource {
  return source === 'mongodb' || source === 'couchbase';
}

/** The start blocker while a list waits for a choice. */
export function chooseDatabaseBlocker(source: DatabaseListSource): string {
  return source === 'couchbase' ? 'Choose a bucket to migrate.' : 'Choose a database to migrate.';
}

/** The word for one entry of the list. */
export function databaseNoun(source: DatabaseListSource): 'database' | 'bucket' {
  return source === 'couchbase' ? 'bucket' : 'database';
}

/** The answer of a validate sent without a database: a list to choose from, not a tested database. */
export function isDatabaseList(result: unknown): result is DatabaseListResult {
  const r = result as Partial<DatabaseListResult> | null;
  return !!r && typeof r === 'object' && r.chooseDatabase === true && Array.isArray(r.databases);
}

/** Only well-formed entries, at most the cap: what the browser shows never trusts the answer's length or shape. */
function cleanEntries(raw: unknown, limit: number): ListedDatabase[] {
  if (!Array.isArray(raw)) return [];
  const out: ListedDatabase[] = [];
  const seen = new Set<string>();
  for (const e of raw) {
    const name = (e as ListedDatabase | null)?.name;
    if (typeof name !== 'string' || !name || name.length > 256 || seen.has(name)) continue;
    seen.add(name);
    const size = (e as ListedDatabase).sizeBytes;
    const label = (e as ListedDatabase).label;
    out.push({
      name,
      sizeBytes: typeof size === 'number' && Number.isFinite(size) && size >= 0 ? size : null,
      ...(typeof label === 'string' && label && label !== name ? { label: label.slice(0, 256) } : {}),
    });
    if (out.length >= limit) break;
  }
  return out;
}

const DEFAULT_LIMIT = 200;

/** A list answer as the choice the dialog keeps, nothing picked yet. */
export function listChoice(source: DatabaseListSource, result: DatabaseListResult): DatabaseChoice {
  const limit = Number.isInteger(result.databaseLimit) && result.databaseLimit > 0 ? result.databaseLimit : DEFAULT_LIMIT;
  return {
    source,
    host: String(result.host ?? ''),
    databases: cleanEntries(result.databases, limit),
    moreDatabases: result.moreDatabases === true,
    databaseLimit: limit,
    warnings: Array.isArray(result.warnings) ? result.warnings.filter((w) => typeof w === 'string') : [],
    picked: null,
    pickedMany: [],
    allowAll: false,
  };
}

/**
 * Appwrite: the databases its answer lists when it was tested without a database ID. Null when it lists none, or
 * only one (then "all" and "that one" are the same copy).
 */
export function appwriteChoice(result: { host?: string; databases?: ListedDatabase[]; moreDatabases?: boolean }): DatabaseChoice | null {
  const databases = cleanEntries(result.databases, DEFAULT_LIMIT);
  if (databases.length < 2) return null;
  return {
    source: 'appwrite',
    host: String(result.host ?? ''),
    databases,
    moreDatabases: result.moreDatabases === true,
    databaseLimit: DEFAULT_LIMIT,
    warnings: [],
    picked: null,
    pickedMany: [],
    allowAll: true,
  };
}

/** The list of this source, or null (another source's list is never shown). */
export function choiceFor(choice: DatabaseChoice | null, source: DatabaseListSource): DatabaseChoice | null {
  return choice && choice.source === source ? choice : null;
}

/** Pick one entry (Appwrite: null picks every database). An entry the list does not hold changes nothing. */
export function pickDatabase(choice: DatabaseChoice, name: string | null): DatabaseChoice {
  if (name === null) return choice.allowAll ? { ...choice, picked: null } : choice;
  return choice.databases.some((d) => d.name === name) ? { ...choice, picked: name } : choice;
}

/** "Change database": back to the list, the same entries, nothing picked (the ticks of a run over several stay). */
export function changeDatabase(choice: DatabaseChoice): DatabaseChoice {
  return { ...choice, picked: null };
}

/** The list waits for a choice: nothing can start yet (Appwrite never waits: all databases is a choice). */
export function awaitingDatabase(choice: DatabaseChoice | null, source: DatabaseListSource): boolean {
  const c = choiceFor(choice, source);
  return !!c && !c.allowAll && c.picked === null;
}

/** "1.2 GB", or "size unknown" when the server did not say. */
export function databaseSizeText(sizeBytes: number | null): string {
  return sizeBytes != null ? formatBytes(sizeBytes) : 'size unknown';
}

/** Console lines for a list answer. */
export function databaseListLines(result: DatabaseListResult, opts: { product: string; source: DatabaseListSource }): ConsoleEntry[] {
  const noun = databaseNoun(opts.source);
  const count = Array.isArray(result.databases) ? result.databases.length : 0;
  const who = result.user ? `${result.user}@` : '';
  const out: ConsoleEntry[] = [
    {
      level: 'success',
      text: `Connected to ${who}${result.host}${result.version ? `: ${result.version}` : ` (${opts.product})`}`,
    },
    result.tls.verified
      ? { level: 'info', text: 'The connection is encrypted and the server certificate was verified' }
      : { level: 'warn', text: 'The connection is encrypted, but the server certificate was not verified (trusted by your choice)' },
    count === 0
      ? { level: 'warn', text: `This login can see no ${noun}s on the server. Type the ${noun} name instead.` }
      : {
          level: 'info',
          text: `${count}${result.moreDatabases ? '+' : ''} ${noun}${count === 1 ? '' : 's'} on the server; ${
            supportsBatch(opts.source) ? 'pick one to migrate, or several (one new project each)' : `pick one to migrate (one ${noun} per migration)`
          }`,
        },
  ];
  for (const w of Array.isArray(result.warnings) ? result.warnings : []) out.push({ level: 'warn', text: w });
  return out;
}
