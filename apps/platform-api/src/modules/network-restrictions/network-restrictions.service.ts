import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { readFile } from 'fs/promises';
import { join } from 'path';
import { PrismaService } from '../../prisma/prisma.service';
import { roleAllows } from '../teams/role-permissions';
import { PgBouncerService } from '../pgbouncer/pgbouncer.service';
import { ipInAny, MAX_ALLOWED_CIDRS, parseCidrList } from './cidr';
import { coded, codedBody } from '../../common/errors/coded';

/** Private, loopback, link-local and shared-address ranges: never a customer's public address. */
const PRIVATE_RANGES = ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '127.0.0.0/8', '169.254.0.0/16', '100.64.0.0/10'];

export interface NetworkRestrictionView {
  enabled: boolean;
  allowedCidrs: string[];
  tlsRequired: boolean;
  /**
   * The platform itself refuses unencrypted connections for every project (PGBOUNCER_CLIENT_TLS_MODE=require),
   * so the per-project TLS switch has no effect and the dashboard shows it as enforced.
   */
  tlsEnforcedByPlatform: boolean;
  maxCidrs: number;
  /** Whether the rules are applied at all (PGBOUNCER_NETWORK_RESTRICTIONS or PGBOUNCER_GATE_RULES). */
  enforced: boolean;
  /**
   * Whether the pooler is known to see real client addresses. Behind a shared load balancer or proxy
   * it sees the proxy's address, so an allowlist cannot tell clients apart: said plainly in the dashboard.
   * True only when the operator says so (PGBOUNCER_CLIENT_ADDRESSES_VERIFIED) and, where a database gate runs, the gate
   * itself reports that it requires a PROXY header from configured balancer addresses and enforces address lists.
   */
  clientAddressesVerified: boolean;
}

/**
 * Per-project network access to the database: an IP allowlist and, independent of it, a TLS requirement for
 * direct connections through the pooler. This service stores and validates the rules; the pooler applies them
 * only while PGBOUNCER_NETWORK_RESTRICTIONS is on, and the platform's own access never goes through them.
 */
@Injectable()
export class NetworkRestrictionsService {
  private readonly logger = new Logger(NetworkRestrictionsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly pooler: PgBouncerService,
  ) {}

  async get(projectId: string, userId: string): Promise<NetworkRestrictionView> {
    await this.access(projectId, userId, false);
    const row = await this.prisma.projectNetworkRestriction.findUnique({ where: { projectId } });
    return this.view(row, await this.addressesVerified());
  }

  async set(
    projectId: string,
    userId: string,
    body: { enabled?: unknown; allowedCidrs?: unknown; tlsRequired?: unknown; confirmLockout?: unknown },
    callerIp: string | null,
  ): Promise<NetworkRestrictionView> {
    await this.access(projectId, userId, true);
    if (typeof body?.enabled !== 'boolean') throw new BadRequestException('enabled must be true or false');
    if (body.tlsRequired !== undefined && typeof body.tlsRequired !== 'boolean') {
      throw new BadRequestException('tlsRequired must be true or false');
    }
    const parsed = parseCidrList(body.allowedCidrs ?? []);
    if (parsed.error) throw new BadRequestException(coded('NETWORK_CIDR_INVALID', `allowedCidrs: ${parsed.error}`, { reason: parsed.error, ...parsed.problem }));

    // An omitted tlsRequired keeps the stored value (the dashboard omits it while the platform enforces TLS).
    const tlsRequired =
      body.tlsRequired === undefined
        ? (await this.prisma.projectNetworkRestriction.findUnique({ where: { projectId }, select: { tlsRequired: true } }))?.tlsRequired ?? false
        : body.tlsRequired === true;

    // A list that would shut the person out of their own database is refused unless they say they mean it.
    if (body.enabled && parsed.cidrs.length > 0 && callerIp && !ipInAny(callerIp, parsed.cidrs) && body.confirmLockout !== true) {
      throw new BadRequestException(codedBody(
        ipInAny(callerIp, PRIVATE_RANGES)
          ? coded('NETWORK_ADDRESS_UNKNOWN', 'We could not read your public address: the request reached the platform through an internal proxy. Make sure your own public address (for example the one shown by "what is my IP") is in this list, or confirm that you want to lock yourself out.')
          : coded('NETWORK_WOULD_LOCK_OUT', `Your current address (${callerIp}) is not in this list. Add it, or confirm that you want to lock yourself out.`, { address: callerIp }),
        { statusCode: 400, error: 'would_lock_out' },
      ));
    }

    const row = await this.prisma.projectNetworkRestriction.upsert({
      where: { projectId },
      create: { projectId, enabled: body.enabled, allowedCidrs: parsed.cidrs, tlsRequired, updatedBy: userId },
      update: { enabled: body.enabled, allowedCidrs: parsed.cidrs, tlsRequired, updatedBy: userId },
    });
    this.logger.log(
      `network restriction for ${projectId} set by ${userId}: enabled=${row.enabled} ranges=${row.allowedCidrs.length} tls=${row.tlsRequired}`,
    );
    // Apply it now. A pooler that cannot be reloaded keeps its old rules; the periodic reconcile catches up.
    try {
      await this.pooler.regenerateConfig();
    } catch (err: any) {
      this.logger.warn(`pooler config not refreshed after a network restriction change: ${err?.message}`);
    }
    return this.view(row, await this.addressesVerified());
  }

