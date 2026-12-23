// node --test apps/mobile/scripts/build-strings.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { androidFolder, androidStrings, checkUsage, compile, compileMessage, stringCatalog, swiftStrings } from './build-strings.mjs';

const one = (text, extra = {}) => compile({ en: { 'a.b': text }, ...extra });
const android = (text) => /<string name="a_b">(.*)<\/string>/s.exec(androidStrings(one(text), 'en'))[1];
const ios = (text, locale = 'en', extra) => JSON.parse(stringCatalog(one(text, extra))).strings['a.b'].localizations[locale];
const swift = (text) => swiftStrings(one(text));

test('names follow the key', () => {
  const [entry] = compile({ en: { 'home.status.loadFailed': 'x' } });
  assert.equal(entry.swift, 'homeStatusLoadFailed');
  assert.equal(entry.android, 'home_status_load_failed');
});

test('two keys that would get one name are refused', () => {
  assert.throws(() => compile({ en: { 'a.bC': 'x', 'a.b.c': 'y' } }), /same name/);
  assert.throws(() => compile({ en: { 'a.b_c': 'x' } }), /camelCase/);
});

test('placeholders become positional arguments in the order of the English text', () => {
  assert.equal(android('Version {version} ({build})'), 'Version %1$s (%2$s)');
  assert.equal(ios('Version {version} ({build})').stringUnit.value, 'Version %1$@ (%2$@)');
  assert.match(swift('Version {version} ({build})'), /func aB\(version: String, build: String\)/);
  assert.match(swift('Version {version} ({build})'), /defaultValue: "Version \\\(version\) \(\\\(build\)\)"/);
});

test('a translation may reorder the placeholders', () => {
  const entries = compile({ en: { 'a.b': '{x} of {y}' }, tr: { 'a.b': '{y} / {x}' } });
  assert.match(androidStrings(entries, 'tr'), />%2\$s \/ %1\$s</);
  assert.equal(JSON.parse(stringCatalog(entries)).strings['a.b'].localizations.tr.stringUnit.value, '%2$@ / %1$@');
});

test('a repeated placeholder is one argument', () => {
  assert.equal(android('{x} and {x}'), '%1$s and %1$s');
  assert.match(swift('{x} and {x}'), /defaultValue: "\\\(x\)"/);
});

test('a percent sign is doubled only where the text is formatted', () => {
  assert.equal(android('100% done'), '100% done');
  assert.equal(android('{n} is 100%'), '%1$s is 100%%');
  assert.equal(ios('100% done').stringUnit.value, '100% done');
  assert.equal(ios('{n} is 100%').stringUnit.value, '%1$@ is 100%%');
});

test('characters that Android and XML treat specially are escaped', () => {
  assert.equal(android(`It's "A & B" <1>\\`), `It\\'s \\"A &amp; B\\" &lt;1&gt;\\\\`);
  assert.equal(android('@home'), '\\@home');
  assert.equal(android('?'), '\\?');
  assert.equal(android('a\nb'), 'a\\nb');
  assert.equal(android(' a  b'), '" a  b"');
  assert.match(swift('a "b"\\\n'), /defaultValue: "a \\"b\\"\\\\\\n"/);
});

test('ICU quoting is resolved', () => {
  assert.equal(android("Use '{'name'}' here"), 'Use {name} here');
  assert.equal(ios("Owner''s").stringUnit.value, "Owner's");
});

const PROJECTS = 'In {team}: {count, plural, one {# project} other {# projects}} today';

