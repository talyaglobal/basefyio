import { ConfigService } from '@nestjs/config';
import {
  buildPostgresUri,
  encPgPart,
  getPgbouncerClientEndpoints,
  getPostgresDirectClientEndpoints,
} from './postgres-uri.util';
import { DB_TLS_ROOT_CERT_FILE, projectDbHost, readDbTlsSettings } from '../db-certificates/db-tls-settings';

/**
 * Credentials stored on the project row. None of them leaves the API in a general project
 * response (read, list, update, realtime, MCP): the dashboard asks for them on demand through
 * `POST /projects/:id/secrets/reveal`, which checks the caller's role and writes an activity
 * entry. The anon key is public and stays in every response.
 */
export const PROJECT_SECRET_FIELDS = [
  'dbPassword',
  'serviceKey',
  'dbReadonlyPassword',
  'githubToken',
  'vercelToken',
  'buildfyioToken',
  'embeddingApiKey',
] as const;

export type ProjectSecretField = (typeof PROJECT_SECRET_FIELDS)[number];

/** Relations that hold credentials of their own; dropped too if a query ever includes them. */
const SECRET_RELATIONS = ['extraRoles', 'secretKeys', 'infrastructure', 'dbCertificate'] as const;

/** A copy of `row` without any stored credential. */
export function stripProjectSecrets<T extends Record<string, any>>(
  row: T,
): Omit<T, ProjectSecretField | (typeof SECRET_RELATIONS)[number]> {
  const out: Record<string, any> = { ...row };
  for (const field of PROJECT_SECRET_FIELDS) delete out[field];
  for (const rel of SECRET_RELATIONS) delete out[rel];
  return out as Omit<T, ProjectSecretField | (typeof SECRET_RELATIONS)[number]>;
}

/**
 * The create response: the creator gets the generated database password and the service key
 * once, because `basefyio init` writes them into `.env`. Every other stored credential is left
 * out, and no later read returns them.
 */
export function projectCreationResponse<T extends Record<string, any>>(row: T) {
  const { dbPassword, serviceKey } = row;
  return { ...stripProjectSecrets(row), dbPassword, serviceKey };
}

/** What the masked connection details put where a password would be. */
export const PASSWORD_PLACEHOLDER = '[YOUR-PASSWORD]';

function maskedPostgresUri(host: string, port: number, user: string, database: string): string {
  return `postgresql://${encPgPart(user)}:${PASSWORD_PLACEHOLDER}@${host}:${port}/${database}`;
}

export interface ConnectionProjectFields {
  /** Needed for the per-project database host; without it no verified or direct URI is offered. */
  id?: string;
  dbHost: string;
  dbPort: number;
  dbName: string;
  dbUser: string;
  dbPassword?: string | null;
  keycloakRealm: string;
  anonKey: string;
  serviceKey?: string | null;
  dbReadonlyUser?: string | null;
  dbReadonlyPassword?: string | null;
  extraRoles?: Array<{
    id: string;
    label: string;
    roleName: string;
    password?: string | null;
    memberOf: string;
    createdAt: Date | string;
  }>;
  /** The host the project's database certificate was issued for, when it has one. */
  dbCertificate?: { host: string } | null;
  /**
   * The dedicated-database record: null on the shared PostgreSQL. A project on a dedicated database is not behind
   * the gate, so no verified or direct URI is offered for it; unread (undefined) counts as dedicated.
   */
  infrastructure?: { id: string } | null;
}

/** `?sslmode=verify-full&sslrootcert=basefyio-ca.crt`: what a verified connection string ends with. */
export const VERIFY_FULL_PARAMS = `sslmode=verify-full&sslrootcert=${DB_TLS_ROOT_CERT_FILE}`;

/**
 * Where the project's own database host stands (DB_TLS_HOST_SUFFIX). `direct` and `verifiedPooler` are offered
 * only once their setting says the path is live and the project has its certificate.
 */
export function databaseTlsEndpoints(project: ConnectionProjectFields, config: ConfigService) {
  const s = readDbTlsSettings(config);
  const host = s && project.id ? projectDbHost(project.id, s.suffix) : null;
  const certificateReady = !!host && project.dbCertificate?.host === host;
  const behindGate = certificateReady && project.infrastructure === null;
  return {
    enabled: !!s,
    host,
    certificateReady,
    rootCertFile: DB_TLS_ROOT_CERT_FILE,
    direct: { available: behindGate && !!s?.directLive, port: s ? s.directPort : null },
    verifiedPooler: { available: behindGate && !!s?.poolerSniLive, port: s ? s.poolerPort : null },
  };
}

