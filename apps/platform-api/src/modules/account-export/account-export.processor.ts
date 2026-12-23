import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Injectable, Logger } from '@nestjs/common';
import { Job } from 'bullmq';
import { createWriteStream } from 'fs';
import { mkdtemp, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import archiver = require('archiver');
import { PrismaService } from '../../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import { EmailService } from '../email/email.service';
import { KeycloakAdminService } from '../auth/keycloak-admin.service';
import { ACCOUNT_EXPORT_QUEUE } from '../queue/queue.module';
import { collectAccountExport } from './account-export.data';
import {
  ACCOUNT_EXPORT_BUCKET,
  ACCOUNT_EXPORT_TTL_MS,
  AccountExportJobData,
  AccountExportJobResult,
  AccountExportService,
} from './account-export.service';

/** Builds the ZIP of one user's account data, stores it for 7 days and mails the user a link. */
@Injectable()
@Processor(ACCOUNT_EXPORT_QUEUE, { concurrency: 1, lockDuration: 120_000 })
export class AccountExportProcessor extends WorkerHost {
  private readonly logger = new Logger(AccountExportProcessor.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly email: EmailService,
    private readonly keycloak: KeycloakAdminService,
    private readonly exports: AccountExportService,
  ) {
    super();
  }

  async process(job: Job<AccountExportJobData>): Promise<AccountExportJobResult> {
    const { userId } = job.data;
    const id = String(job.id);
    const now = new Date();

    // Only the consent attributes are read from Keycloak. A failure fails the attempt (and
    // BullMQ retries), so an archive never silently lacks the consent record.
    const files = await collectAccountExport(
      this.prisma,
      userId,
      async (uid) => (await this.keycloak.getRealmUserRepresentation('master', uid))?.attributes ?? null,
      now,
    );

    const dir = await mkdtemp(join(tmpdir(), 'account-export-'));
    try {
      const zipPath = join(dir, 'export.zip');
      await new Promise<void>((resolve, reject) => {
        const out = createWriteStream(zipPath);
        const archive = archiver('zip', { zlib: { level: 9 } });
        out.on('close', () => resolve());
        out.on('error', reject);
        archive.on('error', reject);
        archive.pipe(out);
        archive.append(files.readme, { name: 'README.txt' });
        for (const [name, value] of Object.entries(files.json)) {
          archive.append(JSON.stringify(value, null, 2), { name });
        }
        void archive.finalize();
      });

      const stamp = now.toISOString().slice(0, 10);
      const filename = `basefyio-account-data-${stamp}.zip`;
      const objectKey = `${userId}/${id}.zip`;
      const uploaded = await this.storage.uploadPlatformFileFromPath(ACCOUNT_EXPORT_BUCKET, objectKey, zipPath, 'application/zip');
      const readyAt = new Date();
      const expiresAt = new Date(readyAt.getTime() + ACCOUNT_EXPORT_TTL_MS);

      const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { email: true, firstName: true, locale: true } });
      if (user) {
        await this.email
          .sendAccountExportReady(user.email, { displayName: user.firstName || user.email, exportId: id, expiresAt }, { userLocale: user.locale })
          .catch((err: any) => this.logger.warn(`Account export ${id}: ready mail not sent (${err?.message ?? err})`));
      }
      await this.exports.audit(userId, 'account.export.ready', id, undefined, { size: uploaded.size });

      return {
        bucket: ACCOUNT_EXPORT_BUCKET,
        objectKey,
        filename,
        size: uploaded.size,
        readyAt: readyAt.toISOString(),
        expiresAt: expiresAt.toISOString(),
      };
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  /** After the last attempt: an audit row, and the 24-hour limit lifted so the user can try again. */
  @OnWorkerEvent('failed')
  async onFailed(job: Job<AccountExportJobData> | undefined, err: Error) {
    if (!job) return;
    const attempts = job.opts.attempts ?? 1;
    if (job.attemptsMade < attempts) return;
    this.logger.error(`Account export ${job.id} failed: ${err?.message ?? err}`);
    await this.exports.audit(job.data.userId, 'account.export.failed', String(job.id), undefined, {
      reason: String(err?.message ?? err).slice(0, 200),
    });
    await this.exports.releaseRateLimit(job.data.userId, String(job.id)).catch(() => undefined);
  }
}
