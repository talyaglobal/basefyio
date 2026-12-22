#!/usr/bin/env node
// Font coverage check. Node 20+, no dependencies. Run: node packages/ui/scripts/check-fonts.mjs
// Reads the character map of every woff2 the apps and fonts.css load and fails when
//   - a letter of a supported language has no face that both claims it (unicode-range) and holds it,
//     in the exact family, weight range and style the text asks for;
//   - a file that must load on demand claims a character of ordinary English text;
//   - fonts-i18n.css and the next/font constants in the root layouts no longer name the same family.

import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { brotliDecompressSync } from 'node:zlib';

const UI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO = path.resolve(UI, '../..');
const LAYOUTS = ['apps/website/src/app/layout.tsx', 'apps/admin-ui/app/layout.tsx'];

// ---------- what must be covered ----------

const both = (letters, locale) => letters + letters.toLocaleUpperCase(locale);
const span = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => String.fromCodePoint(from + i)).join('');

const ASCII = span(0x20, 0x7e);
const BRAND_ALPHABETS = {
  tr: both('abcçdefgğhıijklmnoöprsştuüvyzâîû', 'tr') + '₺',
  es: both('abcdefghijklmnñopqrstuvwxyzáéíóúü', 'es') + '¿¡ºª«»€',
  pt: both('abcdefghijklmnopqrstuvwxyzáâãàçéêíóôõúü', 'pt') + 'ºª«»€',
  fr: both('abcdefghijklmnopqrstuvwxyzàâæçéèêëîïôœùûüÿ', 'fr') + '«»’€',
  de: both('abcdefghijklmnopqrstuvwxyzäöü', 'de') + 'ßẞ„“‚‘€',
  id: both('abcdefghijklmnopqrstuvwxyzé', 'id'),
  ru: both('абвгдеёжзийклмнопрстуфхцчшщъыьэюя', 'ru') + '«»„“—№₽',
};
const BRAND_FACES = [
  ['Inter', '100 900', 'normal'],
  ['Inter', '100 900', 'italic'],
  ['Manrope', '200 800', 'normal'],
  ['SourceCodePro', '200 900', 'normal'],
  ['SourceCodePro', '200 900', 'italic'],
];
const SCRIPT_FACES = [
  // Letters, signs and digits of the Devanagari block that Hindi uses, and the dandas.
  ['hi', 'Noto Sans Devanagari', span(0x0901, 0x0939) + span(0x093c, 0x094d) + 'ॐ' + span(0x0958, 0x096f)],
  // Letters, vowel marks, punctuation and digits of Modern Standard Arabic.
  ['ar', 'Noto Sans Arabic', span(0x0621, 0x063a) + span(0x0640, 0x0652) + '\u0670،؛؟' + span(0x0660, 0x066c)],
];
/** Characters of ordinary English pages: none of them may start a download of an extra file. */
const ENGLISH = ASCII + span(0xa0, 0xff) + '–—‘’“”…•€™↑↓→←−';

// ---------- woff2 ----------

const KNOWN_TAGS = (
  'cmap head hhea hmtx maxp name OS/2 post cvt_ fpgm glyf loca prep CFF_ VORG EBDT EBLC gasp hdmx kern LTSH PCLT ' +
  'VDMX vhea vmtx BASE GDEF GPOS GSUB EBSC JSTF MATH CBDT CBLC COLR CPAL SVG_ sbix acnt avar bdat bloc bsln cvar ' +
  'fdsc feat fmtx fvar gvar hsty just lcar mort morx opbd prop trak Zapf Silf Glat Gloc Feat Sill'
).split(' ').map((tag) => tag.replace('_', ' '));

/** The cmap table of a woff2 file: it is stored untransformed inside the brotli stream. */
function cmapTable(file) {
  const buf = readFileSync(file);
  if (buf.toString('latin1', 0, 4) !== 'wOF2') throw new Error(`${file}: not a woff2 file`);
  let pos = 48;
  const base128 = () => {
    let value = 0;
    for (;;) {
      const byte = buf[pos++];
      value = value * 128 + (byte & 0x7f);
      if (!(byte & 0x80)) return value;
    }
  };
  let offset = 0;
  let found = null;
  for (let i = buf.readUInt16BE(12); i > 0; i--) {
    const flags = buf[pos++];
    let tag = KNOWN_TAGS[flags & 0x3f];
    if ((flags & 0x3f) === 0x3f) {
      tag = buf.toString('latin1', pos, pos + 4);
      pos += 4;
    }
    const version = flags >> 6;
    const originalLength = base128();
    // glyf and loca are transformed unless the version is 3; every other table only when it is not 0.
    const transformed = tag === 'glyf' || tag === 'loca' ? version !== 3 : version !== 0;
    const length = transformed ? base128() : originalLength;
    if (tag === 'cmap') found = [offset, offset + length];
    offset += length;
  }
  if (!found) throw new Error(`${file}: no cmap table`);
  return brotliDecompressSync(buf.subarray(pos, pos + buf.readUInt32BE(20))).subarray(...found);
}

