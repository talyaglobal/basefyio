import { BadRequestException } from '@nestjs/common';
import { coded } from '../../common/errors/coded';

/**
 * Translates a MongoDB-like filter object into a PostgreSQL WHERE clause
 * that operates on a JSONB `data` column.
 *
 * Supported operators:
 *   { field: value }             → data @> '{"field": value}'
 *   { field: { $eq: v } }       → data->>'field' = $N
 *   { field: { $ne: v } }       → data->>'field' != $N
 *   { field: { $gt: v } }       → (data->>'field')::numeric > $N
 *   { field: { $gte: v } }      → (data->>'field')::numeric >= $N
 *   { field: { $lt: v } }       → (data->>'field')::numeric < $N
 *   { field: { $lte: v } }      → (data->>'field')::numeric <= $N
 *   { field: { $in: [...] } }   → data->>'field' IN ($N, ...)
 *   { field: { $nin: [...] } }  → data->>'field' NOT IN ($N, ...)
 *   { field: { $contains: v } } → data->'field' @> '["v"]'  (array containment)
 *   { field: { $eq: null } }    → data->>'field' IS NULL (missing, or JSON null); $ne: null the opposite
 *   { field: { $exists: bool }} → data ? 'field' / NOT (data ? 'field'); nested: data #> '{a,b}' IS [NOT] NULL
 *   { field: { $regex: pat } }  → data->>'field' ~ $N
 *   { field: { $iregex: pat } } → data->>'field' ~* $N
 *   { field: { $like: pat } }   → data->>'field' LIKE $N   (% and _ wildcards)
 *   { field: { $ilike: pat } }  → data->>'field' ILIKE $N
 *   { field: { $all: [...] } }  → data->'field' @> '[...]'  (array holds every value)
 *   { field: { $elemMatch: f }} → an element of the array matches f (fields of the
 *                                 element, or operators on the element itself)
 *   { $and: [...] }             → (clause AND clause AND ...)
 *   { $or:  [...] }             → (clause OR  clause OR  ...)
 *   Nested paths: "a.b.c"       → data #>> '{a,b,c}'
 */

export interface FilterResult {
  where: string;
  params: unknown[];
}

const COMPARISON_OPS: Record<string, string> = {
  $gt: '>',
  $gte: '>=',
  $lt: '<',
  $lte: '<=',
};

const VALID_FIELD_RE = /^[a-zA-Z_][a-zA-Z0-9_.]*$/;

function validateFieldName(field: string): void {
  if (!VALID_FIELD_RE.test(field)) {
    throw new BadRequestException(coded('FILTER_FIELD_INVALID', `Invalid field name in filter: "${field}"`, { field }));
  }
}

/**
 * Returns the SQL expression to extract a text value from the `data` JSONB column.
 * Supports dotted paths like "address.city" → data #>> '{address,city}'.
 */
function jsonTextField(field: string, root = 'data'): string {
  const parts = field.split('.');
  if (parts.length === 1) {
    return `${root}->>'${parts[0]}'`;
  }
  return `${root} #>> '{${parts.join(',')}}'`;
}

/**
 * Returns the SQL expression to extract a JSONB value from the `data` column.
 * Supports dotted paths like "tags.0" → data #> '{tags,0}'.
 */
function jsonJsonbField(field: string, root = 'data'): string {
  const parts = field.split('.');
  if (parts.length === 1) {
    return `${root}->'${parts[0]}'`;
  }
  return `${root} #> '{${parts.join(',')}}'`;
}

/** The pseudo-field `$elemMatch` uses for operators applied to the element itself. */
const SELF = '\u0000self';

/** The conditions of a `$and` / `$or`: each one an object with at least one condition in it. */
function conditionList(op: string, value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value)) throw new BadRequestException(coded('FILTER_OPERATOR_NEEDS_LIST', `${op} must be an array`, { operator: op }));
  if (value.length === 0) throw new BadRequestException(coded('FILTER_OPERATOR_NEEDS_CONDITION', `${op} needs at least one condition`, { operator: op }));
  for (const f of value) {
    if (!f || typeof f !== 'object' || Array.isArray(f) || Object.keys(f).length === 0) {
      throw new BadRequestException(coded('FILTER_CONDITION_NOT_OBJECT', `Every entry of ${op} must be an object with at least one condition`, { operator: op }));
    }
  }
  return value as Record<string, unknown>[];
}

