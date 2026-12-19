/**
 * A small, strict markdown parser for the assistant's replies (#161, ai_panel_v2).
 *
 * It produces a tree of plain data, never HTML: the renderer turns it into
 * React elements, so text from the model (or from a database row echoed back)
 * is always a text node and cannot inject markup. Links keep only http(s)
 * targets. Supported: headings, paragraphs, bold/italic/strike, inline
 * code, fenced code (an unclosed fence while streaming counts as code to the
 * end), bullet and numbered lists, block quotes, pipe tables, rules.
 */

export type Inline =
  | { t: 'text'; v: string }
  | { t: 'code'; v: string }
  | { t: 'strong'; c: Inline[] }
  | { t: 'em'; c: Inline[] }
  | { t: 'del'; c: Inline[] }
  | { t: 'link'; href: string; c: Inline[] }
  | { t: 'br' };

export type Block =
  | { t: 'heading'; level: 1 | 2 | 3 | 4 | 5 | 6; c: Inline[] }
  | { t: 'paragraph'; c: Inline[] }
  | { t: 'code'; lang: string; v: string; closed: boolean }
  | { t: 'list'; ordered: boolean; start: number; items: Inline[][] }
  | { t: 'quote'; c: Block[] }
  | { t: 'table'; head: Inline[][]; align: ('left' | 'right' | 'center' | null)[]; rows: Inline[][][] }
  | { t: 'hr' };

// Block patterns are written so that no line can make them backtrack quadratically.
const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const FENCE_INFO = /^[\w+#.-]*$/;
const HEADING_OPEN = /^ {0,3}(#{1,6})[ \t]+(.*)$/;
const BULLET = /^ {0,3}[-*+]\s+(.*)$/;
const ORDERED = /^ {0,3}(\d{1,9})[.)]\s+(.*)$/;
const QUOTE = /^ {0,3}>\s?(.*)$/;
const SEP_CELL = /^:?-+:?$/;

/** A fence opener: three or more backticks or tildes and an optional one-word language. */
function fenceOf(line: string): { marker: string; lang: string } | null {
  const m = FENCE_OPEN.exec(line);
  if (!m) return null;
  const info = m[2].trim();
  return FENCE_INFO.test(info) ? { marker: m[1], lang: info } : null;
}

/** An ATX heading; a closing run of `#` after a space is dropped. */
function headingOf(line: string): { level: number; text: string } | null {
  const m = HEADING_OPEN.exec(line);
  if (!m) return null;
  let t = m[2].trimEnd();
  let e = t.length;
  while (e > 0 && t[e - 1] === '#') e--;
  if (e < t.length && (e === 0 || t[e - 1] === ' ' || t[e - 1] === '\t')) t = t.slice(0, e).trimEnd();
  return { level: m[1].length, text: t };
}

/** A thematic break: three or more of the same `-`, `*` or `_`, spaces allowed between. */
function isHr(line: string): boolean {
  let k = 0;
  while (k < line.length && line[k] === ' ') k++;
  if (k > 3) return false;
  const c = line[k];
  if (c !== '-' && c !== '*' && c !== '_') return false;
  let n = 0;
  for (; k < line.length; k++) {
    if (line[k] === c) n++;
    else if (line[k] !== ' ' && line[k] !== '\t') return false;
  }
  return n >= 3;
}

/** The `| --- | :-: |` row under a table header. */
function isTableSep(line: string): boolean {
  let s = line.trim();
  if (!s.includes('-')) return false;
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|')) s = s.slice(0, -1);
  return s.split('|').every((c) => SEP_CELL.test(c.trim()));
}

/**
 * Safe link targets only: absolute http(s) URLs. Anything else (javascript:,
 * data:, mailto:, relative paths, protocol-relative //host) renders as plain text.
 */
export function safeHref(raw: string): string | null {
  const href = String(raw ?? '').trim();
  if (!/^https?:\/\//i.test(href) || /[\s<>"'`\\\u0000-\u001f\u007f]/.test(href)) return null;
  try {
    const url = new URL(href);
    return url.protocol === 'http:' || url.protocol === 'https:' ? href : null;
  } catch {
    return null;
  }
}

function splitRow(line: string): string[] {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  const cells: string[] = [];
  let cur = '';
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '\\' && s[i + 1] === '|') {
      cur += '|';
      i++;
    } else if (ch === '|') {
      cells.push(cur.trim());
      cur = '';
    } else cur += ch;
  }
  cells.push(cur.trim());
  return cells;
}

