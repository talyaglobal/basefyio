import type { TeamCostReport } from './types';

export interface ReconciliationRows {
  inactive: { projects: number; apiRequests: number; bandwidthBytes: number };
  otherRequests: number;
  otherBytes: number;
  hasInactive: boolean;
  hasOther: boolean;
  /** Draw the table: there are project rows, or usage that only the extra rows explain. */
  showTable: boolean;
}

/**
 * How the Project costs table explains the Usage card (#180, #69). The server splits
 * the card against the rows in one read; the client-side difference is only the
 * fallback for an older API. When every project is in the trash, the table is still
 * drawn so the requests and traffic on the Usage card have a row that accounts for them.
 */
export function reconciliationRows(
  report: Pick<TeamCostReport, 'projects' | 'metered' | 'reconciliation'>,
  teamUsage?: { apiRequests: number; bandwidthBytes: number } | null,
): ReconciliationRows {
  const rec = report.reconciliation ?? null;
  const inactive = rec?.inactive ?? { projects: 0, apiRequests: 0, bandwidthBytes: 0 };
  const otherRequests = rec
    ? rec.other.apiRequests
    : teamUsage
      ? Math.max(0, teamUsage.apiRequests - report.metered.apiRequests)
      : 0;
  const otherBytes = rec
    ? rec.other.bandwidthBytes
    : teamUsage
      ? Math.max(0, teamUsage.bandwidthBytes - report.metered.bandwidthBytes)
      : 0;
  const hasInactive = inactive.apiRequests > 0 || inactive.bandwidthBytes > 0;
  const hasOther = otherRequests > 0 || otherBytes > 0;
  return {
    inactive,
    otherRequests,
    otherBytes,
    hasInactive,
    hasOther,
    showTable: report.projects.length > 0 || hasInactive || hasOther,
  };
}
