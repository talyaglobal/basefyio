#!/usr/bin/env node
// design-lint: searches the code for the patterns on the plan's "never" list (section 3.10).
// Node 20+, no dependencies. Run from the repository root:
//   node scripts/design-lint.mjs [--json] [--rule <id>] [--path <glob>] [--list]
//   node scripts/design-lint.mjs --update-baseline [--force-raise <rule-id>]...
// Strict paths (scripts/design-lint.config.mjs) fail on any violation; everything else is a
// ratchet against scripts/design-lint.baseline.json. See docs/ops/design-guards.md.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as defaultConfig from './design-lint.config.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..');

export const RULES = [
  'gradient', 'clip-text', 'blur', 'shadow', 'radius', 'rounded-full', 'transition-all',
  'hover-transform', 'attention-animation', 'scroll-reveal', 'uppercase-tracking',
  'arbitrary-text-size', 'small-text', 'heavy-weight', 'mono-outside-code', 'raw-palette',
  'raw-hex', 'emoji', 'raw-element', 'native-select', 'banned-copy', 'disable-reason',
];

const PALETTE = 'slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose';
const THEME_COLOURS = 'brand|gold|surface-navy|stage|primary|secondary|accent|muted|background|foreground|card|popover|destructive|success|warning|danger|info|neutral|subtle|hover|active|border|link|selected|chart|syntax';

/**
 * The named shadow tokens (packages/ui): float for floating layers, raised for resting cards and
 * secondary buttons, brand for the primary button, window for product windows and the mega menu.
 * Their var(--shadow-…) forms are allowed in CSS and style props too. Every other shadow is reported.
 */
const ALLOWED_SHADOW_CLASSES = new Set(['shadow-none', 'shadow-float', 'shadow-soft', 'shadow-soft-sm', 'shadow-raised', 'shadow-brand', 'shadow-window']);

