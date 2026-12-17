import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaModule } from '../../prisma/prisma.module';
import { FeaturesModule } from '../features/features.module';
import { StorageModule } from '../storage/storage.module';
import { CustomDomainsModule } from '../custom-domains/custom-domains.module';
import { EdgeFunctionsController } from './edge-functions.controller';
import { FunctionSecretsController } from './function-secrets.controller';
import { FunctionsInsightsController } from './functions-insights.controller';
import { FunctionsEgressReportController, FunctionsGatewayController, FunctionsIngestController } from './functions-gateway.controller';
import { EdgeFunctionsGatesService } from './edge-functions-gates.service';
import { EdgeFunctionsService } from './edge-functions.service';
import { EdgeFunctionsCleanupService } from './edge-functions-cleanup.service';
import { FunctionSecretsService } from './function-secrets.service';
import { FunctionsGatewayService } from './functions-gateway.service';
import { FunctionsInsightsService } from './functions-insights.service';
import { FunctionInvocationsService } from './function-invocations.service';
import { FunctionUsageService } from './function-usage.service';
import { FunctionLimitsService } from './function-limits';
import { FUNCTION_RUNTIME, FunctionRuntime, NullFunctionRuntime } from './function-runtime';
import { RouterFunctionRuntime } from './router-function-runtime';
import { DeployGuard } from './deploy-guard';
import { FunctionSchedulesController } from './function-schedules.controller';
import { FunctionSchedulesService } from './function-schedules.service';
import { FunctionsProbeService } from './functions-probe.service';
import { FunctionsOrphanSweepService } from './functions-orphan-sweep.service';
import { PlatformAlertsService } from '../platform-alerts/platform-alerts.service';
import { FunctionsPlansService } from './functions-plans.service';
import { FunctionsSwitchController, TeamFunctionsUsageController } from './functions-plans.controller';
import { FunctionQuotaAlertsService } from './function-quota-alerts.service';
import { FunctionsRootService } from './functions-root.service';
import { FunctionsRootController } from './functions-root.controller';
import { FunctionEnvStampService } from './function-env-stamp.service';
import { FunctionAlertsService } from './function-alerts.service';
import { FunctionAlertsController } from './function-alerts.controller';
import { ProjectDbModule } from '../project-db/project-db.module';
import { FunctionEventsService } from './function-events.service';
import { FunctionTriggersService } from './function-triggers.service';
import { FunctionTriggersController } from './function-triggers.controller';
import { FunctionDbService } from './function-db.service';
import { ProjectExtraRoleService } from '../projects/project-extra-role.service';
import { ProjectProvisioningService } from '../projects/project-provisioning.service';

/** The `router` driver when EDGE_RUNTIME_URL and EDGE_ROUTER_KEY are set; otherwise nothing runs. */
export function functionRuntimeFactory(config: ConfigService): FunctionRuntime {
  const url = config.get<string>('edgeFunctions.runtimeUrl') ?? '';
  const key = config.get<string>('edgeFunctions.routerKey') ?? '';
  if (!url || key.length < 16) return new NullFunctionRuntime();
  return new RouterFunctionRuntime({
    url,
    key,
    egressKey: config.get<string>('edgeFunctions.egressKey') || undefined,
    egressProxyUrl: config.get<string>('edgeFunctions.egressProxyUrl') || undefined,
  });
}

/**
 * Functions: the control plane (Stage 1), the invocation gateway and the router driver (Stage 2), logs,
 * invocations and metering (Stage 3). Everything sits behind four gates that are all off by default.
 * Plan: .claude/notes/edge-functions-plan.md.
 */
@Module({
  imports: [PrismaModule, FeaturesModule, StorageModule, CustomDomainsModule, ProjectDbModule],
  // FunctionsInsightsController and FunctionsSwitchController before EdgeFunctionsController: their fixed paths win over `:slug`.
  controllers: [
    FunctionsInsightsController,
    FunctionsSwitchController,
    FunctionSchedulesController,
    FunctionTriggersController,
    EdgeFunctionsController,
    FunctionSecretsController,
    FunctionsGatewayController,
    FunctionsIngestController,
    TeamFunctionsUsageController,
    FunctionsRootController,
    FunctionsEgressReportController,
    FunctionAlertsController,
  ],
  providers: [
    FunctionEnvStampService,
    // Stage 17: the functions database path. The two project services are stateless SQL helpers, provided here
    // rather than imported (ProjectsModule imports this module).
    FunctionDbService,
    ProjectExtraRoleService,
    ProjectProvisioningService,
    EdgeFunctionsGatesService,
    EdgeFunctionsService,
    EdgeFunctionsCleanupService,
    FunctionSecretsService,
    FunctionsGatewayService,
    FunctionsInsightsService,
    FunctionInvocationsService,
    FunctionUsageService,
    FunctionLimitsService,
    FunctionSchedulesService,
    FunctionEventsService,
    FunctionTriggersService,
    DeployGuard,
    FunctionsProbeService,
    FunctionsOrphanSweepService,
    FunctionsPlansService,
    FunctionQuotaAlertsService,
    FunctionAlertsService,
    FunctionsRootService,
    // Provided here, not imported (as BillingModule does): PlatformAlertsModule imports AuthModule.
    PlatformAlertsService,
    { provide: FUNCTION_RUNTIME, useFactory: functionRuntimeFactory, inject: [ConfigService] },
  ],
  // The cleanup is what the project teardown calls; it never touches the tables itself.
  // FunctionsPlansService: project creation asks it whether a new project starts with Functions on.
  // The control-plane services and the gateway: the MCP server's Functions tools call them, so they pass the same
  // gates and access checks as the routes.
  exports: [
    EdgeFunctionsGatesService,
    EdgeFunctionsCleanupService,
    FunctionsPlansService,
    EdgeFunctionsService,
    FunctionSecretsService,
    FunctionsInsightsService,
    FunctionSchedulesService,
    FunctionTriggersService,
    FunctionsGatewayService,
  ],
})
export class EdgeFunctionsModule {}
