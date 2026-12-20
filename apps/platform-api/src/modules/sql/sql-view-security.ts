/**
 * Views created through the SQL path run as their readers (#576, #296).
 *
 * A Postgres view checks the tables it reads with its owner's rights unless it carries
 * `security_invoker = true`. The owner of a project's views also owns its tables and is not
 * bound by their policies, so a plain `CREATE VIEW v AS SELECT * FROM t` hands every row of an
 * RLS table to anyone who may select from the view, the anon and authenticated roles of the
 * data API included. The SQL path therefore writes `security_invoker = true` into every
 * CREATE [OR REPLACE] VIEW that does not name the option itself; a view that says
 * `security_invoker = false` keeps its owner's rights (and still gets the editor's warning).
 *
 * Temporary views are left alone (they live in the session only), and so are materialized
 * views (Postgres has no such option for them). Views created inside a function body or a DO
 * block are not top-level statements and are not rewritten.
 */
import { Token, splitStatements } from './sql-lexer';
import { quoteIdent } from '../advisors/advisor-rules';

/** The option written into a view that does not name it. */
export const SECURITY_INVOKER_OPTION = 'security_invoker = true';

/** Postgres added security_invoker for views in version 15. */
export const SECURITY_INVOKER_MIN_VERSION = 150000;

export interface CreateViewStatement {
  /** Display name: `schema.view` or `view`, quoted where needed. */
  name: string;
  /** 'on' / 'off' when the statement names the option, 'unset' otherwise. */
  invoker: 'on' | 'off' | 'unset';
  /** Where to write the option, and what; absent when the statement could not be read safely. */
  insertion?: { at: number; text: string };
}

const FALSE_VALUES = ['FALSE', 'OFF', '0', 'NO', 'F', 'N'];

/** Index of the `)` matching the `(` at `open`, or -1. */
function closingParen(t: Token[], open: number): number {
  let depth = 0;
  for (let k = open; k < t.length; k++) {
    if (t[k].type !== 'punct') continue;
    if (t[k].value === '(') depth++;
    else if (t[k].value === ')' && --depth === 0) return k;
  }
  return -1;
}

/** The value of `security_invoker` among the option tokens in [from, to), or 'unset'. */
function invokerOption(t: Token[], from: number, to: number): 'on' | 'off' | 'unset' {
  let found: 'on' | 'off' | 'unset' = 'unset';
  for (let j = from; j < to; j++) {
    if (t[j].type !== 'word' || t[j].upper !== 'SECURITY_INVOKER') continue;
    // `security_invoker` alone means true; `= value` may be a word, a number or a string.
    if (t[j + 1]?.value !== '=') {
      found = 'on';
      continue;
    }
    const v = String(t[j + 2]?.value ?? '').toUpperCase();
    found = FALSE_VALUES.includes(v) ? 'off' : 'on';
  }
  return found;
}

