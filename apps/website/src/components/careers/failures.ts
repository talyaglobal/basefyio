import { FIELD_ORDER, formatWait, type FieldName } from "./form-model";
import type { UploadOutcome } from "./upload";

export interface Failure {
  tone: "danger" | "warning";
  title: string;
  body: string;
  /** Messages for fields, from the server's `details`. */
  fields: Partial<Record<FieldName, string>>;
  /** The banner offers the way back to the careers page (the role or the whole program is closed). */
  backToCareers?: boolean;
  /** The human check token is spent or refused: draw a new widget. */
  resetCaptcha?: boolean;
}

const KNOWN = new Set<string>(FIELD_ORDER);

function str(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v : null;
}

/** The server's `details` as field messages (only fields the form has). */
export function fieldDetails(body: Record<string, unknown> | null): Partial<Record<FieldName, string>> {
  const details = body?.details;
  const out: Partial<Record<FieldName, string>> = {};
  if (details && typeof details === "object") {
    for (const [key, value] of Object.entries(details as Record<string, unknown>)) {
      const message = str(value);
      if (KNOWN.has(key) && message) out[key as FieldName] = message;
    }
  }
  return out;
}

/**
 * What to tell the person for every way the submission can fail (plan 7.3). Never blames the
 * person for a server problem and always says whether the answers are kept.
 */
export function describeFailure(outcome: UploadOutcome, contactEmail: string): Failure {
  if (outcome.kind === "network" || outcome.kind === "timeout") {
    return {
      tone: "danger",
      title: outcome.kind === "timeout" ? "The upload took too long" : "We could not reach the server",
      body: "Check your connection and send again. Your answers are kept on this page and on this device.",
      fields: {},
    };
  }

  const { status, body } = outcome;
  const code = str(body?.code);
  const message = str(body?.message);
  const fields = fieldDetails(body);

  if (status === 400 && code === "validation_failed") {
    return {
      tone: "danger",
      title: "Some answers need attention",
      body: "Fix the fields marked below and send again.",
      fields,
    };
  }
  if (status === 400 && code?.startsWith("captcha")) {
    return {
      tone: "danger",
      title: "We could not confirm you are human",
      body: "Complete the check above the Send button and send again.",
      fields: {},
      resetCaptcha: true,
    };
  }
  if (status === 400 && code === "invalid_upload") {
    return {
      tone: "danger",
      title: "We could not read the upload",
      body: "Choose your CV again (one PDF or DOCX file) and send again.",
      fields: { cv: "Choose your CV again." },
    };
  }
  if (status === 413 || code === "file_too_large") {
    return {
      tone: "danger",
      title: "That CV is too large",
      body: "The limit is 10 MB. Save the CV at a smaller size, choose it again and send again. Your other answers are kept.",
      fields: { cv: "The CV is larger than 10 MB. Choose a smaller file." },
    };
  }
  if (status === 415 || code === "unsupported_file") {
    return {
      tone: "danger",
      title: "We could not accept that file",
      body: "The CV must be a PDF or a Word (.docx) file. Export it in one of those formats, choose it again and send again.",
      fields: { cv: "The CV must be a PDF or a Word (.docx) file." },
    };
  }
  if (status === 409 || code === "already_applied") {
    return {
      tone: "warning",
      title: "You already applied for this role",
      body: message ?? "You applied for this role in the last 60 days. We will be in touch.",
      fields: {},
      backToCareers: true,
    };
  }
  if (status === 429 || code === "rate_limited") {
    const details = body?.details as { retryAfterSeconds?: unknown } | undefined;
    const wait = typeof details?.retryAfterSeconds === "number" ? details.retryAfterSeconds : null;
    return {
      tone: "warning",
      title: "Too many applications from here",
      body: wait
        ? `Please try again in about ${formatWait(wait)}. Your answers are kept on this page and on this device.`
        : "Please try again later. Your answers are kept on this page and on this device.",
      fields: {},
    };
  }
  if (status === 404 && code === "careers_closed") {
    return {
      tone: "warning",
      title: "We are not taking applications right now",
      body: "Applications are closed at the moment. Your answers stay on this device in case they open again.",
      fields: {},
      backToCareers: true,
    };
  }
  if (status === 404) {
    return {
      tone: "warning",
      title: "This role is no longer open",
      body: "The role was closed or removed while you were writing. Your answers stay on this device.",
      fields: {},
      backToCareers: true,
    };
  }
  if (status === 503 || code === "storage_unavailable") {
    return {
      tone: "danger",
      title: "We could not store your CV just now",
      body: "This is on our side. Your answers and your file are still here: send again in a few minutes.",
      fields: {},
    };
  }
  return {
    tone: "danger",
    title: "Something went wrong on our side",
    body: `Your answers are kept. Send again in a few minutes, and if it keeps happening write to ${contactEmail}.`,
    fields: {},
  };
}
