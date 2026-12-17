import { Controller, Get, Param, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { CurrentUser, JwtPayload } from '../../common/decorators/current-user.decorator';
import { DbCertificatesService } from './db-certificates.service';

/** The project's database TLS status for the dashboard: host, CA fingerprint, expiry, availability. No key. */
@Controller('projects/:projectId/database-tls')
@UseGuards(JwtAuthGuard)
export class DbCertificatesController {
  constructor(private readonly certs: DbCertificatesService) {}

  @Get()
  get(@Param('projectId') projectId: string, @CurrentUser() user: JwtPayload) {
    return this.certs.status(projectId, user.sub);
  }
}
