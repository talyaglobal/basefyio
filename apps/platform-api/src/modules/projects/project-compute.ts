import { DEFAULT_INFRA_COST_CONFIG } from '../billing/project-cost.pricing';
import { coded, type CodedError } from '../../common/errors/coded';

/**
 * Compute sizes a project can be created with, and the one region there is.
 *
 * `shared` is today's placement: the shared PostgreSQL server. The dedicated sizes are the
 * billing tier table (`project-cost.pricing.ts`) and reserve CPU and memory for one project;
 * they are offered only where the team's plan includes a dedicated database and the region
 * has room for one. A project gets a dedicated database only when one of those sizes was
 * chosen explicitly; Shared never becomes dedicated. Pure: no Nest, no database.
 */
export const COMPUTE_TIERS = ['shared', 'micro', 'small', 'medium', 'large', 'xl'] as const;
export type ComputeTierId = (typeof COMPUTE_TIERS)[number];

export const PROJECT_REGIONS = ['eu-central'] as const;
export type ProjectRegion = (typeof PROJECT_REGIONS)[number];
export const DEFAULT_REGION: ProjectRegion = 'eu-central';

export const REGION_LABELS: Record<ProjectRegion, string> = {
  'eu-central': 'EU (Germany)',
};

export interface DedicatedSize {
  cpuMillis: number;
  memoryMb: number;
}

/** CPU and memory a dedicated tier reserves, from the billing tier table. Null for `shared`. */
export function dedicatedSizeFor(tier: ComputeTierId): DedicatedSize | null {
  if (tier === 'shared') return null;
  const row = DEFAULT_INFRA_COST_CONFIG.computeTiers.find((t) => t.name.toLowerCase() === tier);
  if (!row) return null;
  return { cpuMillis: Math.round(row.vcpu * 1000), memoryMb: Math.round(row.memoryGb * 1024) };
}

export interface ComputePlacementContext {
  /** The team's plan includes a dedicated database. */
  planDedicated: boolean;
  /** Plan name shown to the customer, e.g. "Free". */
  planDisplayName: string;
  /** The region has a host declared to have room for dedicated databases. */
  regionHasCapacity: boolean;
  /** Sizes that do not fit the compute budget right now; empty or absent: all fit. */
  fullTiers?: readonly ComputeTierId[];
}

/**
 * Why a requested compute tier cannot be placed, or null when it can. The server decides;
 * the dialog only mirrors this.
 */
export function computeTierRefusal(tier: ComputeTierId, ctx: ComputePlacementContext): CodedError | null {
  if (tier === 'shared') return null;
  // Checked first: when no host can run a dedicated database, naming a plan would
  // suggest an upgrade unlocks it, which it does not.
  if (!ctx.regionHasCapacity) {
    return coded('COMPUTE_NOT_AVAILABLE', DEDICATED_NOT_AVAILABLE_MESSAGE);
  }
  if (!ctx.planDedicated) {
    return coded('COMPUTE_PLAN_REQUIRED', `Dedicated compute is not available on the ${ctx.planDisplayName} plan`, { plan: ctx.planDisplayName });
  }
  if (ctx.fullTiers?.includes(tier)) return coded('COMPUTE_AT_CAPACITY', DEDICATED_AT_CAPACITY_MESSAGE);
  return null;
}

/** The 400 for a size that is offered but has no room right now. */
export const DEDICATED_AT_CAPACITY_MESSAGE =
  'This compute size is at capacity right now. Choose a smaller size or Shared compute, or contact support.';

/** The 400 for a dedicated size while no host can run one. */
export const DEDICATED_NOT_AVAILABLE_MESSAGE =
  'Dedicated compute is not available yet. Create the project with Shared compute.';

/** Stable code on the 503 a failed dedicated provisioning answers. */
export const DEDICATED_PROVISION_FAILED_CODE = 'dedicated_compute_failed';

/**
 * What the customer reads when a dedicated database was accepted but could not be set up.
 * The project is not created and nothing is left behind; it never falls back to shared.
 */
export const DEDICATED_PROVISION_FAILED_MESSAGE =
  'Dedicated compute could not be set up for this project, so the project was not created and you were not charged. ' +
  'Try again in a few minutes, or create the project with Shared compute. If it keeps failing, contact support.';

export interface ComputeTierOption {
  id: ComputeTierId;
  label: string;
  vcpu: number | null;
  memoryGb: number | null;
  available: boolean;
  /** Why it is disabled; null when available. */
  reason: string | null;
}

export interface ComputeOptions {
  region: ProjectRegion;
  planAllowsDedicated: boolean;
  dedicatedAvailable: boolean;
  tiers: ComputeTierOption[];
}

/** What `GET /projects/compute-options` answers for one team. */
export function computeOptionsFor(ctx: ComputePlacementContext): ComputeOptions {
  const tiers: ComputeTierOption[] = [
    { id: 'shared', label: 'Shared', vcpu: null, memoryGb: null, available: true, reason: null },
  ];
  for (const row of DEFAULT_INFRA_COST_CONFIG.computeTiers) {
    const id = row.name.toLowerCase() as ComputeTierId;
    if (!COMPUTE_TIERS.includes(id)) continue;
    // Same order as computeTierRefusal: a size no host can run is "Coming soon" on every plan.
    const reason = !ctx.regionHasCapacity
      ? 'Coming soon'
      : !ctx.planDedicated
        ? 'Pro and above'
        : ctx.fullTiers?.includes(id)
          ? 'At capacity, contact us'
          : null;
    tiers.push({ id, label: row.name, vcpu: row.vcpu, memoryGb: row.memoryGb, available: reason === null, reason });
  }
  return {
    region: DEFAULT_REGION,
    planAllowsDedicated: ctx.planDedicated,
    dedicatedAvailable: ctx.planDedicated && ctx.regionHasCapacity,
    tiers,
  };
}
