// The brand files that exist once per app: fonts and logo. Node 20+, no dependencies.
//   node --test apps/mobile/scripts/fonts.test.mjs
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const read = (path) => readFileSync(join(REPO, path));
const IOS = 'apps/mobile/ios/Packages/BasefyioUI/Sources/BasefyioUI';
const ANDROID = 'apps/mobile/android/core/design/src/main';

test('both apps bundle the same fonts, under the names the tokens use', () => {
  const ios = readdirSync(join(REPO, IOS, 'Resources')).filter((name) => name.endsWith('.ttf')).sort();
  const android = readdirSync(join(REPO, ANDROID, 'res/font')).sort();
  assert.deepEqual(android, ios.map((name) => name.toLowerCase().replaceAll('-', '_')));
  const swift = read(`${IOS}/Generated/ThemeTokens.swift`).toString();
  const kotlin = read(`${ANDROID}/java/com/basefyio/app/core/design/Tokens.kt`).toString();
  for (const [i, name] of ios.entries()) {
    assert.deepEqual(read(`${ANDROID}/res/font/${android[i]}`), read(`${IOS}/Resources/${name}`), name);
    assert.match(swift, new RegExp(`"${name.replace('.ttf', '')}"`));
    assert.match(kotlin, new RegExp(`R\\.font\\.${android[i].replace('.ttf', '')}\\b`));
  }
});

test('every font has its licence', () => {
  for (const file of ['Manrope-OFL.txt', 'SourceCodePro-OFL.md']) {
    assert.match(read(`apps/mobile/licenses/${file}`).toString(), /SIL OPEN FONT LICENSE Version 1\.1/);
  }
});

test('the logo in the apps is the one of packages/ui/logo', () => {
  const swift = read(`${IOS}/Logo.swift`).toString();
  for (const [svg, xml] of [['mark.svg', 'ic_mark.xml'], ['wordmark.svg', 'ic_wordmark.xml']]) {
    const [, path] = read(`packages/ui/logo/${svg}`).toString().match(/ d="([^"]+)"/);
    assert.ok(swift.includes(path), `${svg} in Logo.swift`);
    assert.ok(read(`${ANDROID}/res/drawable/${xml}`).toString().includes(path), `${svg} in ${xml}`);
  }
});
