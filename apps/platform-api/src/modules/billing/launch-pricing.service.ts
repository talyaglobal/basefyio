import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';

/**
 * Launch pricing: the window in which the website shows the launch prices with
 * the regular price next to them. One `SystemSetting` row `pricing.launch`;
 * an absent row means the defaults below. The Pro price Stripe charges is the
 * `pro` plan row's `priceMonthly`, not this setting: this only feeds the
 * pricing page's "regular price" labels and the launch end date.
 */
export const LAUNCH_PRICING_KEY = 'pricing.launch';

export interface LaunchPricingSettings {
  /** When the launch prices end (ISO, UTC), or null for no end date. */
  endsAt: string | null;
  /** The regular Pro price in USD per month, shown next to the launch price. */
  proRegularUsd: number;
  /** "From" price of Enterprise during the launch, USD per month. */
  enterpriseLaunchFromUsd: number;
  /** "From" price of Enterprise after the launch, USD per month. */
  enterpriseRegularFromUsd: number;
}

export interface LaunchPricingPublic extends LaunchPricingSettings {
  /** True while `endsAt` is in the future at request time. */
  active: boolean;
}

export const LAUNCH_PRICING_DEFAULTS: Readonly<LaunchPricingSettings> = Object.freeze({
  endsAt: '2027-06-30T23:59:59.000Z',
  proRegularUsd: 45,
  enterpriseLaunchFromUsd: 450,
  enterpriseRegularFromUsd: 600,
});

export const LAUNCH_PRICING_MAX_USD = 100_000;
const PRICE_FIELDS = ['proRegularUsd', 'enterpriseLaunchFromUsd', 'enterpriseRegularFromUsd'] as const;
const FIELDS = ['endsAt', ...PRICE_FIELDS] as const;
/** One read per process per 60 s; a write drops the cache at once on the replica that took it. */
const CACHE_MS = 60_000;

/** A full ISO 8601 date and time with a zone (`Z` or `±hh:mm`), as `Date#toISOString` and `<input>` + `Z` produce. */
const ISO_DATETIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;

function parseIso(v: unknown): Date | null {
  if (typeof v !== 'string' || !ISO_DATETIME.test(v)) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

function isValidPrice(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v > 0 && v <= LAUNCH_PRICING_MAX_USD;
}

/**
 * The stored row as settings. Each field that is missing or malformed falls
 * back to its default on its own; `warn` names those fields.
 */
export function settingsFromStored(value: unknown, warn?: (msg: string) => void): LaunchPricingSettings {
  const out: LaunchPricingSettings = { ...LAUNCH_PRICING_DEFAULTS };
  if (value === undefined) return out;
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    warn?.(`Stored ${LAUNCH_PRICING_KEY} is not an object; using the defaults`);
    return out;
  }
  const v = value as Record<string, unknown>;
  const bad: string[] = [];
  if (v.endsAt === null) out.endsAt = null;
  else {
    const d = parseIso(v.endsAt);
    if (d) out.endsAt = d.toISOString();
    else bad.push('endsAt');
  }
  for (const f of PRICE_FIELDS) {
    if (isValidPrice(v[f])) out[f] = v[f] as number;
    else bad.push(f);
  }
  if (bad.length) warn?.(`Stored ${LAUNCH_PRICING_KEY} has malformed ${bad.join(', ')}; using the default for each`);
  return out;
}

/**
 * Validates a ROOT write. The body is the whole setting: all four fields, no
 * others. `endsAt` is null or an ISO date and time in the future of `now`.
 */
export function validateLaunchPricingInput(
  body: unknown,
  now: Date = new Date(),
): { value: LaunchPricingSettings | null; errors: Record<string, string> } {
  const errors: Record<string, string> = {};
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { value: null, errors: { body: 'Send a JSON object with endsAt, proRegularUsd, enterpriseLaunchFromUsd and enterpriseRegularFromUsd.' } };
  }
  const b = body as Record<string, unknown>;
  for (const key of Object.keys(b)) {
    if (!(FIELDS as readonly string[]).includes(key)) errors[key] = 'Unknown field.';
  }

  let endsAt: string | null = null;
  if (!('endsAt' in b)) errors.endsAt = 'Required: an ISO date and time, or null for no end date.';
  else if (b.endsAt !== null) {
    const d = parseIso(b.endsAt);
    if (!d) errors.endsAt = 'Must be an ISO date and time with a zone (e.g. 2027-06-30T23:59:59Z), or null.';
    else if (d.getTime() <= now.getTime()) errors.endsAt = 'Must be in the future.';
    else endsAt = d.toISOString();
  }

  const prices: Partial<Record<(typeof PRICE_FIELDS)[number], number>> = {};
  for (const f of PRICE_FIELDS) {
    if (!(f in b)) errors[f] = 'Required.';
    else if (!isValidPrice(b[f])) errors[f] = `Must be a whole number of USD from 1 to ${LAUNCH_PRICING_MAX_USD}.`;
    else prices[f] = b[f] as number;
  }

  if (Object.keys(errors).length) return { value: null, errors };
  return {
    value: {
      endsAt,
      proRegularUsd: prices.proRegularUsd!,
      enterpriseLaunchFromUsd: prices.enterpriseLaunchFromUsd!,
      enterpriseRegularFromUsd: prices.enterpriseRegularFromUsd!,
    },
    errors,
  };
}

/** The public view: `active` is computed against `now`, never cached. */
export function publicLaunchPricing(s: LaunchPricingSettings, now: Date = new Date()): LaunchPricingPublic {
  const active = s.endsAt !== null && new Date(s.endsAt).getTime() > now.getTime();
  return {
    endsAt: s.endsAt,
    active,
    proRegularUsd: s.proRegularUsd,
    enterpriseLaunchFromUsd: s.enterpriseLaunchFromUsd,
    enterpriseRegularFromUsd: s.enterpriseRegularFromUsd,
  };
}

@Injectable()
export class LaunchPricingService {
  private readonly logger = new Logger(LaunchPricingService.name);
  private cache: { at: number; value: LaunchPricingSettings } | null = null;

  constructor(private readonly prisma: PrismaService) {}

  /** The stored setting (or defaults), cached for 60 s per process. */
  async get(): Promise<LaunchPricingSettings> {
    if (this.cache && Date.now() - this.cache.at < CACHE_MS) return { ...this.cache.value };
    const row = await this.prisma.systemSetting.findUnique({ where: { key: LAUNCH_PRICING_KEY } });
    const value = settingsFromStored(row ? row.value : undefined, (m) => this.logger.warn(m));
    this.cache = { at: Date.now(), value };
    return { ...value };
  }

  async getPublic(): Promise<LaunchPricingPublic> {
    return publicLaunchPricing(await this.get(), new Date());
  }

  /**
   * ROOT: replace the setting. Refuses with 400 `validation_failed` and a
   * sentence per field. Returns the old and new values for the audit entry.
   */
  async set(body: unknown): Promise<{ before: LaunchPricingSettings; after: LaunchPricingSettings }> {
    const { value, errors } = validateLaunchPricingInput(body, new Date());
    if (!value) {
      throw new BadRequestException({ message: 'Some launch pricing fields need attention.', code: 'validation_failed', details: errors });
    }
    this.cache = null;
    const before = await this.get();
    await this.prisma.systemSetting.upsert({
      where: { key: LAUNCH_PRICING_KEY },
      create: { key: LAUNCH_PRICING_KEY, value: { ...value } },
      update: { value: { ...value } },
    });
    this.cache = null;
    return { before, after: value };
  }
}
