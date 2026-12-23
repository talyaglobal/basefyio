/**
 * The report every migration fills in, whatever the source. It started as the Supabase import's report and is
 * shared unchanged: a collection counts as a "table" in the reconciliation, and what a source cannot bring is
 * listed in `notMigrated`.
 */

/** Something the source holds that this migration did not bring, by kind, so the report can name it. */
export interface NotMigratedEntry {
  /** What it is: 'role', 'extension', 'large_object', 'document', 'index', 'view', 'rule', ... */
  kind: string;
  /** Its name at the source, when it has one (a collection for oversized documents). */
  name?: string;
  /** How many of them. */
  count: number;
  /** Short reason, in English, never server text. */
  reason: string;
  /** A few of the affected source ids (documents), so the user can find them; capped at NOT_MIGRATED_ID_SAMPLE. */
  ids?: string[];
  /** A machine-readable reason where the source defines one (Firestore discovery gaps). */
  code?: string;
}

/** Most ids one not-migrated entry keeps. */
export const NOT_MIGRATED_ID_SAMPLE = 20;

export interface ImportProgress {
  database: { tables: number; rows: number; failedTables: string[] };
  auth: {
    users: number;
    skipped: number;
    /** Users whose source password waits for their first sign-in (see ImportedPasswordService). */
    passwords?: number;
  };
  storage: {
    buckets: number;
    objects: number;
    /**
     * How many objects the source listing reported. Compared against `objects`
     * to prove nothing was dropped — the two diverging is the whole reason this
     * field exists.
     */
    expectedObjects?: number;
  };
  warnings: string[];
  /**
   * What the destination actually holds once the import finishes, read back
   * from the database itself. The counters above record what was *sent*; a
   * migration is judged on what *arrived*, and the two can differ silently when
   * a batch insert is rejected.
   */
  verification?: {
    tablesInTarget: number;
    rowsInTarget: number;
    /** Tables that exist but came out empty — the clearest sign of an RLS block. */
    emptyTables: string[];
    matchesReported: boolean;
    checkedAt: string;
    /** Objects counted in the destination buckets, independent of the copy loop. */
    objectsInTarget?: number;
    bucketsInTarget?: number;
  };
  /**
   * One line per table: what the source holds, what was sent, what arrived.
   * The totals above cannot say *which* table lost rows; this can.
   */
  tables?: TableReconciliation[];
  /** What the source holds and this migration did not bring (additive; absent on older reports). */
  notMigrated?: NotMigratedEntry[];
}

/** How the source's row count was obtained. */
export type SourceCountMethod =
  /** `count(*)` over the direct database connection. */
  | 'direct'
  /** Exact count over the API (`Prefer: count=exact`). */
  | 'rest'
  /** The planner's estimate over the API — the exact count timed out. */
  | 'rest-planned'
  /** The source could not be counted. */
  | 'unavailable';

export type PrimaryKeyState = 'present' | 'added' | 'missing' | 'unknown';

export interface TableReconciliation {
  /** Public table name. */
  table: string;
  /** Rows the source reports; null when it could not be counted. */
  sourceRows: number | null;
  /** Rows this run believes it wrote (full import) or added (sync). */
  importedRows: number;
  /** Rows the destination holds after the run, read back from the database. */
  destinationRows: number | null;
  /** Source and destination disagree (never set from an estimated count). */
  rowCountMismatch: boolean;
  sourceCountMethod: SourceCountMethod;
  primaryKey: PrimaryKeyState;
  /** Copy strategy that filled the table ('Direct SQL', 'PostgREST', …). */
  strategy?: string;
  /** Short reason when something about this table needs attention. */
  note?: string;
}

/** Add to `notMigrated`, merging with an entry of the same kind and name. */
export function recordNotMigrated(progress: ImportProgress, entry: NotMigratedEntry): void {
  const list = (progress.notMigrated ??= []);
  const same = list.find((e) => e.kind === entry.kind && e.name === entry.name && e.reason === entry.reason);
  if (same) {
    same.count += entry.count;
    if (entry.ids?.length) {
      const ids = new Set([...(same.ids ?? []), ...entry.ids]);
      same.ids = [...ids].slice(0, NOT_MIGRATED_ID_SAMPLE);
    }
  } else {
    list.push({ ...entry, ...(entry.ids ? { ids: entry.ids.slice(0, NOT_MIGRATED_ID_SAMPLE) } : {}) });
  }
}

/** The warning for tables whose foreign keys the source did not list: they were copied, but without those keys. */
export function foreignKeysUnreadWarning(tables: readonly string[] | undefined): string | null {
  if (!tables?.length) return null;
  const more = tables.length > 10 ? ', …' : '';
  return `The source did not list the foreign keys of ${tables.length} table(s), so none were created for them: ${tables.slice(0, 10).join(', ')}${more}. Add them by hand, or run the import again.`;
}
