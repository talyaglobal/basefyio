import { describe, expect, it } from 'vitest';
import {
  draftFromSettings,
  isoToUtcInput,
  serverErrorsToForm,
  utcInputToIso,
  validateLaunchPricingDraft,
  type LaunchPricingDraft,
} from './launch-pricing';

const NOW = new Date('2026-12-22T12:00:00.000Z');
const draft: LaunchPricingDraft = {
  endsAtUtc: '2027-06-30T23:59:59',
  noEndDate: false,
  proRegularUsd: '45',
  enterpriseLaunchFromUsd: '450',
  enterpriseRegularFromUsd: '600',
};

describe('launch pricing form', () => {
  it('reads and writes the end date as UTC, seconds kept', () => {
    expect(isoToUtcInput('2027-06-30T23:59:59.000Z')).toBe('2027-06-30T23:59:59');
    expect(isoToUtcInput(null)).toBe('');
    expect(utcInputToIso('2027-06-30T23:59:59')).toBe('2027-06-30T23:59:59.000Z');
    expect(utcInputToIso('2027-06-30T23:59')).toBe('2027-06-30T23:59:00.000Z');
    expect(utcInputToIso('2027-06-30')).toBeNull();
  });

  it('builds the PUT body from a valid draft', () => {
    expect(validateLaunchPricingDraft(draft, NOW)).toEqual({
      value: { endsAt: '2027-06-30T23:59:59.000Z', proRegularUsd: 45, enterpriseLaunchFromUsd: 450, enterpriseRegularFromUsd: 600 },
      errors: {},
    });
  });

  it('No end date saves null, whatever the date field holds', () => {
    expect(validateLaunchPricingDraft({ ...draft, noEndDate: true, endsAtUtc: '' }, NOW).value?.endsAt).toBeNull();
  });

  it('refuses a past or missing end date', () => {
    expect(validateLaunchPricingDraft({ ...draft, endsAtUtc: '2026-01-01T00:00' }, NOW).errors.endsAt).toMatch(/future/);
    expect(validateLaunchPricingDraft({ ...draft, endsAtUtc: '' }, NOW).errors.endsAt).toMatch(/Enter a date/);
  });

  it('refuses zero, negative, decimal, empty and too large prices', () => {
    for (const bad of ['0', '-5', '19.99', '', 'abc', '100001']) {
      const { value, errors } = validateLaunchPricingDraft({ ...draft, proRegularUsd: bad }, NOW);
      expect(value).toBeNull();
      expect(Object.keys(errors)).toEqual(['proRegularUsd']);
    }
    expect(validateLaunchPricingDraft({ ...draft, enterpriseRegularFromUsd: '100000' }, NOW).errors).toEqual({});
  });

  it('does not require the regular Enterprise price to be above the launch price', () => {
    expect(validateLaunchPricingDraft({ ...draft, enterpriseLaunchFromUsd: '900' }, NOW).errors).toEqual({});
  });

  it('round-trips the stored settings and maps server field errors', () => {
    expect(draftFromSettings({ endsAt: null, proRegularUsd: 45, enterpriseLaunchFromUsd: 450, enterpriseRegularFromUsd: 600 })).toEqual({
      ...draft,
      endsAtUtc: '',
      noEndDate: true,
    });
    expect(serverErrorsToForm({ endsAt: 'Must be in the future.', extra: 'Unknown field.' })).toEqual({ endsAt: 'Must be in the future.' });
    expect(serverErrorsToForm(undefined)).toEqual({});
  });
});
