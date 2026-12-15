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
   * Functions (customer code). Default-deny for a plan this code does not know: a plan created later
   * must not receive compute by omission. The named plans in FUNCTIONS_PLAN_NAMES include it (owner
   * decision O3, 2026-12-15: every plan including Free, hard stop at the per-plan limits, no overage).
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

/**
 * Plans that include Functions without a `features.edge_functions` entry (owner decision O3,
 * 2026-12-15). A plan's own `edge_functions: false` still switches it off; an Enterprise plan under
 * another name (`features.enterprise`) is included too. Any other plan name stays denied.
 */
export const FUNCTIONS_PLAN_NAMES: ReadonlyArray<string> = ['free', 'pro', 'business', 'enterprise', 'legacy'];

/** Whether a plan includes Functions: explicit grant, explicit denial, then the plan name. */
export function planIncludesFunctions(planName: string | null | undefined, features: Record<string, unknown> | null | undefined): boolean {
  const f = features ?? {};
  if (f[EntitlementKey.EDGE_FUNCTIONS] === true) return true;
  if (f[EntitlementKey.EDGE_FUNCTIONS] !== undefined) return false;
  if (f.enterprise === true) return true;
  return FUNCTIONS_PLAN_NAMES.includes(String(planName ?? '').toLowerCase());
}

/**
 * Whether a plan's `features` map allows `key`, honouring default-deny keys. `planName` lets a
 * default-deny key be granted by plan name (Functions, see FUNCTIONS_PLAN_NAMES).
 */
export function planAllows(features: Record<string, unknown>, key: EntitlementKey, planName?: string | null): boolean {
  if (key === EntitlementKey.EDGE_FUNCTIONS) return planIncludesFunctions(planName, features);
  if (DEFAULT_DENY_KEYS.has(key)) return features[key] === true;
  return features[key] !== false;
}