function isTableStart(lines: string[], i: number): boolean {
  return (
    i + 1 < lines.length &&
    lines[i].includes('|') &&
    isTableSep(lines[i + 1]) &&
    lines[i + 1].includes('-')
  );
}

function startsBlock(lines: string[], i: number): boolean {
  const l = lines[i];
  return (
    !!fenceOf(l) || !!headingOf(l) || isHr(l) || BULLET.test(l) || ORDERED.test(l) || QUOTE.test(l) || isTableStart(lines, i)
  );
}

export function parseMarkdown(src: string): Block[] {
  const lines = String(src ?? '').replace(/\r\n?/g, '\n').split('\n');
  const out: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }

    const fence = fenceOf(line);
    if (fence) {
      const marker = fence.marker;
      const body: string[] = [];
      i++;
      let closed = false;
      while (i < lines.length) {
        const l = lines[i];
        const t = l.trim();
        if (t.length >= marker.length && t === marker[0].repeat(t.length)) {
          closed = true;
          i++;
          break;
        }
        body.push(l);
        i++;
      }
      out.push({ t: 'code', lang: fence.lang.toLowerCase(), v: body.join('\n').trimEnd(), closed });
      continue;
    }

    const heading = headingOf(line);
    if (heading) {
      out.push({ t: 'heading', level: heading.level as 1, c: parseInline(heading.text) });
      i++;
      continue;
    }

    if (isHr(line)) {
      out.push({ t: 'hr' });
      i++;
      continue;
    }

    if (isTableStart(lines, i)) {
      const head = splitRow(lines[i]);
      const align = splitRow(lines[i + 1]).map((c) => {
        const l = c.startsWith(':');
        const r = c.endsWith(':');
        return l && r ? 'center' : r ? 'right' : l ? 'left' : null;
      });
      i += 2;
      const rows: Inline[][][] = [];
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
        const cells = splitRow(lines[i]);
        rows.push(head.map((_, k) => parseInline(cells[k] ?? '')));
        i++;
      }
      out.push({ t: 'table', head: head.map((h) => parseInline(h)), align: head.map((_, k) => align[k] ?? null), rows });
      continue;
    }

    if (QUOTE.test(line)) {
      const body: string[] = [];
      while (i < lines.length && QUOTE.test(lines[i])) {
        body.push(QUOTE.exec(lines[i])![1]);
        i++;
      }
      out.push({ t: 'quote', c: parseMarkdown(body.join('\n')) });
      continue;
    }

    const bullet = BULLET.exec(line);
    const ordered = ORDERED.exec(line);
    if (bullet || ordered) {
      const isOrdered = !bullet;
      const re = isOrdered ? ORDERED : BULLET;
      const items: string[] = [];
      while (i < lines.length) {
        const l = lines[i];
        const m = re.exec(l);
        if (m) {
          items.push(isOrdered ? m[2] : m[1]);
          i++;
        } else if (l.trim() && /^\s{2,}\S/.test(l) && items.length && !fenceOf(l)) {
          // An indented continuation line belongs to the item above.
          items[items.length - 1] += '\n' + l.trim();
          i++;
        } else if (!l.trim() && i + 1 < lines.length && re.test(lines[i + 1])) {
          i++; // a blank line between items of the same list
        } else break;
      }
      out.push({
        t: 'list',
        ordered: isOrdered,
        start: isOrdered ? parseInt(ordered![1], 10) || 1 : 1,
        items: items.map((it) => parseInline(it)),
      });
      continue;
    }

    const para: string[] = [line];
    i++;
    while (i < lines.length && lines[i].trim() && !startsBlock(lines, i)) {
      para.push(lines[i]);
      i++;
    }
    out.push({ t: 'paragraph', c: parseInline(para.join('\n')) });
  }
  return out;
}

