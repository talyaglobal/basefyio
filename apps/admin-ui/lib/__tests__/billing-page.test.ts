import { describe, expect, it } from 'vitest';
import { billingAccountForm, billingIncomplete } from '../billing-page';

describe('billing details form', () => {
  it('shows what is stored', () => {
    expect(billingAccountForm({ companyName: 'Acme', taxId: '42', country: null, id: 'x' })).toEqual({
      companyName: 'Acme', billingEmail: '', taxId: '42', phone: '', addressLine1: '', city: '', state: '', postalCode: '', country: '',
    });
  });

  it('is empty for an organization without billing details', () => {
    expect(new Set(Object.values(billingAccountForm(null)))).toEqual(new Set(['']));
  });
});

it('notices when the plan or the card could not be read', () => {
  const ok = { status: 'fulfilled' } as const;
  const failed = { status: 'rejected' } as const;
  expect(billingIncomplete([ok, ok, failed], [0, 1])).toBe(false);
  expect(billingIncomplete([ok, failed, ok], [0, 1])).toBe(true);
});
