/**
 * Company details for the legal pages and the footer. Every field starts empty on purpose: a value
 * is added here only when the company has confirmed it, and a page prints a field only when it is
 * filled. Nothing is invented.
 */
export interface CompanyDetails {
  /** Registered name of the company that operates the Service. */
  legalName: string;
  /** Registered office address, one line. */
  address: string;
  /** Trade or commercial registry number. */
  registrationNumber: string;
  /** Tax office and tax number. */
  taxId: string;
  /** Registered e-mail address (for example a KEP address), when one exists. */
  registeredEmail: string;
  /** Telephone number, when the company publishes one. */
  phone: string;
}

export const COMPANY: CompanyDetails = {
  legalName: "",
  address: "",
  registrationNumber: "",
  taxId: "",
  registeredEmail: "",
  phone: "",
};

const ORDER = ["legalName", "address", "registrationNumber", "taxId", "registeredEmail", "phone"] as const satisfies ReadonlyArray<keyof CompanyDetails>;

/** The filled fields with their values, in display order; their labels are `legal.company`. Empty when nothing is filled. */
export function companyRows(company: CompanyDetails = COMPANY): Array<{ field: (typeof ORDER)[number]; value: string }> {
  return ORDER.map((field) => ({ field, value: company[field].trim() })).filter((row) => row.value);
}
