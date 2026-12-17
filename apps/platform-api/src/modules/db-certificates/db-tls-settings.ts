import { ConfigService } from '@nestjs/config';

/**
 * Per-project database TLS settings (plan: db-tls-ca, stages 2 and 3). Every helper here answers "off" while
 * DB_TLS_HOST_SUFFIX is unset, which is the default and what self-hosted installs keep.
 */

/** The file name the connection strings name in `sslrootcert`, and the download's file name. */
export const DB_TLS_ROOT_CERT_FILE = 'basefyio-ca.crt';

const LABEL = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?';
const SUFFIX_RE = new RegExp(`^(?=.{1,190}$)${LABEL}(?:\\.${LABEL})+$`);
const LABEL_RE = new RegExp(`^${LABEL}$`);

export interface DbTlsSettings {
  /** e.g. `db.basefyio.com`; the project host is `<projectId>.<suffix>`. */
  suffix: string;
  directLive: boolean;
  directPort: number;
  poolerSniLive: boolean;
  poolerPort: number;
  backfillBatch: number;
  /** The gate's per-project cap on signed-in direct sessions (PG_GATE_DIRECT_MAX_PER_PROJECT; keep them equal). */
  directMaxPerProject: number;
}

/** A host suffix as configured, or null when it is unset or not a valid DNS name (the feature is then off). */
export function normaliseHostSuffix(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const s = raw.trim().toLowerCase().replace(/^\.+|\.+$/g, '');
  return s && SUFFIX_RE.test(s) ? s : null;
}

/** The settings, or null while the feature is off. */
export function readDbTlsSettings(config: ConfigService): DbTlsSettings | null {
  const suffix = normaliseHostSuffix(config.get<string>('dbTls.hostSuffix'));
  if (!suffix) return null;
  return {
    suffix,
    directLive: config.get<boolean>('dbTls.directLive') === true,
    directPort: Number(config.get<number>('dbTls.directPort')) || 5432,
    poolerSniLive: config.get<boolean>('dbTls.poolerSniLive') === true,
    poolerPort: Number(config.get<number>('pgbouncer.externalPort')) || 6432,
    backfillBatch: Number(config.get<number>('dbTls.backfillBatch')) || 20,
    directMaxPerProject: Number(config.get<number>('dbTls.directMaxPerProject')) || 3,
  };
}

/**
 * `<projectId>.<suffix>`, lower case. The project id (never the slug, which changes with a rename) must be a
 * single DNS label; anything else gets no host.
 */
export function projectDbHost(projectId: string, suffix: string): string | null {
  const label = String(projectId ?? '').toLowerCase();
  if (!LABEL_RE.test(label)) return null;
  return `${label}.${suffix}`;
}
