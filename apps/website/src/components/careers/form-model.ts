/**
 * The rules of the application form, in one place and free of React so they can be tested.
 * They mirror the API's rules (apps/platform-api/src/modules/careers/careers-fields.ts): the same
 * limits, counted the same way (characters, not UTF-16 units). The server decides; these checks
 * only tell the person early.
 */

/** Version of the applicant privacy notice: sent as `consentNotice` only when the box is checked. */
export const NOTICE_VERSION = "2026-12-15";

export const CV_MAX_BYTES = 10 * 1024 * 1024;
export const CV_ACCEPT = ".pdf,.docx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document";

export const LIMITS = {
  fullName: 160,
  location: 160,
  phone: 40,
  proudMin: 100,
  proudMax: 2000,
  longText: 2000,
  availability: 200,
  heardFrom: 80,
} as const;

export type TextField =
  | "fullName"
  | "email"
  | "phone"
  | "location"
  | "githubUrl"
  | "linkedinUrl"
  | "websiteUrl"
  | "proudOf"
  | "interest"
  | "availability"
  | "note"
  | "heardFrom";

export type FieldName = TextField | "cv" | "consentNotice";

export type Values = Record<TextField, string>;

export const EMPTY_VALUES: Values = {
  fullName: "",
  email: "",
  phone: "",
  location: "",
  githubUrl: "",
  linkedinUrl: "",
  websiteUrl: "",
  proudOf: "",
  interest: "",
  availability: "",
  note: "",
  heardFrom: "",
};

/** Fields in the order they appear on the page (the order of the error summary and of "first invalid"). */
export const FIELD_ORDER: FieldName[] = [
  "fullName",
  "email",
  "location",
  "phone",
  "cv",
  "githubUrl",
  "linkedinUrl",
  "websiteUrl",
  "proudOf",
  "interest",
  "availability",
  "note",
  "heardFrom",
  "consentNotice",
];

export const SECTION_FIELDS = {
  about: ["fullName", "email", "location", "phone"],
  work: ["cv", "githubUrl", "linkedinUrl", "websiteUrl", "proudOf", "interest"],
  practical: ["availability", "note", "heardFrom"],
} as const satisfies Record<string, readonly FieldName[]>;

export type SectionId = keyof typeof SECTION_FIELDS;

export const controlId = (name: FieldName): string => `f-${name}`;

export const HEARD_FROM_OPTIONS = [
  "A search engine",
  "GitHub",
  "The changelog or the blog",
  "A friend or colleague",
  "Social media",
  "Somewhere else",
].map((label) => ({ value: label, label }));

const chars = (s: string) => Array.from(s).length;

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f‪-‮⁦-⁩]/g;

/** One line of text, as the API reads it: control characters out, spaces collapsed. */
export function singleLine(v: string): string {
  return v.normalize("NFC").replace(CONTROL, " ").replace(/\s+/g, " ").trim();
}

/** A paragraph, as the API reads it: line breaks kept, the rest trimmed. */
export function multiLine(v: string): string {
  return v.normalize("NFC").replace(/\r\n?/g, "\n").replace(/\n{4,}/g, "\n\n\n").trim();
}

