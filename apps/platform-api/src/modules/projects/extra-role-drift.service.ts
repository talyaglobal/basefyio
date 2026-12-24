import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { PrismaService } from '../../prisma/prisma.service';
import { ProjectExtraRoleService, memberOfFromColumn } from './project-extra-role.service';
import { AdminTarget, ProjectProvisioningService } from './project-provisioning.service';

const FIRST_RUN_DELAY_MS = 60_000;

export interface ExtraRoleDrift {
  projectId: string;
  roleName: string;
  /** Roles it can become in Postgres although the project took them away. */
  extra: string[];
}

/**
 * Compares the memberships of every project login role with the ones its project chose, and logs the
 * roles that hold more. Until 5.18.15 a membership taken away in the dashboard stayed in Postgres.
 * Reads only: saving the role again, in the dashboard or the API, repairs it.
 */
@Injectable()
export class ExtraRoleDriftService implements OnApplicationBootstrap {
  private readonly logger = new Logger(ExtraRoleDriftService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly roles: ProjectExtraRoleService,
    private readonly provisioning: ProjectProvisioningService,
  ) {}

  onApplicationBootstrap(): void {
    if (process.env.NODE_ENV !== 'production') return;
    setTimeout(() => void this.check(), FIRST_RUN_DELAY_MS).unref();
  }

  @Cron('0 40 4 * * *')
  async check(): Promise<ExtraRoleDrift[]> {
    const drift: ExtraRoleDrift[] = [];
    try {
      const rows = await this.prisma.projectExtraRole.findMany({
        where: { kind: { not: 'group' }, project: { status: { not: 'DELETED' } } },
        select: {
          projectId: true,
          roleName: true,
          memberOf: true,
          project: { select: { dbHost: true, dbPort: true, infrastructure: { select: { pgAdminUser: true, pgAdminPassword: true } } } },
        },
      });
      const servers = new Map<string, { target: AdminTarget; rows: typeof rows }>();
      for (const row of rows) {
        let target: AdminTarget;
        try {
          target = this.provisioning.resolveAdminTarget(row.project);
        } catch {
          continue; // a dedicated host without stored admin credentials cannot be read
        }
        const key = `${target.host}:${target.port}`;
        const server = servers.get(key) ?? { target, rows: [] };
        server.rows.push(row);
        servers.set(key, server);
      }
      let checked = 0;
      for (const { target, rows: own } of servers.values()) {
        try {
          const actual = await this.roles.memberships(target, own.map((r) => r.roleName));
          for (const r of own) {
            const chosen = memberOfFromColumn(r.memberOf);
            const extra = (actual.get(r.roleName) ?? []).filter((m) => !chosen.includes(m));
            if (extra.length) drift.push({ projectId: r.projectId, roleName: r.roleName, extra });
          }
          checked += own.length;
        } catch (err: any) {
          this.logger.warn(`Database role check failed on one server: ${err?.message ?? err}`);
        }
      }
      for (const d of drift) {
        this.logger.warn(`Database role ${d.roleName} of project ${d.projectId} is still a member of ${d.extra.join(', ')}`);
      }
      this.logger.log(`Database role check: ${checked} role(s) read, ${drift.length} hold more than their project chose`);
    } catch (err: any) {
      this.logger.warn(`Database role check failed: ${err?.message ?? err}`);
    }
    return drift;
  }
}
