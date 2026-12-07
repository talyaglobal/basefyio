import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../prisma/prisma.service';
import { FeatureFlagsService } from '../features/feature-flags.service';
import { EntitlementService } from '../entitlement/entitlement.service';
import { EntitlementKey } from '../entitlement/entitlement-key';

/**
 * The four gates in front of every functions route (plan 3.6). Each one is off by default and each one
 * closes the feature on its own:
 *
 *  1. server       EDGE_FUNCTIONS_ENABLED=true                 off: 404, as if the routes did not exist
 *  2. kill_switch  runtime flag features.edge_functions        off: 404, no deploy needed (30 s cache)
 *  3. project      Project.modules.edge_functions === true     absent or anything else: 403
 *  4. plan         plan features.edge_functions === true       default-deny: 403
 *
 * `@RequireModule` cannot serve gate 3: it treats an absent key as enabled.
 */
export type FunctionsGate = 'server' | 'kill_switch' | 'project' | 'plan';

export interface FunctionsCapability {
  available: boolean;
  /** The first gate that is closed, or null when all four are open. */
  blockedBy: FunctionsGate | null;
}

export const FUNCTIONS_NOT_ENABLED_CODE = 'FUNCTIONS_NOT_ENABLED';
export const FUNCTIONS_PLAN_REQUIRED_CODE = 'FUNCTIONS_PLAN_REQUIRED';

@Injectable()
export class EdgeFunctionsGatesService {
  constructor(
    private readonly config: ConfigService,
    private readonly flags: FeatureFlagsService,
    private readonly prisma: PrismaService,
    private readonly entitlement: EntitlementService,
  ) {}

  serverEnabled(): boolean {
    return this.config.get<boolean>('edgeFunctions.enabled') === true;
  }

  /** Gates 1 and 2, which do not depend on the project. */
  async platformOpen(): Promise<FunctionsGate | null> {
    if (!this.serverEnabled()) return 'server';
    // Global value only: a per-user preview must not open a kill switch.
    const all = await this.flags.all();
    if (all.edge_functions !== true) return 'kill_switch';
    return null;
  }

  async projectSwitchOn(projectId: string): Promise<boolean> {
    const project = await this.prisma.project.findFirst({
      where: { id: projectId, status: { not: 'DELETED' } },
      select: { modules: true },
    });
    const modules = project?.modules;
    if (!modules || typeof modules !== 'object' || Array.isArray(modules)) return false;
    return (modules as Record<string, unknown>).edge_functions === true;
  }

  async evaluate(projectId: string): Promise<FunctionsCapability> {
    const platform = await this.platformOpen();
    if (platform) return { available: false, blockedBy: platform };
    if (!(await this.projectSwitchOn(projectId))) return { available: false, blockedBy: 'project' };
    if (!(await this.entitlement.can(projectId, EntitlementKey.EDGE_FUNCTIONS))) return { available: false, blockedBy: 'plan' };
    return { available: true, blockedBy: null };
  }

  /** 404 unless gates 1 and 2 are open. Called before any lookup, so a closed server reveals nothing. */
  async assertPlatformOpen(): Promise<void> {
    if (await this.platformOpen()) throw new NotFoundException('Not found');
  }

  /** 403 unless gates 3 and 4 are open for this project. Call after the caller's access is checked. */
  async assertProjectOpen(projectId: string): Promise<void> {
    if (!(await this.projectSwitchOn(projectId))) {
      throw new ForbiddenException({
        statusCode: 403,
        code: FUNCTIONS_NOT_ENABLED_CODE,
        message: 'Functions are not enabled for this project.',
      });
    }
    if (!(await this.entitlement.can(projectId, EntitlementKey.EDGE_FUNCTIONS))) {
      throw new ForbiddenException({
        statusCode: 403,
        code: FUNCTIONS_PLAN_REQUIRED_CODE,
        message: "Functions are not included in this team's plan.",
      });
    }
  }
}
