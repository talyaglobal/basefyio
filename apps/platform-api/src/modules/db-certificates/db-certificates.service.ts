import { ForbiddenException, Injectable, Logger, NotFoundException, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron } from '@nestjs/schedule';
import { readFile } from 'fs/promises';
import { join } from 'path';
import { decryptRequired, encryptRequired } from '../../common/crypto/field-crypto';
import { PrismaService } from '../../prisma/prisma.service';
import { CronLeaderService } from '../cluster/cron-leader.service';
import { PgBouncerService } from '../pgbouncer/pgbouncer.service';
import { PlatformAlertsService } from '../platform-alerts/platform-alerts.service';
import { generateProjectCa, issueServerCertificate, OpensslOptions } from './db-cert-openssl';
import { DB_TLS_ROOT_CERT_FILE, DbTlsSettings, projectDbHost, readDbTlsSettings } from './db-tls-settings';
import { coded } from '../../common/errors/coded';

const DAY_MS = 24 * 60 * 60 * 1000;
/** A server certificate is reissued this long before it ends, under the same CA. */
export const RENEW_BEFORE_DAYS = 30;
/** Less than this left on any server certificate raises a critical alert. */
export const ALERT_BEFORE_DAYS = 14;
/** At most this many renewals per daily pass. */
const RENEW_BATCH = 200;

export const ALERT_RENEWAL_FAILED = 'db_tls_renewal_failed';
export const ALERT_EXPIRING = 'db_tls_certificate_expiring';
export const ALERT_DIRECT_UNAVAILABLE = 'db_direct_unavailable';

/** What the dashboard's Database TLS card and the Connection page read. Never a key. */
export interface DatabaseTlsStatus {
  enabled: boolean;
  available: boolean;
  host: string | null;
  caFingerprintSha256: string | null;
  caExpiresAt: string | null;
  serverCertificateExpiresAt: string | null;
  caDownloadUrl: string | null;
  rootCertFile: string;
  /**
   * `maxConnections`: signed-in direct sessions this project may hold at once (the gate's per-project cap; only
   * the pod on PostgreSQL's node accepts direct sessions, so it is the project's limit). Null while off.
   */
  direct: { available: boolean; port: number | null; maxConnections: number | null };
  verifiedPooler: { available: boolean; port: number | null };
}

type CertRow = {
  projectId: string;
  host: string;
  caCertPem: string;
  caKeyEnc: string;
  caFingerprint: string;
  caExpiresAt: Date;
  leafCertPem: string;
  leafKeyEnc: string;
  leafIssuedAt: Date;
  leafExpiresAt: Date;
};

/**
 * Per-project database TLS (plan db-tls-ca, stage 2): each project gets its own CA, limited to
 * `<projectId>.<DB_TLS_HOST_SUFFIX>`, and a server certificate for that host which the database gate serves.
 *
 * - New projects are issued at creation, off the request path; a failure never fails the creation.
 * - Existing ACTIVE projects are backfilled in bounded batches every 10 minutes (cron leader only).
 * - Server certificates are renewed daily once they have less than 30 days left, under the same CA, so a
 *   customer's pinned CA keeps working. A failed renewal or less than 14 days left raises a critical alert.
 * - Exactly one CA per project: the row's primary key is the project id, so of two concurrent issuers one
 *   insert wins and the other reads the winner's row.
 *
 * With DB_TLS_HOST_SUFFIX unset nothing here does anything and the routes answer 404 or "off".
 */
