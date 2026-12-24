import type { ManagementPlan } from '@/lib/types';

export type ByteUnit = 'MB' | 'GB';

export type PlanDraft = {
  id: string;
  name: string;
  displayName: string;
  priceMonthlyDollars: string;
  maxProjects: string;
  maxStorageValue: string;
  maxStorageUnit: ByteUnit;
  maxDbValue: string;
  maxDbUnit: ByteUnit;
  maxTeamMembers: string;
  maxApiRequests: string;
  maxBandwidthValue: string;
  maxBandwidthUnit: ByteUnit;
  isPublic: boolean;
};

function fromBytes(value: string | number | null): { amount: string; unit: ByteUnit } {
  if (value === null || value === undefined || value === '') return { amount: '', unit: 'GB' };
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return { amount: '', unit: 'GB' };
  const gb = 1024 ** 3;
  const mb = 1024 ** 2;
  if (n >= gb) return { amount: String(Math.round((n / gb) * 100) / 100), unit: 'GB' };
  return { amount: String(Math.round((n / mb) * 100) / 100), unit: 'MB' };
}

export function planToDraft(p: ManagementPlan): PlanDraft {
  const storage = fromBytes(p.maxStorageBytes);
  const db = fromBytes(p.maxDbSizeBytes);
  const bandwidth = fromBytes(p.maxBandwidthBytes);
  return {
    id: p.id,
    name: p.name,
    displayName: p.displayName,
    priceMonthlyDollars: String((p.priceMonthly || 0) / 100),
    maxProjects: p.maxProjects === null ? '' : String(p.maxProjects),
    maxStorageValue: storage.amount,
    maxStorageUnit: storage.unit,
    maxDbValue: db.amount,
    maxDbUnit: db.unit,
    maxTeamMembers: p.maxTeamMembers === null ? '' : String(p.maxTeamMembers),
    maxApiRequests: p.maxApiRequests === null ? '' : String(p.maxApiRequests),
    maxBandwidthValue: bandwidth.amount,
    maxBandwidthUnit: bandwidth.unit,
    isPublic: p.isPublic,
  };
}

/** True when the draft differs from the plan as loaded; unedited rows are neither highlighted nor sent. */
export function isPlanDraftDirty(p: ManagementPlan, draft: PlanDraft | undefined): boolean {
  if (!draft) return false;
  const base = planToDraft(p);
  return (Object.keys(base) as (keyof PlanDraft)[]).some((k) => base[k] !== draft[k]);
}

/** Dollars as typed, in cents. Empty or unreadable text is an error: it must never turn into a free plan. */
export function priceInCents(typed: string): number | null {
  const text = typed.trim();
  const n = Number(text);
  return text === '' || !Number.isFinite(n) || n < 0 ? null : Math.round(n * 100);
}

export type PlanChanges = Partial<{
  displayName: string;
  priceMonthly: number;
  maxProjects: number | null;
  maxStorageBytes: string | null;
  maxDbSizeBytes: string | null;
  maxTeamMembers: number | null;
  maxApiRequests: number | null;
  maxBandwidthBytes: string | null;
  isPublic: boolean;
}>;

/**
 * What to send for an edited plan: the changed fields only, so a limit shown rounded is not
 * rewritten by editing the name. An empty limit means unlimited; an unreadable one is an error.
 */
export function planChanges(plan: ManagementPlan, draft: PlanDraft): { changes: PlanChanges } | { error: string } {
  const base = planToDraft(plan);
  const label = plan.displayName || plan.name;
  const changes: PlanChanges = {};

  if (draft.displayName !== base.displayName) {
    if (!draft.displayName.trim()) return { error: `${label}: the display name is empty` };
    changes.displayName = draft.displayName.trim();
  }
  if (draft.priceMonthlyDollars !== base.priceMonthlyDollars) {
    const cents = priceInCents(draft.priceMonthlyDollars);
    if (cents === null) return { error: `${label}: enter the monthly price, or 0 for a free plan` };
    changes.priceMonthly = cents;
  }
  for (const [key, name] of [
    ['maxProjects', 'projects'],
    ['maxTeamMembers', 'organization members'],
    ['maxApiRequests', 'API requests'],
  ] as const) {
    if (draft[key] === base[key]) continue;
    const text = draft[key].trim();
    const n = Number(text);
    if (text !== '' && (!Number.isInteger(n) || n < 0)) {
      return { error: `${label}: the ${name} limit must be a whole number, or empty for unlimited` };
    }
    changes[key] = text === '' ? null : n;
  }
  for (const [field, value, unit, name] of [
    ['maxStorageBytes', 'maxStorageValue', 'maxStorageUnit', 'storage'],
    ['maxDbSizeBytes', 'maxDbValue', 'maxDbUnit', 'database size'],
    ['maxBandwidthBytes', 'maxBandwidthValue', 'maxBandwidthUnit', 'bandwidth'],
  ] as const) {
    if (draft[value] === base[value] && (draft[unit] === base[unit] || draft[value].trim() === '')) continue;
    const text = draft[value].trim();
    const n = Number(text);
    if (text !== '' && (!Number.isFinite(n) || n < 0)) {
      return { error: `${label}: the ${name} limit must be a number, or empty for unlimited` };
    }
    changes[field] = text === '' ? null : String(Math.round(n * (draft[unit] === 'GB' ? 1024 ** 3 : 1024 ** 2)));
  }
  if (draft.isPublic !== base.isPublic) changes.isPublic = draft.isPublic;
  return { changes };
}