const RE = {
  gradientClass: new RegExp(`^(?:(?:bg|text|border)-[\\w-]*gradient|bg-(?:linear|radial|conic)-|gradient-[\\w-]+$|gradient$)`),
  colourStop: new RegExp(`^(?:from|via|to)-(?:\\[|\\d+%$|transparent|current|inherit|white|black|(?:${PALETTE})-\\d|(?:${THEME_COLOURS})(?![a-z]))`),
  rawPalette: new RegExp(`^(?:bg|text|border(?:-[trblxyse])?|ring(?:-offset)?|fill|stroke|divide|outline|decoration|accent|caret|placeholder|shadow)-(?:${PALETTE})-(?:50|[1-9]00|950)(?:/[\\w.%\\[\\]]+)?$`),
  radiusArbitrary: /^rounded(?:-(?:t|b|l|r|s|e|tl|tr|bl|br|ss|se|es|ee))?-\[\s*([\d.]+)(px|rem|em)\s*\]$/,
  radius: /^rounded(?:-(?:t|b|l|r|s|e|tl|tr|bl|br|ss|se|es|ee))?-(?:xl|2xl|3xl|4xl)$/,
  roundedFull: /^rounded(?:-(?:t|b|l|r|s|e|tl|tr|bl|br|ss|se|es|ee))?-full$/,
  hoverTransform: /^-?(?:scale|translate|rotate)(?:-[xyz])?-/,
  arbitrarySize: /^text-\[\s*(?:[\d.]+(?:px|rem|em|pt|vw|vh|%)?|clamp\(|calc\(|length:)/,
  arbitrarySmall: /^text-\[\s*([\d.]+)(px|rem|em|pt)\s*\]$/,
  hex: /(?<![\w&/#.-])#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{4}|[0-9a-fA-F]{3})(?![\w-])/g,
  colourFn: /\b(?:rgba?|hsla?|hwb|oklch|oklab|lab|lch)\(\s*(?!var\()/g,
  emoji: /\p{Emoji_Presentation}|\p{Extended_Pictographic}\uFE0F|[\u{1F000}-\u{1FAFF}]/u,
  rawElement: /(?<![\w.])<(button|table|select)(?=[\s>/])/g,
  disable: /design-lint-disable-line\s+([a-z][a-z-]*(?:\s*,\s*[a-z][a-z-]*)*)(.*)$/,
};

// ---------- text preparation ----------

/** End index of a regex literal starting at src[i] === '/', or 0 when this slash is not one. */
function regexEnd(src, i, outSoFar) {
  const prev = outSoFar.trimEnd();
  const last = prev[prev.length - 1];
  if (last !== undefined && !'(,=:[!&|?{};'.includes(last) && !/(?:^|[^\w$])(?:return|typeof|case)$/.test(prev)) return 0;
  let j = i + 1;
  let inClass = false;
  while (j < src.length && src[j] !== '\n') {
    if (src[j] === '\\') j += 2;
    else if (src[j] === '[') (inClass = true), j++;
    else if (src[j] === ']') (inClass = false), j++;
    else if (src[j] === '/' && !inClass) return j + 1;
    else j++;
  }
  return 0;
}

/** Blanks comments with spaces, keeping newlines (so line numbers hold). Strings are skipped. */
export function stripComments(src, ext) {
  const isCssExt = ext === '.css';
  const lineComments = ext !== '.css';
  let out = '';
  let i = 0;
  const n = src.length;
  const blankTo = (stop) => {
    for (; i < stop; i++) out += src[i] === '\n' ? '\n' : ' ';
  };
  while (i < n) {
    const c = src[i];
    const d = src[i + 1];
    // `://` is a URL in JSX text or a string, not a comment.
    if (lineComments && c === '/' && d === '/' && src[i - 1] !== ':') {
      let stop = i;
      while (stop < n && src[stop] !== '\n') stop++;
      blankTo(stop);
    } else if (c === '/' && d === '*') {
      const end = src.indexOf('*/', i + 2);
      blankTo(end === -1 ? n : end + 2);
    } else if (ext === '.mdx' && src.startsWith('<!--', i)) {
      const end = src.indexOf('-->', i + 4);
      blankTo(end === -1 ? n : end + 3);
    } else if (ext !== '.mdx' && !isCssExt && c === '/' && regexEnd(src, i, out) > 0) {
      const j = regexEnd(src, i, out);
      out += src.slice(i, j);
      i = j;
    } else if (ext !== '.mdx' && (c === '"' || c === "'" || c === '`')) {
      // A ' or " string ends at its line end, which bounds the effect of an apostrophe in JSX text.
      let j = i + 1;
      while (j < n && src[j] !== c && (c === '`' || src[j] !== '\n')) j += src[j] === '\\' ? 2 : 1;
      out += src.slice(i, j + 1);
      i = j + 1;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

/** MDX only: blanks fenced code blocks (examples, not UI). */
function blankFences(text) {
  return text.replace(/^(```|~~~)[^\n]*\n[\s\S]*?^\1[ \t]*$/gm, (m) => m.replace(/[^\n]/g, ' '));
}

const DELIMS = new Set([' ', '\t', '\r', '\n', '"', "'", '`', '{', '}', '<', '>', '(', ')', ',', ';', '=', '|', '?', '+', '*', '^', '~']);

/** Splits text into class-like tokens. Square brackets keep their contents (arbitrary values). */
export function tokenize(text) {
  const tokens = [];
  const n = text.length;
  let i = 0;
  while (i < n) {
    if (DELIMS.has(text[i])) {
      i++;
      continue;
    }
    const start = i;
    let depth = 0;
    while (i < n) {
      const c = text[i];
      if (c === '[') depth++;
      else if (c === ']') depth = Math.max(0, depth - 1);
      if (depth === 0 && DELIMS.has(c)) break;
      if (depth > 0 && c === '\n') break;
      i++;
    }
    tokens.push({ tok: text.slice(start, i), index: start });
  }
  return tokens;
}

/** "hover:-translate-y-1" -> { variants: ['hover'], base: '-translate-y-1' } */
export function splitToken(tok) {
  let depth = 0;
  let cut = -1;
  for (let k = 0; k < tok.length; k++) {
    const c = tok[k];
    if (c === '[') depth++;
    else if (c === ']') depth = Math.max(0, depth - 1);
    else if (c === ':' && depth === 0) cut = k;
  }
  const variants = cut === -1 ? [] : tok.slice(0, cut).split(/:(?![^[]*\])/);
  let base = (cut === -1 ? tok : tok.slice(cut + 1)).replace(/^!/, '').replace(/[.:!]+$/, '');
  return { variants, base };
}

const pxOf = (num, unit) => {
  const v = parseFloat(num);
  if (unit === 'rem' || unit === 'em') return v * 16;
  if (unit === 'pt') return (v * 4) / 3;
  return v;
};

// ---------- file classification ----------

export function globToRegExp(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*' && glob[i + 1] === '*') {
      re += '.*';
      i++;
      if (glob[i + 1] === '/') i++;
    } else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}

export function appOf(file, config = defaultConfig) {
  for (const [app, prefixes] of Object.entries(config.APPS)) {
    if (prefixes.some((p) => file.startsWith(p))) return app;
  }
  return null;
}

export function isStrict(file, config = defaultConfig) {
  return config.STRICT_PATHS.some((g) => globToRegExp(g).test(file));
}

function isCodeComponent(file, config) {
  const words = config.CODE_COMPONENT_WORDS;
  const name = file.slice(file.lastIndexOf('/') + 1).replace(/\.[^.]+$/, '');
  return name.split(/[-_.]/).some((w) => words.includes(w.toLowerCase()));
}

// ---------- scanning ----------

/**
 * Scans one file's text. Returns [{ rule, file, line, text }] with disable comments applied.
 * `file` is the repository-relative path; it decides which rules apply.
 */
export function scanText(file, source, config = defaultConfig) {
  const ext = path.extname(file);
  if (!config.EXTENSIONS.includes(ext)) return [];
  if (config.GENERATED_FILES.includes(file) || config.TEST_FILE.test(file)) return [];
  // __tests__, __mocks__ and fixtures folders are skipped only outside strict paths.
  if (config.TEST_DIRS.test(file) && !isStrict(file, config)) return [];

  const rawLines = source.split('\n');
  const isCss = ext === '.css';
  const isMdx = ext === '.mdx';
  const isMarkup = ext === '.tsx' || ext === '.jsx' || isMdx;
  let text = stripComments(source, ext);
  if (isMdx) text = blankFences(text);

  const lineStarts = [0];
  for (let k = 0; k < text.length; k++) if (text[k] === '\n') lineStarts.push(k + 1);
  const lineOf = (index) => {
    let lo = 0;
    let hi = lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (lineStarts[mid] <= index) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };

  const found = [];
  const seen = new Set();
  const add = (rule, index, snippet) => {
    const line = lineOf(index);
    const key = `${rule}:${index}`;
    if (seen.has(key)) return;
    seen.add(key);
    found.push({ rule, file, line, text: String(snippet).trim().replace(/\s+/g, ' ').slice(0, 120) });
  };

  const inPrimitives = config.PRIMITIVE_DIRS.some((d) => file.startsWith(d));
  const codeComponent = isCodeComponent(file, config);
  const monoExempt = config.MONO_EXEMPT_DIRS.some((d) => file.startsWith(d));
  const website = file.startsWith('apps/website/');

  // Class tokens.
  for (const { tok, index } of tokenize(text)) {
    const { variants, base: rawBase } = splitToken(tok);
    const base = rawBase;
    if (!base) continue;
    const hovered = variants.some((v) => /(^|-)hover$/.test(v));

    if (RE.gradientClass.test(base) || RE.colourStop.test(base)) add('gradient', index, tok);
    if (base === 'bg-clip-text') add('clip-text', index, tok);
    if (/^backdrop-blur/.test(base) || /^blur-/.test(base)) add('blur', index, tok);
    else if (base === 'blur' && !/^\(\s*var\(\s*--scrim-haze\s*\)/.test(text.slice(index + 4))) {
      // A lone "blur" string is usually an event name (addEventListener('blur')); count it only in class context.
      const around = text.slice(Math.max(0, index - 40), index);
      const quoted = /['"`]$/.test(around) && /^['"`]/.test(text.slice(index + 4));
      if (!quoted || /(?:class(?:Name)?\s*[=:]\s*\{?\s*|\b(?:cn|cx|clsx|twMerge)\(\s*)['"`]$/.test(around)) add('blur', index, tok);
    }
    if (base === 'shadow' || /^(?:drop-)?shadow-/.test(base) || base === 'drop-shadow') {
      if (!ALLOWED_SHADOW_CLASSES.has(base)) add('shadow', index, tok);
    }
    if (RE.radius.test(base)) add('radius', index, tok);
    const arbR = RE.radiusArbitrary.exec(base);
    if (arbR) {
      const px = pxOf(arbR[1], arbR[2]);
      if (px >= 12 && px < 999) add('radius', index, tok);
      else if (px >= 999) add('rounded-full', index, tok);
    }
    if (RE.roundedFull.test(base)) add('rounded-full', index, tok);
    if (base === 'transition-all') add('transition-all', index, tok);
    if (hovered && (RE.hoverTransform.test(base) || /^\[(?:transform|scale|translate|rotate)\s*:/.test(base))) add('hover-transform', index, tok);
    if (/^animate-(?:pulse|ping|bounce)$/.test(base)) add('attention-animation', index, tok);
    if (RE.arbitrarySize.test(base)) add('arbitrary-text-size', index, tok);
    const small = RE.arbitrarySmall.exec(base);
    if (small && pxOf(small[1], small[2]) < 12) add('small-text', index, tok);
    if (/^font-(?:bold|extrabold|black)$/.test(base)) add('heavy-weight', index, tok);
    const fw = /^font-\[(\d+)\]$/.exec(base);
    if (fw && Number(fw[1]) >= 700) add('heavy-weight', index, tok);
    if (!codeComponent && !monoExempt && (base === 'font-mono' || base === 'font-bf-mono')) add('mono-outside-code', index, tok);
    if (RE.rawPalette.test(base)) add('raw-palette', index, tok);
  }

  // Declarations in CSS and style props.
  const decl = (rule, re, test) => {
    for (const m of text.matchAll(re)) if (!test || test(m)) add(rule, m.index, m[0]);
  };
  decl('gradient', /\b(?:repeating-)?(?:linear|radial|conic)-gradient\s*\(/g);
  decl('blur', /\bblur\((?!\s*var\(\s*--scrim-haze\s*\))/g);
  decl('shadow', /\bbox-shadow\s*:\s*([^;}\n]+)/g, (m) => !/^\s*(?:none|inherit|initial|unset|var\(\s*--shadow-(?:float|soft|soft-sm|raised|brand|window)\s*\))\s*!?(?:important)?\s*$/.test(m[1]));
  decl('shadow', /\bboxShadow\s*:\s*([^,}\n]+)/g, (m) => !/^\s*['"`]?\s*(?:none|inherit|var\(\s*--shadow-(?:float|soft|soft-sm|raised|brand|window)\s*\))\s*['"`]?\s*$/.test(m[1]));
  decl('shadow', /\bdrop-shadow\(/g);
  decl('transition-all', /\btransition(?:-property)?\s*:\s*all\b/g);
  decl('transition-all', /\btransition\s*:\s*['"`]all\b/g);
  decl('heavy-weight', /\bfont-weight\s*:\s*(\d+|bold|bolder)\b/g, (m) => !/^\d+$/.test(m[1]) || Number(m[1]) >= 700);
  decl('heavy-weight', /\bfontWeight\s*[:=]\s*\{?\s*['"]?(\d+|bold|bolder)\b/g, (m) => !/^\d+$/.test(m[1]) || Number(m[1]) >= 700);
  decl('small-text', /\bfont-size\s*:\s*([\d.]+)(px|rem|em|pt)\b/g, (m) => pxOf(m[1], m[2]) < 12);
  decl('small-text', /\bfontSize\s*[:=]\s*\{?\s*['"]?([\d.]+)(px|rem|em|pt)?\b/g, (m) => pxOf(m[1], m[2] || 'px') < 12);
  decl('scroll-reveal', /\bIntersectionObserver\b|\bwhileInView\b|\buseInView\b/g);
  decl('clip-text', /\bbackground-clip\s*:\s*text\b|\b[Bb]ackgroundClip\s*:\s*['"`]text\b/g);
  decl('attention-animation', /\banimation(?:-name)?\s*:\s*['"`]?[^;}\n]*?\b(?:pulse|ping|bounce)\b/g);
  // Radius declarations: every length in the value counts, 12px and up is "radius", 999px and up or 50% is "rounded-full".
  const radiusDecl = (m) => {
    const vals = [...m[1].matchAll(/([\d.]+)(px|rem|em|%)?/g)];
    for (const v of vals) {
      if (v[2] === '%') {
        if (parseFloat(v[1]) >= 50) add('rounded-full', m.index, m[0]);
        continue;
      }
      const px = pxOf(v[1], v[2] || 'px');
      if (px >= 999) add('rounded-full', m.index, m[0]);
      else if (px >= 12) add('radius', m.index, m[0]);
    }
  };
  for (const m of text.matchAll(/\bborder(?:-(?:top|bottom|start|end)-(?:left|right|start|end))?-radius\s*:\s*([^;}\n]+)/g)) radiusDecl(m);
  for (const m of text.matchAll(/\bborder(?:Top|Bottom|Start|End)?(?:Left|Right|Start|End)?Radius\s*:\s*['"`]?([^,}\n]+)/g)) radiusDecl(m);
  if (isCss) {
    for (const m of text.matchAll(/([^{}]*:hover[^{}]*)\{([^{}]*)\}/g)) {
      const t = /\btransform\s*:/.exec(m[2]);
      if (t) add('hover-transform', m.index + m[1].length + 1 + t.index, t[0]);
    }
  }

  // uppercase + tracking on the same element or rule.
  const groups = [];
  if (isCss) {
    for (const m of text.matchAll(/\{([^{}]*)\}/g)) groups.push({ at: m.index + 1, body: m[1] });
  } else {
    for (const m of text.matchAll(/"[^"\n]*"|'[^'\n]*'|`[^`]*`/g)) groups.push({ at: m.index, body: m[0] });
    for (const m of text.matchAll(/\{([^{}]*)\}/g)) groups.push({ at: m.index + 1, body: m[1] });
    // Every cn()/cx()/clsx()/twMerge() call (balanced parentheses), so the two classes may sit in different arguments.
    for (const m of text.matchAll(/\b(?:cn|cx|clsx|twMerge|cva|classNames)\(/g)) {
      let depth = 1;
      let k = m.index + m[0].length;
      while (k < text.length && depth > 0) {
        if (text[k] === '(') depth++;
        else if (text[k] === ')') depth--;
        k++;
      }
      groups.push({ at: m.index, body: text.slice(m.index, k) });
    }
    // And every line that opens no element, for class lists split over several lines of one element.
    let off = 0;
    for (const ln of text.split('\n')) {
      if (!/<[A-Za-z]/.test(ln)) groups.push({ at: off, body: ln });
      off += ln.length + 1;
    }
  }
  for (const g of groups) {
    let upper = -1;
    let tracked = false;
    for (const { tok, index } of tokenize(g.body)) {
      const { base } = splitToken(tok);
      if (base === 'uppercase' && upper === -1) upper = index;
      if (/^tracking-/.test(base)) tracked = true;
    }
    const cssUpper = /\btext-transform\s*:\s*uppercase|\btextTransform\s*:\s*['"]uppercase/.exec(g.body);
    if (upper === -1 && cssUpper) upper = cssUpper.index;
    if (upper === -1) continue;
    if (tracked || /\bletter-spacing\s*:|\bletterSpacing\s*:/.test(g.body)) add('uppercase-tracking', g.at + upper, 'uppercase + tracking');
  }

  // Colours.
  if (!isMdx) {
    for (const m of text.matchAll(RE.hex)) {
      const before = text.slice(Math.max(0, lineStarts[lineOf(m.index) - 1]), m.index);
      if (/\bhref\s*[=:]\s*[{"'`]*\s*$/.test(before) || /\burl\(\s*['"]?$/.test(before)) continue;
      add('raw-hex', m.index, m[0]);
    }
    for (const m of text.matchAll(RE.colourFn)) add('raw-hex', m.index, m[0]);
  }

  // Emoji.
  {
    const re = new RegExp(RE.emoji.source, 'gu');
    for (const m of text.matchAll(re)) add('emoji', m.index, m[0]);
  }

  // Raw elements.
  if (isMarkup && !inPrimitives) {
    for (const m of text.matchAll(RE.rawElement)) add(m[1] === 'select' ? 'native-select' : 'raw-element', m.index, m[0]);
  }

  // Banned copy (website only).
  if (website) {
    for (const phrase of config.BANNED_COPY) {
      const re = new RegExp(phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s+'), 'gi');
      for (const m of text.matchAll(re)) add('banned-copy', m.index, m[0]);
    }
    const names = new RegExp(`\\b(?:${config.COMPETITOR_NAMES.join('|')})-style\\b`, 'gi');
    for (const m of text.matchAll(names)) add('banned-copy', m.index, m[0]);
  }

  // Disable comments (read from the raw lines, because comments are blanked above).
  // Only a real comment counts: the same span must be blank in the comment-stripped text, so a
  // directive written inside a string literal does not silence the line.
  const disabled = new Map();
  const strippedLines = text.split('\n');
  rawLines.forEach((line, k) => {
    const at = line.indexOf('design-lint-disable-line');
    if (at === -1) return;
    if ((strippedLines[k] ?? '').slice(at, at + 24).trim() !== '') return;
    const m = RE.disable.exec(line.slice(at));
    const lineNo = k + 1;
    if (!m) {
      found.push({ rule: 'disable-reason', file, line: lineNo, text: 'design-lint-disable-line without a rule id' });
      return;
    }
    const ids = m[1].split(',').map((s) => s.trim());
    const reason = /^\s*--\s+(\S.*?)\s*(?:\*\/\}?|-->|\})?\s*$/.exec(m[2]);
    const unknown = ids.filter((id) => !RULES.includes(id));
    if (!reason || !/[A-Za-z0-9]/.test(reason[1].replace(/\*\/|-->/g, ''))) {
      found.push({ rule: 'disable-reason', file, line: lineNo, text: `design-lint-disable-line ${ids.join(', ')} needs "-- <reason>"` });
      return;
    }
    if (unknown.length) {
      found.push({ rule: 'disable-reason', file, line: lineNo, text: `unknown rule id: ${unknown.join(', ')}` });
      return;
    }
    disabled.set(lineNo, new Set(ids));
  });

  return found
    .filter((v) => v.rule === 'disable-reason' || !disabled.get(v.line)?.has(v.rule))
    .sort((a, b) => a.line - b.line || a.rule.localeCompare(b.rule));
}

// ---------- tree walk ----------

export function listFiles(root = REPO, config = defaultConfig) {
  const out = [];
  const roots = new Set();
  for (const prefixes of Object.values(config.APPS)) for (const p of prefixes) roots.add(p.replace(/\/$/, ''));
  const walk = (rel) => {
    const abs = path.join(root, rel);
    let entries;
    try {
      entries = fs.readdirSync(abs, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const r = `${rel}/${e.name}`;
      if (e.isDirectory()) {
        if (!config.SKIP_DIRS.includes(e.name)) walk(r);
      } else if (config.EXTENSIONS.includes(path.extname(e.name))) out.push(r);
    }
  };
  for (const r of roots) walk(r);
  return [...new Set(out)].sort();
}

export function scanTree({ root = REPO, config = defaultConfig, pathGlob = null } = {}) {
  const filter = pathGlob ? globToRegExp(pathGlob) : null;
  const all = [];
  for (const file of listFiles(root, config)) {
    if (filter && !filter.test(file)) continue;
    if (!appOf(file, config)) continue;
    all.push(...scanText(file, fs.readFileSync(path.join(root, file), 'utf8'), config));
  }
  return all;
}

// ---------- ratchet ----------

/** Strict-path violations, plus the zero-tolerance rules (a native <select>) anywhere in the repository. */
function isStrictViolation(v, config) {
  if ((config.ZERO_TOLERANCE_RULES ?? []).includes(v.rule)) return true;
  return isStrict(v.file, config) && !config.RATCHET_ONLY_RULES.includes(v.rule);
}

/** Counts per app and rule for everything that counts against a baseline. */
export function countViolations(violations, config = defaultConfig) {
  const counts = {};
  for (const app of Object.keys(config.APPS)) {
    counts[app] = Object.fromEntries(RULES.map((r) => [r, 0]));
  }
  for (const v of violations) {
    if (isStrictViolation(v, config)) continue;
    const app = appOf(v.file, config);
    if (app) counts[app][v.rule] += 1;
  }
  return counts;
}

export function strictViolations(violations, config = defaultConfig) {
  return violations.filter((v) => isStrictViolation(v, config));
}

/** Compares counts with a baseline. Missing baseline entries count as 0. */
export function compareToBaseline(counts, baseline) {
  const rows = [];
  const increases = [];
  const decreases = [];
  for (const [app, rules] of Object.entries(counts)) {
    for (const [rule, count] of Object.entries(rules)) {
      const base = baseline?.counts?.[app]?.[rule] ?? 0;
      const delta = count - base;
      rows.push({ app, rule, count, baseline: base, delta });
      if (delta > 0) increases.push({ app, rule, count, baseline: base });
      if (delta < 0) decreases.push({ app, rule, count, baseline: base });
    }
  }
  return { rows, increases, decreases };
}

/**
 * Next baseline: every number only goes down. A rule that went up is refused unless its id is in
 * `forceRaise`. Returns { baseline, refused: [{app,rule,count,baseline}] }.
 */
export function nextBaseline(counts, previous, forceRaise = []) {
  const refused = [];
  const out = { version: 1, counts: {} };
  for (const [app, rules] of Object.entries(counts)) {
    out.counts[app] = {};
    for (const [rule, count] of Object.entries(rules)) {
      if (!previous) {
        out.counts[app][rule] = count;
        continue;
      }
      const base = previous.counts?.[app]?.[rule] ?? 0;
      if (count > base) {
        if (forceRaise.includes(rule)) out.counts[app][rule] = count;
        else {
          refused.push({ app, rule, count, baseline: base });
          out.counts[app][rule] = base;
        }
      } else out.counts[app][rule] = count;
    }
  }
  return { baseline: out, refused };
}

// ---------- CLI ----------

function parseArgs(argv) {
  const args = { json: false, list: false, update: false, rule: null, path: null, forceRaise: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') args.json = true;
    else if (a === '--list') args.list = true;
    else if (a === '--update-baseline') args.update = true;
    else if (a === '--rule') args.rule = argv[++i];
    else if (a === '--path') args.path = argv[++i];
    else if (a === '--force-raise') args.forceRaise.push(...String(argv[++i] || '').split(',').filter(Boolean));
    else throw new Error(`unknown argument: ${a}`);
  }
  if (args.rule && !RULES.includes(args.rule)) throw new Error(`unknown rule id: ${args.rule} (known: ${RULES.join(', ')})`);
  for (const r of args.forceRaise) if (!RULES.includes(r)) throw new Error(`--force-raise: unknown rule id ${r}`);
  return args;
}

const pad = (s, n) => String(s).padEnd(n);
const num = (s, n) => String(s).padStart(n);

export function main(argv = process.argv.slice(2), { root = REPO, config = defaultConfig, log = console.log, err = console.error } = {}) {
  let args;
  try {
    args = parseArgs(argv);
  } catch (e) {
    err(`design-lint: ${e.message}`);
    return 1;
  }
  const baselinePath = path.join(root, config.BASELINE_FILE);
  const previous = fs.existsSync(baselinePath) ? JSON.parse(fs.readFileSync(baselinePath, 'utf8')) : null;

  const filtered = Boolean(args.path);
  let violations = scanTree({ root, config, pathGlob: args.path });
  const counts = countViolations(violations, config);

  if (args.update) {
    if (filtered || args.rule) {
      err('design-lint: --update-baseline needs a full run; drop --path and --rule.');
      return 1;
    }
    const { baseline, refused } = nextBaseline(counts, previous, args.forceRaise);
    fs.mkdirSync(path.dirname(baselinePath), { recursive: true });
    fs.writeFileSync(baselinePath, `${JSON.stringify(baseline, null, 2)}\n`);
    log(previous ? `design-lint: baseline lowered where counts went down: ${config.BASELINE_FILE}` : `design-lint: baseline created: ${config.BASELINE_FILE}`);
    for (const r of refused) err(`design-lint: refused to raise ${r.app}/${r.rule} from ${r.baseline} to ${r.count}; fix the code, or pass --force-raise ${r.rule}.`);
    return refused.length ? 1 : 0;
  }

  const cmp = compareToBaseline(counts, previous);
  const strict = strictViolations(violations, config);
  const ratchetRows = args.rule ? cmp.rows.filter((r) => r.rule === args.rule) : cmp.rows;
  const increases = filtered ? [] : cmp.increases.filter((r) => !args.rule || r.rule === args.rule);
  const decreases = filtered ? [] : cmp.decreases.filter((r) => !args.rule || r.rule === args.rule);
  const strictShown = args.rule ? strict.filter((v) => v.rule === args.rule) : strict;
  if (args.rule) violations = violations.filter((v) => v.rule === args.rule);
  const failed = strictShown.length > 0 || increases.length > 0 || decreases.length > 0 || !previous;

  if (args.json) {
    log(JSON.stringify({ ok: !failed, baselineFound: Boolean(previous), counts, baseline: previous?.counts ?? null, rows: ratchetRows, strict: strictShown, increases, decreases, violations }, null, 2));
    return failed ? 1 : 0;
  }

  if (!previous) err(`design-lint: ${config.BASELINE_FILE} is missing; run --update-baseline once to create it.`);
  log('design-lint: ratchet (count, baseline, delta)');
  for (const app of Object.keys(config.APPS)) {
    const rows = ratchetRows.filter((r) => r.app === app && (r.count > 0 || r.baseline > 0));
    log(`\n  ${app}`);
    if (!rows.length) log('    (no violations)');
    for (const r of rows) log(`    ${pad(r.rule, 22)} ${num(r.count, 6)} ${num(r.baseline, 6)} ${num(r.delta > 0 ? `+${r.delta}` : r.delta, 6)}`);
  }
  if (args.list) {
    log('\nall violations:');
    for (const v of violations) log(`  ${v.file}:${v.line}  ${v.rule}  ${v.text}`);
  }
  if (decreases.length) {
    err(`\nRATCHET: ${decreases.length} count(s) went down but the baseline still holds the old number; the freed headroom would let a new violation in:`);
    for (const r of decreases) err(`  ${r.app}/${r.rule}: ${r.count} < ${r.baseline}`);
    err('Run "node scripts/design-lint.mjs --update-baseline" and commit the baseline.');
  }
  if (filtered) log('\n(--path given: the ratchet comparison is skipped; strict paths still apply.)');
  if (strictShown.length) {
    err(`\nSTRICT path violations (${strictShown.length}), zero tolerance:`);
    for (const v of strictShown) err(`  ${v.file}:${v.line}  ${v.rule}  ${v.text}`);
  }
  if (increases.length) {
    err('\nRATCHET: counts above the baseline:');
    for (const r of increases) err(`  ${r.app}/${r.rule}: ${r.count} > ${r.baseline}`);
    err('Fix the new violations (run with --rule <id> --list to see them).');
  }
  if (!failed) log('\ndesign-lint: ok');
  return failed ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main();
}
