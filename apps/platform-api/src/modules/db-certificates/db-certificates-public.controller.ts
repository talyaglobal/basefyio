import { Controller, Get, Header, Param } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { DB_TLS_ROOT_CERT_FILE } from './db-tls-settings';
import { DbCertificatesService } from './db-certificates.service';

/**
 * The project's database CA certificate, without a session: a CA certificate is public by nature, and CI jobs
 * and servers fetch it with curl. Only the certificate leaves; 404 for an unknown project or while the feature
 * is off. Rate limited per client address.
 */
@Controller('public/projects')
export class DbCertificatesPublicController {
  constructor(private readonly certs: DbCertificatesService) {}

  @Get(':projectId/database-ca.crt')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Header('Content-Type', 'application/x-pem-file')
  @Header('Content-Disposition', `attachment; filename="${DB_TLS_ROOT_CERT_FILE}"`)
  @Header('Cache-Control', 'public, max-age=3600')
  @Header('X-Content-Type-Options', 'nosniff')
  caCertificate(@Param('projectId') projectId: string) {
    return this.certs.publicCaCertificate(projectId);
  }
}
