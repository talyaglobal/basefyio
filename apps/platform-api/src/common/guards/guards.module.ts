import { Global, Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { JwtAuthGuard } from './jwt-auth.guard';
import { ApiKeyGuard } from './api-key.guard';
import { JwtOrApiKeyGuard } from './jwt-or-apikey.guard';
import { ProjectMemberGuard } from './project-member.guard';
import { FrozenAccountInterceptor } from '../interceptors/frozen-account.interceptor';
import { RateLimitGuard } from './rate-limit.guard';
import { ModuleEnabledGuard } from './module-enabled.guard';
import { ProjectWakeService } from '../project-wake/project-wake.service';
import { AuthModule } from '../../modules/auth/auth.module';

@Global()
@Module({
  // AuthModule for the realm that opens again when a request activates a
  // deactivated project (ProjectWakeService).
  imports: [AuthModule],
  providers: [
    JwtAuthGuard,
    ApiKeyGuard,
    JwtOrApiKeyGuard,
    ProjectMemberGuard,
    RateLimitGuard,
    ModuleEnabledGuard,
    ProjectWakeService,
    // The freeze check runs as an interceptor: global guards run before the
    // route's own guards, so as a guard it never saw request.user.
    { provide: APP_INTERCEPTOR, useClass: FrozenAccountInterceptor },
  ],
  exports: [JwtAuthGuard, ApiKeyGuard, JwtOrApiKeyGuard, ProjectMemberGuard, RateLimitGuard, ModuleEnabledGuard, ProjectWakeService],
})
export class GuardsModule {}
