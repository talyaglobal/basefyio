import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { EdgeFunctionsGatesService } from './edge-functions-gates.service';
import { EntitlementService } from '../entitlement/entitlement.service';
import { FEATURE_FLAGS } from '../features/feature-flags.service';
import { fakePrisma, gateDeps } from './edge-functions.fakespec';

type Closed = 'server' | 'kill_switch' | 'project' | 'plan' | null;

/** A gates service with exactly one gate closed (or none). */
function gatesWith(closed: Closed, extra: { modules?: Record<string, unknown>; planFeatures?: Record<string, unknown> | null } = {}) {
  const prisma = fakePrisma({
    modules: closed === 'project' ? {} : extra.modules,
    planFeatures: closed === 'plan' ? {} : extra.planFeatures,
  });
  const { config, flags } = gateDeps({ server: closed === 'server', kill_switch: closed === 'kill_switch' });
  return new EdgeFunctionsGatesService(config as any, flags as any, prisma, new EntitlementService(prisma));
}

describe('EdgeFunctionsGatesService: the four gates', () => {
  it('all four open: available', async () => {
    const gates = gatesWith(null);
    await expect(gates.evaluate('proj-a')).resolves.toEqual({ available: true, blockedBy: null });
    await expect(gates.assertPlatformOpen()).resolves.toBeUndefined();
    await expect(gates.assertProjectOpen('proj-a')).resolves.toBeUndefined();
  });

  it.each(['server', 'kill_switch', 'project', 'plan'] as const)('%s closed alone: not available', async (gate) => {
    const gates = gatesWith(gate);
    await expect(gates.evaluate('proj-a')).resolves.toEqual({ available: false, blockedBy: gate });
  });

  it.each(['server', 'kill_switch'] as const)('%s closed: 404 before anything else is looked at', async (gate) => {
    const gates = gatesWith(gate);
    await expect(gates.assertPlatformOpen()).rejects.toBeInstanceOf(NotFoundException);
  });

  it('project switch closed: 403 FUNCTIONS_NOT_ENABLED', async () => {
    const gates = gatesWith('project');
    await expect(gates.assertPlatformOpen()).resolves.toBeUndefined();
    const err = await gates.assertProjectOpen('proj-a').catch((e) => e);
    expect(err).toBeInstanceOf(ForbiddenException);
    expect(err.getResponse().code).toBe('FUNCTIONS_NOT_ENABLED');
  });

  it('plan closed: 403 FUNCTIONS_PLAN_REQUIRED', async () => {
    const gates = gatesWith('plan');
    const err = await gates.assertProjectOpen('proj-a').catch((e) => e);
    expect(err).toBeInstanceOf(ForbiddenException);
    expect(err.getResponse().code).toBe('FUNCTIONS_PLAN_REQUIRED');
  });

  describe('server gate', () => {
    it('only the literal true opens it', async () => {
      for (const value of [undefined, false, 'true', 1, null]) {
        const prisma = fakePrisma();
        const gates = new EdgeFunctionsGatesService(
          { get: () => value } as any,
          gateDeps().flags as any,
          prisma,
          new EntitlementService(prisma),
        );
        expect(gates.serverEnabled()).toBe(false);
      }
    });
  });

  describe('kill switch', () => {
    it('defaults to off in the flag registry', () => {
      expect(FEATURE_FLAGS.edge_functions).toBe(false);
    });

    it('reads the global value only: a per-user preview does not open it', async () => {
      const prisma = fakePrisma();
      const flags = { all: jest.fn(async () => ({ edge_functions: false })), forUser: jest.fn(async () => ({ edge_functions: true })) };
      const gates = new EdgeFunctionsGatesService(gateDeps().config as any, flags as any, prisma, new EntitlementService(prisma));
      await expect(gates.platformOpen()).resolves.toBe('kill_switch');
      expect(flags.forUser).not.toHaveBeenCalled();
    });
  });

  describe('project switch: modules.edge_functions === true, absent = off', () => {
    it.each([
      [{}, false],
      [{ edge_functions: 'true' }, false],
      [{ edge_functions: 1 }, false],
      [{ edge_functions: false }, false],
      [{ edge_functions: true }, true],
    ])('modules %j → %s', async (modules, on) => {
      const gates = gatesWith(null, { modules });
      await expect(gates.projectSwitchOn('proj-a')).resolves.toBe(on);
    });

    it('a null modules column and an unknown project are off', async () => {
      const gates = gatesWith(null, { modules: null as any });
      await expect(gates.projectSwitchOn('proj-a')).resolves.toBe(false);
      await expect(gatesWith(null).projectSwitchOn('nope')).resolves.toBe(false);
    });
  });

  describe('plan gate: every named plan, default-deny for plans this code does not know (O3)', () => {
    it.each([
      ['custom-contract', null, false],
      ['custom-contract', {}, false],
      ['custom-contract', { grandfathered: true }, false],
      ['custom-contract', { edge_functions: true }, true],
      ['custom-contract', { enterprise: true }, true],
      ['free', null, true],
      ['pro', {}, true],
      ['business', {}, true],
      ['enterprise', {}, true],
      ['legacy', { grandfathered: true }, true],
      ['pro', { edge_functions: false }, false],
      ['free', { edge_functions: 'yes' }, false],
    ])('plan %s with features %j → %s', async (planName, planFeatures, allowed) => {
      const prisma = fakePrisma({ planFeatures: planFeatures as any, planName });
      const gates = new EdgeFunctionsGatesService(gateDeps().config as any, gateDeps().flags as any, prisma, new EntitlementService(prisma));
      await expect(gates.evaluate('proj-a')).resolves.toEqual(allowed ? { available: true, blockedBy: null } : { available: false, blockedBy: 'plan' });
    });

    it('a team without a subscription counts as Free, which includes Functions', async () => {
      const prisma = fakePrisma();
      prisma.subscription.findUnique = jest.fn(async () => null);
      const gates = new EdgeFunctionsGatesService(gateDeps().config as any, gateDeps().flags as any, prisma, new EntitlementService(prisma));
      await expect(gates.evaluate('proj-a')).resolves.toEqual({ available: true, blockedBy: null });
    });
  });

  describe('root suspension', () => {
    const suspended = { edge_functions: true, edge_functions_suspended: { at: '2026-12-15T20:00:00Z', by: 'root-1', reason: 'crypto mining' } };

    it('closes the project before the switch and the plan, with 403 FUNCTIONS_SUSPENDED', async () => {
      const gates = gatesWith(null, { modules: suspended });
      await expect(gates.evaluate('proj-a')).resolves.toEqual({ available: false, blockedBy: 'suspended' });
      await expect(gates.projectSwitchOn('proj-a')).resolves.toBe(false);
      const err = await gates.assertProjectOpen('proj-a').catch((e) => e);
      expect(err).toBeInstanceOf(ForbiddenException);
      expect(err.getResponse().code).toBe('FUNCTIONS_SUSPENDED');
    });

    it('reads the database on every call: lifting it opens the next call, no cache', async () => {
      const prisma = fakePrisma({ modules: suspended });
      const { config, flags } = gateDeps();
      const gates = new EdgeFunctionsGatesService(config as any, flags as any, prisma, new EntitlementService(prisma));
      await expect(gates.projectSwitchOn('proj-a')).resolves.toBe(false);
      prisma.project.rows.find((r: any) => r.id === 'proj-a').modules = { edge_functions: true };
      await expect(gates.projectSwitchOn('proj-a')).resolves.toBe(true);
    });

    it('only an object counts as a suspension', async () => {
      for (const v of [true, 'yes', 1, null, []]) {
        await expect(gatesWith(null, { modules: { edge_functions: true, edge_functions_suspended: v } }).projectSwitchOn('proj-a')).resolves.toBe(true);
      }
    });
  });

  describe('default on for new projects', () => {
    it('is off unless the platform flag is true', async () => {
      const prisma = fakePrisma();
      for (const [value, expected] of [[undefined, false], [false, false], ['true', false], [true, true]] as const) {
        const gates = new EdgeFunctionsGatesService(gateDeps().config as any, { all: jest.fn(async () => ({ functions_default_on_for_new_projects: value })) } as any, prisma, new EntitlementService(prisma));
        await expect(gates.defaultOnForNewProjects()).resolves.toBe(expected);
      }
      const failing = new EdgeFunctionsGatesService(gateDeps().config as any, { all: jest.fn(async () => { throw new Error('db down'); }) } as any, prisma, new EntitlementService(prisma));
      await expect(failing.defaultOnForNewProjects()).resolves.toBe(false);
    });

    it('the flag exists and is off by default', () => {
      expect(FEATURE_FLAGS.functions_default_on_for_new_projects).toBe(false);
    });
  });
});
