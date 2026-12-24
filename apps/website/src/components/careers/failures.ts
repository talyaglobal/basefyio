import { FIELD_ORDER, waitParts, type FieldName, type FieldProblem, type Wait } from "./form-model.ts";
import type { UploadOutcome } from "./upload";

/** The name of a failure in `careers.apply.failures`; its heading is `<name>.title`. */
export type FailureName =
  | "captchaNeeded"
  | "timeout"
  | "network"
  | "validation"
  | "captcha"
  | "upload"
  | "tooLarge"
  | "fileType"
  | "applied"
  | "rate"
  | "careersClosed"
  | "roleClosed"
  | "storage"
  | "server";

/** A sentence of the form's own (a key under `careers.apply`), or one the server sent, shown as it is. */
export type Words =
  | FieldProblem
  | { key: `failures.${Exclude<FailureName, "timeout" | "rate">}.body` | "failures.rate.later" | `failures.rate.${Wait["key"]}`; values?: Record<string, string | number> }
  | { text: string };

export interface Failure {
  tone: "danger" | "warning";
  title: `failures.${FailureName}.title`;
  body: Words;
  /** Messages for fields, from the server's `details` or from here. */
  fields: Partial<Record<FieldName, Words>>;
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
export function fieldDetails(body: Record<string, unknown> | null): Partial<Record<FieldName, Words>> {
  const details = body?.details;
  const out: Partial<Record<FieldName, Words>> = {};
  if (details && typeof details === "object") {
    for (const [key, value] of Object.entries(details as Record<string, unknown>)) {
      const message = str(value);
      if (KNOWN.has(key) && message) out[key as FieldName] = { text: message };
    }
  }
  return out;
}

function failure(tone: Failure["tone"], name: Exclude<FailureName, "timeout" | "rate">, more: Partial<Failure> = {}): Failure {
  return { tone, title: `failures.${name}.title`, body: { key: `failures.${name}.body` }, fields: {}, ...more };
}

/**
 * What to tell the person for every way the submission can fail (plan 7.3). Never blames the
 * person for a server problem and always says whether the answers are kept.
 */
export function describeFailure(outcome: UploadOutcome, contactEmail: string): Failure {
  if (outcome.kind === "network") return failure("danger", "network");
  // Too long reads like unreachable, under its own heading.
  if (outcome.kind === "timeout") return { ...failure("danger", "network"), title: "failures.timeout.title" };

  const { status, body } = outcome;
  const code = str(body?.code);
  const message = str(body?.message);

  if (status === 400 && code === "validation_failed") return failure("danger", "validation", { fields: fieldDetails(body) });
  if (status === 400 && code?.startsWith("captcha")) return failure("danger", "captcha", { resetCaptcha: true });
  if (status === 400 && code === "invalid_upload") return failure("danger", "upload", { fields: { cv: { key: "errors.cvAgain" } } });
  if (status === 413 || code === "file_too_large") return failure("danger", "tooLarge", { fields: { cv: { key: "errors.cvSize" } } });
  if (status === 415 || code === "unsupported_file") return failure("danger", "fileType", { fields: { cv: { key: "errors.cvType" } } });
  if (status === 409 || code === "already_applied") {
    return failure("warning", "applied", { ...(message ? { body: { text: message } } : {}), backToCareers: true });
  }
  if (status === 429 || code === "rate_limited") {
    const details = body?.details as { retryAfterSeconds?: unknown } | undefined;
    const seconds = typeof details?.retryAfterSeconds === "number" ? details.retryAfterSeconds : null;
    const wait = seconds ? waitParts(seconds) : null;
    return {
      tone: "warning",
      title: "failures.rate.title",
      body: wait ? { key: `failures.rate.${wait.key}`, values: wait.values } : { key: "failures.rate.later" },
      fields: {},
    };
  }
  if (status === 404 && code === "careers_closed") return failure("warning", "careersClosed", { backToCareers: true });
  if (status === 404) return failure("warning", "roleClosed", { backToCareers: true });
  if (status === 503 || code === "storage_unavailable") return failure("danger", "storage");
  return failure("danger", "server", { body: { key: "failures.server.body", values: { email: contactEmail } } });
}
