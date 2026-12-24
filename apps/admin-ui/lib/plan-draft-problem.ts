import type { ManagementPlan } from '@/lib/types';
import { planChanges, planToDraft, type PlanDraft } from '@/lib/plan-draft';

/** The fields of a plan in the order planChanges() reads them, each with the parts of the draft it consists of. */
const FIELDS = [
  ['displayName', ['displayName']],
  ['price', ['priceMonthlyDollars']],
  ['projects', ['maxProjects']],
  ['members', ['maxTeamMembers']],
  ['apiRequests', ['maxApiRequests']],
  ['storage', ['maxStorageValue', 'maxStorageUnit']],
  ['database', ['maxDbValue', 'maxDbUnit']],
  ['bandwidth', ['maxBandwidthValue', 'maxBandwidthUnit']],
] as const satisfies readonly (readonly [string, readonly (keyof PlanDraft)[]])[];

/** A key of consoleAdminPlans.problem. */
export type PlanDraftProblem = (typeof FIELDS)[number][0];

/**
 * Which field planChanges() refuses, so that the page can say it in the reader's language; `null` when the
 * draft can be sent. It asks planChanges() field by field, so the rules exist once.
 */
export function planDraftProblem(plan: ManagementPlan, draft: PlanDraft): PlanDraftProblem | null {
  const base = planToDraft(plan);
  const refused = FIELDS.find(([, parts]) => {
    const edited = Object.fromEntries(parts.map((part) => [part, draft[part]]));
    return 'error' in planChanges(plan, { ...base, ...edited });
  });
  return refused?.[0] ?? null;
}
