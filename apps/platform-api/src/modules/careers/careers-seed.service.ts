import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { SEEDED_SETTING_KEY } from './careers.constants';
import { DRAFT_POSTINGS } from './careers-drafts';

/**
 * Offers the three draft postings once. Safe with several API replicas starting together:
 * everything happens in one transaction behind a transaction-scoped advisory lock, the
 * `careers.seeded` setting is written in the same transaction, and rows are only inserted
 * into an empty table (never over anything, `skipDuplicates` on the unique slug as well).
 * A table that already has postings is left alone and only marked as seeded.
 */
@Injectable()
export class CareersSeedService implements OnApplicationBootstrap {
  private readonly logger = new Logger(CareersSeedService.name);

  constructor(private readonly prisma: PrismaService) {}

  onApplicationBootstrap(): void {
    if (process.env.NODE_ENV === 'test') return;
    // Never delays or fails the start: a missing table (migration not applied yet) is retried next start.
    void this.seedOnce().catch((err) => this.logger.warn(`Careers draft seed skipped: ${err?.message ?? err}`));
  }

  /** Returns how many drafts were inserted (0 when already seeded or the table had rows). */
  async seedOnce(): Promise<number> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${SEEDED_SETTING_KEY}))`;
      const done = await tx.systemSetting.findUnique({ where: { key: SEEDED_SETTING_KEY } });
      if (done) return 0;
      const existing = await tx.jobPosting.count();
      let inserted = 0;
      if (existing === 0) {
        inserted = (await tx.jobPosting.createMany({ data: [...DRAFT_POSTINGS], skipDuplicates: true })).count;
      }
      await tx.systemSetting.create({
        data: { key: SEEDED_SETTING_KEY, value: { at: new Date().toISOString(), inserted } },
      });
      if (inserted) this.logger.log(`Careers: ${inserted} draft posting(s) added (not public until published)`);
      return inserted;
    });
  }
}