/** One entry of a `$and` / `$or` as a single expression. */
function joined(op: string, clauses: string[]): string {
  // `{ "a": {} }` holds no condition: as an entry it would read as "everything" or as broken SQL.
  if (clauses.length === 0) throw new BadRequestException(coded('FILTER_CONDITION_NOT_OBJECT', `Every entry of ${op} must be an object with at least one condition`, { operator: op }));
  return clauses.length === 1 ? clauses[0] : `(${clauses.join(' AND ')})`;
}

/**
 * Clauses for `filter` over the JSONB expression `root` (the document's `data`,
 * or an array element inside `$elemMatch`). `depth` keeps element aliases unique.
 */
function buildClauses(
  filter: Record<string, unknown>,
  params: unknown[],
  root = 'data',
  depth = 0,
): string[] {
  const clauses: string[] = [];
  const text = (field: string) => (field === SELF ? `(${root} #>> '{}')` : jsonTextField(field, root));
  const jsonb = (field: string) => (field === SELF ? root : jsonJsonbField(field, root));

  for (const [key, value] of Object.entries(filter)) {
    // Logical operators
    if (key === '$and') {
      const sub = conditionList(key, value).map((f) => joined(key, buildClauses(f, params, root, depth)));
      clauses.push(`(${sub.join(' AND ')})`);
      continue;
    }

    if (key === '$or') {
      const sub = conditionList(key, value).map((f) => joined(key, buildClauses(f, params, root, depth)));
      clauses.push(`(${sub.join(' OR ')})`);
      continue;
    }

    if (key !== SELF) validateFieldName(key);

    // Simple equality: { field: "value" } or { field: 123 }
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      // Dotted paths nest ("meta.city" -> {"meta":{"city":v}}), not a flat first segment.
      const nested = key
        .split('.')
        .reverse()
        .reduce<unknown>((acc, part) => ({ [part]: acc }), value);
      params.push(JSON.stringify(nested));
      const eqClause = `${root} @> $${params.length}::jsonb`;
      if (value !== null && !Array.isArray(value)) {
        // A scalar also matches when the field is an array containing it ({"tags":"y"}).
        params.push(JSON.stringify([value]));
        clauses.push(`(${eqClause} OR ${jsonb(key)} @> $${params.length}::jsonb)`);
      } else {
        clauses.push(eqClause);
      }
      continue;
    }

    // Operator object: { field: { $gt: 5, $lt: 10 } }
    const ops = value as Record<string, unknown>;

    // A nested object without operators ({ addr: { city: "Istanbul" } }) is the
    // same filter as its dotted paths ({ "addr.city": "Istanbul" }). It used to
    // reach the operator switch and fail on "city", and the editor kept showing
    // every document (#317). Mixing operators and fields in one object is
    // ambiguous and refused.
    const opKeys = Object.keys(ops);
    const fieldKeys = opKeys.filter((k) => !k.startsWith('$'));
    if (key !== SELF && fieldKeys.length > 0) {
      if (fieldKeys.length !== opKeys.length) {
        throw new BadRequestException(
          `Filter on "${key}" mixes operators and fields; use either { "${key}": { "$gt": 1 } } or { "${key}.field": value }`,
        );
      }
      const flat: Record<string, unknown> = {};
      for (const sub of fieldKeys) flat[`${key}.${sub}`] = ops[sub];
      clauses.push(...buildClauses(flat, params, root, depth));
      continue;
    }

    for (const [op, opVal] of Object.entries(ops)) {
      switch (op) {
        case '$eq': {
          if (opVal === null) {
            clauses.push(`${text(key)} IS NULL`);
            break;
          }
          params.push(opVal);
          clauses.push(`${text(key)} = $${params.length}`);
          break;
        }
        case '$ne': {
          if (opVal === null) {
            clauses.push(`${text(key)} IS NOT NULL`);
            break;
          }
          params.push(opVal);
          clauses.push(`${text(key)} != $${params.length}`);
          break;
        }
        case '$gt':
        case '$gte':
        case '$lt':
        case '$lte': {
          params.push(opVal);
          const sqlOp = COMPARISON_OPS[op];
          clauses.push(
            `(${text(key)})::numeric ${sqlOp} $${params.length}`,
          );
          break;
        }
        case '$in': {
          if (!Array.isArray(opVal) || opVal.length === 0) {
            throw new BadRequestException(coded('FILTER_IN_EMPTY', '$in requires a non-empty array'));
          }
          const placeholders = opVal.map((v) => {
            params.push(v);
            return `$${params.length}`;
          });
          clauses.push(
            `${text(key)} IN (${placeholders.join(', ')})`,
          );
          break;
        }
        case '$nin': {
          if (!Array.isArray(opVal) || opVal.length === 0) {
            throw new BadRequestException(coded('FILTER_NIN_EMPTY', '$nin requires a non-empty array'));
          }
          const ninPlaceholders = opVal.map((v) => {
            params.push(v);
            return `$${params.length}`;
          });
          clauses.push(
            `${text(key)} NOT IN (${ninPlaceholders.join(', ')})`,
          );
          break;
        }
        case '$contains': {
          // Array containment: data->'tags' @> '["value"]'
          params.push(JSON.stringify([opVal]));
          clauses.push(
            `${jsonb(key)} @> $${params.length}::jsonb`,
          );
          break;
        }
        case '$exists': {
          if (key === SELF) throw new BadRequestException('$exists needs a field inside $elemMatch');
          // Anything else used to read as `false`: `$exists: 1` matched exactly the wrong documents.
          if (![true, false, 1, 0].includes(opVal as any)) throw new BadRequestException(coded('FILTER_EXISTS_NOT_BOOLEAN', '$exists must be true or false'));
          // `?` knows top-level keys only; "a.b" is a path, and asking for it as a key matched no document.
          const present = key.includes('.') ? `${jsonb(key)} IS NOT NULL` : `${root} ? '${key}'`;
          clauses.push(opVal ? `(${present})` : `NOT (${present})`);
          break;
        }
        case '$regex': {
          params.push(opVal);
          clauses.push(`${text(key)} ~ $${params.length}`);
          break;
        }
        case '$iregex': {
          params.push(opVal);
          clauses.push(`${text(key)} ~* $${params.length}`);
          break;
        }
        case '$like':
        case '$ilike': {
          if (typeof opVal !== 'string') throw new BadRequestException(coded('FILTER_NEEDS_TEXT_PATTERN', `${op} requires a string pattern`, { operator: op }));
          params.push(opVal);
          clauses.push(`${text(key)} ${op === '$like' ? 'LIKE' : 'ILIKE'} $${params.length}`);
          break;
        }
        case '$all': {
          if (!Array.isArray(opVal) || opVal.length === 0) {
            throw new BadRequestException(coded('FILTER_ALL_EMPTY', '$all requires a non-empty array'));
          }
          params.push(JSON.stringify(opVal));
          clauses.push(`${jsonb(key)} @> $${params.length}::jsonb`);
          break;
        }
        case '$elemMatch': {
          if (!opVal || typeof opVal !== 'object' || Array.isArray(opVal) || !Object.keys(opVal).length) {
            throw new BadRequestException('$elemMatch requires a non-empty object');
          }
          if (depth >= 3) throw new BadRequestException('$elemMatch can be nested at most 3 levels deep');
          const sub = opVal as Record<string, unknown>;
          // { $gt: 5 } applies to the element itself; { qty: { $gt: 5 } } to its fields.
          const onSelf = Object.keys(sub).every((k) => k.startsWith('$') && k !== '$and' && k !== '$or');
          const alias = `e${depth}`;
          const inner = buildClauses(onSelf ? { [SELF]: sub } : sub, params, `${alias}.value`, depth + 1);
          const arr = jsonb(key);
          // CASE keeps jsonb_array_elements away from a value that is not an array.
          clauses.push(
            `(CASE WHEN jsonb_typeof(${arr}) = 'array' THEN EXISTS (SELECT 1 FROM jsonb_array_elements(${arr}) AS ${alias} WHERE ${inner.join(' AND ') || 'true'}) ELSE false END)`,
          );
          break;
        }
        default:
          throw new BadRequestException(coded('FILTER_OPERATOR_UNKNOWN', `Unknown filter operator: ${op}`, { operator: op }));
      }
    }
  }

  return clauses;
}

