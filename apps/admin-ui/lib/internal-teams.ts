/** Organizations the owner marked internal: left out of customer KPIs, counted on their own line. */
export interface InternalCounts {
  teams: number;
  projects: number;
  payingSubscriptions?: number;
}

/** Whether anything is marked internal, so that the overview says what its KPIs leave out. */
export function hasInternal(internal: InternalCounts | null | undefined): boolean {
  return !!internal && (internal.teams > 0 || internal.projects > 0);
}
