// Tests for scripts/i18n-verify.mjs. Run: node --test scripts/i18n-verify.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkLength, checkTerms, checkWording, compareMessages, flatten, main } from './i18n-verify.mjs';

const same = (a, b, locale = 'tr') => assert.deepEqual(compareMessages(a, b, locale).errors, [], b);
const differs = (a, b, re, locale = 'tr') => assert.match(compareMessages(a, b, locale).errors.join('\n'), re, b);

test('arguments and tags must match', () => {
  same('Hello {name}', 'Merhaba {name}');
  same('Move {a} to {b}', '{b} konumuna {a}');
  same('Read <link>the docs</link>', '<link>Belgeleri</link> okuyun');
  differs('Hello {name}', 'Merhaba {isim}', /expected \{name\}, found \{isim\}/);
  differs('Hello {name}', 'Merhaba', /found none/);
  differs('{n, number}', '{n}', /arguments or tags differ/);
  differs('Read <link>it</link>', 'Oku', /<link>/);
  differs('<b>a</b> and <b>b</b>', '<b>a ve b</b>', /used 1 times, expected 2/);
  differs('Hello {name}', 'Merhaba {name', /invalid ICU message/);
  differs('The {name} team', "L'{name}", /apostrophe/, 'fr');
});

test('select branches match one to one, inside too', () => {
  const en = '{kind, select, team {Team {name}} other {Organization {name}}}';
  same(en, '{kind, select, team {{name} takımı} other {{name} kuruluşu}}');
  differs(en, '{kind, select, takim {{name}} other {{name}}}', /branch missing: .*\[team\]/);
  differs(en, '{kind, select, takim {{name}} team {{name}} other {{name}}}', /unknown branch: .*\[takim\]/);
  differs(en, '{kind, select, team {Takım} other {{name}}}', /\[team\]/);
});

test('plural branches follow the language, not English', () => {
  const en = '{n, plural, one {# row} other {# rows}}';
  same(en, '{n, plural, other {# 行}}', 'ja');
  same(en, '{n, plural, one {# строка} few {# строки} many {# строк} other {# строки}}', 'ru');
  differs(en, '{n, plural, one {# строка} other {# строк}}', /no "few" branch/, 'ru');
  differs(en, '{n, plural, one {# صف} other {# صفوف}}', /no "two" branch/, 'ar');
  differs(en, '{n} satır', /arguments or tags differ/);
  differs('{n, plural, =0 {None} one {#} other {#}}', '{n, plural, one {#} other {#}}', /branch missing: .*\[=0\]/);
  const es = compareMessages(en, '{n, plural, one {# fila} other {# filas}}', 'es');
  assert.deepEqual(es.errors, []);
  assert.match(es.warnings.join(), /"many" branch.*large/);
  assert.match(compareMessages(en, '{n, plural, one {#} other {#}}', 'ja').warnings.join(), /"one" is never used in ja/);
});

test('wording: brand casing and banned phrasings, in any language', () => {
  for (const ok of ['Welcome to basefyio', 'basefyio’da', 'app.basefyio.com', 'BASEFYIO_URL', 'Import from Supabase', 'Render the page like this']) assert.deepEqual(checkWording(ok), [], ok);
  for (const bad of ['Welcome to Basefyio', 'BASEFYIO', 'Basefy.io', 'A Supabase-style backend', 'An alternative to X', 'La alternativa a Supabase', 'Supabase alternatifi', 'Supabaseの代替', 'Blazing fast']) assert.equal(checkWording(bad).length, 1, bad);
});

test('terms and length', () => {
  assert.deepEqual(checkTerms('Run SQL in basefyio', 'basefyio’da SQL çalıştır'), { errors: [], warnings: [] });
  assert.equal(checkTerms('Connect Stripe', 'Bağla').errors.length, 1);
  assert.equal(checkTerms('Free plan', 'Ücretsiz plan').warnings.length, 1);
  assert.deepEqual(checkLength('Create a new project', 'Yeni bir proje oluştur', 'tr'), []);
  assert.equal(checkLength('Create a new project', 'Yeni bir proje oluşturmak için buraya tıklayın lütfen', 'tr').length, 1);
  assert.equal(checkLength('Create a new project now', 'Yeni', 'tr').length, 1);
  assert.deepEqual(checkLength('Create a new project now', '新建项目', 'zh-Hans'), []);
});

