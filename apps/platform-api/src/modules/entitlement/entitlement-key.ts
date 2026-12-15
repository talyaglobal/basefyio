/**
 * Plan-scoped feature flags. A plan's `features` JSON may map any of these to
 * true/false; absent or true means allowed (default-allow, so existing plans
 * keep working until an operator explicitly disables a feature), except for
 * the keys in DEFAULT_DENY_KEYS, which a plan must grant with `true`.
 */
export enum EntitlementKey {
  FLOWS = 'flows',
  STRUCTURE_ITEMS_READ = 'structure_items_read',
  STRUCTURE_ITEMS_WRITE = 'structure_items_write',
  EXTERNAL_DB_ACCESS = 'external_db_access',
  MIGRATION_ASSESSMENT = 'migration_assessment',
  SCHEMA_MIGRATIONS = 'schema_migrations',
  /** Preview branches (child projects populated from a parent's database). */
  PROJECT_BRANCHES = 'project_branches',
  /**
   * Functions (customer code). Default-deny: a plan created later must not
   * receive compute by omission, and the grandfathered `legacy` plan is
   * denied until the owner decides (plan N8).
   */
  EDGE_FUNCTIONS = 'edge_functions',
  /**
   * Realtime from the database log (one replication stream per project, a scarce
   * resource). Default-deny: a plan grants it explicitly (owner decision W4).
   */
  REALTIME_WAL = 'realtime_wal',
}

/** Keys that are allowed only when the plan sets them to `true`. */
export const DEFAULT_DENY_KEYS: ReadonlySet<EntitlementKey> = new Set([
  EntitlementKey.EDGE_FUNCTIONS,
  EntitlementKey.REALTIME_WAL,
]);

/** Whether a plan's `features` map allows `key`, honouring default-deny keys. */
export function planAllows(features: Record<string, unknown>, key: EntitlementKey): boolean {
  if (DEFAULT_DENY_KEYS.has(key)) return features[key] === true;
  return features[key] !== false;
}
