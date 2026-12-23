import { Global, Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { Test } from '@nestjs/testing';
import { PrismaModule } from '../../prisma/prisma.module';
import { PrismaService } from '../../prisma/prisma.service';
import { RealtimeEventsService } from '../../common/realtime/realtime-events.service';
import { ApiTokensService } from '../api-tokens/api-tokens.service';
import { ApiKeyGuard } from '../../common/guards/api-key.guard';
import { KeycloakAdminService } from '../auth/keycloak-admin.service';
import { QuotaService } from '../billing/quota.service';
import { UsageService } from '../billing/usage.service';
import { DataEngineService } from '../data-engine/data-engine.service';
import { EntitlementService } from '../entitlement/entitlement.service';
import { InfrastructureService } from '../infrastructure/infrastructure.service';
import { PgBouncerService } from '../pgbouncer/pgbouncer.service';
import { ProjectActivityService } from '../projects/project-activity.service';
import { ProjectExtraRoleService } from '../projects/project-extra-role.service';
import { ProjectProvisioningService } from '../projects/project-provisioning.service';
import { ProjectReadonlyRoleService } from '../projects/project-readonly-role.service';
import { ProjectsModule } from '../projects/projects.module';
import { ProjectsService } from '../projects/projects.service';
import { StorageModule } from '../storage/storage.module';
import { StorageService } from '../storage/storage.service';
import { EdgeFunctionsCleanupService } from './edge-functions-cleanup.service';
import { EdgeFunctionsGatesService } from './edge-functions-gates.service';
import { EdgeFunctionsModule } from './edge-functions.module';
import { FunctionsProbeService } from './functions-probe.service';
import { FunctionsOrphanSweepService } from './functions-orphan-sweep.service';
import { BillingService } from '../billing/billing.service';
import { EmailService } from '../email/email.service';
import { PlatformMfaService } from '../auth/platform-mfa.service';
import { TeamsService } from '../teams/teams.service';
import { EdgeFunctionsService } from './edge-functions.service';
import { FunctionSecretsService } from './function-secrets.service';

/**
 * ProjectsModule imports EdgeFunctionsModule, so an unresolvable provider in it would crash every
 * API pod at start. And ProjectsService takes the cleanup as @Optional(): if the module stopped
 * exporting it, nothing would crash, the cleanup would silently be skipped and every deleted
 * project would leave its Functions rows and artefacts behind. This compiles the real
 * EdgeFunctionsModule with only what lives outside it faked (Prisma, storage, and the globals the
 * app module provides), and checks that ProjectsService receives the cleanup through the import.
 *
 * What it does not cover: the rest of ProjectsModule's graph (AppModule does not compile in a unit
 * test without live Redis, Postgres and Keycloak); that is proven by booting the built API.
 */
@Global()
@Module({
  providers: [
    { provide: PrismaService, useValue: {} },
    { provide: EntitlementService, useValue: {} },
    { provide: ApiTokensService, useValue: {} },
    // GuardsModule is global in the app; the gateway runs the key guard itself.
    { provide: ApiKeyGuard, useValue: {} },
  ],
  exports: [PrismaService, EntitlementService, ApiTokensService, ApiKeyGuard],
})
class FakeAppGlobalsModule {}

@Module({ providers: [{ provide: StorageService, useValue: {} }], exports: [StorageService] })
class FakeStorageModule {}

/** Stands in for ProjectsModule: imports EdgeFunctionsModule and builds the real ProjectsService. */
@Module({
  imports: [EdgeFunctionsModule],
  providers: [
    ProjectsService,
    ...[
      KeycloakAdminService,
      PgBouncerService,
      ProjectActivityService,
      QuotaService,
      UsageService,
      InfrastructureService,
      RealtimeEventsService,
      DataEngineService,
      ProjectProvisioningService,
      ProjectReadonlyRoleService,
      ProjectExtraRoleService,
    ].map((provide) => ({ provide, useValue: {} })),
  ],
})
class ProjectsProbeModule {}

async function compile(root: any) {
  return Test.createTestingModule({
    imports: [ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }), FakeAppGlobalsModule, root],
  })
    .overrideModule(PrismaModule)
    .useModule(FakeAppGlobalsModule)
    .overrideModule(StorageModule)
    .useModule(FakeStorageModule)
    .compile();
}

describe('EdgeFunctionsModule wiring', () => {
  it('compiles: every provider and controller of the module resolves', async () => {
    const ref = await compile(EdgeFunctionsModule);
    for (const p of [EdgeFunctionsGatesService, EdgeFunctionsService, FunctionSecretsService, EdgeFunctionsCleanupService]) {
      expect(ref.get(p, { strict: false })).toBeInstanceOf(p);
    }
    expect(ref.get(ConfigService)).toBeDefined();
    await ref.close();
  });

  it('a module that imports it hands ProjectsService the cleanup (not undefined)', async () => {
    const ref = await compile(ProjectsProbeModule);
    const projects = ref.get(ProjectsService, { strict: false });
    expect((projects as any).edgeFunctionsCleanup).toBeInstanceOf(EdgeFunctionsCleanupService);
    await ref.close();
  });

  it('the Stage 10 probe and orphan sweep resolve in the module', async () => {
    const ref = await compile(EdgeFunctionsModule);
    expect(ref.get(FunctionsProbeService, { strict: false })).toBeInstanceOf(FunctionsProbeService);
    expect(ref.get(FunctionsOrphanSweepService, { strict: false })).toBeInstanceOf(FunctionsOrphanSweepService);
    await ref.close();
  });

  it('a team delete reaches the Functions cleanup through the teardown of its trashed projects (R4b)', async () => {
    const outside = [PrismaService, EmailService, QuotaService, UsageService, BillingService, RealtimeEventsService, PlatformMfaService];
    @Module({ providers: [TeamsService, ...outside.map((provide) => ({ provide, useValue: {} }))] })
    class TeamsProbeModule {}
    @Module({ imports: [ProjectsProbeModule, TeamsProbeModule] })
    class BothModule {}
    const ref = await compile(BothModule);
    // Not imported by the teams module: it is looked up when a team is deleted.
    const projects = (ref.get(TeamsService, { strict: false }) as any).projects();
    expect(projects).toBeInstanceOf(ProjectsService);
    expect(projects.edgeFunctionsCleanup).toBeInstanceOf(EdgeFunctionsCleanupService);
    await ref.close();
  });

  it('ProjectsModule imports EdgeFunctionsModule, which exports the cleanup', () => {
    expect(Reflect.getMetadata(MODULE_METADATA.IMPORTS, ProjectsModule)).toContain(EdgeFunctionsModule);
    expect(Reflect.getMetadata(MODULE_METADATA.EXPORTS, EdgeFunctionsModule)).toContain(EdgeFunctionsCleanupService);
  });
});
