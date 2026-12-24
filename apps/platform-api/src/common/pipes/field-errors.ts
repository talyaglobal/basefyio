import type { ValidationError } from '@nestjs/common';
import { getMetadataStorage } from 'class-validator';

/** One broken rule of one field, for a page that says it in the reader's language. */
export interface FieldError {
  /** Path in the request body: `name`, `tables.0.schema`. */
  field: string;
  /** Left out for a rule without a fixed meaning: the page then shows the server's sentence. */
  code?: string;
  /** The values of the rule, e.g. `{ min: 3 }`. */
  params?: Record<string, string | number>;
}

type Rule = { code: string; params?: (constraints: unknown[]) => Record<string, unknown> };
const list = (value: unknown) =>
  (Array.isArray(value) ? value : value && typeof value === 'object' ? Object.values(value) : []).map(String).join(', ');

/** class-validator's rule names. Codes are stable, like every error code: docs/ops/i18n-guards.md. */
const RULES: Record<string, Rule> = {
  isString: { code: 'FIELD_NOT_TEXT' },
  isNotEmpty: { code: 'FIELD_EMPTY' },
  isBoolean: { code: 'FIELD_NOT_BOOLEAN' },
  isInt: { code: 'FIELD_NOT_INTEGER' },
  isNumber: { code: 'FIELD_NOT_NUMBER' },
  minLength: { code: 'FIELD_TOO_SHORT', params: ([min]) => ({ min }) },
  maxLength: { code: 'FIELD_TOO_LONG', params: ([max]) => ({ max }) },
  isLength: { code: 'FIELD_LENGTH', params: ([min, max]) => ({ min, max }) },
  min: { code: 'FIELD_TOO_SMALL', params: ([min]) => ({ min }) },
  max: { code: 'FIELD_TOO_BIG', params: ([max]) => ({ max }) },
  isIn: { code: 'FIELD_NOT_ALLOWED', params: ([allowed]) => ({ allowed: list(allowed) }) },
  isEnum: { code: 'FIELD_NOT_ALLOWED', params: ([, allowed]) => ({ allowed: list(allowed) }) },
  isArray: { code: 'FIELD_NOT_LIST' },
  arrayMinSize: { code: 'FIELD_TOO_FEW', params: ([min]) => ({ min }) },
  arrayMaxSize: { code: 'FIELD_TOO_MANY', params: ([max]) => ({ max }) },
  isObject: { code: 'FIELD_NOT_OBJECT' },
  isUuid: { code: 'FIELD_NOT_UUID' },
  isEmail: { code: 'FIELD_NOT_EMAIL' },
  isUrl: { code: 'FIELD_NOT_URL' },
  isDateString: { code: 'FIELD_NOT_DATE' },
  isIso8601: { code: 'FIELD_NOT_DATE' },
  matches: { code: 'FIELD_FORMAT' },
  whitelistValidation: { code: 'FIELD_UNKNOWN' },
};

type Context = { code?: string; details?: Record<string, unknown>; detailsByMessage?: Record<string, Record<string, unknown>> };

const plain = (values: Record<string, unknown> | undefined) => {
  const kept = Object.entries(values ?? {}).filter((e): e is [string, string | number] => typeof e[1] === 'string' || typeof e[1] === 'number');
  return kept.length ? { params: Object.fromEntries(kept) } : {};
};

function describe(error: ValidationError, type: string, message: string, field: string): FieldError {
  // A rule with a text of its own says what it means in its context, or not at all.
  const own = (error.contexts?.[type] ?? {}) as Context;
  if (own.code) return { field, code: own.code, ...plain(own.detailsByMessage?.[message] ?? own.details) };
  const rule = RULES[type];
  if (!rule) return { field };
  if (type === 'whitelistValidation') return { field, code: rule.code };
  const target = error.target?.constructor;
  const found = target
    ? getMetadataStorage()
        .getTargetValidationMetadatas(target, '', true, false)
        .filter((m) => m.propertyName === error.property && m.name === type)
    : [];
  // `each` is about one entry of a list; the sentences of the codes are about the field.
  if (found.length !== 1 || found[0].message || found[0].each) return { field };
  return { field, code: rule.code, ...plain(rule.params?.(found[0].constraints ?? [])) };
}

/** Every broken rule, in the order of the messages of the answer. */
export function fieldErrors(errors: ValidationError[], parent = ''): FieldError[] {
  return errors.flatMap((e) => {
    const field = parent ? `${parent}.${e.property}` : e.property;
    return [
      ...Object.entries(e.constraints ?? {}).map(([type, message]) => describe(e, type, message, field)),
      ...fieldErrors(e.children ?? [], field),
    ];
  });
}
