jest.mock('../auth/keycloak-admin.service', () => ({ KeycloakAdminService: class KeycloakAdminService {} }));
import { Global, Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { PrismaModule } from '../../prisma/prisma.module';
import { PrismaService } from '../../prisma/prisma.service';
import { AuthModule } from '../auth/auth.module';
import { KeycloakAdminService } from '../auth/keycloak-admin.service';
import { EmailModule } from '../email/email.module';
import { EmailService } from '../email/email.service';
import { PlatformAlertsModule } from './platform-alerts.module';
import { PgPrimaryProbeService } from './pg-primary-probe.service';
import { PlatformAlertsService } from './platform-alerts.service';
import { StripeService } from '../stripe/stripe.service';

/**
 * Stands in for AuthModule (Keycloak, billing, passport) and for the payment service that AppModule
 * provides globally: only what PlatformAlertsModule takes from them.
 */
@Global()
@Module({
  providers: [KeycloakAdminService, { provide: StripeService, useValue: {} }],
  exports: [KeycloakAdminService, StripeService],
})
class AuthStubModule {}

/**
 * The real PlatformAlertsModule resolves with the real global EmailModule, as in AppModule:
 * the primary probe gets the mail service without a new module import (no cycle, no forwardRef).
 */
describe('PlatformAlertsModule (dependency injection)', () => {
  it('compiles and injects EmailService and PlatformAlertsService into PgPrimaryProbeService', async () => {
    const mod = await Test.createTestingModule({
      imports: [ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }), PrismaModule, EmailModule, PlatformAlertsModule],
    })
      .overrideModule(AuthModule)
      .useModule(AuthStubModule)
      .overrideProvider(PrismaService)
      .useValue({})
      .compile();
    const probe = mod.get(PgPrimaryProbeService) as any;
    expect(probe).toBeInstanceOf(PgPrimaryProbeService);
    expect(probe.email).toBeInstanceOf(EmailService);
    expect(probe.alerts).toBe(mod.get(PlatformAlertsService));
    await mod.close();
  });
});
