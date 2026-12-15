import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module';
import { FeaturesModule } from '../features/features.module';
import { StorageModule } from '../storage/storage.module';
import { EdgeFunctionsController } from './edge-functions.controller';
import { FunctionSecretsController } from './function-secrets.controller';
import { EdgeFunctionsGatesService } from './edge-functions-gates.service';
import { EdgeFunctionsService } from './edge-functions.service';
import { EdgeFunctionsCleanupService } from './edge-functions-cleanup.service';
import { FunctionSecretsService } from './function-secrets.service';
import { FUNCTION_RUNTIME, NullFunctionRuntime } from './function-runtime';
import { DeployGuard } from './deploy-guard';

/**
 * Functions, Stage 1: the control plane (functions, versions, artefacts, secrets) behind four gates
 * that are all off by default. No customer code runs: the only runtime driver is the null one, so a
 * deploy stores its archive and records a FAILED build. Plan: .claude/notes/edge-functions-plan.md.
 */
@Module({
  imports: [PrismaModule, FeaturesModule, StorageModule],
  controllers: [EdgeFunctionsController, FunctionSecretsController],
  providers: [
    EdgeFunctionsGatesService,
    EdgeFunctionsService,
    EdgeFunctionsCleanupService,
    FunctionSecretsService,
    DeployGuard,
    // Stage 2 adds the router driver, chosen when EDGE_RUNTIME_URL is set.
    { provide: FUNCTION_RUNTIME, useClass: NullFunctionRuntime },
  ],
  // The cleanup is what the project teardown calls; it never touches the tables itself.
  exports: [EdgeFunctionsGatesService, EdgeFunctionsCleanupService],
})
export class EdgeFunctionsModule {}
