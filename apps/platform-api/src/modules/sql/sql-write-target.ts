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
 * not read with certainty returns null: no event rather than a wrong one.
 */
import { splitStatements, tokenize, type Token } from './sql-lexer';

export type WriteType = 'INSERT' | 'UPDATE' | 'DELETE';

export interface WriteTarget {
  type: WriteType;
  table: string;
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
  const dot = tokens[i + 1];
  if (dot && dot.type === 'punct' && dot.value === '.') {
    const second = identName(tokens[i + 2]);
    if (!second) return null;
    // Realtime bindings name public tables; another schema is not published.
    if (first !== 'public') return null;
    return { type, table: second };
  }
  return { type, table: first };
}
