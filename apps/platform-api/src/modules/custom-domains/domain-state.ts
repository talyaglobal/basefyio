/**
 * The life of a custom domain:
 *
 *   pending_dns --(TXT and routing found)--> verified --(Ingress + certificate requested)--> issuing
 *   issuing --(certificate Ready)--> active
 *   pending_dns --(still not found after MAX_PENDING_DAYS)--> failed
 *   issuing --(certificate failed)--> failed
 *   failed --(the owner presses Verify again)--> pending_dns
 *
 * A platform-suffix name (yourname.basefyio.com) skips the TXT check: the platform owns that zone.
 * Removing a domain deletes the row; the cluster objects are removed first when the provisioner can.
 */

export type DomainStatus = 'pending_dns' | 'verified' | 'issuing' | 'active' | 'failed';

export const DOMAIN_STATUSES: DomainStatus[] = ['pending_dns', 'verified', 'issuing', 'active', 'failed'];

/** How long a domain may wait for its DNS records before it is marked failed. */
export const MAX_PENDING_DAYS = 7;

export interface DnsCheck {
  /** The ownership TXT record carries the domain's token (always true for platform names). */
  txt: boolean;
  /** The hostname points at the platform (CNAME to the target, or the same addresses). */
  route: boolean;
  detail?: string;
}

export type DomainEvent =
  | { type: 'dns_checked'; check: DnsCheck; now: Date; createdAt: Date }
  | { type: 'provision_requested' }
  | { type: 'certificate'; ready: boolean; failed?: boolean; message?: string }
  | { type: 'retry' };

export interface Transition {
  status: DomainStatus;
  error?: string | null;
}

/**
 * The next status for an event, or null when the event does not apply in this status (nothing changes).
 * Pure: the caller stores the result.
 */
export function nextStatus(current: DomainStatus, event: DomainEvent): Transition | null {
  switch (event.type) {
    case 'dns_checked': {
      if (current !== 'pending_dns') return null;
      if (event.check.txt && event.check.route) return { status: 'verified', error: null };
      const ageMs = event.now.getTime() - event.createdAt.getTime();
      if (ageMs > MAX_PENDING_DAYS * 24 * 3600 * 1000) {
        return {
          status: 'failed',
          error: `The DNS records were not found within ${MAX_PENDING_DAYS} days. Check them and press Verify again.`,
        };
      }
      return { status: 'pending_dns', error: event.check.detail ?? null };
    }
    case 'provision_requested':
      return current === 'verified' ? { status: 'issuing', error: null } : null;
    case 'certificate':
      if (current !== 'issuing') return null;
      if (event.ready) return { status: 'active', error: null };
      if (event.failed) return { status: 'failed', error: event.message || 'The certificate could not be issued.' };
      return { status: 'issuing', error: event.message ?? null };
    case 'retry':
      return current === 'failed' ? { status: 'pending_dns', error: null } : null;
  }
}

/** Whether the platform answers on this hostname for the project (Ingress and certificate in place). */
export function isServing(status: DomainStatus): boolean {
  return status === 'active';
}

export function isDomainStatus(v: unknown): v is DomainStatus {
  return typeof v === 'string' && (DOMAIN_STATUSES as string[]).includes(v);
}
