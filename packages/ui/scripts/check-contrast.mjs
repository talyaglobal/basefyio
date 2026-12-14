#!/usr/bin/env node
// WCAG 2.x contrast check for the basefyio tokens (no dependencies).
//
//   node scripts/check-contrast.mjs            check tokens.json next to this folder
//   node scripts/check-contrast.mjs <file>     check another tokens file
//
// Prints one table per theme and exits 1 when any declared pair is below its minimum.

import { readFileSync } from 'node:fs';
import { dirname, join, resolve as resolvePath } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const file = process.argv[2] ? resolvePath(process.argv[2]) : join(ROOT, 'tokens.json');
const tokens = JSON.parse(readFileSync(file, 'utf8'));

// ---------- resolve variables to hex (same rules as build-tokens.mjs) ----------

const parseHex = (hex) => {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};
const toHex = (rgb) => '#' + rgb.map((v) => v.toString(16).padStart(2, '0')).join('').toUpperCase();
const step = (name, theme) => {
  const entry = tokens.palette[name];
  if (!entry) throw new Error(`unknown palette step "${name}"`);
  return entry[theme].toUpperCase();
};
function color(name, theme) {
  const ref = tokens.variables[name];
  if (ref === undefined) throw new Error(`unknown variable "--${name}"`);
  if (typeof ref === 'string') return step(ref, theme);
  if (ref.mix) {
    const [from, to, t] = ref.mix;
    const a = parseHex(step(from, theme)), b = parseHex(step(to, theme));
    return toHex(a.map((v, i) => Math.round(v + (b[i] - v) * t)));
  }
  return step(ref[theme], theme);
}

// ---------- WCAG 2.x ----------

const channel = (c) => {
  const s = c / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
};
const luminance = (hex) => {
  const [r, g, b] = parseHex(hex).map(channel);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a, b) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

// ---------- declared pairs: [foreground, background, minimum, why] ----------

const TONES = ['success', 'warning', 'danger', 'info', 'neutral'];
const SYNTAX = ['keyword', 'string', 'number', 'function', 'comment'].map((s) => `syntax-${s}`);
const TEXT = ['foreground', 'muted-foreground', 'faint', 'link', ...TONES.map((t) => `${t}-text`), ...SYNTAX];
const GROUNDS = ['background', 'subtle', 'muted'];
const CHARTS = Object.keys(tokens.variables).filter((n) => /^chart-\d+$/.test(n));

const pairs = [];
for (const fg of TEXT) for (const bg of GROUNDS) pairs.push([fg, bg, 4.5, 'text on ground']);
for (const t of TONES) pairs.push([`${t}-text`, `${t}-subtle`, 4.5, 'tone text on its tint']);
pairs.push(['primary-foreground', 'primary', 4.5, 'text on solid']);
for (const t of TONES) pairs.push([`${t}-foreground`, t, 4.5, 'text on solid']);
pairs.push(['link', 'selected', 4.5, 'link on selection']);
pairs.push(['input', 'background', 3, 'control edge']);
pairs.push(['ring', 'background', 3, 'focus ring']);
for (const c of CHARTS) pairs.push([c, 'background', 3, 'chart series']);

// ---------- run ----------

let failures = 0;
for (const theme of ['light', 'dark']) {
  const rows = pairs.map(([fg, bg, min, why]) => {
    const a = color(fg, theme), b = color(bg, theme);
    const r = ratio(a, b);
    const ok = r >= min;
    if (!ok) failures++;
    return { ok, text: `${ok ? 'ok  ' : 'FAIL'}  ${`--${fg}`.padEnd(22)} ${a}  on  ${`--${bg}`.padEnd(16)} ${b}  ${r.toFixed(2).padStart(5)}:1  (min ${min}:1, ${why})` };
  });
  console.log(`\n${theme} theme (${pairs.length} pairs)`);
  for (const row of rows) console.log(`  ${row.text}`);
}

if (failures) {
  console.error(`\ncheck-contrast: ${failures} pair(s) below their minimum`);
  process.exit(1);
}
console.log(`\ncheck-contrast: all ${pairs.length * 2} pairs pass`);