// Sticky (anchored at lastIndex) inline patterns: matched in place, without copying the rest of the text.
const STRONG_STAR = /\*\*(?=\S)([\s\S]*?\S)\*\*/y;
const STRONG_UNDER = /__(?=\S)([\s\S]*?\S)__/y;
const DEL = /~~(?=\S)([\s\S]*?\S)~~/y;
const EM_STAR = /\*(?=\S)([^*]*?\S)\*(?!\*)/y;
const EM_UNDER = /_(?=\S)([^_]*?\S)_(?![\p{L}\p{N}])/uy;
const AUTO = /https?:\/\/[^\s<>()"'`]{0,2047}[^\s<>()"'`.,;:!?]/y;
const WORD = /[\p{L}\p{N}]/u;

function at(re: RegExp, src: string, i: number): RegExpExecArray | null {
  re.lastIndex = i;
  return re.exec(src);
}

/**
 * Inline spans. Unmatched markers stay literal text. Linear in the length of the
 * text: a pair marker (`**`, `__`, `~~`, a backtick run) whose search for a
 * closer failed once is not searched again, since a later one cannot find a
 * closer either; single `*`/`_` scans stop at the next marker of the same kind.
 */
export function parseInline(src: string): Inline[] {
  const out: Inline[] = [];
  let text = '';
  const flush = () => {
    if (text) out.push({ t: 'text', v: text });
    text = '';
  };
  const noCloser = new Set<string>();
  // For links: the index of the next `]`, `)` and line break or whitespace at or after each
  // position, built once on the first `[`, so a line full of `[` costs O(n), not O(n²).
  let nextBracket: Int32Array | null = null;
  let nextParen: Int32Array | null = null;
  let nextBreak: Int32Array | null = null;
  let nextSpace: Int32Array | null = null;
  const linkAt = (i: number): { label: string; url: string; end: number } | null => {
    if (!nextBracket) {
      const n = src.length;
      nextBracket = new Int32Array(n + 1).fill(n);
      nextParen = new Int32Array(n + 1).fill(n);
      nextBreak = new Int32Array(n + 1).fill(n);
      nextSpace = new Int32Array(n + 1).fill(n);
      for (let k = n - 1; k >= 0; k--) {
        const c = src[k];
        nextBracket[k] = c === ']' ? k : nextBracket[k + 1];
        nextParen![k] = c === ')' ? k : nextParen![k + 1];
        nextBreak![k] = c === '\n' ? k : nextBreak![k + 1];
        const code = c.charCodeAt(0);
        const space = code <= 32 ? code === 32 || (code >= 9 && code <= 13) : code >= 160 && /\s/.test(c);
        nextSpace![k] = space ? k : nextSpace![k + 1];
      }
    }
    const close = nextBracket[i + 1];
    if (close >= src.length || close > nextBreak![i + 1] || close === i + 1 || close - i - 1 > 1000) return null;
    if (src[close + 1] !== '(') return null;
    const start = close + 2;
    const paren = nextParen![start];
    if (paren >= src.length || paren === start || paren - start > 2048 || nextSpace![start] < paren) return null;
    return { label: src.slice(i + 1, close), url: src.slice(start, paren), end: paren + 1 };
  };
  const pair = (key: string, re: RegExp, i: number): RegExpExecArray | null => {
    if (noCloser.has(key) || !/\S/.test(src[i + 2] ?? '')) return null;
    const m = at(re, src, i);
    if (!m) noCloser.add(key);
    return m;
  };
  let i = 0;
  while (i < src.length) {
    const ch = src[i];

    if (ch === '\\' && i + 1 < src.length && /[\\`*_~[\]()#|>-]/.test(src[i + 1])) {
      text += src[i + 1];
      i += 2;
      continue;
    }
    if (ch === '\n') {
      flush();
      out.push({ t: 'br' });
      i++;
      continue;
    }
    if (ch === '`') {
      let j = i;
      while (src[j] === '`') j++;
      const run = src.slice(i, j);
      const key = `code${run.length}`;
      const end = noCloser.has(key) ? -1 : src.indexOf(run, j);
      if (end !== -1) {
        flush();
        out.push({ t: 'code', v: src.slice(j, end).trim() || src.slice(j, end) });
        i = end + run.length;
        continue;
      }
      noCloser.add(key);
      text += run;
      i = j;
      continue;
    }
    const strong =
      ch === '*' && src[i + 1] === '*' ? pair('strong*', STRONG_STAR, i)
        : ch === '_' && src[i + 1] === '_' ? pair('strong_', STRONG_UNDER, i)
          : null;
    if (strong) {
      flush();
      out.push({ t: 'strong', c: parseInline(strong[1]) });
      i += strong[0].length;
      continue;
    }
    const del = ch === '~' && src[i + 1] === '~' ? pair('del', DEL, i) : null;
    if (del) {
      flush();
      out.push({ t: 'del', c: parseInline(del[1]) });
      i += del[0].length;
      continue;
    }
    // Underscore emphasis only at a word boundary, so snake_case_names stay as they are.
    const prev = i > 0 ? src[i - 1] : '';
    const em =
      ch === '*' ? at(EM_STAR, src, i)
        : ch === '_' && !WORD.test(prev) ? at(EM_UNDER, src, i)
          : null;
    if (em) {
      flush();
      out.push({ t: 'em', c: parseInline(em[1]) });
      i += em[0].length;
      continue;
    }
    if (ch === '[') {
      const link = linkAt(i);
      if (link) {
        const href = safeHref(link.url);
        flush();
        if (href) out.push({ t: 'link', href, c: parseInline(link.label) });
        else out.push(...parseInline(link.label));
        i = link.end;
        continue;
      }
    }
    if (ch === 'h' && !WORD.test(prev)) {
      const auto = at(AUTO, src, i);
      const autoHref = auto ? safeHref(auto[0]) : null;
      if (auto && autoHref) {
        flush();
        out.push({ t: 'link', href: autoHref, c: [{ t: 'text', v: auto[0] }] });
        i += auto[0].length;
        continue;
      }
    }
    text += ch;
    i++;
  }
  flush();
  return out;
}

/** The SQL fences of a reply, in order (what the Run and Check buttons act on). */
export function sqlBlocksOf(blocks: Block[]): string[] {
  const out: string[] = [];
  const walk = (bs: Block[]) => {
    for (const b of bs) {
      if (b.t === 'code' && b.lang === 'sql' && b.v.trim()) out.push(b.v.trim());
      else if (b.t === 'quote') walk(b.c);
    }
  };
  walk(blocks);
  return out;
}

/** Escape a value for a cell of a markdown pipe table. */
function cell(value: unknown, max = 120): string {
  let s: string;
  if (value === null || value === undefined) s = 'NULL';
  else if (typeof value === 'object') s = JSON.stringify(value);
  else s = String(value);
  s = s.replace(/\s+/g, ' ').trim();
  if (s.length > max) s = s.slice(0, max - 1) + '…';
  return s.replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/([`*_~[\]])/g, '\\$1') || ' ';
}

/**
 * A SQL result set as a markdown table, so it reads as a table in the panel
 * and as text in the history the model sees. Rows and columns are capped.
 */
export function resultTableMarkdown(
  rows: Record<string, unknown>[],
  fields?: { name: string }[],
  opts: { maxRows?: number; maxCols?: number } = {},
): string {
  const maxRows = opts.maxRows ?? 20;
  const maxCols = opts.maxCols ?? 12;
  const names = (fields?.length ? fields.map((f) => f.name) : Object.keys(rows[0] ?? {})).filter(Boolean);
  if (!names.length) return '';
  const cols = names.slice(0, maxCols);
  const lines = [
    `| ${cols.map((c) => cell(c, 60)).join(' | ')} |`,
    `| ${cols.map(() => '---').join(' | ')} |`,
    ...rows.slice(0, maxRows).map((r) => `| ${cols.map((c) => cell(r?.[c])).join(' | ')} |`),
  ];
  const notes: string[] = [];
  if (rows.length > maxRows) notes.push(`first ${maxRows} of ${rows.length} rows shown`);
  if (names.length > maxCols) notes.push(`${names.length - maxCols} more column${names.length - maxCols === 1 ? '' : 's'} not shown`);
  return lines.join('\n') + (notes.length ? `\n\n_${notes.join('; ')}._` : '');
}
