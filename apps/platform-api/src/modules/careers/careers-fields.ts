import { randomInt } from 'crypto';
import { isLocale } from '@basefyio/i18n';

/**
 * Pure rules of the careers intake and postings: field validation and normalisation of the
 * public form, references and slugs. No I/O, so the specs exercise them directly.
 */

/** The multipart text fields the public form sends (the file is `cv`, the honeypot `fax`). */
export interface RawApplication {
  fullName?: unknown;
  email?: unknown;
  phone?: unknown;
  location?: unknown;
  githubUrl?: unknown;
  linkedinUrl?: unknown;
  websiteUrl?: unknown;
  proudOf?: unknown;
  interest?: unknown;
  availability?: unknown;
  note?: unknown;
  heardFrom?: unknown;
  consentNotice?: unknown;
  talentPoolConsent?: unknown;
  locale?: unknown;
}

export interface ApplicationInput {
  fullName: string;
  email: string;
  phone: string | null;
  location: string;
  githubUrl: string | null;
  linkedinUrl: string | null;
  websiteUrl: string | null;
  proudOf: string;
  interest: string | null;
  availability: string | null;
  note: string | null;
  heardFrom: string | null;
  talentPoolConsent: boolean;
  /** The language of the page; the confirmation mail is written in it. */
  locale: string | null;
}

export const PROUD_OF_MIN = 100;
export const PROUD_OF_MAX = 2000;
export const LONG_TEXT_MAX = 2000;

// eslint-disable-next-line no-control-regex
const CONTROL_KEEP_NEWLINES = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f‪-‮⁦-⁩]/g;
// eslint-disable-next-line no-control-regex
const CONTROL_ALL = /[\u0000-\u001f\u007f‪-‮⁦-⁩]/g;

function str(v: unknown): string {
  if (Array.isArray(v)) v = v[0];
  return typeof v === 'string' ? v : v == null ? '' : String(v);
}

/** One line of text: no control characters, inner whitespace collapsed. */
export function singleLine(v: unknown): string {
  return str(v).normalize('NFC').replace(CONTROL_ALL, ' ').replace(/\s+/g, ' ').trim();
}

/** A paragraph field: line breaks kept (CRLF to LF), other control characters dropped. */
export function multiLine(v: unknown): string {
  return str(v).normalize('NFC').replace(/\r\n?/g, '\n').replace(CONTROL_KEEP_NEWLINES, '').replace(/\n{4,}/g, '\n\n\n').trim();
}

export function truthy(v: unknown): boolean {
  const s = str(v).trim().toLowerCase();
  return s === 'true' || s === '1' || s === 'on' || s === 'yes';
}