const EMAIL = /^[^\s@"<>(),;:\\[\]]+@[^\s@"<>(),;:\\[\]]+\.[^\s@"<>(),;:\\[\]]{2,}$/;

export function emailOk(v: string): boolean {
  const e = singleLine(v).toLowerCase();
  return e.length >= 6 && e.length <= 320 && EMAIL.test(e);
}

/** An http(s) address with a dotted host, no credentials, at most 300 characters; `host` restricts the domain. */
function urlOk(raw: string, host?: string): boolean {
  let s = raw.trim();
  if (!s) return false;
  if (!/^[a-z][a-z0-9+.-]*:/i.test(s)) s = `https://${s.replace(/^\/+/, "")}`;
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return false;
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return false;
  if (u.username || u.password) return false;
  const h = u.hostname.toLowerCase();
  if (!h.includes(".") || h.endsWith(".")) return false;
  if (host && h !== host && !h.endsWith(`.${host}`)) return false;
  u.hash = "";
  return u.toString().length <= 300;
}

const HANDLE = /^[A-Za-z0-9](?:[A-Za-z0-9_-]{0,98})(?:\/[A-Za-z0-9._-]{1,100})?\/?$/;

export function githubOk(v: string): boolean {
  const s = singleLine(v).replace(/^@/, "");
  if (!s) return true;
  if (!/github\.com/i.test(s) && HANDLE.test(s)) return true;
  return urlOk(s.replace(/^(www\.)?github\.com\//i, "https://github.com/"), "github.com");
}

export function linkedinOk(v: string): boolean {
  const s = singleLine(v).replace(/^@/, "");
  if (!s) return true;
  if (/^[A-Za-z0-9][A-Za-z0-9_-]{1,99}\/?$/.test(s)) return true;
  return urlOk(s, "linkedin.com");
}

export function websiteOk(v: string): boolean {
  const s = singleLine(v);
  return !s || urlOk(s);
}

/**
 * The fixed start of a prefixed input is shown beside it, so a pasted full address would double it:
 * remove what the prefix already says.
 */
export function stripPrefix(name: "githubUrl" | "linkedinUrl" | "websiteUrl", v: string): string {
  const re = {
    githubUrl: /^\s*(?:https?:\/\/)?(?:www\.)?github\.com\//i,
    linkedinUrl: /^\s*(?:https?:\/\/)?(?:[a-z]{2,3}\.)?(?:www\.)?linkedin\.com\/in\//i,
    websiteUrl: /^\s*https:\/\//i,
  }[name];
  return v.replace(re, "");
}

export interface FormContext {
  /** The general application: "What would you like to work on?" is required. */
  openApplication: boolean;
  cv: File | null;
  consent: boolean;
}

/** The message under a field, or null when it is fine. Same sentences as the API's. */
export function validateField(name: FieldName, values: Values, ctx: FormContext): string | null {
  switch (name) {
    case "fullName": {
      const n = chars(singleLine(values.fullName));
      return n < 2 ? "Enter your full name." : n > LIMITS.fullName ? `Use at most ${LIMITS.fullName} characters.` : null;
    }
    case "email":
      return emailOk(values.email) ? null : "Enter a valid e-mail address.";
    case "location": {
      const n = chars(singleLine(values.location));
      return n < 2
        ? "Tell us where you are based (city, country)."
        : n > LIMITS.location
          ? `Use at most ${LIMITS.location} characters.`
          : null;
    }
    case "phone": {
      const p = singleLine(values.phone);
      return p && (chars(p) > LIMITS.phone || !/^\+?[0-9 ().-]{5,40}$/.test(p))
        ? "Enter a phone number with digits, spaces and an optional leading +."
        : null;
    }
    case "githubUrl":
      return githubOk(values.githubUrl) ? null : "Enter a GitHub username or a github.com address.";
    case "linkedinUrl":
      return linkedinOk(values.linkedinUrl) ? null : "Enter a LinkedIn profile name or a linkedin.com address.";
    case "websiteUrl":
      return websiteOk(values.websiteUrl) ? null : "Enter a web address, such as example.com/portfolio.";
    case "proudOf": {
      const n = chars(multiLine(values.proudOf));
      return n < LIMITS.proudMin
        ? `Write at least ${LIMITS.proudMin} characters.`
        : n > LIMITS.proudMax
          ? `Use at most ${LIMITS.proudMax} characters.`
          : null;
    }
    case "interest": {
      const t = multiLine(values.interest);
      if (ctx.openApplication && !t) return "Tell us what you would like to work on.";
      return chars(t) > LIMITS.longText ? `Use at most ${LIMITS.longText} characters.` : null;
    }
    case "availability":
      return chars(singleLine(values.availability)) > LIMITS.availability ? `Use at most ${LIMITS.availability} characters.` : null;
    case "note":
      return chars(multiLine(values.note)) > LIMITS.longText ? `Use at most ${LIMITS.longText} characters.` : null;
    case "heardFrom":
      return chars(singleLine(values.heardFrom)) > LIMITS.heardFrom ? `Use at most ${LIMITS.heardFrom} characters.` : null;
    case "cv":
      if (!ctx.cv) return "Attach your CV as a PDF or DOCX file.";
      return cvProblem(ctx.cv);
    case "consentNotice":
      return ctx.consent ? null : "Confirm that you have read the applicant privacy notice.";
  }
}

/** Type and size of a chosen file, checked from its name and size (the server reads the bytes). */
export function cvProblem(file: { name: string; size: number }): string | null {
  if (!/\.(pdf|docx)$/i.test(file.name)) return "The CV must be a PDF or a Word (.docx) file.";
  if (file.size > CV_MAX_BYTES) return "The CV is larger than 10 MB. Choose a smaller file.";
  if (file.size === 0) return "That file is empty. Choose your CV again.";
  return null;
}

export function validateAll(values: Values, ctx: FormContext): Partial<Record<FieldName, string>> {
  const out: Partial<Record<FieldName, string>> = {};
  for (const name of FIELD_ORDER) {
    if (name === "interest" && !ctx.openApplication && !singleLine(values.interest)) continue;
    const message = validateField(name, values, ctx);
    if (message) out[name] = message;
  }
  return out;
}

/** The text fields that are kept as a draft. Never the file, never the consent. */
export const DRAFT_FIELDS = Object.keys(EMPTY_VALUES) as TextField[];

export const draftKey = (slug: string): string => `basefyio-careers-draft:${slug}`;

export function hasDraftContent(values: Values): boolean {
  return DRAFT_FIELDS.some((f) => values[f].trim() !== "");
}

/** "12 minutes", "1 hour 5 minutes", "45 seconds": the wait of a 429, in words. */
export function formatWait(seconds: number): string {
  const s = Math.max(1, Math.round(seconds));
  if (s < 90) return `${s} ${s === 1 ? "second" : "seconds"}`;
  const m = Math.round(s / 60);
  if (m < 90) return `${m} minutes`;
  const h = Math.floor(m / 60);
  const rest = m % 60;
  return `${h} ${h === 1 ? "hour" : "hours"}${rest ? ` ${rest} minutes` : ""}`;
}
