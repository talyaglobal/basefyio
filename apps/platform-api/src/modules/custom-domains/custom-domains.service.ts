import { randomBytes, randomUUID } from 'crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../prisma/prisma.service';
import { roleAllows } from '../teams/role-permissions';
import { checkDns, DnsLookups, publicResolver } from './dns-check';
import { DomainStatus, isDomainStatus, nextStatus } from './domain-state';
import { DomainKind, validateHostname, verificationRecordName, verificationRecordValue } from './hostname';
import { ManifestOptions, objectName, renderManifestText } from './manifests';
import { CUSTOM_DOMAIN_PLAN_MESSAGE, customDomainEntitlement } from './plan-gate';
import { DomainProvisioner, KubernetesProvisioner, ManualProvisioner } from './provisioner';
import { coded } from '../../common/errors/coded';
import { textCode, type TextCode } from '../../common/text-codes/text-codes';

export interface CustomDomainConfig {
  enabled: boolean;
  cnameTarget: string;
  platformSuffix: string;
  reservedZones: string[];
  maxPerProject: number;
  /** Names under the platform suffix one project may hold (they need no proof of ownership). Default 1. */
  platformPerProject?: number;
  /** Pilot grant: team ids that may add domains whatever their plan. */
  allowedTeams?: string[];
  /** Adds per project per 24 h (a user may add twice this many across projects). */
  addsPerDay?: number;
  provisioner: 'manual' | 'kubernetes';
  namespace: string;
  issuerKind: 'Issuer' | 'ClusterIssuer';
  issuerName: string;
  platformIssuer: string;
  serviceName: string;
  servicePort: number;
  reconcileSeconds: number;
  priceMonthlyCents: number;
}

export interface DnsRecordView {
  type: 'CNAME' | 'TXT';
  name: string;
  value: string;
  purpose: string;
}

export interface CustomDomainView {
  id: string;
  hostname: string;
  kind: DomainKind;
  status: DomainStatus;
  records: DnsRecordView[];
  lastCheck: { txt: boolean; route: boolean; detail?: string } | null;
  lastCheckedAt: string | null;
  lastError: string | null;
  /** What `lastError` says, for the dashboard's own text; null for the message of another program. */
  lastErrorCode: TextCode | null;
  verifiedAt: string | null;
  activatedAt: string | null;
  createdAt: string;
}

export interface CustomDomainsOverview {
  /** The deployment offers custom domains at all (CUSTOM_DOMAINS_ENABLED). */
  enabled: boolean;
  /** The team's plan includes them. */
  planAllows: boolean;
  planMessage: string | null;
  /** Whether a member with this role may add or remove domains. */
  canManage: boolean;
  cnameTarget: string;
  platformSuffix: string | null;
  maxPerProject: number;
  /** "manual": an operator finishes the certificate step, so a verified domain waits for them. */
  provisioner: 'manual' | 'kubernetes';
  /** Monthly price per domain in cents; null while it is not charged (the dashboard then shows no price). */
  priceMonthlyCents: number | null;
  domains: CustomDomainView[];
}

type Row = {
  id: string;
  projectId: string;
  hostname: string;
  kind: string;
  status: string;
  verificationToken: string;
  lastCheck: unknown;
  lastCheckedAt: Date | null;
  lastError: string | null;
  pendingSince?: Date | null;
  verifiedAt: Date | null;
  activatedAt: Date | null;
  createdAt: Date;
};

/** Who may change a project's domains: the same permission as its connection credentials. */
const MANAGE_PERMISSION = 'canResetDbPassword';

/** An unverified claim older than this no longer blocks another project from adding the hostname. */
export const STALE_CLAIM_HOURS = 24;
/** Verify presses closer together than this reuse the last DNS answer instead of asking again. */
export const VERIFY_COOLDOWN_MS = 10_000;
/** A cluster object younger than this is never swept: its row may be committing right now. */
export const ORPHAN_MIN_AGE_MS = 10 * 60_000;

/** Domains read at once by the background pass. */
const RECONCILE_PAGE = 200;

