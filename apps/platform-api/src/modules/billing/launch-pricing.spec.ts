import { BadRequestException } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RootRoleGuard } from '../../common/guards/root-role.guard';
import { LaunchPricingController } from './launch-pricing.controller';
import { LaunchPricingAdminController } from './launch-pricing-admin.controller';
import {
  LAUNCH_PRICING_DEFAULTS,
  LAUNCH_PRICING_KEY,
  LaunchPricingService,
  publicLaunchPricing,
  settingsFromStored,
  validateLaunchPricingInput,
} from './launch-pricing.service';

const NOW = new Date('2026-12-22T12:00:00.000Z');
const valid = {
  endsAt: '2027-06-30T23:59:59Z',
  proRegularUsd: 45,
  enterpriseLaunchFromUsd: 450,
  enterpriseRegularFromUsd: 600,
};

function prismaWith(row: { value: unknown } | null) {
  const store = { row };
  return {
    store,
    systemSetting: {
      findUnique: jest.fn(async () => store.row),
      upsert: jest.fn(async ({ create }: any) => {
        store.row = { value: create.value };
        return store.row;
      }),
    },
  };
}

describe('launch pricing: stored value', () => {
  it('is the defaults when the row is absent', async () => {
    const prisma = prismaWith(null);
    const svc = new LaunchPricingService(prisma as any);
    await expect(svc.get()).resolves.toEqual(LAUNCH_PRICING_DEFAULTS);
    expect(prisma.systemSetting.findUnique).toHaveBeenCalledWith({ where: { key: LAUNCH_PRICING_KEY } });
    expect(LAUNCH_PRICING_DEFAULTS).toEqual({
      endsAt: '2027-06-30T23:59:59.000Z',
      proRegularUsd: 45,
      enterpriseLaunchFromUsd: 450,
      enterpriseRegularFromUsd: 600,
    });
  });

  it('falls back field by field on a malformed row, with a warning', () => {
    const warn = jest.fn();
    const out = settingsFromStored(
      { endsAt: 'next summer', proRegularUsd: 39, enterpriseLaunchFromUsd: -1, enterpriseRegularFromUsd: 700 },
      warn,
    );
    expect(out).toEqual({ endsAt: LAUNCH_PRICING_DEFAULTS.endsAt, proRegularUsd: 39, enterpriseLaunchFromUsd: 450, enterpriseRegularFromUsd: 700 });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain('endsAt, enterpriseLaunchFromUsd');
  });

  it('keeps a stored null end date and falls back entirely on a non-object', () => {
    expect(settingsFromStored({ ...valid, endsAt: null }).endsAt).toBeNull();
    const warn = jest.fn();
    expect(settingsFromStored('oops', warn)).toEqual(LAUNCH_PRICING_DEFAULTS);
    expect(settingsFromStored([1, 2], warn)).toEqual(LAUNCH_PRICING_DEFAULTS);
    expect(warn).toHaveBeenCalledTimes(2);
  });
});

