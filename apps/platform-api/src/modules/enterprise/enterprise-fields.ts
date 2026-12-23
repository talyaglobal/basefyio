import { randomInt } from 'crypto';
import { isLocale } from '@basefyio/i18n';
import { ENTERPRISE_CHOICES, ENTERPRISE_LIMITS, EnterpriseChoiceField } from './enterprise.constants';

/**
 * Pure rules of the Enterprise inquiry form: field validation, normalisation and references.
 * No I/O, so the specs exercise them directly.
 */

/** The JSON fields the website form sends (plus `turnstileToken` and the honeypot `fax`). */
export interface RawInquiry {
  name?: unknown;
  email?: unknown;
  company?: unknown;
  building?: unknown;
  stack?: unknown;
  projects?: unknown;
  databaseSize?: unknown;
  apiRequests?: unknown;
  monthlyActiveUsers?: unknown;
  startWhen?: unknown;
  compliance?: unknown;
  locale?: unknown;
}

export interface InquiryInput {
  name: string;
  email: string;
  company: string;
  building: string;
  stack: string | null;
  projects: string | null;
  databaseSize: string | null;
  apiRequests: string | null;
  monthlyActiveUsers: string | null;
  startWhen: string | null;
  compliance: string | null;
  /** The language of the page; the requester's copy is written in it. Not stored: nothing of an inquiry is. */
  locale: string | null;
}

// eslint-disable-next-line no-control-regex
const CONTROL_KEEP_NEWLINES = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f‪-‮⁦-⁩]/g;
// eslint-disable-next-line no-control-regex
const CONTROL_ALL = /[\u0000-\u001f\u007f‪-‮⁦-⁩]/g;

const EMAIL_RE = /^[^\s@"<>(),;:\\[\]]+@[^\s@"<>(),;:\\[\]]+\.[^\s@"<>(),;:\\[\]]{2,}$/;

const NOT_TEXT = 'Send this answer as text.';

/** One line of text: no control characters, inner whitespace collapsed. */
export function singleLine(v: string): string {
  return v.normalize('NFC').replace(CONTROL_ALL, ' ').replace(/\s+/g, ' ').trim();
}

/** A paragraph field: line breaks kept (CRLF to LF), other control characters dropped. */
export function multiLine(v: string): string {
  return v.normalize('NFC').replace(/\r\n?/g, '\n').replace(CONTROL_KEEP_NEWLINES, '').replace(/\n{4,}/g, '\n\n\n').trim();
}

const len = (s: string) => Array.from(s).length;

/**
 * Validates and normalises the form. `errors` maps each field to a sentence the form shows
 * under it; an empty map means `value` is complete. A value that is not a string (a number,
 * an array, an object) is refused, never coerced.
 */
export function validateInquiry(raw: RawInquiry): { value: InquiryInput; errors: Record<string, string> } {
  const errors: Record<string, string> = {};
  const L = ENTERPRISE_LIMITS;

  /** The string value, '' when absent; null (with an error) when present but not a string. */
  const text = (field: keyof RawInquiry): string | null => {
    const v = raw[field];
    if (v === undefined || v === null) return '';
    if (typeof v !== 'string') {
      errors[field] = NOT_TEXT;
      return null;
    }
    return v;
  };

  const nameRaw = text('name');
  const name = nameRaw === null ? '' : singleLine(nameRaw);
  if (nameRaw !== null) {
    if (len(name) < L.name.min) errors.name = 'Enter your name.';
    else if (len(name) > L.name.max) errors.name = `Use at most ${L.name.max} characters.`;
  }

  const emailRaw = text('email');
  const email = emailRaw === null ? '' : singleLine(emailRaw).toLowerCase();
  if (emailRaw !== null) {
    if (!email) errors.email = 'Enter your work e-mail address.';
    else if (len(email) > L.email.max || !EMAIL_RE.test(email)) errors.email = 'Enter a valid e-mail address.';
  }

  const companyRaw = text('company');
  const company = companyRaw === null ? '' : singleLine(companyRaw);
  if (companyRaw !== null) {
    if (len(company) < L.company.min) errors.company = 'Enter your company or organisation.';
    else if (len(company) > L.company.max) errors.company = `Use at most ${L.company.max} characters.`;
  }

  const buildingRaw = text('building');
  const building = buildingRaw === null ? '' : multiLine(buildingRaw);
  if (buildingRaw !== null) {
    if (len(building) < L.building.min) errors.building = `Tell us what you are building in at least ${L.building.min} characters.`;
    else if (len(building) > L.building.max) errors.building = `Use at most ${L.building.max} characters.`;
  }

  const optionalText = (field: 'stack' | 'compliance', max: number): string | null => {
    const r = text(field);
    if (r === null) return null;
    const v = multiLine(r);
    if (len(v) > max) errors[field] = `Use at most ${max} characters.`;
    return v || null;
  };
  const stack = optionalText('stack', L.stack.max);
  const compliance = optionalText('compliance', L.compliance.max);

  const locale = text('locale')?.trim() || null;
  if (locale && !isLocale(locale)) errors.locale = 'Choose a supported language.';

  const choice = (field: EnterpriseChoiceField): string | null => {
    const r = text(field);
    if (r === null) return null;
    const v = r.trim();
    if (!v) return null;
    if (!Object.prototype.hasOwnProperty.call(ENTERPRISE_CHOICES[field], v)) {
      errors[field] = 'Choose one of the listed options.';
      return null;
    }
    return v;
  };

  return {
    errors,
    value: {
      name,
      email,
      company,
      building,
      stack,
      projects: choice('projects'),
      databaseSize: choice('databaseSize'),
      apiRequests: choice('apiRequests'),
      monthlyActiveUsers: choice('monthlyActiveUsers'),
      startWhen: choice('startWhen'),
      compliance,
      locale,
    },
  };
}

/** Crockford base32: no I, L, O, U. */
const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** `EQ-` + 6 random Crockford characters (about 10^9 values; nothing is stored, so not a sequence). */
export function newInquiryReference(): string {
  let out = 'EQ-';
  for (let i = 0; i < 6; i++) out += CROCKFORD[randomInt(CROCKFORD.length)];
  return out;
}