/**
 * Parses a MongoDB-like filter object and returns a SQL WHERE clause
 * with parameterized values targeting a JSONB `data` column.
 *
 * @param filter - The filter object (may be undefined/null for "match all")
 * @param paramOffset - Starting parameter index (for composing with outer queries)
 * @returns { where, params } where `where` is empty string if no filter
 */
export function buildNoSqlFilter(
  filter: Record<string, unknown> | undefined | null,
  paramOffset = 0,
): FilterResult {
  if (!filter || Object.keys(filter).length === 0) {
    return { where: '', params: [] };
  }

  // We build params starting from index 0, then shift placeholders by paramOffset
  const params: unknown[] = [];
  const clauses = buildClauses(filter, params);

  if (!clauses.length) {
    return { where: '', params: [] };
  }

  // Rewrite $N placeholders to account for paramOffset
  let where = clauses.join(' AND ');
  if (paramOffset > 0) {
    // Replace $1, $2, ... with $(1+offset), $(2+offset), ...
    where = where.replace(/\$(\d+)/g, (_, n) => `$${parseInt(n) + paramOffset}`);
  }

  return { where, params };
}

/**
 * Parses a sort specification like { "createdAt": -1, "name": 1 }
 * into a SQL ORDER BY clause for JSONB fields.
 */
