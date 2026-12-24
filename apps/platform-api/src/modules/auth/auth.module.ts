import { Module } from '@nestjs/common';
import { PassportModule } from '@nestjs/passport';
import { HttpModule } from '@nestjs/axios';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { KeycloakAdminService } from './keycloak-admin.service';
import { PlatformMfaService } from './platform-mfa.service';
import { TourPreferencesService } from './tour-preferences.service';
import { JwtStrategy } from './strategies/jwt.strategy';
import { BillingModule } from '../billing/billing.module';
import { RootRoleGuard } from '../../common/guards/root-role.guard';
import { ObservabilityModule } from '../observability/observability.module';
import { ManagementPermissionGuard } from '../../common/guards/management-permission.guard';
import { OrganizationsCoreModule } from '../organizations/organizations-core.module';
import { TurnstileService } from './turnstile.service';
import { KeycloakSsoResetService } from './keycloak-sso-reset.service';
import { MobileLoginService } from './mobile-login.service';

@Module({
  imports: [PassportModule, HttpModule, BillingModule, ObservabilityModule, OrganizationsCoreModule],
  controllers: [AuthController],
  providers: [
    AuthService,
    KeycloakAdminService,
    PlatformMfaService,
    KeycloakSsoResetService,
    MobileLoginService,
    TurnstileService,
    TourPreferencesService,
    JwtStrategy,
    RootRoleGuard,
    ManagementPermissionGuard,
  ],
  // TurnstileService: the public careers application form checks the same widget (action `careers`).
  // AuthService and MobileLoginService: the mobile bootstrap and sign-in (modules/mobile).
  exports: [AuthService, MobileLoginService, KeycloakAdminService, PlatformMfaService, TurnstileService],
})
export class AuthModule {}