@Injectable()
export class DbCertificatesService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(DbCertificatesService.name);
  private readonly inflight = new Map<string, Promise<CertRow | null>>();
  private readonly hostMismatchLogged = new Set<string>();
  private backfillRunning = false;
  private renewRunning = false;
  private gateTimer?: NodeJS.Timeout;
  /** Overridable in tests (the binary and timeouts). */
  opensslOptions: OpensslOptions = {};

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly pooler: PgBouncerService,
    @Optional() private readonly leader?: CronLeaderService,
    @Optional() private readonly alerts?: PlatformAlertsService,
  ) {}

  settings(): DbTlsSettings | null {
    return readDbTlsSettings(this.config);
  }

  onModuleInit(): void {
    const s = this.settings();
    if (!s) return;
    this.logger.log(`Per-project database TLS on for *.${s.suffix} (direct ${s.directLive ? 'advertised' : 'not advertised'})`);
    // Every replica watches its own gate sidecar: a direct listener that cannot take connections is an alert.
    if (s.directLive) {
      this.gateTimer = setInterval(() => void this.checkGateStatus(), 5 * 60_000);
      this.gateTimer.unref?.();
    }
  }

  onModuleDestroy(): void {
    if (this.gateTimer) clearInterval(this.gateTimer);
  }

  /**
   * The project's certificate row, issuing it first when there is none. Null while the feature is off, for an
   * unknown or deleted project, or when the project id cannot be a host label.
   */
  ensure(projectId: string): Promise<CertRow | null> {
    const running = this.inflight.get(projectId);
    if (running) return running;
    const p = this.issueIfMissing(projectId).finally(() => this.inflight.delete(projectId));
    this.inflight.set(projectId, p);
    return p;
  }

  /** Issue for a new project without making its creation wait for it or fail with it. */
  issueInBackground(projectId: string): void {
    if (!this.settings()) return;
    void this.ensure(projectId)
      .then((row) => (row ? this.refreshGate() : undefined))
      .catch((err) => this.logger.warn(`Database TLS certificate for project ${projectId} not issued yet (the backfill retries): ${err?.message ?? err}`));
  }

  private async issueIfMissing(projectId: string): Promise<CertRow | null> {
    const s = this.settings();
    if (!s) return null;
    const host = projectDbHost(projectId, s.suffix);
    if (!host) return null;
    const existing = await this.prisma.projectDbCertificate.findUnique({ where: { projectId } });
    if (existing) {
      this.noteHostMismatch(existing, host);
      return existing;
    }
    const project = await this.prisma.project.findFirst({ where: { id: projectId, status: { not: 'DELETED' } }, select: { id: true } });
    if (!project) return null;

    const ca = await generateProjectCa(host, projectId, this.opensslOptions);
    const leaf = await issueServerCertificate(host, ca, this.opensslOptions);
    try {
      const row = await this.prisma.projectDbCertificate.create({
        data: {
          projectId,
          host,
          caCertPem: ca.certPem,
          caKeyEnc: encryptRequired(ca.keyPem),
          caFingerprint: ca.fingerprint,
          caExpiresAt: ca.expiresAt,
          leafCertPem: leaf.certPem,
          leafKeyEnc: encryptRequired(leaf.keyPem),
          leafIssuedAt: leaf.issuedAt,
          leafExpiresAt: leaf.expiresAt,
        },
      });
      this.logger.log(`Database TLS CA issued for project ${projectId} (${ca.fingerprint})`);
      return row;
    } catch (err: any) {
      // Another replica issued first: theirs is the project's CA, ours is discarded unused.
      if (err?.code === 'P2002') return this.prisma.projectDbCertificate.findUnique({ where: { projectId } });
      // The project was deleted meanwhile.
      if (err?.code === 'P2003') return null;
      throw err;
    }
  }

  private noteHostMismatch(row: { projectId: string; host: string }, expected: string): void {
    if (row.host === expected || this.hostMismatchLogged.has(row.projectId)) return;
    this.hostMismatchLogged.add(row.projectId);
    // The CA's name constraint is bound to the old host: replacing it changes what customers pinned, so it is an
    // operator decision, never automatic.
    this.logger.warn(`Database TLS certificate of project ${row.projectId} is for ${row.host}, not ${expected}; it is not served`);
  }

  /** Rewrite gate-tls.json on this replica; the others follow on their reconcile pass. */
  private async refreshGate(): Promise<void> {
    try {
      await this.pooler.regenerateConfig({ onlyIfChanged: true });
    } catch (err: any) {
      this.logger.warn(`gate-tls.json not refreshed: ${err?.message ?? err}`);
    }
  }

  private isLeader(): boolean {
    return this.leader ? this.leader.isLeader() : true;
  }

  @Cron('*/10 * * * *')
  async backfillTick(): Promise<void> {
    if (!this.settings() || !this.isLeader() || this.backfillRunning) return;
    this.backfillRunning = true;
    try {
      await this.backfill();
    } catch (err: any) {
      this.logger.warn(`Database TLS backfill pass failed: ${err?.message ?? err}`);
    } finally {
      this.backfillRunning = false;
    }
  }

  /** One bounded pass over ACTIVE projects without a certificate, oldest first. Returns how many were issued. */
  async backfill(): Promise<number> {
    const s = this.settings();
    if (!s) return 0;
    const missing = await this.prisma.project.findMany({
      where: { status: 'ACTIVE', dbCertificate: { is: null } },
      select: { id: true },
      orderBy: { createdAt: 'asc' },
      take: s.backfillBatch,
    });
    let issued = 0;
    for (const { id } of missing) {
      try {
        if (await this.ensure(id)) issued++;
      } catch (err: any) {
        this.logger.warn(`Database TLS backfill: project ${id} not issued: ${err?.message ?? err}`);
      }
    }
    if (issued > 0) {
      this.logger.log(`Database TLS backfill: ${issued} project(s) issued`);
      await this.refreshGate();
    }
    return issued;
  }

  @Cron('20 3 * * *')
  async renewTick(): Promise<void> {
    if (!this.settings() || !this.isLeader() || this.renewRunning) return;
    this.renewRunning = true;
    try {
      await this.renewAndCheck();
    } catch (err: any) {
      this.logger.warn(`Database TLS renewal pass failed: ${err?.message ?? err}`);
      await this.alerts?.raise({
        kind: ALERT_RENEWAL_FAILED,
        severity: 'critical',
        title: 'Database TLS: the certificate renewal pass failed',
        detail: `The daily renewal could not run: ${err?.message ?? err}. Server certificates that end are not replaced.`,
      });
    } finally {
      this.renewRunning = false;
    }
  }

  /** Renew what is due, then alert on failures and on anything with less than 14 days left. */
  async renewAndCheck(now = new Date()): Promise<{ renewed: number; failed: string[]; expiring: number }> {
    const s = this.settings();
    if (!s) return { renewed: 0, failed: [], expiring: 0 };
    const due: CertRow[] = await this.prisma.projectDbCertificate.findMany({
      // Only rows for the current suffix: rows left from another suffix are never renewed, and must not fill the batch.
      where: {
        host: { endsWith: `.${s.suffix}` },
        leafExpiresAt: { lt: new Date(now.getTime() + RENEW_BEFORE_DAYS * DAY_MS) },
        project: { status: { not: 'DELETED' } },
      },
      orderBy: { leafExpiresAt: 'asc' },
      take: RENEW_BATCH,
    });
    let renewed = 0;
    const failed: string[] = [];
    for (const row of due) {
      const host = projectDbHost(row.projectId, s.suffix);
      if (row.host !== host) {
        this.noteHostMismatch(row, host ?? '');
        continue;
      }
      try {
        const caKeyPem = decryptRequired(row.caKeyEnc);
        const leaf = await issueServerCertificate(row.host, { certPem: row.caCertPem, keyPem: caKeyPem }, { ...this.opensslOptions, now });
        // Only over the certificate this pass read: a concurrent renewal is not overwritten by an older one.
        const out = await this.prisma.projectDbCertificate.updateMany({
          where: { projectId: row.projectId, leafExpiresAt: row.leafExpiresAt },
          data: { leafCertPem: leaf.certPem, leafKeyEnc: encryptRequired(leaf.keyPem), leafIssuedAt: leaf.issuedAt, leafExpiresAt: leaf.expiresAt },
        });
        if (out.count > 0) renewed++;
      } catch (err: any) {
        failed.push(row.projectId);
        this.logger.warn(`Database TLS renewal failed for project ${row.projectId}: ${err?.message ?? err}`);
      }
    }
    if (renewed > 0) {
      this.logger.log(`Database TLS: ${renewed} server certificate(s) renewed`);
      await this.refreshGate();
    }

    const expiring = await this.prisma.projectDbCertificate.count({
      where: {
        host: { endsWith: `.${s.suffix}` },
        leafExpiresAt: { lt: new Date(now.getTime() + ALERT_BEFORE_DAYS * DAY_MS) },
        project: { status: { not: 'DELETED' } },
      },
    });
    if (failed.length > 0) {
      await this.alerts?.raise({
        kind: ALERT_RENEWAL_FAILED,
        severity: 'critical',
        title: `Database TLS: server certificate renewal failed for ${failed.length} project(s)`,
        detail: 'The daily pass retries. Check the API log for "Database TLS renewal failed" (DB_CRED_ENC_KEY, openssl).',
        metadata: { projectIds: failed.slice(0, 20) },
      });
    } else {
      await this.alerts?.resolve(ALERT_RENEWAL_FAILED);
    }
    if (expiring > 0) {
      await this.alerts?.raise({
        kind: ALERT_EXPIRING,
        severity: 'critical',
        title: `Database TLS: ${expiring} server certificate(s) end within ${ALERT_BEFORE_DAYS} days`,
        detail: 'Verified database connections to these projects will fail when the certificate ends. Renewal runs daily at 03:20.',
        metadata: { count: expiring },
      });
    } else {
      await this.alerts?.resolve(ALERT_EXPIRING);
    }
    return { renewed, failed, expiring };
  }

  /**
   * The gate sidecar writes gate-status.json; a direct listener that refuses new sessions (PostgreSQL on another
   * node, or the check cannot run) is an alert while direct connections are advertised.
   */
  async checkGateStatus(now = Date.now()): Promise<void> {
    const dir = this.config.get<string>('pgbouncer.configDir') || '/etc/pgbouncer';
    let status: any;
    try {
      status = JSON.parse(await readFile(join(dir, 'gate-status.json'), 'utf8'));
    } catch {
      return; // No gate in this pod (or not yet): nothing to say.
    }
    const d = status?.direct;
    // `configured`: the direct listener exists in this pod (older gates wrote only `listening`).
    if (!d || (d.configured ?? d.listening) !== true) return;
    const age = now - Date.parse(String(status.updatedAt ?? ''));
    const stale = !(age >= 0 && age < 5 * 60_000);
    if (d.acceptingNew === true && !stale) {
      await this.alerts?.resolve(ALERT_DIRECT_UNAVAILABLE);
      return;
    }
    // A pod off PostgreSQL's node passes direct connections on to a gate on that node (or, with an older gate,
    // closes its port); the pod on that node serves. That is only worth an alert when this pod knows no such gate
    // (`peers` 0), or when the check cannot answer (not configured, failing, stale).
    const lonely = !stale && d.sameNode === false && d.peerPort && d.peers === 0;
    if (!stale && d.sameNode === false && !lonely) return;
    await this.alerts?.raise({
      kind: ALERT_DIRECT_UNAVAILABLE,
      severity: 'warning',
      title: 'Direct database connections are refused by the gate',
      detail: stale
        ? 'The gate has not reported for more than 5 minutes.'
        : lonely
          ? "This pod is not on PostgreSQL's node and knows no gate on that node to pass direct connections to; they are closed. Pooled connections are unaffected."
          : `New direct sessions are refused: ${String(d.reason ?? 'unknown reason').slice(0, 300)}. Pooled connections are unaffected.`,
    });
  }

  /** The CA certificate (PEM) for the public download, or 404. Nothing else of the row leaves. */
  async publicCaCertificate(projectId: string): Promise<string> {
    const s = this.settings();
    if (!s || !/^[A-Za-z0-9-]{1,64}$/.test(projectId ?? '')) throw new NotFoundException('Not found');
    const row = await this.prisma.projectDbCertificate.findFirst({
      where: { projectId, project: { status: { not: 'DELETED' } } },
      select: { caCertPem: true, host: true },
    });
    if (!row || row.host !== projectDbHost(projectId, s.suffix)) throw new NotFoundException('Not found');
    return row.caCertPem;
  }

  /** The Database TLS card: any member of the project's team. */
  async status(projectId: string, userId: string): Promise<DatabaseTlsStatus> {
    const project = await this.prisma.project.findFirst({
      where: { id: projectId, status: { not: 'DELETED' } },
      select: { teamId: true, infrastructure: { select: { id: true } } },
    });
    if (!project) throw new NotFoundException(coded('PROJECT_NOT_FOUND', 'Project not found'));
    const member = project.teamId
      ? await this.prisma.teamMember.findUnique({ where: { teamId_userId: { teamId: project.teamId, userId } }, select: { role: true } })
      : null;
    if (!member) throw new ForbiddenException(coded('NOT_PROJECT_TEAM_MEMBER', "Not a member of this project's team"));

    const s = this.settings();
    const off: DatabaseTlsStatus = {
      enabled: false,
      available: false,
      host: null,
      caFingerprintSha256: null,
      caExpiresAt: null,
      serverCertificateExpiresAt: null,
      caDownloadUrl: null,
      rootCertFile: DB_TLS_ROOT_CERT_FILE,
      direct: { available: false, port: null, maxConnections: null },
      verifiedPooler: { available: false, port: null },
    };
    if (!s) return off;
    const host = projectDbHost(projectId, s.suffix);
    const row = await this.prisma.projectDbCertificate.findUnique({
      where: { projectId },
      select: { host: true, caFingerprint: true, caExpiresAt: true, leafExpiresAt: true },
    });
    const ready = !!row && !!host && row.host === host;
    const dedicated = !!(project as { infrastructure?: unknown }).infrastructure;
    const base = (this.config.get<string>('publicApiUrl') || 'http://localhost:4000').replace(/\/+$/, '');
    return {
      enabled: true,
      available: ready,
      host,
      caFingerprintSha256: ready ? row!.caFingerprint : null,
      caExpiresAt: ready ? row!.caExpiresAt.toISOString() : null,
      serverCertificateExpiresAt: ready ? row!.leafExpiresAt.toISOString() : null,
      caDownloadUrl: ready ? `${base}/api/public/projects/${encodeURIComponent(projectId)}/database-ca.crt` : null,
      rootCertFile: DB_TLS_ROOT_CERT_FILE,
      // A project on a dedicated database is not behind the gate: no verified endpoint is advertised for it.
      direct: { available: ready && !dedicated && s.directLive, port: s.directPort, maxConnections: s.directMaxPerProject },
      verifiedPooler: { available: ready && !dedicated && s.poolerSniLive, port: s.poolerPort },
    };
  }
}