export function normaliseEmail(v: unknown): string | null {
  const email = singleLine(v).toLowerCase();
  if (email.length < 6 || email.length > 320) return null;
  if (!/^[^\s@"<>(),;:\\[\]]+@[^\s@"<>(),;:\\[\]]+\.[^\s@"<>(),;:\\[\]]{2,}$/.test(email)) return null;
  return email;
}

/**
 * An http(s) URL, normalised: scheme added when missing, no credentials, a dotted host,
 * no fragment, at most 300 characters. `host` restricts the domain (github.com, linkedin.com).
 */
export function normaliseUrl(raw: string, host?: string): string | null {
  let s = raw.trim();
  if (!s) return null;
  if (!/^[a-z][a-z0-9+.-]*:/i.test(s)) s = `https://${s.replace(/^\/+/, '')}`;
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  if (u.username || u.password) return null;
  const h = u.hostname.toLowerCase();
  if (!h.includes('.') || h.endsWith('.')) return null;
  if (host && h !== host && !h.endsWith(`.${host}`)) return null;
  u.hash = '';
  const out = u.toString();
  return out.length <= 300 ? out : null;
}

const HANDLE = /^[A-Za-z0-9](?:[A-Za-z0-9_-]{0,98})(?:\/[A-Za-z0-9._-]{1,100})?\/?$/;

/** GitHub: a full URL on github.com, or what follows the form's fixed `github.com/` prefix. */
export function normaliseGithub(v: unknown): string | null | 'invalid' {
  const s = singleLine(v).replace(/^@/, '');
  if (!s) return null;
  if (!/github\.com/i.test(s) && HANDLE.test(s)) return `https://github.com/${s.replace(/\/$/, '')}`;
  return normaliseUrl(s.replace(/^(www\.)?github\.com\//i, 'https://github.com/'), 'github.com') ?? 'invalid';
}

/** LinkedIn: a full URL on linkedin.com, or what follows the form's fixed `linkedin.com/in/` prefix. */
export function normaliseLinkedin(v: unknown): string | null | 'invalid' {
  const s = singleLine(v).replace(/^@/, '');
  if (!s) return null;
  if (/^[A-Za-z0-9][A-Za-z0-9_-]{1,99}\/?$/.test(s)) return `https://www.linkedin.com/in/${s.replace(/\/$/, '')}`;
  return normaliseUrl(s, 'linkedin.com') ?? 'invalid';
}

export function normaliseWebsite(v: unknown): string | null | 'invalid' {
  const s = singleLine(v);
  if (!s) return null;
  return normaliseUrl(s) ?? 'invalid';
}

/**
 * Validates and normalises the public form. `errors` maps each field to a sentence the form
 * shows under it; an empty map means `value` is complete.
 */
export function validateApplication(
  raw: RawApplication,
  opts: { openApplication: boolean; hasCv: boolean },
): { value: ApplicationInput; errors: Record<string, string> } {
  const errors: Record<string, string> = {};
  const len = (s: string) => Array.from(s).length;

  const fullName = singleLine(raw.fullName);
  if (len(fullName) < 2) errors.fullName = 'Enter your full name.';
  else if (len(fullName) > 160) errors.fullName = 'Use at most 160 characters.';

  const email = normaliseEmail(raw.email);
  if (!email) errors.email = 'Enter a valid e-mail address.';

  const location = singleLine(raw.location);
  if (len(location) < 2) errors.location = 'Tell us where you are based (city, country).';
  else if (len(location) > 160) errors.location = 'Use at most 160 characters.';

  const phone = singleLine(raw.phone);
  if (phone && (len(phone) > 40 || !/^\+?[0-9 ().-]{5,40}$/.test(phone))) {
    errors.phone = 'Enter a phone number with digits, spaces and an optional leading +.';
  }

  const githubUrl = normaliseGithub(raw.githubUrl);
  if (githubUrl === 'invalid') errors.githubUrl = 'Enter a GitHub username or a github.com address.';
  const linkedinUrl = normaliseLinkedin(raw.linkedinUrl);
  if (linkedinUrl === 'invalid') errors.linkedinUrl = 'Enter a LinkedIn profile name or a linkedin.com address.';
  const websiteUrl = normaliseWebsite(raw.websiteUrl);
  if (websiteUrl === 'invalid') errors.websiteUrl = 'Enter a web address starting with http:// or https://.';

  const proudOf = multiLine(raw.proudOf);
  if (len(proudOf) < PROUD_OF_MIN) errors.proudOf = `Write at least ${PROUD_OF_MIN} characters.`;
  else if (len(proudOf) > PROUD_OF_MAX) errors.proudOf = `Use at most ${PROUD_OF_MAX} characters.`;

  const interest = multiLine(raw.interest);
  if (opts.openApplication && !interest) errors.interest = 'Tell us what you would like to work on.';
  else if (len(interest) > LONG_TEXT_MAX) errors.interest = `Use at most ${LONG_TEXT_MAX} characters.`;

  const availability = singleLine(raw.availability);
  if (len(availability) > 200) errors.availability = 'Use at most 200 characters.';
  const note = multiLine(raw.note);
  if (len(note) > LONG_TEXT_MAX) errors.note = `Use at most ${LONG_TEXT_MAX} characters.`;
  const heardFrom = singleLine(raw.heardFrom);
  if (len(heardFrom) > 80) errors.heardFrom = 'Use at most 80 characters.';

  const locale = singleLine(raw.locale);
  if (locale && !isLocale(locale)) errors.locale = 'Choose a supported language.';

  if (!truthy(raw.consentNotice)) errors.consentNotice = 'Confirm that you have read the applicant privacy notice.';
  if (!opts.hasCv) errors.cv = 'Attach your CV as a PDF or DOCX file.';

  return {
    errors,
    value: {
      fullName,
      email: email ?? '',
      phone: phone || null,
      location,
      githubUrl: githubUrl === 'invalid' ? null : githubUrl,
      linkedinUrl: linkedinUrl === 'invalid' ? null : linkedinUrl,
      websiteUrl: websiteUrl === 'invalid' ? null : websiteUrl,
      proudOf,
      interest: interest || null,
      availability: availability || null,
      note: note || null,
      heardFrom: heardFrom || null,
      talentPoolConsent: truthy(raw.talentPoolConsent),
      locale: locale || null,
    },
  };
}

/** Crockford base32: no I, L, O, U. */
const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** `BF-` + 6 random Crockford characters (about 10^9 values; not a sequence, retried on a collision). */
export function newReference(): string {
  let out = 'BF-';
  for (let i = 0; i < 6; i++) out += CROCKFORD[randomInt(CROCKFORD.length)];
  return out;
}

export const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,118}[a-z0-9])?$/;

/** A URL slug from a title: lower case ASCII, digits and single hyphens, at most 120 characters. */
export function slugify(title: string): string {
  const s = String(title ?? '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/ı/g, 'i')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 120)
    .replace(/-+$/g, '');
  return s || 'role';
}
