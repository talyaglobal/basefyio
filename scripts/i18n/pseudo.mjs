#!/usr/bin/env node
// Builds the en-XA pseudo-locale from the English catalogs: accented letters, about 35% longer, wrapped in
// brackets. Text without brackets on screen was never extracted; a cut-off bracket is an overflow.
// Development and CI only. The output (messages/en-XA) is generated and not committed.
//   node scripts/i18n/pseudo.mjs [--app admin-ui|website|platform-api]

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { longestReading, parseIcu, textNodes } from './icu.mjs';
import { sourceOnlyFiles } from './source-only.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const APPS = ['admin-ui', 'website', 'platform-api'];
const PSEUDO = 'en-XA';

const PLAIN = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
/** The letters of the pseudo-locale, in the order of PLAIN. */
export const ACCENTED = 'åƀçðéƒĝĥîĵķļɱñöþǫŕšţûṽŵẋýžÅƁÇÐÉƑĜĤÎĴĶĻṀÑÖÞǪŔŠŢÛṼŴẊÝŽ';
const MAP = new Map([...PLAIN].map((c, i) => [c, [...ACCENTED][i]]));
const accent = (s) => [...s].map((c) => MAP.get(c) ?? c).join('');
const FILLER = accent('one two three four five six seven eight nine ten ');

/** One message. Arguments, branches, tags, quoting and '#' stay exactly as they are. */
export function pseudoMessage(message) {
  if (!message.trim()) return message;
  const ast = parseIcu(message);
  let out = '';
  let at = 0;
  for (const { start, end } of textNodes(ast).sort((a, b) => a.start - b.start)) {
    out += message.slice(at, start) + accent(message.slice(start, end));
    at = end;
  }
  out += message.slice(at);
  const extra = Math.ceil(longestReading(ast, 0) * 0.35);
  const filler = extra ? ` ${FILLER.repeat(Math.ceil(extra / FILLER.length)).slice(0, extra).trim()}` : '';
  return `[${out}${filler}]`;
}

export function pseudoCatalog(value) {
  if (typeof value === 'string') return pseudoMessage(value);
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, pseudoCatalog(v)]));
}

export function main(argv = process.argv.slice(2), { root = REPO, log = console.log, err = console.error } = {}) {
  const only = argv[0] === '--app' ? argv[1] : null;
  if (argv.length && (!APPS.includes(only) || argv.length !== 2)) {
    err(`pseudo: usage: pseudo.mjs [--app ${APPS.join('|')}]`);
    return 1;
  }
  let written = 0;
  for (const app of only ? [only] : APPS) {
    const messages = path.join(root, 'apps', app, 'messages');
    if (!fs.existsSync(path.join(messages, 'en'))) continue;
    const target = path.join(messages, PSEUDO);
    fs.rmSync(target, { recursive: true, force: true });
    fs.mkdirSync(target, { recursive: true });
    const sourceOnly = sourceOnlyFiles(messages);
    for (const name of fs.readdirSync(path.join(messages, 'en')).filter((n) => n.endsWith('.json') && !sourceOnly.includes(n)).sort()) {
      try {
        const catalog = JSON.parse(fs.readFileSync(path.join(messages, 'en', name), 'utf8'));
        fs.writeFileSync(path.join(target, name), `${JSON.stringify(pseudoCatalog(catalog), null, 2)}\n`);
      } catch (e) {
        err(`pseudo: apps/${app}/messages/en/${name}: ${e.message}`);
        return 1;
      }
      written++;
    }
  }
  log(written ? `pseudo: wrote ${written} ${PSEUDO} catalog(s)` : 'pseudo: no English catalogs yet');
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main();
}
