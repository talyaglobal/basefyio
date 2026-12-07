import { publicProvisioning } from './project-provisioning-state';

/**
 * Async create (#331): whether the request asked for it. `?async=1|true` or `{ "async": true }`.
 * Anything else keeps the synchronous create, which every existing client (CLI, SDK, scripts)
 * relies on.
 */
export function wantsAsyncCreate(query: unknown, body: unknown): boolean {
  if (body === true) return true;
  if (typeof query !== 'string') return false;
  return /^(1|true|yes)$/i.test(query.trim());
}

/**
 * The 202 body. No key and no password: the anon key does not exist yet, and the dashboard
 * reveals credentials on demand once the project is ACTIVE.
 */
export function provisioningAcceptedResponse(
  row: {
    id: string;
    name: string;
    slug: string;
    teamId: string;
    status: string;
    createdAt?: Date | string;
    provisioningState?: unknown;
    provisioningError?: string | null;
  },
  existing = false,
) {
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    teamId: row.teamId,
    status: row.status,
    createdAt: row.createdAt ?? null,
    /** True when this answers a repeat of a create that is still being set up. */
    existing,
    provisioning: publicProvisioning(row),
    statusUrl: `/api/projects/${row.id}/provisioning`,
  };
}
