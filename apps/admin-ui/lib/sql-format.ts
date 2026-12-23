/**
 * A small, conservative SQL formatter for the SQL editor's Format button (#41).
 *
 * It only changes whitespace between tokens and the case of unquoted keywords,
 * which Postgres reads the same either way. String literals (including E'',
 * B'', X'' and N''), quoted identifiers, comments and dollar-quoted bodies
 * (function bodies, DO blocks) are copied byte for byte. A line comment is
 * always followed by a line break, so it can never swallow the code after it.
 */

type TokKind = 'ws' | 'line-comment' | 'block-comment' | 'string' | 'dollar' | 'qident' | 'word' | 'num' | 'punct' | 'op';
export interface SqlToken {
  kind: TokKind;
  text: string;
}

const WORD_START = /[A-Za-z_\u0080-￿]/;
const WORD_CHAR = /[A-Za-z0-9_$\u0080-￿]/;
const OP_CHARS = '+-*/<>=~!@#%^&|`?:';

/** Split SQL into tokens; joining every token's text gives back the input exactly. */
export function tokenizeSql(sql: string): SqlToken[] {
  const out: SqlToken[] = [];
  let i = 0;
  const n = sql.length;
  const push = (kind: TokKind, end: number) => {
    out.push({ kind, text: sql.slice(i, end) });
    i = end;
  };
  const quoted = (start: number, quote: string, backslash: boolean): number => {
    let j = start + 1;
    while (j < n) {
      const ch = sql[j];
      if (backslash && ch === '\\') {
        j += 2;
        continue;
      }
      if (ch === quote) {
        if (sql[j + 1] === quote) {
          j += 2;
          continue;
        }
        return j + 1;
      }
      j++;
    }
    return n; // unterminated: the rest is the literal
  };
  while (i < n) {
    const c = sql[i];
    const next = sql[i + 1];
    if (/\s/.test(c)) {
      let j = i + 1;
      while (j < n && /\s/.test(sql[j])) j++;
      push('ws', j);
    } else if (c === '-' && next === '-') {
      let j = i + 2;
      while (j < n && sql[j] !== '\n' && sql[j] !== '\r') j++;
      push('line-comment', j);
    } else if (c === '/' && next === '*') {
      // Postgres block comments nest.
      let depth = 1;
      let j = i + 2;
      while (j < n && depth > 0) {
        if (sql[j] === '/' && sql[j + 1] === '*') {
          depth++;
          j += 2;
        } else if (sql[j] === '*' && sql[j + 1] === '/') {
          depth--;
          j += 2;
        } else j++;
      }
      push('block-comment', j);
    } else if (c === "'") {
      push('string', quoted(i, "'", false));
    } else if (/[eEbBxXnN]/.test(c) && next === "'" && !(out.length && /[A-Za-z0-9_$]$/.test(out[out.length - 1].text) && out[out.length - 1].kind !== 'ws')) {
      push('string', quoted(i + 1, "'", c === 'e' || c === 'E'));
    } else if ((c === 'u' || c === 'U') && next === '&' && (sql[i + 2] === "'" || sql[i + 2] === '"')) {
      // U&'...' and U&"...": one token, the prefix must touch the quote.
      push(sql[i + 2] === "'" ? 'string' : 'qident', quoted(i + 2, sql[i + 2], false));
    } else if (c === '"') {
      push('qident', quoted(i, '"', false));
    } else if (c === '$' && next !== undefined && /[0-9]/.test(next)) {
      let j = i + 1;
      while (j < n && /[0-9]/.test(sql[j])) j++;
      push('word', j); // $1 parameter
    } else if (c === '$') {
      const m = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(sql.slice(i));
      if (m) {
        const tag = m[0];
        const close = sql.indexOf(tag, i + tag.length);
        push('dollar', close === -1 ? n : close + tag.length);
      } else push('op', i + 1);
    } else if (WORD_START.test(c)) {
      let j = i + 1;
      while (j < n && WORD_CHAR.test(sql[j])) j++;
      push('word', j);
    } else if (/[0-9]/.test(c) || (c === '.' && next !== undefined && /[0-9]/.test(next))) {
      let j = i + 1;
      if (c === '0' && /[xXoObB]/.test(next ?? '') && /[0-9A-Fa-f_]/.test(sql[i + 2] ?? '')) {
        j = i + 2;
        while (j < n && /[0-9A-Fa-f_]/.test(sql[j])) j++;
        push('num', j);
        continue;
      }
      // 1_000 is one number (PostgreSQL 16); split in two it would read as 1 AS _000.
      while (j < n && (/[0-9.]/.test(sql[j]) || (sql[j] === '_' && /[0-9]/.test(sql[j + 1] ?? '')))) j++;
      if (j < n && /[eE]/.test(sql[j]) && /[0-9+-]/.test(sql[j + 1] ?? '')) {
        j += 2;
        while (j < n && /[0-9]/.test(sql[j])) j++;
      }
      push('num', j);
    } else if (c === ':' && next === ':') {
      push('punct', i + 2);
    } else if ('(),;.[]'.includes(c)) {
      push('punct', i + 1);
    } else if (OP_CHARS.includes(c)) {
      let j = i + 1;
      while (j < n && OP_CHARS.includes(sql[j]) && !(sql[j] === '-' && sql[j + 1] === '-') && !(sql[j] === '/' && sql[j + 1] === '*')) j++;
      push('op', j);
    } else {
      push('op', i + 1);
    }
  }
  return out;
}

