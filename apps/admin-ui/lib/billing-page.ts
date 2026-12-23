const FIELDS = ['companyName', 'billingEmail', 'taxId', 'phone', 'addressLine1', 'city', 'state', 'postalCode', 'country'] as const;

export type BillingAccountForm = Record<(typeof FIELDS)[number], string>;

/** The billing details form for an account; an organization without one starts with an empty form. */
export function billingAccountForm(account: Partial<Record<string, unknown>> | null | undefined): BillingAccountForm {
  return Object.fromEntries(FIELDS.map((field) => [field, String(account?.[field] ?? '')])) as BillingAccountForm;
}

/**
 * Whether the plan, the plan list or the card could not be read. Without them the page would say
 * "No Plan" and ask for a card the customer already gave.
 */
export function billingIncomplete(results: ReadonlyArray<{ status: 'fulfilled' | 'rejected' }>, needed: readonly number[]): boolean {
  return needed.some((i) => results[i]?.status === 'rejected');
}