/** Code points with a glyph (cmap formats 4 and 12, the two web fonts use). */
function codePoints(file) {
  const cmap = cmapTable(file);
  const set = new Set();
  for (let i = 0; i < cmap.readUInt16BE(2); i++) {
    const at = cmap.readUInt32BE(8 + i * 8);
    const format = cmap.readUInt16BE(at);
    if (format === 12) {
      for (let g = 0; g < cmap.readUInt32BE(at + 12); g++) {
        const start = cmap.readUInt32BE(at + 16 + g * 12);
        const end = cmap.readUInt32BE(at + 20 + g * 12);
        const glyph = cmap.readUInt32BE(at + 24 + g * 12);
        for (let cp = start; cp <= end; cp++) if (glyph + cp - start) set.add(cp);
      }
    } else if (format === 4) {
      const segX2 = cmap.readUInt16BE(at + 6);
      for (let s = 0; s < segX2; s += 2) {
        const end = cmap.readUInt16BE(at + 14 + s);
        const start = cmap.readUInt16BE(at + 16 + segX2 + s);
        const delta = cmap.readUInt16BE(at + 16 + segX2 * 2 + s);
        const rangeAt = at + 16 + segX2 * 3 + s;
        const range = cmap.readUInt16BE(rangeAt);
        for (let cp = start; cp <= end && cp < 0xffff; cp++) {
          const raw = range ? cmap.readUInt16BE(rangeAt + range + (cp - start) * 2) : cp;
          if (raw && (raw + delta) & 0xffff) set.add(cp);
        }
      }
    }
  }
  return set;
}

// ---------- the faces ----------

const cmaps = new Map();
function face(family, file, weight, style, range) {
  if (!existsSync(file)) throw new Error(`${family}: missing file ${path.relative(REPO, file)}`);
  if (!cmaps.has(file)) cmaps.set(file, codePoints(file));
  const ranges = range?.split(',').map((part) => {
    const [from, to = from] = part.trim().replace(/^U\+/i, '').split('-');
    return [parseInt(from, 16), parseInt(to, 16)];
  });
  const claims = (cp) => !ranges || ranges.some(([from, to]) => cp >= from && cp <= to);
  return { family, file, weight, style, onDemand: Boolean(ranges), claims, has: (cp) => cmaps.get(file).has(cp) };
}

function cssFaces(name) {
  const css = readFileSync(path.join(UI, name), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  return [...css.matchAll(/@font-face\s*\{([^}]*)\}/g)].map(([, body]) => {
    const get = (prop) => new RegExp(`(?:^|;)\\s*${prop}:\\s*([^;]+)`).exec(body)?.[1].trim();
    const file = /url\(['"]?([^'")]+)/.exec(get('src'))[1];
    return face(get('font-family').replace(/['"]/g, ''), path.join(UI, file), get('font-weight'), get('font-style'), get('unicode-range'));
  });
}

/** next/font/local names the family after the constant: `const Inter = localFont({ src: [...] })`. */
function layoutFaces(layout) {
  const source = readFileSync(path.join(REPO, layout), 'utf8');
  return [...source.matchAll(/const (\w+) = localFont\(\{([\s\S]*?)\n\}\);/g)].flatMap(([, family, body]) =>
    [...body.matchAll(/path:\s*['"][^'"]*\/fonts\/([^'"]+)['"],\s*weight:\s*['"]([^'"]+)['"],\s*style:\s*['"]([^'"]+)['"]/g)].map(
      ([, file, weight, style]) => face(family, path.join(UI, 'fonts', file), weight, style),
    ),
  );
}

// ---------- checks ----------

const problems = [];
const show = (chars) => chars.map((c) => `${c} U+${c.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}`).join(', ');

function covers(where, faces, language, [family, weight, style], alphabet) {
  const usable = faces.filter((f) => f.family === family && f.weight === weight && f.style === style);
  const missing = [...new Set(alphabet)].filter((c) => !usable.some((f) => f.claims(c.codePointAt(0)) && f.has(c.codePointAt(0))));
  if (missing.length) problems.push(`${where}: ${family} ${style} lacks ${language}: ${show(missing)}`);
}

const extra = cssFaces('fonts-i18n.css');
const surfaces = [
  ...LAYOUTS.map((layout) => [layout, [...layoutFaces(layout), ...extra], (family) => family]),
  // Without next/font the mono family has its real name.
  ['packages/ui/fonts.css', [...cssFaces('fonts.css'), ...extra], (family) => (family === 'SourceCodePro' ? 'Source Code Pro' : family)],
];
for (const [where, faces, rename] of surfaces) {
  for (const [family, weight, style] of BRAND_FACES) {
    for (const [language, alphabet] of Object.entries({ en: ASCII, ...BRAND_ALPHABETS })) {
      covers(where, faces, language, [rename(family), weight, style], alphabet);
    }
  }
}
for (const [language, family, alphabet] of SCRIPT_FACES) {
  covers('packages/ui/fonts-i18n.css', extra, language, [family, '100 900', 'normal'], alphabet);
}
for (const f of [...extra, ...cssFaces('fonts.css').filter((x) => x.onDemand)]) {
  const name = path.basename(f.file);
  const claimed = [...ENGLISH].filter((c) => f.claims(c.codePointAt(0)));
  if (!f.onDemand) problems.push(`${name} (${f.family}): no unicode-range, so every page would download it`);
  else if (claimed.length) problems.push(`${name} (${f.family}): its unicode-range claims English text: ${show(claimed)}`);
}

if (problems.length) {
  console.error(`Font check failed (${problems.length}):\n${problems.map((p) => `  - ${p}`).join('\n')}`);
  process.exit(1);
}
console.log(
  `Font check passed: ${cmaps.size} files; ${Object.keys(BRAND_ALPHABETS).join(', ')} in Inter, Manrope and Source Code Pro; ` +
    `${SCRIPT_FACES.map(([language, family]) => `${language} in ${family}`).join(', ')}.`,
);
