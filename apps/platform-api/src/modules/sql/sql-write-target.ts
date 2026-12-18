/**
 * Which table a single write statement changed, so `/sql/execute` can publish
 * realtime events for the rows it returned (#167).
 *
 * The SDK's `from(...).insert/update/delete/upsert` and plain SQL from any
 * client reach the database through `/sql/execute`. Realtime events are made at
 * the API layer from the rows a write returns, so a write here broadcasts only
 * when the statement says which rows it touched: `RETURNING`. Every SDK builder
 * write carries `RETURNING *`; hand-written SQL broadcasts when it adds one.
 *
 * Read on tokens, never on raw text, so a table name inside a string or a
 * comment is never taken for the target. Only the plain forms are recognised:
 *
 *   INSERT INTO [public.]name …
 *   UPDATE [ONLY] [public.]name …
 *   DELETE FROM [ONLY] [public.]name …
 *
 * A WITH in front, MERGE, a schema other than `public`, or anything this does
 * not read with certainty returns null: no event rather than a wrong one. So
 * does a `RETURNING` with anything but `*` and plain columns, an UPDATE with
 * `FROM` and a DELETE with `USING` (see returnsOwnRowsOnly): an event must
 * carry the table's own values, never ones the statement made up.
 */
import { splitStatements, tokenize, type Token } from './sql-lexer';

export type WriteType = 'INSERT' | 'UPDATE' | 'DELETE';

export interface WriteTarget {
  type: WriteType;
  table: string;
  /** An INSERT … ON CONFLICT … DO UPDATE: a returned row may have been updated, not inserted (#434). */
  upsert?: boolean;
}

/** `ON CONFLICT … DO UPDATE` among the statement's tokens. */
function isUpsert(tokens: Token[]): boolean {
  for (let i = 0; i + 1 < tokens.length; i++) {
    if (!isWord(tokens[i], 'ON') || !isWord(tokens[i + 1], 'CONFLICT')) continue;
    for (let j = i + 2; j + 1 < tokens.length; j++) {
      if (isWord(tokens[j], 'DO')) return isWord(tokens[j + 1], 'UPDATE');
    }
  }
  return false;
}

function withUpsert(target: WriteTarget, tokens: Token[]): WriteTarget {
  return target.type === 'INSERT' && isUpsert(tokens) ? { ...target, upsert: true } : target;
}

function isWord(t: Token | undefined, upper: string): boolean {
  return !!t && t.type === 'word' && t.upper === upper;
}

function identName(t: Token | undefined): string | null {
  if (!t) return null;
  // Unquoted identifiers fold to lower case in Postgres; quoted ones keep their case.
  if (t.type === 'word') return t.value.toLowerCase();
  if (t.type === 'qident') return t.value;
  return null;
}

/** Words that end the target table name; anything else in that place is its alias. */
const AFTER_TARGET = new Set(['SET', 'WHERE', 'USING', 'RETURNING', 'VALUES', 'DEFAULT', 'SELECT', 'OVERRIDING', 'ON', 'WITH', 'TABLE']);

/** The alias the statement gives its target table (`orders AS o`, `orders o`), or null. */
function aliasAt(tokens: Token[], i: number): string | null {
  if (isWord(tokens[i], 'AS')) return identName(tokens[i + 1]);
  const t = tokens[i];
  if (t?.type === 'qident') return t.value;
  if (t?.type === 'word' && !AFTER_TARGET.has(t.upper)) return t.value.toLowerCase();
  return null;
}

/**
 * The returned rows are rows of the target table and nothing else (#429): the
 * `RETURNING` list (outside parentheses) is only `*` and plain columns, bare
 * or qualified by the table's name or alias. An expression or an alias
 * (`RETURNING 7 AS id, 'x' AS owner_id`) would let a writer put any values
 * into an event that subscribers receive as a row of the table, and the
 * `FROM` of an UPDATE or the `USING` of a DELETE brings other tables' columns
 * into `RETURNING *` under the same names. Those statements publish nothing.
 */
function returnsOwnRowsOnly(tokens: Token[], type: WriteType, names: Set<string>): boolean {
  let depth = 0;
  let at = -1;
  for (let k = 0; k < tokens.length; k++) {
    const t = tokens[k];
    if (t.type === 'punct' && (t.value === '(' || t.value === '[')) depth++;
    else if (t.type === 'punct' && (t.value === ')' || t.value === ']')) depth--;
    else if (depth === 0 && t.type === 'word') {
      if (t.upper === 'RETURNING') {
        at = k;
        break;
      }
      if ((type === 'UPDATE' && t.upper === 'FROM') || (type === 'DELETE' && t.upper === 'USING')) return false;
    }
  }
  // No RETURNING: the statement returns no rows and publishes nothing anyway.
  if (at < 0) return true;
  const isStar = (t: Token | undefined) => t?.type === 'op' && t.value === '*';
  const isDot = (t: Token | undefined) => t?.type === 'punct' && t.value === '.';
  let k = at + 1;
  for (;;) {
    const first = tokens[k];
    if (isStar(first)) {
      k += 1;
    } else if (first && (first.type === 'word' || first.type === 'qident')) {
      if (isDot(tokens[k + 1])) {
        const qualifier = identName(first);
        if (!qualifier || !names.has(qualifier)) return false;
        const col = tokens[k + 2];
        if (!isStar(col) && !(col && (col.type === 'word' || col.type === 'qident'))) return false;
        k += 3;
      } else {
        k += 1;
      }
    } else {
      return false;
    }
    const sep = tokens[k];
    if (!sep || (sep.type === 'punct' && sep.value === ';')) return true;
    if (sep.type === 'punct' && sep.value === ',') {
      k += 1;
      continue;
    }
    return false;
  }
}

/** The target of the one write statement in `query`, or null. */
export function writeTargetOf(query: string): WriteTarget | null {
  let statements;
  try {
    statements = splitStatements(query, tokenize(query));
  } catch {
    return null;
  }
  if (statements.length !== 1) return null;
  const tokens = statements[0].tokens;
  if (!tokens.length || tokens[0].type !== 'word') return null;

  let type: WriteType;
  let i: number;
  switch (tokens[0].upper) {
    case 'INSERT':
      if (!isWord(tokens[1], 'INTO')) return null;
      type = 'INSERT';
      i = 2;
      break;
    case 'UPDATE':
      type = 'UPDATE';
      i = 1;
      break;
    case 'DELETE':
      if (!isWord(tokens[1], 'FROM')) return null;
      type = 'DELETE';
      i = 2;
      break;
    default:
      return null;
  }
  if (type !== 'INSERT' && isWord(tokens[i], 'ONLY')) i++;

  const first = identName(tokens[i]);
  if (!first) return null;
  let table = first;
  let next = i + 1;
  const dot = tokens[i + 1];
  if (dot && dot.type === 'punct' && dot.value === '.') {
    const second = identName(tokens[i + 2]);
    if (!second) return null;
    // Realtime bindings name public tables; another schema is not published.
    if (first !== 'public') return null;
    table = second;
    next = i + 3;
  }
  const names = new Set([table]);
  const alias = aliasAt(tokens, next);
  if (alias) names.add(alias);
  if (!returnsOwnRowsOnly(tokens, type, names)) return null;
  return withUpsert({ type, table }, tokens);
}