const KEYWORDS = new Set(
  (
    'select from where and or not null is in as on join left right inner outer full cross natural group by order ' +
    'having limit offset fetch first next rows only insert into values update set delete returning create table alter ' +
    'drop index view materialized with recursive union all distinct case when then else end asc desc nulls between ' +
    'like ilike similar exists primary key references default constraint unique check foreign if replace function ' +
    'returns language begin commit rollback grant revoke true false intersect except lateral using conflict do nothing ' +
    'over partition window filter collate cast trigger execute procedure for each row before after policy enable ' +
    'disable security definer invoker schema sequence type enum add column rename to cascade restrict temporary temp ' +
    'unlogged explain analyze truncate vacuum any some array interval escape within'
  ).split(' '),
);

/** Clause keywords that start a new line at their query level. */
const CLAUSE_START = new Set([
  'select', 'from', 'where', 'having', 'limit', 'offset', 'values', 'set', 'returning', 'union', 'intersect',
  'except', 'window', 'fetch',
]);
const TWO_WORD_CLAUSE: Record<string, string> = { group: 'by', order: 'by', on: 'conflict' };
const JOIN_MODIFIERS = new Set(['left', 'right', 'inner', 'full', 'cross', 'natural']);

type Paren = { kind: 'sub' | 'list' | 'expr'; level: number };

function lower(t: SqlToken | undefined): string {
  return t && t.kind === 'word' ? t.text.toLowerCase() : '';
}