  private verifiedCache: { at: number; value: boolean } | null = null;

  /**
   * PGBOUNCER_CLIENT_ADDRESSES_VERIFIED is the operator's word that the public ports reach the gate through a balancer
   * that sends PROXY headers. With the gate rules on (a gate runs in this pod) that is not enough: the gate's own
   * gate-status.json, fresh, must say that it requires a header, believes only configured balancer addresses and
   * enforces address lists on the pooled port. Otherwise the dashboard keeps saying the lists cannot tell clients apart.
   */
  async addressesVerified(now = Date.now()): Promise<boolean> {
    if (this.config.get<boolean>('pgbouncer.clientAddressesVerified') !== true) return false;
    if (this.config.get<boolean>('pgbouncer.gateRules') !== true) return true;
    if (this.verifiedCache && now - this.verifiedCache.at < 15_000) return this.verifiedCache.value;
    let value = false;
    try {
      const dir = this.config.get<string>('pgbouncer.configDir') || '/etc/pgbouncer';
      const status = JSON.parse(await readFile(join(dir, 'gate-status.json'), 'utf8'));
      const age = now - Date.parse(String(status?.updatedAt ?? ''));
      value =
        age >= 0 &&
        age < 5 * 60_000 &&
        status?.proxy?.required === true &&
        Number(status?.proxy?.trustedRanges) > 0 &&
        status?.pooled?.addressRules === 'enforce';
    } catch {
      value = false; // No status (no gate, or not yet): nothing is claimed.
    }
    this.verifiedCache = { at: now, value };
    return value;
  }

  private view(row: { enabled: boolean; allowedCidrs: string[]; tlsRequired: boolean } | null, addressesVerified: boolean): NetworkRestrictionView {
    return {
      enabled: row?.enabled ?? false,
      allowedCidrs: row?.allowedCidrs ?? [],
      tlsRequired: row?.tlsRequired ?? false,
      tlsEnforcedByPlatform: this.config.get<string>('pgbouncer.clientTlsMode') === 'require',
      maxCidrs: MAX_ALLOWED_CIDRS,
      // Either the pooler's own hba rules or the database gate in front of it (PGBOUNCER_GATE_RULES).
      enforced:
        this.config.get<boolean>('pgbouncer.networkRestrictions') === true || this.config.get<boolean>('pgbouncer.gateRules') === true,
      clientAddressesVerified: addressesVerified,
    };
  }

  private async access(projectId: string, userId: string, manage: boolean) {
    const project = await this.prisma.project.findFirst({
      where: { id: projectId, status: { not: 'DELETED' } },
      select: { teamId: true },
    });
    if (!project) throw new NotFoundException(coded('PROJECT_NOT_FOUND', 'Project not found'));
    const member = project.teamId
      ? await this.prisma.teamMember.findUnique({ where: { teamId_userId: { teamId: project.teamId, userId } } })
      : null;
    if (!member) throw new ForbiddenException(coded('NOT_PROJECT_TEAM_MEMBER', "Not a member of this project's team"));
    if (manage && !(await roleAllows(this.prisma, project.teamId, member.role, 'canResetDbPassword'))) {
      throw new ForbiddenException(coded('NETWORK_ROLE', 'Your role cannot change this project\'s network access (it needs the "Reset database password" permission)'));
    }
  }
}
