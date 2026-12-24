// Rules for the words of a translation, shared by the catalog check (i18n-verify.mjs) and the check of long
// texts (long-content.mjs): brand casing, banned phrasings and the terms of packages/i18n/glossary.json.
import crypto from 'node:crypto';
import fs from 'node:fs';

const GLOSSARY = JSON.parse(fs.readFileSync(new URL('../../packages/i18n/glossary.json', import.meta.url), 'utf8'));

export const hash = (text) => crypto.createHash('sha256').update(text).digest('hex').slice(0, 12);

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const wholeWord = (term) => new RegExp(`(?<![\\p{L}\\p{N}_])${escapeRe(term)}(?![\\p{L}\\p{N}_])`, 'u');
const BANNED = GLOSSARY.banned.map((b) => ({ ...b, re: new RegExp(b.pattern, 'iu') }));

/** Five letters or more that come again at once inside a word ("authentificationentification"): a slip of the machine, not a word. */
const STUTTER = /(\p{L}{5,}?)\1/u;

/** Rules for any language: brand casing, banned phrasings and repeated word pieces. */
export function checkWording(text) {
  const errors = [];
  // BASEFYIO_URL and similar names are code, not the brand.
  for (const m of text.matchAll(/(?<![\w-])base[- ]?fy[. ]?io(?!_)/giu)) if (m[0] !== GLOSSARY.brand.name) errors.push(`the product name is "basefyio", found "${m[0]}"`);
  for (const b of BANNED) {
    const m = b.re.exec(text);
    if (m) errors.push(`banned phrasing (${b.id}): "${m[0]}". ${b.why}`);
  }
  const stutter = STUTTER.exec(text);
  if (stutter) errors.push(`"${stutter[0]}" repeats "${stutter[1]}" right after itself`);
  return errors;
}

// CommonMark: ** opens only if it is left-flanking and closes only if right-flanking. Punctuation on the inner side
// with a letter on the outer side (common with CJK, which puts no space there) leaves the stars on the page.
const PUNCT = /[\p{P}\p{S}]/u;
const flanks = (inner, outer) => inner !== '' && !/\s/u.test(inner) && (!PUNCT.test(inner) || outer === '' || /\s/u.test(outer) || PUNCT.test(outer));

/** The `**` of a Markdown line that would show as text. Code spans count as the punctuation they are for this rule. */
export function checkBold(markdown) {
  const found = [];
  for (const line of markdown.split('\n')) {
    const text = line.replace(/(`+)[\s\S]*?\1/g, '`c`').replace(/\\\*/g, '');
    const marks = [...text.matchAll(/(?<!\*)\*\*(?!\*)/g)].map((m) => m.index);
    marks.forEach((at, i) => {
      const before = at ? String.fromCodePoint(text.codePointAt(at - (/[\uDC00-\uDFFF]/.test(text[at - 1]) ? 2 : 1))) : '';
      const after = at + 2 < text.length ? String.fromCodePoint(text.codePointAt(at + 2)) : '';
      const ok = i % 2 === 0 ? flanks(after, before) : flanks(before, after);
      if (!ok) found.push(`** would show as text: "${text.slice(Math.max(0, at - 12), at + 14)}"`);
    });
  }
  return found;
}

export function checkTerms(source, target) {
  const lost = (list) => list.filter((t) => wholeWord(t).test(source) && !target.includes(t));
  return {
    errors: lost(GLOSSARY.neverTranslate.error).map((t) => `"${t}" is never translated and is missing`),
    warnings: lost(GLOSSARY.neverTranslate.warn).map((t) => `"${t}" is a product term and is missing`),
  };
}