/** Format one statement's significant tokens (comments kept, whitespace dropped). */
function formatStatement(tokens: SqlToken[]): string {
  const sig = tokens.filter((t) => t.kind !== 'ws');
  if (sig.length === 0) return '';
  const firstWord = sig.find((t) => t.kind === 'word');
  const isCreateTable =
    lower(firstWord) === 'create' &&
    sig.slice(0, 6).some((t) => lower(t) === 'table') &&
    !sig.some((t) => lower(t) === 'as' && sig.indexOf(t) < sig.findIndex((x) => x.text === '('));

  // Pieces, joined once at the end: a script of a megabyte must not be copied for every token.
  const out: string[] = [];
  const last = () => out[out.length - 1] ?? '';
  const dropSpace = () => {
    while (out.length && /^\s+$/.test(last())) out.pop();
  };
  let level = 0; // indent level of the current query
  const parens: Paren[] = [];
  let clause = ''; // current clause at this level ('select', 'where', ...)
  let pendingBetween = 0;
  let atLineStart = true;
  let unary = false; // the last token was a sign that sits against the next one

  const indent = (extra = 0) => '  '.repeat(level + extra);
  const newline = (extra = 0) => {
    // Never two breaks in a row: a fresh line only takes the new indent.
    dropSpace();
    out.push(`\n${indent(extra)}`);
    atLineStart = true;
  };
  /** Drop a trailing space before a token that sits against the previous one, but keep an indent. */
  const trimEnd = () => {
    if (!atLineStart) dropSpace();
  };
  const inExpr = () => parens.length > 0 && parens[parens.length - 1].kind === 'expr';
  const emit = (text: string, spaceBefore: boolean) => {
    if (unary) {
      unary = false;
      spaceBefore = false;
    }
    if (!atLineStart && spaceBefore && out.length && !/[\s([.]$/.test(last().slice(-1)) && last() !== '::') out.push(' ');
    out.push(text);
    atLineStart = false;
  };

  for (let k = 0; k < sig.length; k++) {
    const t = sig[k];
    const prev = sig[k - 1];
    const nextTok = sig[k + 1];
    const w = lower(t);

    if (t.kind === 'line-comment') {
      emit(t.text.trimEnd(), true);
      newline(clause === 'select' || clause === 'where' || clause === 'having' ? 1 : 0);
      continue;
    }
    if (t.kind === 'block-comment') {
      emit(t.text, true);
      continue;
    }

    if (t.kind === 'word') {
      const afterDot = prev?.text === '.';
      const text = KEYWORDS.has(w) && !afterDot ? t.text.toUpperCase() : t.text;
      if (afterDot) {
        out.push(text);
        atLineStart = false;
        continue;
      }
      let breakBefore = false;
      let clauseName = '';
      if (!inExpr() && k > 0) {
        if (CLAUSE_START.has(w)) {
          // DELETE FROM, INSERT ... SELECT stay readable; FROM right after DELETE stays on the line.
          if (!(w === 'from' && lower(prev) === 'delete') && !(w === 'set' && lower(prev) === 'do')) {
            breakBefore = true;
            clauseName = w;
          }
          if (w === 'set' && lower(prev) === 'update') breakBefore = false;
          if (w === 'select' && (lower(prev) === 'all' || lower(prev) === 'union' || lower(prev) === 'intersect' || lower(prev) === 'except')) {
            breakBefore = true;
          }
        } else if (TWO_WORD_CLAUSE[w] && lower(nextTok) === TWO_WORD_CLAUSE[w]) {
          breakBefore = true;
          clauseName = w;
        } else if (w === 'join' && !JOIN_MODIFIERS.has(lower(prev)) && lower(prev) !== 'outer') {
          breakBefore = true;
          clauseName = 'join';
        } else if (JOIN_MODIFIERS.has(w) && !JOIN_MODIFIERS.has(lower(prev))) {
          const after = lower(nextTok) === 'outer' ? lower(sig[k + 2]) : lower(nextTok);
          const after2 = lower(sig[k + 2]) === 'outer' ? lower(sig[k + 3]) : lower(sig[k + 2]);
          if (after === 'join' || (JOIN_MODIFIERS.has(after) && after2 === 'join')) {
            breakBefore = true;
            clauseName = 'join';
          }
        } else if ((w === 'and' || w === 'or') && (clause === 'where' || clause === 'having')) {
          if (w === 'and' && pendingBetween > 0) {
            pendingBetween--;
          } else {
            newline(1);
            emit(text, false);
            continue;
          }
        }
      }
      if (w === 'between') pendingBetween++;
      if (breakBefore) {
        newline();
        if (clauseName) clause = clauseName;
      }
      if (k === 0 && CLAUSE_START.has(w)) clause = w;
      emit(text, true);
      if ((w === 'union' || w === 'intersect' || w === 'except') && !inExpr()) {
        if (lower(nextTok) !== 'all' && lower(nextTok) !== 'distinct') newline();
      } else if ((w === 'all' || w === 'distinct') && ['union', 'intersect', 'except'].includes(lower(prev)) && !inExpr()) {
        newline();
      }
      continue;
    }

    if (t.text === '(') {
      const nw = lower(nextTok);
      const isSub = nw === 'select' || nw === 'with' || nw === 'values';
      const isList = !isSub && isCreateTable && parens.length === 0;
      // A function call or a type modifier sits against its name: count(*), varchar(20).
      const callLike =
        prev &&
        (prev.kind === 'word' || prev.kind === 'qident') &&
        !(prev.kind === 'word' && KEYWORDS.has(lower(prev)) && !['any', 'some', 'array', 'exists', 'cast', 'filter', 'over', 'replace', 'left', 'right'].includes(lower(prev))) &&
        !['into', 'table', 'references', 'view', 'type', 'index'].includes(lower(sig[k - 2]));
      emit('(', !callLike && prev?.text !== '(' && prev?.text !== '[');
      if (isSub || isList) {
        parens.push({ kind: isSub ? 'sub' : 'list', level });
        level++;
        clause = '';
        newline();
      } else {
        parens.push({ kind: 'expr', level });
      }
      continue;
    }
    if (t.text === ')') {
      const p = parens.pop();
      if (p && p.kind !== 'expr') {
        level = p.level;
        newline();
        clause = '';
      }
      trimEnd();
      out.push(')');
      atLineStart = false;
      continue;
    }
    if (t.text === ',') {
      trimEnd();
      out.push(',');
      atLineStart = false;
      const top = parens[parens.length - 1];
      if (top?.kind === 'list') newline();
      else if (!inExpr() && clause === 'select') newline(1);
      continue;
    }
    if (t.text === '.' || t.text === '::') {
      trimEnd();
      out.push(t.text);
      atLineStart = false;
      continue;
    }
    if (t.text === '[') {
      trimEnd();
      out.push('[');
      atLineStart = false;
      continue;
    }
    if (t.text === ']') {
      trimEnd();
      out.push(']');
      atLineStart = false;
      continue;
    }
    // 'a' <line break> 'b' is one text; on one line it is a syntax error.
    if (t.kind === 'string' && prev?.kind === 'string') newline(1);
    // After '.', '::' or '[' the next token sits against it.
    const tight = prev && (prev.text === '.' || prev.text === '::' || prev.text === '[');
    if (tight) {
      out.push(t.text);
      atLineStart = false;
      continue;
    }
    // A sign in front of a value stays against it: x = -1, not x = - 1.
    const prevIsValue =
      prev && (prev.kind === 'num' || prev.kind === 'string' || prev.kind === 'qident' || prev.kind === 'dollar' ||
        (prev.kind === 'word' && !KEYWORDS.has(lower(prev))) || prev.text === ')' || prev.text === ']');
    if (t.kind === 'op' && (t.text === '-' || t.text === '+') && !prevIsValue && nextTok &&
        (nextTok.kind === 'num' || nextTok.kind === 'word' || nextTok.text === '(')) {
      emit(t.text, true);
      unary = true;
      continue;
    }
    emit(t.text, true);
  }
  // Only the layout's own ends are trimmed: a line inside a literal or a body keeps its spaces.
  return out.join('').trim();
}

/**
 * Format a SQL script. Statements are split on top-level semicolons and set
 * apart by a blank line; comments before a statement stay with it.
 */
export function formatSql(sql: string): string {
  const tokens = tokenizeSql(sql);
  const statements: SqlToken[][] = [];
  let cur: SqlToken[] = [];
  let depth = 0;
  for (const t of tokens) {
    if (t.kind === 'punct' && t.text === '(') depth++;
    if (t.kind === 'punct' && t.text === ')') depth = Math.max(0, depth - 1);
    if (t.kind === 'punct' && t.text === ';' && depth === 0) {
      statements.push(cur);
      cur = [];
      depth = 0;
      continue;
    }
    cur.push(t);
  }
  const tail = cur.filter((t) => t.kind !== 'ws');
  const parts = statements.map((s) => {
    const body = formatStatement(s);
    // A statement that ends in a line comment keeps the semicolon on the next line.
    return /--[^\n]*$/.test(body) ? `${body}\n;` : `${body};`;
  });
  if (tail.length) parts.push(formatStatement(cur));
  return parts.filter((p) => p !== ';').join('\n\n') + (sql.endsWith('\n') ? '\n' : '');
}

/**
 * The tokens that carry meaning, for checking that formatting changed nothing
 * but layout: whitespace dropped, unquoted words lower-cased.
 */
export function significantTokens(sql: string): string[] {
  return tokenizeSql(sql)
    .filter((t) => t.kind !== 'ws')
    .map((t) => (t.kind === 'word' ? t.text.toLowerCase() : t.text));
}
