/** Response of GET /projects/:id/advisors (#218). */
export type AdvisorSeverity = 'error' | 'warn' | 'info';
export type AdvisorCategory = 'security' | 'performance';

export interface AdvisorFinding {
  id: string;
  ruleId: string;
  severity: AdvisorSeverity;
  category: AdvisorCategory;
  title: string;
  detail: string;
  entity: string;
  fixSql: string;
  docsHint: string;
  /** The values in the texts, for the same texts in another language (lib/i18n/advisor-text.ts); absent on older servers. */
  params?: Record<string, string | number>;
  /** A one-click fix that is not SQL (#320): set one of `choices` as the bucket's access rule. */
  action?: { kind: 'storage_policy'; bucket: string; choices: string[] };
}

export interface AdvisorReport {
  generatedAt: string;
  counts: {
    total: number;
    error: number;
    warn: number;
    info: number;
    security: number;
    performance: number;
  };
  findings: AdvisorFinding[];
  /** `code` is absent on older servers. */
  skippedRules: { ruleId: string; reason: string; code?: 'TIMED_OUT' | 'FAILED' }[];
}

/**
 * Rules whose fix is one statement that only tightens access, so the panel offers to run it
 * with one click (after a confirmation). Every other fix is copied and reviewed by hand.
 */
export const ONE_CLICK_FIX_RULES: ReadonlySet<string> = new Set(['security_definer_view']);

/** Whether a finding's fix may be applied from the panel: an allowed rule and a single ALTER VIEW … SET statement. */
export function canApplyFix(finding: Pick<AdvisorFinding, 'ruleId' | 'fixSql'>): boolean {
  if (!ONE_CLICK_FIX_RULES.has(finding.ruleId)) return false;
  const sql = finding.fixSql.trim();
  return /^ALTER VIEW [^;]+ SET \(security_invoker = true\);$/.test(sql) && !sql.includes('\n');
}

/** Rows the API reads per rule (ADVISOR_ROW_LIMIT in platform-api); a rule at this count may have more. */
export const ADVISOR_RULE_LIMIT = 200;

export interface AdvisorFindingGroup {
  ruleId: string;
  title: string;
  severity: AdvisorSeverity;
  findings: AdvisorFinding[];
  /** True when the rule hit the API's row limit, so the real count may be higher. */
  capped: boolean;
}

/** Findings grouped by rule, in first-seen order, flagging rules cut off at the row limit. */
export function groupFindingsByRule(findings: AdvisorFinding[], limit = ADVISOR_RULE_LIMIT): AdvisorFindingGroup[] {
  const groups = new Map<string, AdvisorFindingGroup>();
  for (const f of findings) {
    let g = groups.get(f.ruleId);
    if (!g) {
      g = { ruleId: f.ruleId, title: f.title, severity: f.severity, findings: [], capped: false };
      groups.set(f.ruleId, g);
    }
    g.findings.push(f);
  }
  for (const g of groups.values()) g.capped = g.findings.length >= limit;
  return [...groups.values()];
}

/** Response of GET /projects/:id/advisors/slow-queries. */
export interface SlowQuery {
  queryId: string | null;
  query: string;
  calls: number;
  totalMs: number;
  meanMs: number;
  maxMs: number;
  rows: number;
}

export type SlowQueryReport =
  | {
      available: true;
      generatedAt: string;
      queries: SlowQuery[];
      /** The platform's own statements left out (#359); absent on older servers. */
      hiddenPlatformQueries?: number;
      statsResetAt?: string | null;
    }
  | { available: false; reason: 'not_preloaded' | 'not_installed'; hint: string };