test('plurals become one whole sentence per category', () => {
  const xml = androidStrings(one(PROJECTS), 'en');
  assert.match(xml, /<plurals name="a_b">/);
  // The counted argument comes first on both platforms.
  assert.match(xml, /<item quantity="one">In %2\$s: %1\$,d project today<\/item>/);
  assert.match(xml, /<item quantity="other">In %2\$s: %1\$,d projects today<\/item>/);

  const { stringUnit, substitutions } = ios(PROJECTS);
  assert.equal(stringUnit.value, '%#@count@');
  assert.equal(substitutions.count.argNum, 1);
  assert.equal(substitutions.count.formatSpecifier, 'lld');
  assert.equal(substitutions.count.variations.plural.one.stringUnit.value, 'In %2$@: %1$lld project today');
  assert.match(swift(PROJECTS), /func aB\(count: Int, team: String\)/);
});

test('a language brings its own plural categories', () => {
  const ru = 'В {team}: {count, plural, one {# проект} few {# проекта} many {# проектов} other {# проекта}}';
  const entries = one(PROJECTS, { ru: { 'a.b': ru } });
  assert.equal(androidStrings(entries, 'ru').match(/<item /g).length, 4);
  assert.deepEqual(Object.keys(ios(PROJECTS, 'ru', { ru: { 'a.b': ru } }).substitutions.count.variations.plural), ['one', 'few', 'many', 'other']);
});

test('what the platforms cannot express alike is refused', () => {
  assert.throws(() => compileMessage('{n, plural, =0 {none} other {#}}'), /=0/);
  assert.throws(() => compileMessage('{n, plural, offset:1 other {#}}'), /offset/);
  assert.throws(() => compileMessage('{a, plural, other {#}} {b, plural, other {#}}'), /only one plural/);
  assert.throws(() => compileMessage('{a, select, x {1} other {2}}'), /one key per case/);
  assert.throws(() => compileMessage('{a, number}'), /format the value in code/);
  assert.throws(() => compileMessage('<b>x</b>'), /tags/);
});

test('a translation with other arguments is refused', () => {
  assert.throws(() => one('{x}', { tr: { 'a.b': '{y}' } }), /tr: a\.b: the English text has no \{y\}/);
  assert.throws(() => one(PROJECTS, { tr: { 'a.b': '{count} {team}' } }), /plural differs/);
});

test('a missing translation is filled with English and marked', () => {
  assert.deepEqual(ios('Hello', 'tr', { tr: {} }), { stringUnit: { state: 'needs_review', value: 'Hello' } });
  assert.match(androidStrings(one('Hello', { tr: {} }), 'tr'), />Hello</);
});

test('notes reach the catalogs, also from the group above', () => {
  const entries = compile({ en: { 'a.b.c': 'x' } }, { 'a.b': 'A -- group' });
  assert.equal(JSON.parse(stringCatalog(entries)).strings['a.b.c'].comment, 'A -- group');
  assert.match(androidStrings(entries, 'en'), /<!-- A - - group -->/);
});

test('language tags map to Android resource folders', () => {
  assert.deepEqual(['en', 'tr', 'pt-BR', 'zh-Hans', 'id'].map(androidFolder), ['values', 'values-tr', 'values-pt-rBR', 'values-b+zh+Hans', 'values-in']);
});

test('usage: unused, unknown and single-platform keys', () => {
  const entries = compile({ en: { 'a.b': 'x', 'a.c': '{n, plural, other {#}}' } });
  const none = { ios: {}, android: {} };
  const code = { ios: 'Text(Strings.aB); Strings.aC(n: 1)', android: 'StringsR.string.a_b StringsR.plurals.a_c R.string.app_name' };
  assert.deepEqual(checkUsage(entries, code, none), []);
  assert.deepEqual(checkUsage(entries, { ...code, ios: 'Strings.aB Strings.aX' }, none), [
    'ios: the code uses aX, which is not in messages/en',
    'ios: a.c is not used',
  ]);
  assert.deepEqual(checkUsage(entries, { ...code, ios: 'Strings.aB' }, { ios: {}, android: { 'a.c': 'why' } }), []);
  assert.deepEqual(checkUsage(entries, code, { ios: {}, android: { 'a.c': 'why' } }), ['ios: a.c is used but listed in ONLY_IN.android']);
});