/**
 * The Connection page's details. Masked (the default): every password and the service key is
 * `null` and the URIs carry `[YOUR-PASSWORD]`; the shape is otherwise the same, so a client
 * that reads hosts, ports, users, the realm or the anon key keeps working. `reveal: true` is
 * only used by the reveal endpoint.
 */
export function buildConnectionDetails(
  project: ConnectionProjectFields,
  config: ConfigService,
  opts: { reveal?: boolean } = {},
) {
  const reveal = opts.reveal === true;
  const db = project.dbName;
  const user = project.dbUser;
  const publicApiUrl = config.get<string>('publicApiUrl') || 'http://localhost:4000';
  const publicBaseUrl = publicApiUrl.replace(/\/+$/, '');

  // External PgBouncer endpoint — what users connect to from pgAdmin, DBeaver, etc.
  const { host: poolerHost, port: poolerPort } = getPgbouncerClientEndpoints(config);
  const { host: directHost, port: directPort } = getPostgresDirectClientEndpoints(config, poolerHost, poolerPort);

  // The project's own host with verify-full (DB_TLS_HOST_SUFFIX). New fields only: `uri` and `poolerUri`, and
  // what is pushed to Vercel/Buildfyio, keep their address, so a running application never moves silently.
  const tls = databaseTlsEndpoints(project, config);
  const verified = (roleUser: string, password: string | null | undefined, port: number | null, available: boolean) => {
    if (!available || !tls.host || port == null) return null;
    const base = reveal && password
      ? buildPostgresUri(tls.host, port, roleUser, password, db)
      : maskedPostgresUri(tls.host, port, roleUser, db);
    return `${base}?${VERIFY_FULL_PARAMS}`;
  };

  const uris = (roleUser: string, password: string | null | undefined) => ({
    ...(reveal && password
      ? {
          uri: buildPostgresUri(directHost, directPort, roleUser, password, db),
          poolerUri: buildPostgresUri(poolerHost, poolerPort, roleUser, password, db),
        }
      : {
          uri: maskedPostgresUri(directHost, directPort, roleUser, db),
          poolerUri: maskedPostgresUri(poolerHost, poolerPort, roleUser, db),
        }),
    /** Unpooled, through the database gate to PostgreSQL; null until DB_TLS_DIRECT_LIVE. */
    directUri: verified(roleUser, password, tls.direct.port, tls.direct.available),
    /** Pooled, on the project's own host; null until DB_TLS_POOLER_SNI_LIVE. */
    verifiedPoolerUri: verified(roleUser, password, tls.verifiedPooler.port, tls.verifiedPooler.available),
  });

  return {
    ...uris(user, project.dbPassword),
    host: poolerHost,
    port: directPort,
    database: db,
    user,
    password: reveal ? (project.dbPassword ?? null) : null,
    poolerHost,
    poolerPort,
    restUrl: `${publicApiUrl}/api/rest/v1`,
    publicBaseUrl,
    keycloakRealm: project.keycloakRealm,
    keycloakUrl: config.get('keycloak.publicUrl') || config.get('keycloak.url'),
    anonKey: project.anonKey,
    serviceKey: reveal ? (project.serviceKey ?? null) : null,
    // SELECT-only companion role; null until the team creates it.
    readonly: project.dbReadonlyUser && project.dbReadonlyPassword
      ? {
          user: project.dbReadonlyUser,
          password: reveal ? (project.dbReadonlyPassword ?? null) : null,
          ...uris(project.dbReadonlyUser, project.dbReadonlyPassword),
        }
      : null,
    // Extra named login roles; empty array until any are created.
    extraRoles: (project.extraRoles ?? []).map((r) => ({
      id: r.id,
      label: r.label,
      user: r.roleName,
      password: reveal ? (r.password ?? null) : null,
      memberOf: r.memberOf,
      ...uris(r.roleName, r.password),
      createdAt: r.createdAt instanceof Date ? r.createdAt.toISOString() : r.createdAt,
    })),
    /** The project's own database host, its CA and which verified paths are live. */
    databaseTls: tls,
    /** True on the general read: fetch the values from `POST /projects/:id/secrets/reveal`. */
    secretsMasked: !reveal,
  };
}