test('flatten rejects arrays and dotted keys', () => {
  const problems = [];
  assert.deepEqual(flatten({ a: { b: 'x' }, 'c.d': 'y', e: ['z'] }, problems), { 'a.b': 'x', 'c.d': 'y' });
  assert.equal(problems.length, 2);
});

test('command line with fixtures: missing, lock, stale, accept, extra, broken', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'i18n-verify-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  let out = [];
  const run = (...argv) => {
    out = [];
    return main(argv, { root, log: (s) => out.push(s), err: (s) => out.push(s) });
  };
  const write = (locale, name, value, app = 'website') => {
    const file = path.join(root, 'apps', app, 'messages', locale, `${name}.json`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value));
  };
  const todo = (...argv) => {
    assert.equal(run('--missing', '--json', ...argv), 0);
    return JSON.parse(out[0]).todo;
  };

  assert.equal(run(), 0, 'no catalogs');
  write('en', 'home', { title: 'Your projects', save: 'Save {name}' });
  assert.equal(run(), 0, 'English only');
  assert.deepEqual(todo(), []);
  assert.deepEqual(todo('--locales', 'tr')[0].keys.map((k) => [k.key, k.reason]), [['title', 'missing'], ['save', 'missing']]);

  write('tr', 'home', { title: 'Projeleriniz' });
  assert.equal(run('--lock'), 0);
  assert.equal(run(), 1, 'one key missing');
  assert.equal(run('--structure-only'), 0);
  assert.deepEqual(todo(), [{ app: 'website', locale: 'tr', namespace: 'home', keys: [{ key: 'save', reason: 'missing', source: 'Save {name}' }] }]);

  write('tr', 'home', { title: 'Projeleriniz', save: '{name} kaydet' });
  assert.equal(todo()[0].keys[0].reason, 'stale', 'a translation without a lock entry');
  run('--lock');
  assert.equal(run(), 0, out.join('\n'));

  write('en', 'home', { title: 'All projects', save: 'Save {name}' });
  assert.equal(run(), 1, 'the English text changed');
  assert.deepEqual(todo()[0].keys, [{ key: 'title', reason: 'stale', source: 'All projects', current: 'Projeleriniz' }]);
  run('--lock');
  assert.ok(out.join('\n').includes('still stale'));
  assert.equal(run(), 1, 'locking alone does not hide a stale text');
  run('--lock', '--accept-unchanged');
  assert.equal(run(), 0);
  write('en', 'home', { title: 'Every project', save: 'Save {name}' });
  write('tr', 'home', { title: 'Tüm projeler', save: '{name} kaydet' });
  run('--lock');
  assert.equal(run(), 0, 'retranslated');

  write('de', 'home', { title: '', save: 'Speichern', old: 'Alt' });
  assert.equal(run('--locales', 'tr'), 0, 'other languages are left out');
  assert.equal(run('--structure-only', '--json'), 1);
  const messages = JSON.parse(out[0]).errors.map((e) => `${e.key}: ${e.message}`).join('\n');
  for (const re of [/^title: empty value/m, /^save: arguments or tags differ/m, /^old: not in the English catalog/m]) assert.match(messages, re);
  write('de', 'home', '{ not json');
  assert.equal(run('--structure-only'), 1);
  fs.rmSync(path.join(root, 'apps/website/messages/de'), { recursive: true });
  write('xx', 'home', {});
  assert.equal(run(), 1);
  assert.match(out.join('\n'), /not a locale/);
  assert.equal(run('--locales', 'nope'), 1);
  assert.equal(run('--app', 'nope'), 1);
});
