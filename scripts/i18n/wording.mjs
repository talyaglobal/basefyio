// Rules for the words of a translation, shared by the catalog check (i18n-verify.mjs) and the check of long
// texts (long-content.mjs): brand casing, banned phrasings and the terms of packages/i18n/glossary.json.
import crypto from 'node:crypto';
import fs from 'node:fs';

const GLOSSARY = JSON.parse(fs.readFileSync(new URL('../../packages/i18n/glossary.json', import.meta.url), 'utf8'));

export const hash = (text) => crypto.createHash('sha256').update(text).digest('hex').slice(0, 12);

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const wholeWord = (term) => new RegExp(`(?<![\\p{L}\\p{N}_])${escapeRe(term)}(?![\\p{L}\\p{N}_])`, 'u');
const BANNED = GLOSSARY.banned.map((b) => ({ ...b, re: new RegExp(b.pattern, 'iu') }));

/** Rules for any language: brand casing and banned phrasings. */
export function checkWording(text) {
  const errors = [];
  // BASEFYIO_URL and similar names are code, not the brand.
  for (const m of text.matchAll(/(?<![\w-])base[- ]?fy[. ]?io(?!_)/giu)) if (m[0] !== GLOSSARY.brand.name) errors.push(`the product name is "basefyio", found "${m[0]}"`);
  for (const b of BANNED) {
    const m = b.re.exec(text);
    if (m) errors.push(`banned phrasing (${b.id}): "${m[0]}". ${b.why}`);
  }
  return errors;
}

export function checkTerms(source, target) {
  const lost = (list) => list.filter((t) => wholeWord(t).test(source) && !target.includes(t));
  return {
    errors: lost(GLOSSARY.neverTranslate.error).map((t) => `"${t}" is never translated and is missing`),
    warnings: lost(GLOSSARY.neverTranslate.warn).map((t) => `"${t}" is a product term and is missing`),
  };
}