@Injectable()
export class CustomDomainsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(CustomDomainsService.name);
  private readonly cfg: CustomDomainConfig;
  private provisioner: DomainProvisioner;
  private dns: DnsLookups;
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly prisma: PrismaService,
    config: ConfigService,
  ) {
    this.cfg = (config.get<CustomDomainConfig>('customDomains') ?? { enabled: false }) as CustomDomainConfig;
    if (!this.cfg.cnameTarget) {
      try {
        this.cfg.cnameTarget = new URL(config.get<string>('publicApiUrl') || '').hostname.toLowerCase();
      } catch {
        this.cfg.cnameTarget = '';
      }
    }
    this.provisioner = this.cfg.provisioner === 'kubernetes' ? new KubernetesProvisioner(this.manifestOptions()) : new ManualProvisioner();
    this.dns = publicResolver();
  }

  /** Tests swap the network-facing parts. */
  useDependencies(deps: { dns?: DnsLookups; provisioner?: DomainProvisioner }): void {
    if (deps.dns) this.dns = deps.dns;
    if (deps.provisioner) this.provisioner = deps.provisioner;
  }

  onModuleInit(): void {
    const seconds = Number(this.cfg.reconcileSeconds || 0);
    if (!this.cfg.enabled || !(seconds > 0)) return;
    this.timer = setInterval(() => {
      this.reconcileAll().catch((err) => this.logger.warn(`custom domain reconcile skipped: ${err?.message ?? err}`));
    }, Math.max(60, seconds) * 1000);
    this.timer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  private manifestOptions(): ManifestOptions {
    return {
      namespace: this.cfg.namespace,
      serviceName: this.cfg.serviceName,
      servicePort: this.cfg.servicePort,
      issuerKind: this.cfg.issuerKind,
      issuerName: this.cfg.issuerName,
      platformIssuer: this.cfg.platformIssuer,
    };
  }

  private assertEnabled(): void {
    if (!this.cfg.enabled) throw new NotFoundException(coded('CUSTOM_DOMAIN_NOT_AVAILABLE', 'Custom domains are not available on this deployment'));
  }

  // ---------------------------------------------------------------- reads

  async overview(projectId: string, userId: string): Promise<CustomDomainsOverview> {
    const { teamId, canManage } = await this.access(projectId, userId, false);
    if (!this.cfg.enabled) {
      return {
        enabled: false,
        planAllows: false,
        planMessage: null,
        canManage: false,
        cnameTarget: '',
        platformSuffix: null,
        maxPerProject: 0,
        provisioner: this.cfg.provisioner ?? 'manual',
        priceMonthlyCents: null,
        domains: [],
      };
    }
    const planAllows = await this.teamPlanAllows(teamId);
    const rows = await this.prisma.projectCustomDomain.findMany({ where: { projectId }, orderBy: { createdAt: 'asc' } });
    return {
      enabled: true,
      planAllows,
      planMessage: planAllows ? null : CUSTOM_DOMAIN_PLAN_MESSAGE,
      canManage,
      cnameTarget: this.cfg.cnameTarget,
      platformSuffix: this.cfg.platformSuffix || null,
      maxPerProject: this.cfg.maxPerProject,
      provisioner: this.cfg.provisioner,
      priceMonthlyCents: this.cfg.priceMonthlyCents > 0 ? this.cfg.priceMonthlyCents : null,
      domains: rows.map((r) => this.view(r as Row)),
    };
  }

  // ---------------------------------------------------------------- writes

  async add(projectId: string, userId: string, body: { hostname?: unknown }): Promise<CustomDomainView> {
    this.assertEnabled();
    const { teamId } = await this.access(projectId, userId, true);
    if (!(await this.teamPlanAllows(teamId))) {
      throw new ForbiddenException({ statusCode: 403, code: 'CUSTOM_DOMAIN_PLAN_REQUIRED', message: CUSTOM_DOMAIN_PLAN_MESSAGE });
    }
    const parsed = validateHostname(body?.hostname, {
      reservedZones: this.reservedZones(),
      platformSuffix: this.cfg.platformSuffix || undefined,
    });
    if (!parsed.ok) throw new BadRequestException(parsed.refusal);

    const count = await this.prisma.projectCustomDomain.count({ where: { projectId } });
    if (count >= this.cfg.maxPerProject) {
      throw new BadRequestException(coded('CUSTOM_DOMAIN_LIMIT', `A project can have at most ${this.cfg.maxPerProject} custom domains.`, { max: this.cfg.maxPerProject }));
    }
    if (parsed.kind === 'platform') {
      // A platform name needs no proof of ownership, so a project holds only a few of them.
      const cap = Math.max(1, Number(this.cfg.platformPerProject) || 1);
      const held = await this.prisma.projectCustomDomain.count({ where: { projectId, kind: 'platform' } });
      if (held >= cap) {
        throw new BadRequestException(
          cap === 1
            ? coded('CUSTOM_DOMAIN_SUBDOMAIN_ONE', `A project can have one name under ${this.cfg.platformSuffix}. Remove the current one to choose another.`, { suffix: this.cfg.platformSuffix })
            : coded('CUSTOM_DOMAIN_SUBDOMAIN_LIMIT', `A project can have at most ${cap} names under ${this.cfg.platformSuffix}.`, { max: cap, suffix: this.cfg.platformSuffix }),
        );
      }
    }
    await this.assertAddRate(projectId, userId);
    const taken = (await this.prisma.projectCustomDomain.findUnique({ where: { hostname: parsed.hostname } })) as Row | null;
    if (taken && !(await this.releaseStaleClaim(taken, projectId))) {
      // Same answer whether the other owner is this project or another one's, so names cannot be probed.
      throw new ConflictException(coded('CUSTOM_DOMAIN_IN_USE', `${parsed.hostname} is already in use.`, { hostname: parsed.hostname }));
    }

    let row: Row;
    try {
      row = (await this.prisma.projectCustomDomain.create({
        data: {
          id: randomUUID(),
          projectId,
          hostname: parsed.hostname,
          kind: parsed.kind,
          status: 'pending_dns',
          verificationToken: randomBytes(18).toString('base64url'),
          createdBy: userId,
        },
      })) as Row;
    } catch (err: any) {
      if (err?.code === 'P2002') throw new ConflictException(coded('CUSTOM_DOMAIN_IN_USE', `${parsed.hostname} is already in use.`, { hostname: parsed.hostname }));
      throw err;
    }
    await this.audit(projectId, userId, 'custom_domain.add', row, `Custom domain ${row.hostname} added`);
    return this.view(row);
  }

  /** Check the DNS records now and move the domain as far as it can go. */
  async verify(projectId: string, userId: string, domainId: string): Promise<CustomDomainView> {
    this.assertEnabled();
    const { teamId } = await this.access(projectId, userId, true);
    let row = await this.find(projectId, domainId);
    if (row.status === 'failed') {
      const t = nextStatus('failed', { type: 'retry' })!;
      // A retry starts the waiting period again.
      row = (await this.prisma.projectCustomDomain.update({
        where: { id: row.id },
        data: { status: t.status, lastError: null, pendingSince: new Date() },
      })) as Row;
    }
    if (
      row.status === 'pending_dns' &&
      row.lastCheckedAt &&
      Date.now() - row.lastCheckedAt.getTime() < VERIFY_COOLDOWN_MS
    ) {
      // Pressed again within seconds: the DNS answer cannot have changed, so do not query again.
      return this.view(row);
    }
    const before = row.status;
    row = await this.advance(row, await this.teamPlanAllows(teamId));
    if (before !== row.status) {
      await this.audit(projectId, userId, `custom_domain.${row.status}`, row, `Custom domain ${row.hostname}: ${row.status}`);
    }
    return this.view(row);
  }

  async remove(projectId: string, userId: string, domainId: string): Promise<{ removed: true }> {
    this.assertEnabled();
    await this.access(projectId, userId, true);
    const row = await this.find(projectId, domainId);
    // Cluster objects first: a row deleted while its Ingress lives on would keep serving the name.
    await this.provisioner.remove(this.manifestInput(row));
    await this.prisma.projectCustomDomain.delete({ where: { id: row.id } });
    await this.audit(projectId, userId, 'custom_domain.remove', row, `Custom domain ${row.hostname} removed`);
    return { removed: true };
  }

  /** The Certificate and Ingress for an operator to apply by hand (manual provisioner). */
  async manifest(projectId: string, userId: string, domainId: string): Promise<{ yaml: string }> {
    this.assertEnabled();
    await this.access(projectId, userId, true);
    const row = await this.find(projectId, domainId);
    if (row.status === 'pending_dns' || row.status === 'failed') {
      throw new BadRequestException(coded('CUSTOM_DOMAIN_NOT_VERIFIED', 'The domain is not verified yet.'));
    }
    return { yaml: renderManifestText(this.manifestInput(row), this.manifestOptions()) };
  }

  // ---------------------------------------------------------------- engine

  /**
   * One step of the state machine for a row, repeated while it moves: DNS check, then the provisioner,
   * then the certificate. A provisioner error leaves the domain where it was with the error shown.
   */
  private async advance(row: Row, planAllows: boolean): Promise<Row> {
    for (let i = 0; i < 4; i++) {
      const status = isDomainStatus(row.status) ? row.status : 'pending_dns';
      if (status === 'pending_dns') {
        const check = await checkDns(this.dns, {
          hostname: row.hostname,
          token: row.verificationToken,
          target: this.cfg.cnameTarget,
          skipTxt: row.kind === 'platform',
        });
        const t = nextStatus(status, { type: 'dns_checked', check, now: new Date(), createdAt: row.pendingSince ?? row.createdAt })!;
        row = (await this.prisma.projectCustomDomain.update({
          where: { id: row.id },
          data: {
            status: t.status,
            lastError: t.error ?? null,
            lastCheck: check as any,
            lastCheckedAt: new Date(),
            ...(t.status === 'verified' ? { verifiedAt: new Date() } : {}),
          },
        })) as Row;
        if (t.status !== 'verified') return row;
        continue;
      }
      if (status === 'verified') {
        // The certificate is only requested while the plan still includes the add-on.
        if (!planAllows || this.provisioner.mode === 'manual') return row;
        try {
          await this.provisioner.apply(this.manifestInput(row));
        } catch (err: any) {
          return (await this.prisma.projectCustomDomain.update({
            where: { id: row.id },
            data: { lastError: `The certificate could not be requested yet: ${String(err?.message ?? err).slice(0, 300)}` },
          })) as Row;
        }
        const t = nextStatus(status, { type: 'provision_requested' })!;
        row = (await this.prisma.projectCustomDomain.update({ where: { id: row.id }, data: { status: t.status, lastError: null } })) as Row;
        continue;
      }
      if (status === 'issuing') {
        let state: Awaited<ReturnType<DomainProvisioner['certificate']>>;
        try {
          state = await this.provisioner.certificate(this.manifestInput(row));
        } catch (err: any) {
          return (await this.prisma.projectCustomDomain.update({
            where: { id: row.id },
            data: { lastError: String(err?.message ?? err).slice(0, 300) },
          })) as Row;
        }
        if (!state) return row;
        const t = nextStatus(status, { type: 'certificate', ...state })!;
        return (await this.prisma.projectCustomDomain.update({
          where: { id: row.id },
          data: {
            status: t.status,
            lastError: t.error ?? null,
            ...(t.status === 'active' ? { activatedAt: new Date() } : {}),
          },
        })) as Row;
      }
      return row;
    }
    return row;
  }

  /** Background pass over every domain that is still moving (CUSTOM_DOMAINS_RECONCILE_SECONDS). */
  async reconcileAll(): Promise<void> {
    // Page by page over all of them: a domain that waits for an operator never changes, so a fixed number of
    // the least recently changed ones would be the same rows on every pass and newer domains would never be checked.
    let after = '';
    for (;;) {
      const rows = (await this.prisma.projectCustomDomain.findMany({
        where: { status: { in: ['pending_dns', 'verified', 'issuing'] }, id: { gt: after } },
        take: RECONCILE_PAGE,
        orderBy: { id: 'asc' },
        include: { project: { select: { teamId: true } } },
      })) as Array<Row & { project: { teamId: string | null } }>;
      await this.advanceAll(rows);
      if (rows.length < RECONCILE_PAGE) break;
      after = rows[rows.length - 1].id;
    }
    try {
      await this.sweepOrphans();
    } catch (err: any) {
      this.logger.warn(`custom domain orphan sweep skipped: ${err?.message ?? err}`);
    }
  }

  private async advanceAll(rows: Array<Row & { project: { teamId: string | null } }>): Promise<void> {
    for (const r of rows) {
      try {
        const before = r.status;
        const after = await this.advance(r, await this.teamPlanAllows(r.project?.teamId ?? null));
        if (after.status !== before) {
          await this.audit(r.projectId, null, `custom_domain.${after.status}`, after, `Custom domain ${after.hostname}: ${after.status}`);
        }
      } catch (err: any) {
        this.logger.warn(`custom domain ${r.hostname} not advanced: ${err?.message ?? err}`);
      }
    }
  }

  /**
   * Delete cluster objects whose domain row no longer exists (a hard-deleted project cascades its rows away
   * without passing through remove()). The cluster is listed before the database is read, and young objects
   * are left alone, so an object whose row is being written at this moment is never taken.
   */
  async sweepOrphans(now = new Date()): Promise<string[]> {
    const p = this.provisioner;
    if (p.mode !== 'kubernetes' || !p.listManaged || !p.removeManaged) return [];
    const objects = await p.listManaged();
    if (!objects.length) return [];
    const ids = await this.prisma.projectCustomDomain.findMany({ select: { id: true } });
    const keep = new Set(ids.map((r: { id: string }) => objectName(r.id)));
    const removed: string[] = [];
    for (const o of objects) {
      if (keep.has(o.name)) continue;
      if (!o.createdAt || now.getTime() - o.createdAt.getTime() < ORPHAN_MIN_AGE_MS) continue;
      await p.removeManaged(o);
      removed.push(`${o.kind}/${o.name}`);
    }
    if (removed.length) this.logger.log(`custom domain orphan sweep removed ${removed.join(', ')}`);
    return removed;
  }

  /** The project a hostname is bound to, or null; only verified domains count. Used by the API-key guard. */
  async projectForHost(host: string): Promise<string | null> {
    if (!this.cfg.enabled || !host) return null;
    const h = host.toLowerCase().replace(/:\d+$/, '').replace(/\.$/, '');
    const cached = this.hostCache.get(h);
    if (cached && Date.now() - cached.at < 60_000) return cached.projectId;
    const row = await this.prisma.projectCustomDomain.findUnique({
      where: { hostname: h },
      select: { projectId: true, status: true, verifiedAt: true },
    });
    // Bound from the moment ownership was proven: an Ingress can exist from then on (issuing, a manual apply,
    // a failed renewal), and on it only the owning project's keys may work. An unverified claim never routes.
    const projectId = row && (row.verifiedAt || row.status === 'active') ? row.projectId : null;
    if (this.hostCache.size > 5000) this.hostCache.clear();
    this.hostCache.set(h, { projectId, at: Date.now() });
    return projectId;
  }

  private readonly hostCache = new Map<string, { projectId: string | null; at: number }>();

  // ---------------------------------------------------------------- helpers

  /**
   * At most `addsPerDay` adds per project and twice that per user in 24 hours. Counted from the audit log,
   * so every replica sees the same count and removing a domain does not give the add back.
   */
  private async assertAddRate(projectId: string, userId: string): Promise<void> {
    const perProject = Math.max(1, Number(this.cfg.addsPerDay) || 10);
    const since = new Date(Date.now() - 24 * 3600 * 1000);
    const base = { action: 'custom_domain.add', resourceType: 'custom_domain', createdAt: { gte: since } };
    const [forProject, forUser] = await Promise.all([
      this.prisma.auditLog.count({ where: { ...base, metadataJson: { path: ['projectId'], equals: projectId } } }),
      this.prisma.auditLog.count({ where: { ...base, actorUserId: userId } }),
    ]);
    if (forProject >= perProject || forUser >= perProject * 2) {
      throw new HttpException(
        {
          statusCode: HttpStatus.TOO_MANY_REQUESTS,
          code: 'CUSTOM_DOMAIN_RATE_LIMITED',
          message: 'Too many custom domains were added in the last 24 hours. Try again tomorrow.',
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }

  /**
   * A hostname held by another project's claim that never proved ownership (still waiting for DNS after
   * STALE_CLAIM_HOURS, or failed before verification) must not block the real owner forever. The claim is
   * checked once more; only if its records still do not verify is it released. Returns whether it was.
   */
  private async releaseStaleClaim(taken: Row, projectId: string): Promise<boolean> {
    if (taken.projectId === projectId || taken.verifiedAt) return false;
    if (taken.status !== 'pending_dns' && taken.status !== 'failed') return false;
    const since = (taken.pendingSince ?? taken.createdAt).getTime();
    if (taken.status === 'pending_dns' && Date.now() - since < STALE_CLAIM_HOURS * 3600 * 1000) return false;
    const check = await checkDns(this.dns, {
      hostname: taken.hostname,
      token: taken.verificationToken,
      target: this.cfg.cnameTarget,
      skipTxt: taken.kind === 'platform',
    });
    if (check.txt && check.route) return false;
    // Never verified means no cluster object was ever created for it (apply only runs after verification).
    const gone = await this.prisma.projectCustomDomain.deleteMany({ where: { id: taken.id, verifiedAt: null } });
    if (!gone.count) return false;
    await this.audit(taken.projectId, null, 'custom_domain.released', taken, `Custom domain ${taken.hostname} released: it was never verified`);
    return true;
  }

  private reservedZones(): string[] {
    const zones = new Set(this.cfg.reservedZones ?? []);
    if (this.cfg.cnameTarget) zones.add(this.cfg.cnameTarget);
    return [...zones];
  }

  private manifestInput(row: Row) {
    return { id: row.id, hostname: row.hostname, kind: (row.kind === 'platform' ? 'platform' : 'custom') as DomainKind, projectId: row.projectId };
  }

  private async find(projectId: string, domainId: string): Promise<Row> {
    const row = await this.prisma.projectCustomDomain.findFirst({ where: { id: domainId, projectId } });
    if (!row) throw new NotFoundException(coded('CUSTOM_DOMAIN_NOT_FOUND', 'Domain not found'));
    return row as Row;
  }

  records(row: Pick<Row, 'hostname' | 'kind' | 'verificationToken'>): DnsRecordView[] {
    const out: DnsRecordView[] = [
      {
        type: 'CNAME',
        name: row.hostname,
        value: this.cfg.cnameTarget,
        purpose: 'Sends traffic for this hostname to the platform.',
      },
    ];
    if (row.kind !== 'platform') {
      out.push({
        type: 'TXT',
        name: verificationRecordName(row.hostname),
        value: verificationRecordValue(row.verificationToken),
        purpose: 'Proves that you control this hostname. Keep it while the domain is in use.',
      });
    }
    return out;
  }

  private view(r: Row): CustomDomainView {
    const kind: DomainKind = r.kind === 'platform' ? 'platform' : 'custom';
    return {
      id: r.id,
      hostname: r.hostname,
      kind,
      status: isDomainStatus(r.status) ? r.status : 'pending_dns',
      // A platform name needs no records from the customer: the platform's wildcard record covers it.
      records: kind === 'platform' ? [] : this.records(r),
      lastCheck: (r.lastCheck as any) ?? null,
      lastCheckedAt: r.lastCheckedAt?.toISOString() ?? null,
      lastError: r.lastError,
      lastErrorCode: textCode(r.lastError),
      verifiedAt: r.verifiedAt?.toISOString() ?? null,
      activatedAt: r.activatedAt?.toISOString() ?? null,
      createdAt: r.createdAt.toISOString(),
    };
  }

  private async teamPlanAllows(teamId: string | null): Promise<boolean> {
    if (!teamId) return false;
    const sub = await this.prisma.subscription.findUnique({
      where: { teamId },
      select: { plan: { select: { name: true, priceMonthly: true, features: true } } },
    });
    return customDomainEntitlement({ teamId, plan: sub?.plan ?? null, allowedTeams: this.cfg.allowedTeams ?? [] }).allowed;
  }

  private async access(projectId: string, userId: string, manage: boolean): Promise<{ teamId: string | null; canManage: boolean }> {
    const project = await this.prisma.project.findFirst({
      where: { id: projectId, status: { not: 'DELETED' } },
      select: { teamId: true },
    });
    if (!project) throw new NotFoundException(coded('PROJECT_NOT_FOUND', 'Project not found'));
    const member = project.teamId
      ? await this.prisma.teamMember.findUnique({ where: { teamId_userId: { teamId: project.teamId, userId } } })
      : null;
    if (!member) throw new ForbiddenException(coded('NOT_PROJECT_TEAM_MEMBER', "Not a member of this project's team"));
    const canManage = await roleAllows(this.prisma, project.teamId, member.role, MANAGE_PERMISSION as any);
    if (manage && !canManage) {
      throw new ForbiddenException(coded('CUSTOM_DOMAIN_ROLE', 'Your role cannot change this project\'s domains (it needs the "Reset database password" permission)'));
    }
    return { teamId: project.teamId, canManage };
  }

  /** One row in the platform audit log and one in the project's activity feed. Never blocks the change. */
  private async audit(projectId: string, userId: string | null, action: string, row: Row, title: string): Promise<void> {
    const details = { hostname: row.hostname, kind: row.kind, status: row.status, domainId: row.id };
    try {
      await this.prisma.auditLog.create({
        data: {
          traceId: randomUUID(),
          actorUserId: userId ?? 'system:custom-domains',
          actorRole: userId ? 'USER' : 'SYSTEM',
          action,
          resourceType: 'custom_domain',
          resourceId: row.id,
          severity: action === 'custom_domain.remove' || action === 'custom_domain.add' ? 'MEDIUM' : 'LOW',
          success: true,
          afterJson: { audit: 'basefyio.custom_domain', projectId, ...details },
          metadataJson: { projectId },
        },
      });
      await this.prisma.projectActivityLog.create({
        data: { projectId, userId, kind: 'custom_domain', title, metadata: details },
      });
    } catch (err: any) {
      this.logger.warn(`custom domain audit not written (${action} ${row.hostname}): ${err?.message ?? err}`);
    }
  }
}
