import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { PrismaService } from '../../prisma/prisma.service';
import { dayDate, utcDay } from './usage-days';

/** The 12-month chart, and the month it is compared with. */
export const USAGE_DAY_RETENTION_MONTHS = 13;

const SINCE_TTL_MS = 10 * 60_000;

/** The day rows behind the usage charts: the two sizes, the retention, and since when there are any. */
@Injectable()
export class UsageDaysService {
  private readonly logger = new Logger(UsageDaysService.name);
  private since: { at: number; day: string | null } | null = null;

  constructor(private readonly prisma: PrismaService) {}

  /**
   * Hourly, after the hourly measurement: copy the stored database size and file storage of every project
   * Billing counts into its row of the day. One statement; the last run of a day leaves what the day ended
   * with. A size that was never measured stays null.
   */
  @Cron('10 * * * *')
  async snapshotSizes(now: Date = new Date()): Promise<number> {
    try {
      return await this.prisma.$executeRaw`
        INSERT INTO project_usage_days (project_id, date, team_id, db_size_bytes, storage_bytes)
        SELECT p.id, ${utcDay(now)}::date, p.team_id,
               CASE WHEN u.db_size_calculated_at IS NOT NULL THEN u.db_size_bytes END,
               CASE WHEN u.storage_calculated_at IS NOT NULL THEN u.storage_bytes END
          FROM project_usage u
          JOIN projects p ON p.id = u.project_id
         WHERE p.status IN ('ACTIVE', 'PAUSED')
        ON CONFLICT (project_id, date) DO UPDATE
           SET db_size_bytes = EXCLUDED.db_size_bytes,
               storage_bytes = EXCLUDED.storage_bytes,
               team_id = EXCLUDED.team_id`;
    } catch (err: any) {
      this.logger.warn(`Daily sizes not written: ${err?.message ?? err}`);
      return 0;
    }
  }

  @Cron('50 3 * * *', { timeZone: 'UTC' })
  async removeOld(now: Date = new Date()): Promise<number> {
    const before = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - USAGE_DAY_RETENTION_MONTHS, now.getUTCDate()));
    try {
      const { count } = await this.prisma.projectUsageDay.deleteMany({ where: { date: { lt: dayDate(utcDay(before)) } } });
      return count;
    } catch (err: any) {
      this.logger.warn(`Old usage days not removed: ${err?.message ?? err}`);
      return 0;
    }
  }

  /** The first day with daily figures on this installation; null while there is none. That day itself is not a full one. */
  async dailySince(): Promise<string | null> {
    if (this.since && Date.now() - this.since.at < SINCE_TTL_MS) return this.since.day;
    const first = await this.prisma.projectUsageDay.findFirst({ orderBy: { date: 'asc' }, select: { date: true } });
    const day = first ? utcDay(first.date) : null;
    this.since = { at: Date.now(), day };
    return day;
  }
}
