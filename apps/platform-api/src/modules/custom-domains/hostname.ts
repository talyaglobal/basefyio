import { coded, type CodedError } from '../../common/errors/coded';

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
  | { ok: false; error: string; refusal: CodedError };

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

const refuse = (refusal: CodedError): HostnameResult => ({ ok: false, error: refusal.message, refusal });

function isUnder(host: string, zone: string): boolean {
  return host === zone || host.endsWith(`.${zone}`);
}

export function validateHostname(input: unknown, rules: HostnameRules): HostnameResult {
  if (typeof input !== 'string') return refuse(coded('CUSTOM_DOMAIN_HOSTNAME_REQUIRED', 'Enter a hostname, for example api.example.com.'));
  const raw = input.trim();
  if (!raw) return refuse(coded('CUSTOM_DOMAIN_HOSTNAME_REQUIRED', 'Enter a hostname, for example api.example.com.'));
  if (/[^\x21-\x7e]/.test(raw)) {
    return refuse(coded('CUSTOM_DOMAIN_ASCII_ONLY', 'Internationalised domain names are not supported. Use a plain ASCII hostname.'));
  }
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) || /[/?#@:]/.test(raw)) {
    return refuse(coded('CUSTOM_DOMAIN_HOSTNAME_ONLY', 'Enter only the hostname, without https://, a port or a path.'));
  }
  if (raw.includes('*')) return refuse(coded('CUSTOM_DOMAIN_WILDCARD', 'Wildcard domains are not supported. Add each hostname on its own.'));
  const host = raw.toLowerCase().replace(/\.$/, '');
  if (host.length > 253) return refuse(coded('CUSTOM_DOMAIN_TOO_LONG', 'The hostname is longer than 253 characters.'));
  const labels = host.split('.');
  for (const l of labels) {
    if (!l) return refuse(coded('CUSTOM_DOMAIN_EMPTY_PART', 'The hostname has an empty part (two dots in a row, or a leading dot).'));
    if (l.length > 63) return refuse(coded('CUSTOM_DOMAIN_PART_TOO_LONG', 'Each part of the hostname can be at most 63 characters.'));
    if (!LABEL.test(l)) {
      return refuse(coded('CUSTOM_DOMAIN_CHARACTERS', 'Use only letters, digits and hyphens; a part cannot start or end with a hyphen.'));
    }
    if (l.startsWith('xn--')) {
      return refuse(coded('CUSTOM_DOMAIN_ASCII_ONLY', 'Internationalised domain names are not supported. Use a plain ASCII hostname.'));
    }
  }
  if (labels.length < 2) return refuse(coded('CUSTOM_DOMAIN_FULL_HOSTNAME', 'Enter a full hostname, for example api.example.com.'));
  if (/^\d+$/.test(labels[labels.length - 1])) return refuse(coded('CUSTOM_DOMAIN_IP_ADDRESS', 'IP addresses cannot be used; enter a hostname.'));

  const suffix = rules.platformSuffix?.toLowerCase();
  if (suffix && host.endsWith(`.${suffix}`)) {
    const name = host.slice(0, -(suffix.length + 1));
    if (name.includes('.')) {
      return refuse(coded('CUSTOM_DOMAIN_ONE_NAME', `A name under ${suffix} cannot contain another dot. Choose one like yourname.${suffix}.`, { suffix }));
    }
    if (RESERVED_PLATFORM_LABELS.has(name) || name.length < 3) {
      return refuse(coded('CUSTOM_DOMAIN_NAME_RESERVED', `${host} is reserved. Choose another name (at least three characters).`, { host }));
    }
    return { ok: true, hostname: host, kind: 'platform' };
  }

  for (const zone of rules.reservedZones) {
    if (isUnder(host, zone.toLowerCase())) {
      return refuse(coded('CUSTOM_DOMAIN_ZONE_RESERVED', `${zone} and its subdomains belong to the platform and cannot be added.`, { zone }));
    }
  }
  if (labels.length < 3) {
    return refuse(coded('CUSTOM_DOMAIN_ROOT', 'Use a subdomain such as api.example.com. The root of a domain cannot point to the platform with a CNAME record.'));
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
