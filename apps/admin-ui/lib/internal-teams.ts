/** Organizations the owner marked internal: left out of customer KPIs, counted on their own line. */
export interface InternalCounts {
  teams: number;
  projects: number;
  payingSubscriptions?: number;
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** "Internal (excluded from KPIs): ..." or null when nothing is marked internal. */
export function internalLine(internal: InternalCounts | null | undefined): string | null {
  if (!internal || (internal.teams <= 0 && internal.projects <= 0)) return null;
  const parts = [plural(internal.teams, 'organization'), plural(internal.projects, 'project')];
  if ((internal.payingSubscriptions ?? 0) > 0) parts.push(plural(internal.payingSubscriptions!, 'priced subscription'));
  return `Internal (excluded from KPIs): ${parts.join(' · ')}`;
}
