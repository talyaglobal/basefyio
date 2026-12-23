import { ForbiddenException, Injectable, Logger } from '@nestjs/common';
import { BillingService } from '../billing/billing.service';
import { NotificationsService } from '../notifications/notifications.service';
import { PlatformStatusService } from '../platform-status/platform-status.service';
import { ProjectsService } from '../projects/projects.service';
import type { MobileHomeDto, MobilePlanUsageDto, MobilePlatformStatusDto } from './dto/home.dto';

const limitOf = (value: bigint | number | null | undefined) => (value === null || value === undefined ? null : Number(value));

/** The summary cards of the first screen, in one request. */
@Injectable()
export class MobileHomeService {
  private readonly logger = new Logger(MobileHomeService.name);

  constructor(
    private readonly projects: ProjectsService,
    private readonly notifications: NotificationsService,
    private readonly billing: BillingService,
    private readonly status: PlatformStatusService,
  ) {}

  async home(teamId: string, userId: string): Promise<MobileHomeDto> {
    // First and alone: it refuses someone who is not in the team before anything else is read.
    const counts = await this.projects.countByStatus(teamId, userId);
    const [unread, usage, platform] = await Promise.all([
      this.notifications.unreadBySeverity(userId),
      this.usage(teamId, userId),
      this.platform(),
    ]);
    return {
      teamId,
      projects: {
        total: Object.values(counts).reduce<number>((sum, n) => sum + (n ?? 0), 0),
        active: counts.ACTIVE ?? 0,
        sleeping: counts.PAUSED ?? 0,
        deactivated: counts.DEACTIVATED ?? 0,
        settingUp: counts.PROVISIONING ?? 0,
        failed: counts.FAILED ?? 0,
      },
      unreadNotifications: { total: unread.critical + unread.warning + unread.info, ...unread },
      ...(usage ? { usage } : {}),
      ...(platform ? { platform } : {}),
    };
  }

  /** Nothing for a member whose role may not see billing: the rest of the screen is still theirs. */
  private async usage(teamId: string, userId: string): Promise<MobilePlanUsageDto | undefined> {
    try {
      const { plan, usage } = await this.billing.planUsage(teamId, userId);
      return {
        planName: plan?.displayName ?? null,
        items: [
          { metric: 'projects', unit: 'count', used: usage.projects, limit: limitOf(plan?.maxProjects) },
          { metric: 'members', unit: 'count', used: usage.members, limit: limitOf(plan?.maxTeamMembers) },
          { metric: 'storage', unit: 'bytes', used: Number(usage.storageBytes), limit: limitOf(plan?.maxStorageBytes) },
          { metric: 'database', unit: 'bytes', used: Number(usage.dbSizeBytes), limit: limitOf(plan?.maxDbSizeBytes) },
          { metric: 'api_requests', unit: 'count', used: usage.apiRequestsMonth, limit: limitOf(plan?.maxApiRequests) },
          { metric: 'bandwidth', unit: 'bytes', used: Number(usage.bandwidthMonth), limit: limitOf(plan?.maxBandwidthBytes) },
          { metric: 'mau', unit: 'count', used: usage.mau, limit: limitOf(plan?.maxMau) },
        ],
      };
    } catch (err) {
      if (err instanceof ForbiddenException) return undefined;
      throw err;
    }
  }

  private async platform(): Promise<MobilePlatformStatusDto | undefined> {
    try {
      const { overall, incidents } = await this.status.publicStatus();
      return {
        overall,
        openIncidents: incidents.open.map(({ id, title, impact, startedAt }) => ({ id, title, impact, startedAt })),
      };
    } catch (err: any) {
      this.logger.warn(`Platform status left out of a home screen: ${err?.message ?? err}`);
      return undefined;
    }
  }
}
