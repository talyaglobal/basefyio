import { BadRequestException, PayloadTooLargeException, UnprocessableEntityException } from '@nestjs/common';
import { RESERVED_FIELDS } from '@basefyio/data-engine';
import { PatternTimeoutError, testPattern } from './pattern-test';
import { coded, codedBody } from '../../common/errors/coded';

export const MAX_DOCUMENT_BYTES = 1024 * 1024;
export const MAX_ARRAY_ITEMS = 1000;
export const MAX_NESTING_DEPTH = 8;

type Field = {
  name: string;
  kind?: string;
  type?: string;
  required?: boolean;
  children?: Field[];
  itemSchema?: Field;
  validationRules?: Rule[];
};

type Rule = { type?: string; config?: Record<string, unknown>; errorMessage?: string };

/**
 * Entities created from this moment on have their fields' validation rules enforced on every
 * write (#447). Rules on older entities were stored but never applied, and apps built on them may
 * write values the rules would refuse; they keep today's behaviour until their owner opts in.
 */
export const RULES_ENFORCED_FROM = new Date('2026-12-14T00:00:00Z');

export function enforcesRules(def: { createdAt?: Date | string | null } | null | undefined): boolean {
  if (!def?.createdAt) return false;
  return new Date(def.createdAt).getTime() >= RULES_ENFORCED_FROM.getTime();
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_RE = /^\+?[0-9\s\-().]+$/;

/** Longer than any address that can receive mail; also keeps the check below fast. */
const MAX_EMAIL_LENGTH = 320;

/** `testPattern`, with a pattern that does not finish refused at once: the next document would hang on it too. */
function matches(path: string, pattern: string, value: string): boolean | null {
  try {
    return testPattern(pattern, value);
  } catch (err) {
    if (err instanceof PatternTimeoutError) {
      throw new BadRequestException(
        coded('DOCUMENT_PATTERN_TOO_SLOW', `The pattern of "${path}" took too long to check this value. Simplify the pattern: repeated groups such as (a+)+ are slow.`, { field: path }),
      );
    }
    throw err;
  }
}

/** One broken rule: the English sentence, and what a page needs to say it in the reader's language (`details.fields`). */
interface Problem {
  text: string;
  field: string;
  code: string;
  params?: Record<string, string | number>;
}

function refusal(problems: Problem[]) {
  const errors = problems.map((p) => p.text);
  const fields = problems.map(({ field, code, params }) => ({ field, code, ...(params ? { params } : {}) }));
  return { errors, reason: errors.join('; '), fields };
}

/** Errors of one value against its field's rules; rules that do not fit the value's type are skipped. */
function checkRules(path: string, v: unknown, rules: Rule[] | undefined, errors: Problem[]): void {
  if (!Array.isArray(rules)) return;
  for (const rule of rules) {
    const c = (rule?.config ?? {}) as Record<string, unknown>;
    const n = typeof c.value === 'number' ? c.value : NaN;
    let failed: Omit<Problem, 'field'> | null = null;
    switch (rule?.type) {
      case 'minLength':
        if (typeof v === 'string' && [...v].length < n) failed = { text: `"${path}" must be at least ${n} characters`, code: 'FIELD_TOO_SHORT', params: { min: n } };
        break;
      case 'maxLength':
        if (typeof v === 'string' && [...v].length > n) failed = { text: `"${path}" must be at most ${n} characters`, code: 'FIELD_TOO_LONG', params: { max: n } };
        break;
      case 'minValue':
        if (typeof v === 'number' && v < n) failed = { text: `"${path}" must be at least ${n}`, code: 'FIELD_TOO_SMALL', params: { min: n } };
        break;
      case 'maxValue':
        if (typeof v === 'number' && v > n) failed = { text: `"${path}" must be at most ${n}`, code: 'FIELD_TOO_BIG', params: { max: n } };
        break;
      case 'regex':
        if (typeof v === 'string' && typeof c.pattern === 'string') {
          if (matches(path, c.pattern, v) === false) failed = { text: `"${path}" does not match the required pattern`, code: 'FIELD_FORMAT' };
        }
        break;
      case 'email':
        if (typeof v === 'string' && (v.length > MAX_EMAIL_LENGTH || !EMAIL_RE.test(v))) failed = { text: `"${path}" must be an email address`, code: 'FIELD_NOT_EMAIL' };
        break;
      case 'phone':
        if (typeof v === 'string') {
          const own = typeof c.pattern === 'string' ? matches(path, c.pattern, v) : null;
          if (!(own ?? PHONE_RE.test(v))) failed = { text: `"${path}" must be a phone number`, code: 'FIELD_NOT_PHONE' };
        }
        break;
    }
    if (!failed) continue;
    // The project's own words for a broken rule are shown as they were written.
    const message = typeof rule.errorMessage === 'string' && rule.errorMessage.trim() ? rule.errorMessage : null;
    errors.push(message ? { text: `"${path}": ${message}`, field: path, code: 'FIELD_RULE', params: { message } } : { ...failed, field: path });
  }
}

function demandedByRule(f: Field): boolean {
  return Array.isArray(f.validationRules) && f.validationRules.some((r) => r?.type === 'required');
}

const STRING_TYPES = new Set(['text', 'longText', 'email', 'phone', 'url', 'date', 'datetime']);
const NUMBER_TYPES = new Set(['number', 'currency']);

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function checkShape(value: unknown, depth: number): void {
  if (depth > MAX_NESTING_DEPTH) {
    throw new BadRequestException(coded('DOCUMENT_TOO_DEEP', `Document nesting exceeds ${MAX_NESTING_DEPTH} levels`, { max: MAX_NESTING_DEPTH }));
  }
  if (Array.isArray(value)) {
    if (value.length > MAX_ARRAY_ITEMS) {
      throw new BadRequestException(coded('DOCUMENT_ARRAY_TOO_LONG', `Arrays are limited to ${MAX_ARRAY_ITEMS} items`, { max: MAX_ARRAY_ITEMS }));
    }
    for (const v of value) checkShape(v, depth + 1);
  } else if (isObject(value)) {
    for (const v of Object.values(value)) checkShape(v, depth + 1);
  }
}

/** Which document-store limit a document breaks. */
export type DocumentLimit = 'size' | 'depth' | 'array';

export interface DocumentLimitViolation {
  limit: DocumentLimit;
  /** Short English reason, safe to show (no document content). */
  reason: string;
}

/**
 * The same size, nesting and array limits `validateDocument` enforces, as a verdict instead of an exception:
 * a bulk writer (a migration) skips and reports a document that breaks one, it never truncates it.
 * Depth counts like `checkShape`: the document itself is level 1.
 */
export function documentLimitViolation(doc: unknown): DocumentLimitViolation | null {
  if (Buffer.byteLength(JSON.stringify(doc), 'utf8') > MAX_DOCUMENT_BYTES) {
    return { limit: 'size', reason: `larger than the ${MAX_DOCUMENT_BYTES / 1024} KB document limit` };
  }
  const walk = (value: unknown, depth: number): DocumentLimitViolation | null => {
    if (depth > MAX_NESTING_DEPTH) {
      return { limit: 'depth', reason: `nested deeper than ${MAX_NESTING_DEPTH} levels` };
    }
    if (Array.isArray(value)) {
      if (value.length > MAX_ARRAY_ITEMS) {
        return { limit: 'array', reason: `holds an array with more than ${MAX_ARRAY_ITEMS} items` };
      }
      for (const v of value) {
        const hit = walk(v, depth + 1);
        if (hit) return hit;
      }
    } else if (isObject(value)) {
      for (const v of Object.values(value)) {
        const hit = walk(v, depth + 1);
        if (hit) return hit;
      }
    }
    return null;
  };
  return walk(doc, 1);
}

function checkFields(
  doc: Record<string, unknown>,
  fields: Field[],
  partial: boolean,
  prefix: string,
  errors: Problem[],
  rules = false,
): void {
  const required = (f: Field) => !!f.required || (rules && demandedByRule(f));
  for (const f of fields) {
    const path = prefix ? `${prefix}.${f.name}` : f.name;
    const v = doc[f.name];
    if ((v === undefined || v === null) && f.kind === 'object' && f.children?.some(required) && !partial) {
      checkFields({}, f.children!, false, path, errors, rules);
      continue;
    }
    if (v === undefined || v === null) {
      if (required(f) && !partial && f.kind !== 'computed' && f.kind !== 'counter' && f.kind !== 'viewerState') {
        errors.push({ text: `"${path}" is required`, field: path, code: 'FIELD_REQUIRED' });
      }
      if (v === null && required(f) && partial) errors.push({ text: `"${path}" is required and cannot be null`, field: path, code: 'FIELD_REQUIRED' });
      continue;
    }
    if (rules) checkRules(path, v, f.validationRules, errors);
    if (f.kind === 'scalar' || (!f.kind && f.type)) {
      if (STRING_TYPES.has(f.type ?? '') && typeof v !== 'string') errors.push({ text: `"${path}" must be a string`, field: path, code: 'FIELD_NOT_TEXT' });
      else if (NUMBER_TYPES.has(f.type ?? '') && (typeof v !== 'number' || !Number.isFinite(v))) errors.push({ text: `"${path}" must be a number`, field: path, code: 'FIELD_NOT_NUMBER' });
      else if (f.type === 'boolean' && typeof v !== 'boolean') errors.push({ text: `"${path}" must be a boolean`, field: path, code: 'FIELD_NOT_BOOLEAN' });
      else if (f.type === 'multiLookup' && !Array.isArray(v)) errors.push({ text: `"${path}" must be an array`, field: path, code: 'FIELD_NOT_LIST' });
    } else if (f.kind === 'object') {
      if (!isObject(v)) errors.push({ text: `"${path}" must be an object`, field: path, code: 'FIELD_NOT_OBJECT' });
      else if (f.children?.length) checkFields(v, f.children, partial, path, errors, rules);
    } else if (f.kind === 'array') {
      if (!Array.isArray(v)) errors.push({ text: `"${path}" must be an array`, field: path, code: 'FIELD_NOT_LIST' });
    }
  }
}

/**
 * Top-level keys starting with `_` belong to the system (AZ-14). The envelope fields a read returns
 * (`_id`, `_version`, `_status`, `_deletedAt`, ...) are dropped, so a document read back can be written
 * again and none of them can be set by a client. Any other `_` key (`_deleted`, `_secret`) is refused
 * with 422 instead of being stored. Nested keys are user data and stay as they are.
 */
export function stripSystemFields(body: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const refused: string[] = [];
  for (const [key, value] of Object.entries(body)) {
    if (!key.startsWith('_')) out[key] = value;
    else if (!RESERVED_FIELDS.has(key)) refused.push(key);
  }
  if (refused.length) {
    const { errors, reason, fields } = refusal(
      refused.map((k) => ({ text: `"${k}" is not allowed: fields starting with "_" are reserved for the system`, field: k, code: 'FIELD_RESERVED' })),
    );
    throw new UnprocessableEntityException(codedBody(coded('DOCUMENT_NOT_VALID', `Validation failed: ${reason}`, { reason, fields }), { errors }));
  }
  return out;
}

/**
 * Validate a document before a write and return what may be stored: it must be a plain object
 * (not an array), within the size, array and nesting limits, free of `_` keys other than the
 * envelope fields (which are dropped, see {@link stripSystemFields}), and match the entity's declared
 * fields (required fields and scalar types). `partial` (PATCH) skips the
 * required-field check for fields that are absent. `enforceRules` also applies each field's
 * validation rules (see {@link enforcesRules}).
 */
export function validateDocument(
  input: unknown,
  fields: unknown,
  opts: { partial?: boolean; enforceRules?: boolean } = {},
): Record<string, unknown> {
  if (!isObject(input)) {
    throw new BadRequestException('Request body must be a JSON object');
  }
  const body = stripSystemFields(input);
  if (Buffer.byteLength(JSON.stringify(body), 'utf8') > MAX_DOCUMENT_BYTES) {
    throw new PayloadTooLargeException(coded('DOCUMENT_TOO_LARGE', `Document exceeds the ${MAX_DOCUMENT_BYTES / 1024 / 1024} MB limit`, { max: MAX_DOCUMENT_BYTES / 1024 / 1024 }));
  }
  checkShape(body, 1);
  if (Array.isArray(fields) && fields.length) {
    const problems: Problem[] = [];
    checkFields(body, fields as Field[], !!opts.partial, '', problems, !!opts.enforceRules);
    if (problems.length) {
      const { errors, reason, fields: broken } = refusal(problems);
      throw new BadRequestException(codedBody(coded('DOCUMENT_NOT_VALID', `Validation failed: ${reason}`, { reason, fields: broken }), { errors }));
    }
  }
  return body;
}
