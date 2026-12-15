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
 *     suspended    Project.modules.edge_functions_suspended    set by ROOT (abuse): 403, the owner cannot undo it
 *  4. plan         plan includes Functions (planIncludesFunctions: the named plans, or an explicit grant): 403
 *
 * Gates 3 and 4 read the database on every call (no cache), so a suspension or a switched-off project is
 * refused by every API replica on the next call: well within the 30 s promised by the root console.
 *
 * `@RequireModule` cannot serve gate 3: it treats an absent key as enabled.
 */
export type FunctionsGate = 'server' | 'kill_switch' | 'project' | 'suspended' | 'plan';

/** `Project.modules` key of the project switch. */
export const FUNCTIONS_MODULE_KEY = 'edge_functions';
/** `Project.modules` key of a root suspension: `{ at, by, reason }`. */
export const FUNCTIONS_SUSPENDED_KEY = 'edge_functions_suspended';

export interface FunctionsSuspension {
  at: string;
  by: string;
  reason: string;
}

/** The suspension recorded in a `Project.modules` value, or null. */
export function suspensionOf(modules: unknown): FunctionsSuspension | null {
  if (!modules || typeof modules !== 'object' || Array.isArray(modules)) return null;
  const s = (modules as Record<string, unknown>)[FUNCTIONS_SUSPENDED_KEY];
  if (!s || typeof s !== 'object' || Array.isArray(s)) return null;
  const r = s as Record<string, unknown>;
  return { at: String(r.at ?? ''), by: String(r.by ?? ''), reason: String(r.reason ?? '') };
}

/** Gate 3 on a `Project.modules` value: only an explicit `true` opens it. */
export function functionsSwitchOn(modules: unknown): boolean {
  if (!modules || typeof modules !== 'object' || Array.isArray(modules)) return false;
  return (modules as Record<string, unknown>)[FUNCTIONS_MODULE_KEY] === true;
}

export interface FunctionsCapability {
  available: boolean;
  /** The first gate that is closed, or null when all four are open. */
  blockedBy: FunctionsGate | null;
}

export const FUNCTIONS_NOT_ENABLED_CODE = 'FUNCTIONS_NOT_ENABLED';
export const FUNCTIONS_PLAN_REQUIRED_CODE = 'FUNCTIONS_PLAN_REQUIRED';
export const FUNCTIONS_SUSPENDED_CODE = 'FUNCTIONS_SUSPENDED';
export const FUNCTIONS_SUSPENDED_MESSAGE = 'Functions are suspended for this project. Contact support@talyasmart.com.';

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

  /** The project's switch and suspension in one read; a deleted or unknown project is off. */
  async projectState(projectId: string): Promise<{ switchOn: boolean; suspension: FunctionsSuspension | null }> {
    const project = await this.prisma.project.findFirst({
      where: { id: projectId, status: { not: 'DELETED' } },
      select: { modules: true },
    });
    return { switchOn: functionsSwitchOn(project?.modules), suspension: suspensionOf(project?.modules) };
  }

  /** Gate 3: the switch is on and the project is not suspended. */
  async projectSwitchOn(projectId: string): Promise<boolean> {
    const s = await this.projectState(projectId);
    return s.switchOn && !s.suspension;
  }

  /** Whether the team's plan includes Functions (gate 4). */
  planIncluded(projectId: string): Promise<boolean> {
    return this.entitlement.can(projectId, EntitlementKey.EDGE_FUNCTIONS);
  }

  /**
   * Whether a new project starts with the switch on: the platform flag `functions_default_on_for_new_projects`
   * (off by default; flipped at the GA gate). A failure reads as off.
   */
  async defaultOnForNewProjects(): Promise<boolean> {
    try {
      const all = await this.flags.all();
      return all.functions_default_on_for_new_projects === true;
    } catch {
      return false;
    }
  }

  async evaluate(projectId: string): Promise<FunctionsCapability> {
    const platform = await this.platformOpen();
    if (platform) return { available: false, blockedBy: platform };
    const state = await this.projectState(projectId);
    if (state.suspension) return { available: false, blockedBy: 'suspended' };
    if (!state.switchOn) return { available: false, blockedBy: 'project' };
    if (!(await this.planIncluded(projectId))) return { available: false, blockedBy: 'plan' };
    return { available: true, blockedBy: null };
  }

  /** 404 unless gates 1 and 2 are open. Called before any lookup, so a closed server reveals nothing. */
  async assertPlatformOpen(): Promise<void> {
    if (await this.platformOpen()) throw new NotFoundException('Not found');
  }

  /** 403 unless gates 3 and 4 are open for this project. Call after the caller's access is checked. */
  async assertProjectOpen(projectId: string): Promise<void> {
    const state = await this.projectState(projectId);
    if (state.suspension) {
      throw new ForbiddenException({ statusCode: 403, code: FUNCTIONS_SUSPENDED_CODE, message: FUNCTIONS_SUSPENDED_MESSAGE });
    }
    if (!state.switchOn) {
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
