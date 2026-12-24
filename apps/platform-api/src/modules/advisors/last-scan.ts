/** What the last scan of a project found, for the dashboard overview, which never starts a scan itself. */
export interface LastAdvisorScan {
  at: string;
  errors: number;
}

export const lastAdvisorScanKey = (projectId: string) => `advisors:last:${projectId}`;

/** An older result says little about the project of today. */
export const LAST_SCAN_TTL_SECONDS = 7 * 86_400;
