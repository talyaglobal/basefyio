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
  skippedRules: { ruleId: string; reason: string }[];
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