/** Every top-level CREATE [OR REPLACE] [RECURSIVE] VIEW of a script. */
export function createViewStatements(sql: string): CreateViewStatement[] {
  let statements: ReturnType<typeof splitStatements>;
  try {
    statements = splitStatements(sql);
  } catch {
    return [];
  }
  const out: CreateViewStatement[] = [];
  for (const st of statements) {
    const t = st.tokens;
    let i = 0;
    if (t[i]?.upper !== 'CREATE') continue;
    i++;
    if (t[i]?.upper === 'OR' && t[i + 1]?.upper === 'REPLACE') i += 2;
    if (t[i]?.upper === 'TEMP' || t[i]?.upper === 'TEMPORARY') continue;
    if (t[i]?.upper === 'RECURSIVE') i++;
    if (t[i]?.upper !== 'VIEW') continue;
    i++;
    const name: string[] = [];
    while (t[i] && (t[i].type === 'word' || t[i].type === 'qident')) {
      if (t[i].type === 'word' && (t[i].upper === 'AS' || t[i].upper === 'WITH')) break;
      name.push(t[i].value);
      i++;
      if (t[i]?.type === 'punct' && t[i].value === '.') i++;
      else break;
    }
    if (!name.length) continue;
    const display = name.map(quoteIdent).join('.');

    // CREATE VIEW name [(columns)] [WITH (options)] AS query
    let k = i;
    let readable = true;
    if (t[k]?.type === 'punct' && t[k].value === '(') {
      const close = closingParen(t, k);
      if (close < 0) readable = false;
      else k = close + 1;
    }
    let invoker: 'on' | 'off' | 'unset' = 'unset';
    let insertion: CreateViewStatement['insertion'];
    if (readable && t[k]?.type === 'word' && t[k].upper === 'WITH' && t[k + 1]?.value === '(') {
      const close = closingParen(t, k + 1);
      if (close < 0) {
        readable = false;
      } else {
        invoker = invokerOption(t, k + 2, close);
        const empty = close === k + 2;
        insertion = { at: t[k + 1].end, text: empty ? SECURITY_INVOKER_OPTION : `${SECURITY_INVOKER_OPTION}, ` };
        if (t[close + 1]?.upper !== 'AS') readable = false;
      }
    } else if (readable && t[k]?.type === 'word' && t[k].upper === 'AS') {
      insertion = { at: t[k].start, text: `WITH (${SECURITY_INVOKER_OPTION}) ` };
    } else {
      readable = false;
    }
    if (!readable) {
      // Not a shape we read with confidence: report it from a plain scan, never rewrite it.
      let end = t.findIndex((x, j) => j >= i && x.type === 'word' && x.upper === 'AS');
      if (end < 0) end = t.length;
      out.push({ name: display, invoker: invokerOption(t, i, end) });
      continue;
    }
    out.push({ name: display, invoker, ...(invoker === 'unset' && insertion ? { insertion } : {}) });
  }
  return out;
}

export interface InvokerRewrite {
  /** The script to send. Equal to the input when nothing was rewritten. */
  sql: string;
  /** Views that now carry security_invoker = true. */
  views: string[];
  /** Text added, in offsets of the input, in order. */
  insertions: { at: number; length: number }[];
}

/** Writes `security_invoker = true` into every view of the script that does not name the option. */
export function withSecurityInvoker(sql: string): InvokerRewrite {
  const targets = createViewStatements(sql).filter((v) => v.insertion);
  if (!targets.length) return { sql, views: [], insertions: [] };
  let out = '';
  let last = 0;
  const insertions: { at: number; length: number }[] = [];
  for (const v of targets) {
    const ins = v.insertion as { at: number; text: string };
    out += sql.slice(last, ins.at) + ins.text;
    last = ins.at;
    insertions.push({ at: ins.at, length: ins.text.length });
  }
  out += sql.slice(last);
  return { sql: out, views: targets.map((v) => v.name), insertions };
}

/**
 * A 1-based error position in the rewritten script, as a position in the caller's script.
 * A position inside added text points at where it was added.
 */
export function originalPosition(pos: number, insertions: { at: number; length: number }[]): number {
  let shift = 0;
  for (const ins of insertions) {
    const startInRewritten = ins.at + shift; // 0-based offset where the added text begins
    if (pos - 1 < startInRewritten) break;
    if (pos - 1 < startInRewritten + ins.length) return ins.at + 1;
    shift += ins.length;
  }
  return pos - shift;
}

/** The notice the SQL path adds for a view it created with security_invoker = true. */
export function viewInvokerAppliedNotice(view: string): { severity: string; message: string; hint: string } {
  return {
    severity: 'NOTICE',
    message: `View ${view} was created with security_invoker = true: it reads its tables with the rights of whoever queries it, so their row-level security policies apply.`,
    hint: `To have it run with its owner's rights instead (every reader sees every row), create it as CREATE VIEW ${view} WITH (security_invoker = false) AS …`,
  };
}