describe('launch pricing: write validation', () => {
  const errorsOf = (body: unknown) => validateLaunchPricingInput(body, NOW).errors;

  it('accepts a future ISO date and normalizes it to UTC', () => {
    const r = validateLaunchPricingInput({ ...valid, endsAt: '2027-01-01T03:00:00+03:00' }, NOW);
    expect(r.errors).toEqual({});
    expect(r.value).toEqual({ ...valid, endsAt: '2027-01-01T00:00:00.000Z' });
  });

  it('accepts null (no end date)', () => {
    const r = validateLaunchPricingInput({ ...valid, endsAt: null }, NOW);
    expect(r.errors).toEqual({});
    expect(r.value?.endsAt).toBeNull();
  });

  it('refuses a past date', () => {
    expect(errorsOf({ ...valid, endsAt: '2026-12-01T00:00:00Z' })).toEqual({ endsAt: 'Must be in the future.' });
  });

  it('refuses a non-ISO date', () => {
    for (const endsAt of ['2027-06-30', 'June 30 2027', '2027-06-30T23:59:59', '2027-13-45T99:00:00Z', 1798761599000]) {
      expect(errorsOf({ ...valid, endsAt })).toHaveProperty('endsAt');
    }
  });

  it('refuses non-positive, non-integer, too large and non-number prices', () => {
    for (const bad of [0, -5, 19.99, 100_001, '45', null]) {
      const e = errorsOf({ ...valid, proRegularUsd: bad, enterpriseLaunchFromUsd: bad, enterpriseRegularFromUsd: bad });
      expect(Object.keys(e).sort()).toEqual(['enterpriseLaunchFromUsd', 'enterpriseRegularFromUsd', 'proRegularUsd']);
    }
    expect(errorsOf({ ...valid, proRegularUsd: 100_000 })).toEqual({});
  });

  it('does not require the enterprise regular price to be above the launch price', () => {
    expect(errorsOf({ ...valid, enterpriseLaunchFromUsd: 900, enterpriseRegularFromUsd: 600 })).toEqual({});
  });

  it('refuses unknown fields and missing fields', () => {
    expect(errorsOf({ ...valid, priceMonthly: 2000 })).toEqual({ priceMonthly: 'Unknown field.' });
    expect(Object.keys(errorsOf({ endsAt: null }))).toEqual(['proRegularUsd', 'enterpriseLaunchFromUsd', 'enterpriseRegularFromUsd']);
    expect(errorsOf([])).toHaveProperty('body');
  });

  it('the service answers 400 validation_failed with per-field details', async () => {
    const svc = new LaunchPricingService(prismaWith(null) as any);
    const err = await svc.set({ ...valid, endsAt: '2020-01-01T00:00:00Z', extra: true }).catch((e) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expect(err.getResponse()).toMatchObject({
      code: 'validation_failed',
      details: { endsAt: 'Must be in the future.', extra: 'Unknown field.' },
    });
  });
});

describe('launch pricing: active and cache', () => {
  afterEach(() => jest.useRealTimers());

  it('is active before endsAt and not after it', async () => {
    jest.useFakeTimers({ now: new Date('2027-06-30T23:59:58.000Z') });
    const svc = new LaunchPricingService(prismaWith(null) as any);
    expect((await svc.getPublic()).active).toBe(true);
    jest.setSystemTime(new Date('2027-07-01T00:00:00.000Z'));
    // Same cached setting, `active` recomputed per call.
    const after = await svc.getPublic();
    expect(after.active).toBe(false);
    expect(after.endsAt).toBe('2027-06-30T23:59:59.000Z');
    expect(publicLaunchPricing({ ...valid, endsAt: null }, NOW).active).toBe(false);
  });

  it('caches the row for 60 s and drops the cache on write', async () => {
    jest.useFakeTimers({ now: NOW });
    const prisma = prismaWith({ value: { ...valid, proRegularUsd: 40 } });
    const svc = new LaunchPricingService(prisma as any);
    expect((await svc.get()).proRegularUsd).toBe(40);
    expect((await svc.get()).proRegularUsd).toBe(40);
    expect(prisma.systemSetting.findUnique).toHaveBeenCalledTimes(1);

    const { before, after } = await svc.set({ ...valid, proRegularUsd: 49 });
    expect(before.proRegularUsd).toBe(40);
    expect(after.proRegularUsd).toBe(49);
    expect(prisma.systemSetting.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ where: { key: LAUNCH_PRICING_KEY } }),
    );
    expect((await svc.get()).proRegularUsd).toBe(49);

    // Without a write, a changed row is seen only after 60 s.
    prisma.store.row = { value: { ...valid, proRegularUsd: 55 } };
    expect((await svc.get()).proRegularUsd).toBe(49);
    jest.setSystemTime(new Date(NOW.getTime() + 61_000));
    expect((await svc.get()).proRegularUsd).toBe(55);
  });
});

describe('launch pricing: routes', () => {
  it('the write controller is root only: JwtAuthGuard and RootRoleGuard on the whole controller', () => {
    expect(Reflect.getMetadata(GUARDS_METADATA, LaunchPricingAdminController)).toEqual([JwtAuthGuard, RootRoleGuard]);
  });

  it('the public read has no guard and is cacheable for 60 s', () => {
    expect(Reflect.getMetadata(GUARDS_METADATA, LaunchPricingController)).toBeUndefined();
    expect(Reflect.getMetadata(GUARDS_METADATA, LaunchPricingController.prototype.get)).toBeUndefined();
    const headers = Reflect.getMetadata('__headers__', LaunchPricingController.prototype.get);
    expect(headers).toEqual([{ name: 'Cache-Control', value: 'public, max-age=60' }]);
  });

  it('a ROOT write records one audit entry with the old and new values', async () => {
    jest.useFakeTimers({ now: NOW });
    const svc = new LaunchPricingService(prismaWith(null) as any);
    const observability = { captureRootAction: jest.fn().mockResolvedValue({}) };
    const ctrl = new LaunchPricingAdminController(svc, observability as any);
    const res = await ctrl.set({ sub: 'root-1' } as any, { traceId: 't1' } as any, { ...valid, endsAt: null });
    expect(res).toEqual({ ...valid, endsAt: null, active: false });
    expect(observability.captureRootAction).toHaveBeenCalledTimes(1);
    expect(observability.captureRootAction.mock.calls[0][0]).toMatchObject({
      actorUserId: 'root-1',
      action: 'LAUNCH_PRICING_UPDATED',
      beforeJson: LAUNCH_PRICING_DEFAULTS,
      afterJson: { ...valid, endsAt: null },
    });
    jest.useRealTimers();
  });
});
