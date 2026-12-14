import { promises as dns } from 'dns';

/**
 * A second way out for platform mail (MAIL_RELAY_*): an SMTP relay on a different network, used for
 * the recipients the primary route cannot reach. Microsoft's mail (Outlook, Hotmail, Live and every
 * Microsoft 365 domain) refuses mail from our primary sending address (S3150 block list), so those
 * recipients are sent through the relay when one is configured. Nothing changes without MAIL_RELAY_HOST.
 */

/** MX hosts that belong to Microsoft's mail service. */
const MICROSOFT_MX = /(\.|^)(mail\.protection\.outlook\.com|olc\.protection\.outlook\.com|outlook\.com|hotmail\.com|live\.com)\.?$/i;

export type MxLookup = (domain: string) => Promise<string[]>;

const defaultMx: MxLookup = async (domain) => {
  const records = await dns.resolveMx(domain);
  return records.sort((a, b) => a.priority - b.priority).map((r) => r.exchange);
};

export interface RelayPolicy {
  /** `microsoft` (default): recipients whose MX is Microsoft. `all`: everyone. Or a list of domains / `@suffix`. */
  mode: string;
}

const CACHE_MS = 6 * 60 * 60 * 1000;

export class RelayRouter {
  private readonly cache = new Map<string, { at: number; microsoft: boolean }>();

  constructor(
    private readonly policy: RelayPolicy,
    private readonly lookup: MxLookup = defaultMx,
    private readonly now: () => number = Date.now,
  ) {}

  /** True when mail to this address must leave through the relay. Never throws. */
  async shouldRelay(address: string): Promise<boolean> {
    const domain = (address.split('@').pop() || '').trim().toLowerCase();
    if (!domain) return false;
    const mode = (this.policy.mode || 'microsoft').trim().toLowerCase();
    if (mode === 'all') return true;
    if (mode !== 'microsoft') {
      const rules = mode.split(',').map((s) => s.trim()).filter(Boolean);
      if (rules.some((r) => (r.startsWith('@') ? domain.endsWith(r.slice(1)) : domain === r))) return true;
      if (!rules.includes('microsoft')) return false;
    }
    const hit = this.cache.get(domain);
    if (hit && this.now() - hit.at < CACHE_MS) return hit.microsoft;
    let microsoft = false;
    try {
      const hosts = await this.lookup(domain);
      microsoft = hosts.some((h) => MICROSOFT_MX.test(h));
    } catch {
      // No answer: keep the primary route; a wrong guess here must never block mail.
      return false;
    }
    this.cache.set(domain, { at: this.now(), microsoft });
    return microsoft;
  }
}
