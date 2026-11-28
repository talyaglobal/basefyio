import { Controller, Get, HttpCode, Post, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RootRoleGuard } from '../../common/guards/root-role.guard';
import { DocstoreBackupService } from './docstore-backup.service';

/**
 * Operator view of the document-store backups (platform admin only). There is
 * no restore route: recovery is operator-assisted with `mongorestore`, see
 * docs/ops/document-store-backup.md.
 */
@Controller('admin/document-store/backups')
@UseGuards(JwtAuthGuard, RootRoleGuard)
export class DocstoreBackupController {
  constructor(private readonly backups: DocstoreBackupService) {}

  /** Complete backups, newest first. */
  @Get()
  list() {
    return this.backups.list();
  }

  /** Run a backup now; 409 while one is running. Answers with the manifest. */
  @Post('run')
  @HttpCode(200)
  run() {
    return this.backups.run();
  }
}
