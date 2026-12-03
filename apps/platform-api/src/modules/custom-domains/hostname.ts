/**
 * Which hostnames a project may attach to its API (feedback #1).
 *
 * Accepted: a plain ASCII DNS name of at least three labels (api.example.com), or, when the deployment
 * offers one, a single name directly under the platform suffix (technoplatz.basefyio.com).
 *
 * Refused, with a reason the dashboard can show:
 * - wildcards, IP addresses, ports, schemes and paths;
 * - internationalised names (non-ASCII or any "xn--" label): they can imitate other names, and the
 *   certificate and DNS checks would have to reason about two spellings of one name;
 * - the platform's own zones and anything below them, apart from the one-label platform-suffix names;
 * - platform-suffix names the platform uses or may use itself (api, app, db, www, ...).
 */

export type DomainKind = 'custom' | 'platform';

export interface HostnameRules {
  /** Zones the platform uses (basefyio.com, nfyio.com, ...): nothing at or below them is accepted. */
  reservedZones: string[];
  /** When set, <label>.<platformSuffix> is accepted as a platform name. Must also be one of reservedZones. */
  platformSuffix?: string;
}

export type HostnameResult =
  | { ok: true; hostname: string; kind: DomainKind }
  | { ok: false; error: string };

/** Labels under the platform suffix that only the platform may use. */
export const RESERVED_PLATFORM_LABELS = new Set([
  'api', 'app', 'admin', 'auth', 'db', 'database', 'pg', 'postgres', 'pooler', 'www', 'web', 'cdn', 'static',
  'assets', 'storage', 's3', 'docs', 'doc', 'status', 'mail', 'smtp', 'imap', 'mx', 'email', 'ns', 'ns1', 'ns2',
  'dns', 'vpn', 'ftp', 'git', 'ci', 'console', 'dashboard', 'support', 'help', 'blog', 'billing', 'pay',
  'payments', 'login', 'sso', 'id', 'identity', 'keycloak', 'grafana', 'metrics', 'monitoring', 'internal',
  'staging', 'stage', 'dev', 'test', 'demo', 'preview', 'prod', 'production', 'domains', 'custom', 'edge',
  'functions', 'realtime', 'graphql', 'rest', 'mcp', 'ai', 'security', 'abuse', 'postmaster', 'root',
  'basefyio', 'nfyio', 'kolaybase', 'localhost',
]);

const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

function isUnder(host: string, zone: string): boolean {
  return host === zone || host.endsWith(`.${zone}`);
}

export function validateHostname(input: unknown, rules: HostnameRules): HostnameResult {
  if (typeof input !== 'string') return { ok: false, error: 'Enter a hostname, for example api.example.com.' };
  const raw = input.trim();
  if (!raw) return { ok: false, error: 'Enter a hostname, for example api.example.com.' };
  if (/[^\x21-\x7e]/.test(raw)) {
    return { ok: false, error: 'Internationalised domain names are not supported. Use a plain ASCII hostname.' };
  }
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) || /[/?#@:]/.test(raw)) {
    return { ok: false, error: 'Enter only the hostname, without https://, a port or a path.' };
  }
  if (raw.includes('*')) return { ok: false, error: 'Wildcard domains are not supported. Add each hostname on its own.' };
  const host = raw.toLowerCase().replace(/\.$/, '');
  if (host.length > 253) return { ok: false, error: 'The hostname is longer than 253 characters.' };
  const labels = host.split('.');
  for (const l of labels) {
    if (!l) return { ok: false, error: 'The hostname has an empty part (two dots in a row, or a leading dot).' };
    if (l.length > 63) return { ok: false, error: 'Each part of the hostname can be at most 63 characters.' };
    if (!LABEL.test(l)) {
      return { ok: false, error: 'Use only letters, digits and hyphens; a part cannot start or end with a hyphen.' };
    }
    if (l.startsWith('xn--')) {
      return { ok: false, error: 'Internationalised domain names are not supported. Use a plain ASCII hostname.' };
    }
  }
  if (labels.length < 2) return { ok: false, error: 'Enter a full hostname, for example api.example.com.' };
  if (/^\d+$/.test(labels[labels.length - 1])) return { ok: false, error: 'IP addresses cannot be used; enter a hostname.' };

  const suffix = rules.platformSuffix?.toLowerCase();
  if (suffix && host.endsWith(`.${suffix}`)) {
    const name = host.slice(0, -(suffix.length + 1));
    if (name.includes('.')) {
      return { ok: false, error: `Only one name directly under ${suffix} is possible, for example yourname.${suffix}.` };
    }
    if (RESERVED_PLATFORM_LABELS.has(name) || name.length < 3) {
      return { ok: false, error: `${host} is reserved. Choose another name (at least three characters).` };
    }
    return { ok: true, hostname: host, kind: 'platform' };
  }

  for (const zone of rules.reservedZones) {
    if (isUnder(host, zone.toLowerCase())) {
      return { ok: false, error: `${zone} and its subdomains belong to the platform and cannot be added.` };
    }
  }
  if (labels.length < 3) {
    return {
      ok: false,
      error: 'Use a subdomain such as api.example.com. The root of a domain cannot point to the platform with a CNAME record.',
    };
  }
  return { ok: true, hostname: host, kind: 'custom' };
}

/** The TXT record name the customer creates to prove they control the hostname. */
export function verificationRecordName(hostname: string): string {
  return `_basefyio-challenge.${hostname}`;
}

/** The TXT record value for a token. */
export function verificationRecordValue(token: string): string {
  return `basefyio-domain-verification=${token}`;
}
