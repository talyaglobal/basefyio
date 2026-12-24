// The language side of the site screenshots, kept apart from shots.mjs and shots-sync.mjs so it can
// be tested without a browser. English captures stay at the top of public/shots and in `shots`; every
// other language has its own folder, public/shots/<locale>/, and its own list in `localized`.
import { createRequire } from 'node:module';

const { isLocale } = createRequire(import.meta.url)('../../../packages/i18n/index.cjs');

/** `--locales en,tr` as a list; a code basefyio does not speak is an error. */
export function parseLocales(value) {
  const list = [...new Set(String(value).split(',').map((s) => s.trim()).filter(Boolean))];
  if (!list.length) throw new Error('--locales needs a value');
  for (const l of list) if (!isLocale(l)) throw new Error(`unknown locale: ${l}`);
  return list;
}

export function shotFile(locale, name, theme) {
  return `${locale === 'en' ? '' : `${locale}/`}${name}-${theme}.webp`;
}

/** A capture counts for a language only when the page says it was rendered in it. */
export function renderedIn(htmlLang, locale) {
  return htmlLang === locale;
}

/** The manifest of one run; `captured` is [{ locale, shot }]. */
export function buildManifest(head, captured) {
  const localized = {};
  for (const { locale, shot } of captured) if (locale !== 'en') (localized[locale] ??= []).push(shot);
  return { ...head, shots: captured.filter((c) => c.locale === 'en').map((c) => c.shot), ...(Object.keys(localized).length ? { localized } : {}) };
}

/**
 * The repository's manifest after a run. `pick(shot, before)` returns the entry to keep for a captured
 * shot. What the run did not capture stays: a run of one language never drops another.
 */
export function mergeManifests(old, next, pick) {
  if (!next.shots.length && old.source && old.source !== next.source) throw new Error(`these captures are from "${next.source}", the English ones from "${old.source}"`);
  const list = (entries, before = []) => entries.map((s) => pick(s, before.find((b) => b.file === s.file)));
  const localized = { ...old.localized };
  for (const [locale, entries] of Object.entries(next.localized ?? {})) localized[locale] = list(entries, old.localized?.[locale]);
  const head = next.shots.length ? next : old;
  const { shots: _shots, localized: _localized, ...rest } = head;
  return { ...rest, shots: next.shots.length ? list(next.shots, old.shots) : old.shots, ...(Object.keys(localized).length ? { localized } : {}) };
}
