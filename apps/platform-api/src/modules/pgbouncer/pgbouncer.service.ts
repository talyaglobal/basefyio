import { randomBytes } from 'crypto';
import {
  Injectable,
  Logger,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../prisma/prisma.service';
import { Pool } from 'pg';
import { decryptField, decryptRequired } from '../../common/crypto/field-crypto';
import { access, chmod, rename, writeFile } from 'fs/promises';
import { join } from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { buildGateRules } from '../network-restrictions/gate/gate-rules';
import { buildGateTls } from '../network-restrictions/gate/gate-tls';
import { DenyList } from '../network-restrictions/gate/gate-direct';
import { readDbTlsSettings } from '../db-certificates/db-tls-settings';
import { COMPUTE_SIZES, clusterNameFor, isComputeClusterHost, isDedicatedTier } from '../infrastructure/compute/cnpg-cluster';
import { isMigrationWorkerProcess } from '../source-migration/worker/migration-worker-mode';

const execFileAsync = promisify(execFile);

/** What the ini generator needs to know about an ACTIVE project. */
export interface PoolerProject {
  /** Read only while gate-tls.json is written (per-project database TLS). */
  id?: string;
  /** Read with `id`: the gate's direct listener caps sessions per team as well. */
  teamId?: string | null;
  dbName: string;
  dbUser: string;
  dbPassword: string;
  dbReadonlyUser?: string | null;
  dbReadonlyPassword?: string | null;
  /** Extra LOGIN roles of the project: they connect through the pooler as well. */
  extraRoles?: Array<{ roleName: string; password: string; kind?: string }>;
  maxDbConnections?: number | null;
  /** The project's network allowlist and TLS requirement; read only when PGBOUNCER_NETWORK_RESTRICTIONS is on. */
  networkRestriction?: { enabled: boolean; allowedCidrs: string[]; tlsRequired: boolean } | null;
  /** The project's database server certificate; read only while gate-tls.json is written. */
  dbCertificate?: { host: string; leafCertPem: string; leafKeyEnc: string } | null;
  /**
   * A dedicated database. Such a project gets no project host in gate-tls.json. When its host is a
   * reserved compute instance (`p-<hex>-rw.<ns>.svc`), its `[databases]` line points there instead
   * of the shared host; a Docker instance keeps today's line.
   */
  infrastructure?: { id: string; pgContainerHost?: string | null; pgContainerPort?: number | null } | null;
  /** The compute size; sizes the per-pod pool of a reserved instance. */
  computeTier?: string | null;
  team?: {
    subscription?: { plan?: { maxDbConnections: number | null } | null } | null;
  } | null;
}

export type DbConnectionLimitSource = 'project' | 'plan' | 'platform' | 'none';

/**
 * Client connections allowed per server connection when the per-database
 * client cap is on. Transaction pooling multiplexes many idle clients onto one
 * backend; ten is generous for application pools and still bounds a runaway
 * client.
 */
const CLIENTS_PER_SERVER_CONNECTION = 10;

/** Connections of a reserved instance kept out of the pooler's reach (platform admin, health, worker, superuser reserve). */
const COMPUTE_PLATFORM_CONNECTIONS = 10;

/** `server_tls_*` lines, only when a readable CA bundle is configured; otherwise nothing, as before. */
function serverTlsLines(caFile: string | null): string {
  if (!caFile) return '';
  return `server_tls_sslmode = verify-full\nserver_tls_ca_file = ${caFile}\n`;
}

/**
 * Statements accepted for `server_reset_query`, one per `;`-separated part.
 * The value is written verbatim into the ini, so anything else — a newline, a
 * second `key = value`, an arbitrary statement — is refused rather than
 * escaped.
 */
const RESET_STATEMENT_RE =
  /^(RESET ALL|RESET [a-z_][a-z0-9_.]*|DISCARD (ALL|PLANS|SEQUENCES|TEMP|TEMPORARY)|DEALLOCATE ALL|CLOSE ALL|UNLISTEN \*|SELECT pg_advisory_unlock_all\(\))$/i;

/** `server_reset_query` as written, or null when the value is empty or not allowed. */
export function normaliseServerResetQuery(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const parts = raw
    .split(';')
    .map((s) => s.trim().replace(/\s+/g, ' '))
    .filter(Boolean);
  if (parts.length === 0) return null;
  if (!parts.every((p) => RESET_STATEMENT_RE.test(p))) return null;
  return parts.join('; ') + ';';
}

@Injectable()
export class PgBouncerService implements OnModuleInit {
  private readonly logger = new Logger(PgBouncerService.name);
  private readonly configDir: string;
  private readonly pgHost: string;
  private readonly pgPort: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {
    this.configDir = this.config.get<string>('pgbouncer.configDir') || '/etc/pgbouncer';
    this.pgHost = this.config.get<string>('database.host') || 'postgres';
    this.pgPort = this.config.get<number>('database.port') || 5432;
  }

  async onModuleInit() {
    // The pooler config writer and its reconcile loop are api work; the migration worker never writes it.
    if (isMigrationWorkerProcess()) return;
    try {
      await this.regenerateConfig();
      this.logger.log('PgBouncer config generated on startup');
    } catch (err) {
      this.logger.warn(`PgBouncer config generation skipped: ${err}`);
    }
    this.startReconcile();
  }

  private reconcileTimer?: NodeJS.Timeout;
  private lastWritten = '';
  /** Runs of regenerateConfig, one after another, so an older read of the database is never written last. */
  private regenerating: Promise<void> = Promise.resolve();

  /** Seconds between reconcile passes; gate-tls.json needs them so every replica converges (see startReconcile). */
  reconcileSeconds(): number {
    const seconds = Number(this.config.get<number>('pgbouncer.reconcileSeconds') || 0);
    if (this.gateTlsSuffix()) return seconds > 0 ? Math.min(seconds, 60) : 60;
    return seconds > 0 ? seconds : 0;
  }

  /**
   * Every replica with its own pooler converges on the database: the config is
   * rebuilt each pass and written + RELOADed only when it differs from what this
   * replica wrote last. Off unless PGBOUNCER_RECONCILE_SECONDS > 0; with
   * per-project certificates on (gate-tls.json) it always runs, at least every
   * 60 seconds, because a certificate issued or a role added on one replica must
   * reach every pod's gate.
   */
  private startReconcile(): void {
    const configured = Number(this.config.get<number>('pgbouncer.reconcileSeconds') || 0);
    const seconds = this.reconcileSeconds();
    if (!(seconds > 0) || this.reconcileTimer) return;
    if (seconds !== configured) {
      this.logger.warn(`PGBOUNCER_RECONCILE_SECONDS=${configured} with per-project database certificates on; reconciling every ${seconds} s instead`);
    }
    this.reconcileTimer = setInterval(() => {
      this.regenerateConfig({ onlyIfChanged: true }).catch((err) =>
        this.logger.warn(`PgBouncer reconcile skipped: ${err}`),
      );
    }, Math.max(15, seconds) * 1000);
    this.reconcileTimer.unref?.();
  }

  regenerateConfig(opts: { onlyIfChanged?: boolean } = {}): Promise<void> {
    const run = this.regenerating.then(() => this.regenerateNow(opts));
    // The chain goes on after a failure; the caller still sees it.
    this.regenerating = run.catch(() => undefined);
    return run;
  }

  private async regenerateNow(opts: { onlyIfChanged?: boolean }): Promise<void> {
    const restrictions = this.networkRestrictionsOn();
    const gateRules = this.gateRulesOn();
    const gateTls = this.gateTlsSuffix();
    const projects: PoolerProject[] = await this.prisma.project.findMany({
      where: { status: 'ACTIVE' },
      // Without an order Postgres may answer in another one, and the reconcile pass would rewrite and reload for nothing.
      orderBy: { id: 'asc' },
      select: {
        ...(gateTls
          ? {
              id: true,
              teamId: true,
              dbCertificate: { select: { host: true, leafCertPem: true, leafKeyEnc: true } },
            }
          : {}),
        // Read on every pass: a project on a reserved compute instance is routed to its own host,
        // only when that host is the project's own cluster (by id). Without such projects (every
        // install today) the files are byte-identical to before.
        id: true,
        infrastructure: { select: { id: true, pgContainerHost: true, pgContainerPort: true } },
        computeTier: true,
        ...(restrictions || gateRules
          ? { networkRestriction: { select: { enabled: true, allowedCidrs: true, tlsRequired: true } } }
          : {}),
        dbName: true,
        dbUser: true,
        dbPassword: true,
        dbReadonlyUser: true,
        dbReadonlyPassword: true,
        // Login roles and the platform-managed functions database role (Stage 17); group roles never log in.
        extraRoles: { where: { kind: { in: ['login', 'function'] } }, orderBy: { id: 'asc' }, select: { roleName: true, password: true, kind: true } },
        maxDbConnections: true,
        team: {
          select: {
            subscription: { select: { plan: { select: { maxDbConnections: true } } } },
          },
        },
      },
    });

    // Opportunistic client TLS so customers can connect with sslmode=require
    // (migrations, pgAdmin, DBeaver). Only enabled if the cert is actually in
    // place — a missing cert with client_tls_* set would stop PgBouncer from
    // starting and take down DB access for every project.
    const tlsReady = await this.ensureTlsCert();

    const dbClientLimits = await this.supportsDbClientLimits();
    const serverTlsCa = await this.serverTlsCaFile();
    const iniContent = this.buildIni(projects, tlsReady, dbClientLimits, serverTlsCa);
    const userlistContent = this.buildUserlist(projects);
    // Only when network restrictions are on: with them off no hba file exists and the ini is unchanged.
    const hbaContent = restrictions ? this.buildHba(projects) : '';
    // The database gate's rules (PGBOUNCER_GATE_RULES): the same per-project rules, for the sidecar that sees
    // real client addresses through the PROXY protocol. Not written at all while the switch is off.
    const gateContent = gateRules ? this.buildGateRulesText(projects) : '';
    // Per-project server certificates for the gate (DB_TLS_HOST_SUFFIX, with the gate rules on). Never a CA key.
    const gateTlsContent = gateTls ? this.buildGateTlsText(projects, gateTls) : '';

    const fingerprint = iniContent + '\0' + userlistContent + '\0' + hbaContent + '\0' + gateContent + '\0' + gateTlsContent;
    if (opts.onlyIfChanged && this.lastWritten === fingerprint) return;

    // The hba file goes first: the ini that points at it is only ever written after it exists.
    if (restrictions) await this.writeAtomically(join(this.configDir, 'pgbouncer-hba.conf'), hbaContent);
    if (gateRules) await this.writeAtomically(join(this.configDir, 'gate-rules.json'), gateContent);
    if (gateTls) await this.writeAtomically(join(this.configDir, 'gate-tls.json'), gateTlsContent, 0o600);
    await this.writeAtomically(join(this.configDir, 'pgbouncer.ini'), iniContent);
    await this.writeAtomically(join(this.configDir, 'userlist.txt'), userlistContent);
    // Only once every file is written: a failed write is retried on the next pass.
    this.lastWritten = fingerprint;

    this.logger.log(`PgBouncer config written: ${projects.length} project(s)`);

    // The pooler still runs on the old files (a new project cannot connect yet): the next pass writes and asks again.
    if (!(await this.sendReload())) this.lastWritten = '';
  }

  /**
   * Replace a config file in one step.
   *
   * The files live on a volume shared with PgBouncer, and with more than one
   * API replica two processes can regenerate them at the same moment. A plain
   * write truncates the file first, so a RELOAD — or the other writer — could
   * read it half-written. Writing beside it and renaming over it is atomic on
   * the same filesystem: readers see the old file or the new one, never a mix.
   */
  private async writeAtomically(path: string, content: string, mode?: number): Promise<void> {
    const tmp = `${path}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
    // With a mode (private keys), the file never exists with wider permissions, not even for a moment.
    await writeFile(tmp, content, mode === undefined ? 'utf-8' : { encoding: 'utf-8', mode });
    if (mode !== undefined) await chmod(tmp, mode);
    await rename(tmp, path);
  }

  private buildIni(
    projects: PoolerProject[],
    tlsReady: boolean,
    dbClientLimits = false,
    serverTlsCa: string | null = null,
  ): string {
    const dbEntries = projects
      .map((p) => this.databaseLine(p, dbClientLimits, serverTlsCa))
      .filter((line): line is string => line !== null)
      .join('\n');

    // "allow" (default) = opportunistic: plaintext keeps working for existing
    // customers and internal services. "require" (PGBOUNCER_CLIENT_TLS_MODE)
    // refuses plaintext; set on the public Kubernetes endpoint. The API's own
    // admin-console connections then use TLS too (adminSsl), without checking
    // the certificate: it is the pod's own self-signed one on 127.0.0.1.
    const tlsMode = this.config.get<string>('pgbouncer.clientTlsMode') === 'require' ? 'require' : 'allow';
    const tlsLines = tlsReady
      ? `client_tls_sslmode = ${tlsMode}
client_tls_cert_file = ${join(this.configDir, 'server.crt')}
client_tls_key_file = ${join(this.configDir, 'server.key')}
`
      : '';

    return `[databases]
${dbEntries}

[pgbouncer]
listen_addr = 0.0.0.0
listen_port = 6432
${this.unixSocketLines()}${this.authLines()}auth_file = /etc/pgbouncer/userlist.txt
pool_mode = transaction
max_client_conn = ${this.intSetting('pgbouncer.maxClientConn', 1000)}
default_pool_size = ${this.intSetting('pgbouncer.defaultPoolSize', 20)}
min_pool_size = ${this.intSetting('pgbouncer.minPoolSize', 0)}
reserve_pool_size = ${this.intSetting('pgbouncer.reservePoolSize', 5)}
reserve_pool_timeout = 3
server_lifetime = 3600
server_idle_timeout = 600
log_connections = 1
log_disconnections = 1
log_pooler_errors = 1
admin_users = pgbouncer_admin
stats_users = pgbouncer_admin
ignore_startup_parameters = extra_float_digits,search_path
${this.serverResetLines()}${tlsLines}${serverTlsLines(serverTlsCa)}`;
  }

  /**
   * PGBOUNCER_SERVER_TLS_CA_FILE: the CA bundle the pooler verifies its servers with. PgBouncer has
   * one server TLS setting for every database (no per-database sslmode), so when it is set
   * `server_tls_sslmode = verify-full` applies to the shared host too: the bundle must hold the CA of
   * the shared cluster and the platform CA of the reserved instances (COMPUTE_SERVER_CA_SECRET).
   * Unset (the default): no line is written and the pooler keeps its default, as before. Only a plain
   * absolute path of a file that exists is written; a missing file would stop the pooler.
   */
  private serverTlsWarned = false;
  private async serverTlsCaFile(): Promise<string | null> {
    const path = String(this.config.get<string>('pgbouncer.serverTlsCaFile') ?? '').trim();
    if (!path) return null;
    const warn = (why: string) => {
      if (this.serverTlsWarned) return;
      this.serverTlsWarned = true;
      this.logger.warn(`PGBOUNCER_SERVER_TLS_CA_FILE ${JSON.stringify(path.slice(0, 120))} ${why}; server TLS lines not written`);
    };
    if (!/^\/[A-Za-z0-9_./-]*$/.test(path) || path.includes('..')) {
      warn('is not a plain absolute path');
      return null;
    }
    try {
      await access(path);
    } catch {
      warn('cannot be read');
      return null;
    }
    this.serverTlsWarned = false;
    return path;
  }

  /** PGBOUNCER_NETWORK_RESTRICTIONS: enforce each project's allowlist and TLS requirement. Off by default. */
  private networkRestrictionsOn(): boolean {
    return this.config.get<boolean>('pgbouncer.networkRestrictions') === true;
  }

  /** PGBOUNCER_GATE_RULES: write gate-rules.json for the database gate sidecar. Off by default. */
  private gateRulesOn(): boolean {
    return this.config.get<boolean>('pgbouncer.gateRules') === true;
  }

  /** Projects whose server key could not be decrypted, so the warning is logged once per process. */
  private readonly unreadableTlsKeys = new Set<string>();

  /** The host suffix while gate-tls.json is written: per-project database TLS on and the gate rules on. */
  private gateTlsSuffix(): string | null {
    if (!this.gateRulesOn()) return null;
    return readDbTlsSettings(this.config)?.suffix ?? null;
  }

  /** gate-tls.json: each project's server certificate and key, by host. Stable for the same certificates. */
  buildGateTlsText(projects: PoolerProject[], suffix: string): string {
    const file = buildGateTls(projects, {
      suffix,
      // Platform roles and databases never get a project host, whatever a project row says.
      deny: new DenyList({ roles: [this.config.get<string>('database.user')], databases: [this.config.get<string>('database.name')] }),
      decryptKey: (enc) => decryptRequired(enc),
      // The project id only: never the error text of a decryption, never key material.
      onError: (projectId) => {
        if (this.unreadableTlsKeys.has(projectId)) return;
        this.unreadableTlsKeys.add(projectId);
        this.logger.warn(`gate-tls.json: the server key of project ${projectId} could not be read; left out`);
      },
    });
    return JSON.stringify(file) + '\n';
  }

  /** gate-rules.json; stable for the same rules (no timestamp) so the reconcile pass does not rewrite it. */
  buildGateRulesText(projects: PoolerProject[]): string {
    const tlsRequiredEverywhere = this.config.get<string>('pgbouncer.clientTlsMode') === 'require';
    const file = buildGateRules(projects, { tlsRequiredEverywhere, now: new Date(0) });
    return JSON.stringify(file, null, 2) + '\n';
  }

  /**
   * PGBOUNCER_UNIX_SOCKET_DIR: the socket directory the database gate shares with the pooler. Unset: no line, as before.
   * Only an absolute path of plain characters is written.
   */
  private unixSocketWarned = false;
  private unixSocketLines(): string {
    const dir = String(this.config.get<string>('pgbouncer.unixSocketDir') ?? '').trim();
    if (!dir) return '';
    if (!/^\/[A-Za-z0-9_./-]*$/.test(dir) || dir.includes('..')) {
      if (this.unixSocketWarned) return '';
      this.unixSocketWarned = true;
      this.logger.warn(`PGBOUNCER_UNIX_SOCKET_DIR ${JSON.stringify(dir.slice(0, 80))} is not a plain absolute path; ignored`);
      return '';
    }
    return `unix_socket_dir = ${dir}\n`;
  }

  /** `auth_type = plain` as it has always been; with network restrictions on, hba rules choose the method. */
  private authLines(): string {
    if (!this.networkRestrictionsOn()) return 'auth_type = plain\n';
    return `auth_type = hba\nauth_hba_file = ${join(this.configDir, 'pgbouncer-hba.conf')}\n`;
  }

  /**
   * The pooler's access rules (first match wins). Every rule that lets someone in uses the `password`
   * method, which checks the cleartext password against userlist.txt exactly as `auth_type = plain` did,
   * so a client that passes the network checks authenticates the way it always has.
   *
   *  1. the platform's own sources (the API's pooler sidecar) reach every database, TLS or not;
   *  2. for each project with a rule: plaintext is refused when TLS is required (whether or not the address
   *     list is switched on), then, only while the address list is on, just the listed ranges may connect
   *     and everyone else is rejected;
   *  3. everyone else is unchanged.
   */
  buildHba(projects: PoolerProject[]): string {
    const platform = (this.config.get<string[]>('pgbouncer.platformCidrs') ?? ['127.0.0.0/8', '::1/128'])
      .filter((c) => /^[0-9a-fA-F:.]+\/\d{1,3}$/.test(c));
    const lines: string[] = ['# Generated by the platform API. Do not edit.', 'local all all password'];
    for (const c of platform) lines.push(`host all all ${c} password`);
    for (const p of projects) {
      const r = p.networkRestriction;
      // Only a database name made of safe characters can be written into the file.
      if (!r || !/^[A-Za-z0-9_]+$/.test(p.dbName)) continue;
      // `enabled` governs the address list only; the TLS requirement stands on its own.
      if (r.tlsRequired) lines.push(`hostnossl ${p.dbName} all all reject`);
      if (r.enabled && r.allowedCidrs.length > 0) {
        for (const c of r.allowedCidrs) {
          if (/^[0-9a-fA-F:.]+\/\d{1,3}$/.test(c)) lines.push(`host ${p.dbName} all ${c} password`);
        }
        lines.push(`host ${p.dbName} all all reject`);
      }
    }
    lines.push('host all all 0.0.0.0/0 password', 'host all all ::/0 password');
    return lines.join('\n') + '\n';
  }

  /**
   * PGBOUNCER_SERVER_RESET_QUERY, run whenever a server connection goes back to
   * the pool. In transaction mode PgBouncer skips the reset unless
   * `server_reset_query_always` is on, so a session-level SET from one client
   * (`SET default_transaction_read_only = on` from a psql one-liner, say) stays
   * on that backend and the next client sharing the owner's pool — an app, a
   * Keycloak — gets "cannot execute INSERT in a read-only transaction".
   * `RESET ALL` clears such settings without dropping prepared statements.
   * Unset (the default) leaves the ini exactly as before.
   */
  private serverResetLines(): string {
    const raw = this.config.get<string | undefined>('pgbouncer.serverResetQuery');
    if (raw == null || String(raw).trim() === '') return '';
    const query = normaliseServerResetQuery(raw);
    if (!query) {
      this.logger.warn(
        'PGBOUNCER_SERVER_RESET_QUERY ignored: only RESET / DISCARD / DEALLOCATE ALL / CLOSE ALL / ' +
          'UNLISTEN * / SELECT pg_advisory_unlock_all() statements are accepted',
      );
      return '';
    }
    return `server_reset_query = ${query}\nserver_reset_query_always = 1\n`;
  }

  /** Projects on a reserved instance left out of the ini because server TLS is not verified; warned once each. */
  private readonly unverifiedComputeWarned = new Set<string>();

  /**
   * One `[databases]` line; exactly the old line unless a cap applies to this project. A project on a
   * reserved compute instance goes to its own host, always with a pool that fits the instance; it is
   * left out (null) while the pooler cannot verify the instance's certificate, so its traffic never
   * crosses the network unverified.
   */
  private databaseLine(p: PoolerProject, dbClientLimits: boolean, serverTlsCa: string | null = null): string | null {
    const host = p.infrastructure?.pgContainerHost;
    if (host && isComputeClusterHost(host)) return this.computeDatabaseLine(p, host, dbClientLimits, serverTlsCa);
    const base = `${p.dbName} = host=${this.pgHost} port=${this.pgPort} dbname=${p.dbName}`;
    const limit = this.resolveDbConnectionLimit(p);
    if (limit === null) return base;
    // pool_size bounds each (user, database) pool — the owner and the read-only
    // companion each get one — and max_db_connections bounds the database as a
    // whole, so together they can never take more than `limit` backends.
    const clientCap = dbClientLimits
      ? ` max_db_client_connections=${limit * CLIENTS_PER_SERVER_CONNECTION}`
      : '';
    return `${base} pool_size=${limit} max_db_connections=${limit}${clientCap}`;
  }

  private computeDatabaseLine(p: PoolerProject, host: string, dbClientLimits: boolean, serverTlsCa: string | null): string | null {
    const key = p.id ?? p.dbName;
    // The same rule as computeClusterOf: the host must be this project's own cluster.
    let own = false;
    try {
      own = !!p.id && host.split('-rw.')[0] === clusterNameFor(p.id);
    } catch {
      own = false;
    }
    if (!own) {
      if (!this.unverifiedComputeWarned.has(`host:${key}`)) {
        this.unverifiedComputeWarned.add(`host:${key}`);
        this.logger.warn(`Pooler: ${p.dbName}: database host ${host} is not this project's compute instance; left out`);
      }
      return null;
    }
    if (!serverTlsCa) {
      if (!this.unverifiedComputeWarned.has(key)) {
        this.unverifiedComputeWarned.add(key);
        this.logger.warn(
          `Pooler: ${p.dbName} is on a reserved compute instance but PGBOUNCER_SERVER_TLS_CA_FILE is not set; left out until the pooler can verify the instance`,
        );
      }
      return null;
    }
    if (!/^[A-Za-z0-9_]+$/.test(p.dbName)) return null;
    const rawPort = Number(p.infrastructure?.pgContainerPort);
    const port = Number.isInteger(rawPort) && rawPort > 0 && rawPort < 65536 ? rawPort : 5432;
    const perPod = this.computePoolPerPod(p.computeTier);
    const limit = Math.min(this.resolveDbConnectionLimit(p) ?? perPod, perPod);
    const clientCap = dbClientLimits ? ` max_db_client_connections=${limit * CLIENTS_PER_SERVER_CONNECTION}` : '';
    return `${p.dbName} = host=${host} port=${port} dbname=${p.dbName} pool_size=${limit} max_db_connections=${limit}${clientCap}`;
  }

  /**
   * Backends one pooler pod may open to a reserved instance: the instance's max_connections, less
   * room for the platform (admin, health checks, the worker, superuser reserve), shared by every
   * pod that runs a pooler (COMPUTE_POOLER_PODS, default 4). An unknown size counts as the smallest.
   */
  computePoolPerPod(tier: string | null | undefined): number {
    const size = isDedicatedTier(tier) ? COMPUTE_SIZES[tier] : COMPUTE_SIZES.micro;
    const pods = Math.max(1, this.intSetting('pgbouncer.computePoolerPods', 4));
    return Math.max(1, Math.floor((size.maxConnections - COMPUTE_PLATFORM_CONNECTIONS) / pods));
  }

  private intSetting(key: string, fallback: number): number {
    const raw = this.config.get<number | string | undefined>(key);
    const n = typeof raw === 'string' ? parseInt(raw, 10) : raw;
    return typeof n === 'number' && Number.isFinite(n) ? n : fallback;
  }

  private ceiling(): number {
    return Math.max(1, this.intSetting('pgbouncer.maxDbConnectionsCeiling', 100));
  }

  /** PGBOUNCER_DEFAULT_MAX_DB_CONNECTIONS, or null when unset — no per-database cap. */
  private platformDefaultLimit(): number | null {
    const raw = this.config.get<number | string | undefined>('pgbouncer.defaultMaxDbConnections');
    if (raw == null || raw === '') return null;
    const n = typeof raw === 'string' ? parseInt(raw, 10) : raw;
    return Number.isFinite(n) ? n : null;
  }

  private clamp(value: number): number {
    return Math.min(Math.max(Math.trunc(value), 1), this.ceiling());
  }

  /** The highest per-database cap a project on the given plan may choose. */
  planCeiling(planMaxDbConnections: number | null | undefined): number {
    return planMaxDbConnections ?? this.ceiling();
  }

  /** Effective cap and where it comes from: project override, plan, platform default, or none. */
  describeDbConnectionLimit(p: {
    maxDbConnections?: number | null;
    planMaxDbConnections?: number | null;
  }): { effective: number | null; source: DbConnectionLimitSource } {
    const candidates: [number | null | undefined, DbConnectionLimitSource][] = [
      [p.maxDbConnections, 'project'],
      [p.planMaxDbConnections, 'plan'],
      [this.platformDefaultLimit(), 'platform'],
    ];
    for (const [raw, source] of candidates) {
      if (raw == null) continue;
      const n = Number(raw);
      if (!Number.isFinite(n)) continue;
      return { effective: this.clamp(n), source };
    }
    return { effective: null, source: 'none' };
  }

  resolveDbConnectionLimit(p: PoolerProject): number | null {
    return this.describeDbConnectionLimit({
      maxDbConnections: p.maxDbConnections,
      planMaxDbConnections: p.team?.subscription?.plan?.maxDbConnections,
    }).effective;
  }

  /** `SHOW VERSION` answers "PgBouncer 1.25.1"; only major.minor matter here. */
  static parsePgBouncerVersion(text: string): { major: number; minor: number } | null {
    const m = /(\d+)\.(\d+)/.exec(text || '');
    return m ? { major: Number(m[1]), minor: Number(m[2]) } : null;
  }

  /** max_db_client_connections exists since PgBouncer 1.24. */
  static supportsDbClientLimitsAt(v: { major: number; minor: number } | null): boolean {
    if (!v) return false;
    return v.major > 1 || (v.major === 1 && v.minor >= 24);
  }

  private dbClientLimitsSupported: boolean | null = null;

  /**
   * Whether to write max_db_client_connections. Off unless asked for, and even
   * then only once the pooler has confirmed a version that knows the key: an
   * unknown parameter is tolerated by RELOAD but refused at the next restart,
   * which would take external database access down for every tenant.
   */
  private async supportsDbClientLimits(): Promise<boolean> {
    if (!this.config.get<boolean>('pgbouncer.dbClientLimits')) return false;
    if (this.dbClientLimitsSupported !== null) return this.dbClientLimitsSupported;
    const version = await this.detectVersion();
    const ok = PgBouncerService.supportsDbClientLimitsAt(version);
    if (!ok) {
      this.logger.warn(
        `PgBouncer ${version ? `${version.major}.${version.minor}` : 'version unknown'}: per-database client limits need 1.24+, max_db_client_connections not written`,
      );
    }
    // A known version is final for this process; a failed check is retried next time.
    if (version) this.dbClientLimitsSupported = ok;
    return ok;
  }

  private async detectVersion(): Promise<{ major: number; minor: number } | null> {
    const pool = this.adminPool();
    try {
      const client = await pool.connect();
      try {
        const { rows } = await client.query('SHOW VERSION');
        const first = rows?.[0] ? Object.values(rows[0] as Record<string, unknown>)[0] : '';
        return PgBouncerService.parsePgBouncerVersion(String(first ?? ''));
      } finally {
        client.release();
      }
    } catch (err: any) {
      this.logger.warn(`PgBouncer version check failed: ${err.message}`);
      return null;
    } finally {
      await pool.end().catch(() => {});
    }
  }

  /**
   * The pooler's `SHOW CLIENTS` rows, read through the admin console. Throws when the
   * console is unreachable; the caller decides what that means.
   */
  async showClients(): Promise<Array<Record<string, unknown>>> {
    const pool = this.adminPool();
    try {
      const client = await pool.connect();
      try {
        const { rows } = await client.query('SHOW CLIENTS');
        return rows as Array<Record<string, unknown>>;
      } finally {
        client.release();
      }
    } finally {
      await pool.end().catch(() => {});
    }
  }

  /** A short-lived connection to the pooler's admin console. */
  private adminPool(): Pool {
    return new Pool({
      host: this.config.get<string>('pgbouncer.host') || 'pgbouncer',
      port: this.config.get<number>('pgbouncer.port') || 6432,
      database: 'pgbouncer',
      user: 'pgbouncer_admin',
      password: this.adminPassword,
      connectionTimeoutMillis: 5000,
      ...(this.config.get<string>('pgbouncer.clientTlsMode') === 'require'
        ? { ssl: { rejectUnauthorized: false } }
        : {}),
    });
  }

  /**
   * Ensure a self-signed TLS cert exists in the shared config volume so
   * PgBouncer can offer TLS to clients. Generated once with openssl (present
   * in the platform-api image); returns false on any failure so the caller
   * falls back to a plaintext-only config rather than a broken one.
   */
  private async ensureTlsCert(): Promise<boolean> {
    const certPath = join(this.configDir, 'server.crt');
    const keyPath = join(this.configDir, 'server.key');

    try {
      await access(certPath);
      await access(keyPath);
      return true;
    } catch {
      // Not present yet — generate below.
    }

    const cn = this.config.get<string>('pgbouncer.externalHost') || 'localhost';
    try {
      await execFileAsync('openssl', [
        'req', '-new', '-x509', '-nodes', '-days', '3650',
        '-keyout', keyPath,
        '-out', certPath,
        '-subj', `/CN=${cn}`,
      ]);
      // PgBouncer runs as a different user than platform-api in the shared
      // volume, so the key must be group/other-readable for it to load.
      await chmod(certPath, 0o644);
      await chmod(keyPath, 0o644);
      this.logger.log(`Generated self-signed TLS cert for PgBouncer (CN=${cn})`);
      return true;
    } catch (err: any) {
      this.logger.warn(
        `PgBouncer TLS cert generation failed; continuing without client TLS: ${err.message}`,
      );
      return false;
    }
  }

  /**
   * The pooler's admin password.
   *
   * This used to fall back to a literal that is published in this repository,
   * while the override was never passed through in any compose file — so the
   * published value was the live one. The pooler listens on 0.0.0.0 with
   * auth_type = plain and port 6432 is public, so that literal let a stranger
   * open the admin console and run SHOW, PAUSE, KILL or SHUTDOWN against every
   * tenant's connections.
   *
   * A random value is generated when none is configured rather than throwing,
   * so an existing self-hosted install keeps starting — but it is never a
   * value anyone can read. The same process writes the userlist and opens the
   * admin connection, so a generated password is consistent for both.
   */
  private readonly adminPassword: string = (() => {
    const configured = process.env.PGBOUNCER_ADMIN_PASSWORD;
    if (configured) return configured;
    const generated = randomBytes(24).toString('base64url');
    new Logger(PgBouncerService.name).warn(
      'PGBOUNCER_ADMIN_PASSWORD is not set — generated a random one for this process. Set it explicitly so the value survives a restart.',
    );
    return generated;
  })();

  private buildUserlist(projects: PoolerProject[]): string {
    const lines: string[] = [];
    // PgBouncer reads two quotes inside a quoted field as one literal quote. A password with a single
    // quote used to end the field early and swallow the next line (another tenant's entry, or
    // the admin entry), so every value is escaped, and a value that would break the line is left out.
    const q = (v: string) => '"' + String(v).replace(/"/g, '""') + '"';
    const safe = (v?: string | null): v is string => !!v && !/[\r\n\0]/.test(v);
    for (const p of projects) {
      if (safe(p.dbUser) && safe(p.dbPassword)) lines.push(`${q(p.dbUser)} ${q(p.dbPassword)}`);
      // The read-only companion logs in through the pooler too, so it needs its
      // own entry — only once both halves of the credential exist.
      if (safe(p.dbReadonlyUser) && safe(p.dbReadonlyPassword)) {
        lines.push(`${q(p.dbReadonlyUser)} ${q(p.dbReadonlyPassword)}`);
      }
      for (const r of p.extraRoles ?? []) {
        // Names are generated (kb_xr_<hex>) and passwords base64url, but a quote would
        // break the file, so anything else is left out rather than written.
        // The credential middleware decrypts only the project's own columns, not a nested
        // relation, so these arrive as `enc:v1:...` and must be decrypted here: written as
        // they are, the pooler would compare the client's password with the ciphertext and
        // refuse every login of an extra role (the role itself works on a direct connection).
        const password = decryptField(r.password);
        if (/^[a-z0-9_]{1,63}$/.test(r.roleName) && password && !/["\s]/.test(password)) {
          lines.push(`${q(r.roleName)} ${q(password)}`);
        }
      }
    }

    lines.push(`${q('pgbouncer_admin')} ${q(this.adminPassword)}`);

    return lines.join('\n') + '\n';
  }

  /** False when the pooler could not be told. */
  private async sendReload(): Promise<boolean> {
    const pool = this.adminPool();

    try {
      const client = await pool.connect();
      try {
        await client.query('RELOAD');
        this.logger.log('PgBouncer RELOAD sent via admin console');
        return true;
      } finally {
        client.release();
      }
    } catch (err: any) {
      this.logger.warn(`PgBouncer reload failed: ${err.message}`);
      return false;
    } finally {
      await pool.end().catch(() => {});
    }
  }
}
