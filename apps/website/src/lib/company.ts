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

const LABELS: Array<[keyof CompanyDetails, string]> = [
  ["legalName", "Company"],
  ["address", "Address"],
  ["registrationNumber", "Registration number"],
  ["taxId", "Tax details"],
  ["registeredEmail", "Registered e-mail"],
  ["phone", "Telephone"],
];

/** The filled fields, as label and value pairs, in display order. Empty when nothing is filled. */
export function companyRows(company: CompanyDetails = COMPANY): Array<{ label: string; value: string }> {
  return LABELS.flatMap(([key, label]) => {
    const value = company[key].trim();
    return value ? [{ label, value }] : [];
  });
}
