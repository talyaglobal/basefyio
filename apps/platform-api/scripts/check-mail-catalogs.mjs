#!/usr/bin/env node
// Runs after `nest build` (postbuild), also in the image: fails when the built API could not load its e-mail
// catalogs. The compiled loader must find them in dist/messages, with every message of messages/en.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fail = (why) => {
  console.error(`check-mail-catalogs: ${why}`);
  process.exit(1);
};

const source = path.join(root, 'messages');
const built = path.join(root, 'dist/messages');
for (const locale of fs.readdirSync(source).filter((l) => !l.startsWith('.') && fs.statSync(path.join(source, l)).isDirectory())) {
  for (const file of fs.readdirSync(path.join(source, locale)).filter((f) => f.endsWith('.json'))) {
    const copy = path.join(built, locale, file);
    if (!fs.existsSync(copy)) fail(`dist/messages/${locale}/${file} is missing (assets in nest-cli.json)`);
    if (!fs.readFileSync(copy).equals(fs.readFileSync(path.join(source, locale, file)))) fail(`dist/messages/${locale}/${file} is out of date`);
  }
}
const loader = createRequire(import.meta.url)(path.join(root, 'dist/modules/email/i18n/mail-catalog.js'));
if (loader.MESSAGES_DIR !== built) fail(`the built API reads ${loader.MESSAGES_DIR}, not dist/messages`);
console.log(`check-mail-catalogs: ${loader.englishKeys().length} English messages load from dist/messages`);