export function buildNoSqlSort(
  sort: Record<string, number> | undefined | null,
): string {
  if (!sort || Object.keys(sort).length === 0) return '';

  const parts: string[] = [];
  for (const [field, dir] of Object.entries(sort)) {
    validateFieldName(field);
    // Sort on created_at / updated_at directly (they are real columns, not inside data)
    const isMetaColumn = field === 'created_at' || field === 'updated_at';
    // The JSONB value, not its text (#446): numbers compare as numbers (9 < 10), strings as
    // text, and values of different types in a fixed order (strings before numbers ascending).
    const expr = isMetaColumn ? `"${field}"` : jsonJsonbField(field);
    const direction = dir === -1 ? 'DESC' : 'ASC';
    parts.push(`${expr} ${direction} NULLS LAST`);
  }

  return parts.join(', ');
}

/**
 * Builds a JSONB projection that returns only selected fields.
 * E.g. { name: 1, email: 1 } → jsonb_build_object('name', data->'name', 'email', data->'email')
 * Returns null if no projection (= return full data).
 */
export function buildNoSqlProjection(
  project: Record<string, 0 | 1> | undefined | null,
): string | null {
  if (!project || Object.keys(project).length === 0) return null;

  const included = Object.entries(project).filter(([, v]) => v === 1);
  if (!included.length) return null;

  const args = included
    .map(([field]) => {
      validateFieldName(field);
      return `'${field}', ${jsonJsonbField(field)}`;
    })
    .join(', ');

  return `jsonb_build_object(${args})`;
}

/**
 * For a filter that decides what is deleted: every field must carry a condition. A read ignores
 * `{ "price": {} }`; a delete that ignored it would remove more than was asked for.
 */
export function assertEveryFieldFiltered(filter: Record<string, unknown>, path = ''): void {
  for (const [key, value] of Object.entries(filter)) {
    if (key === '$and' || key === '$or') {
      for (const f of conditionList(key, value)) assertEveryFieldFiltered(f, path);
    } else if (value && typeof value === 'object' && !Array.isArray(value)) {
      const here = path ? `${path}.${key}` : key;
      if (Object.keys(value).length === 0) throw new BadRequestException(coded('FILTER_FIELD_WITHOUT_CONDITION', `The filter on "${here}" has no condition`, { field: here }));
      const inner = value as Record<string, unknown>;
      if (!Object.keys(inner).some((k) => k.startsWith('$'))) assertEveryFieldFiltered(inner, here);
      else if (inner.$elemMatch && typeof inner.$elemMatch === 'object') {
        const element = inner.$elemMatch as Record<string, unknown>;
        if (!Object.keys(element).some((k) => k.startsWith('$'))) assertEveryFieldFiltered(element, here);
      }
    }
  }
}
