// Tests for scripts/i18n/pseudo.mjs and scripts/i18n/icu.mjs. Run: node --test scripts/i18n/pseudo.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { longestReading, parseIcu, visibleText } from './icu.mjs';
import { main, pseudoCatalog, pseudoMessage } from './pseudo.mjs';
import { compareMessages } from '../i18n-verify.mjs';

test('parser: arguments, branches, tags, quoting', () => {
  assert.deepEqual(parseIcu('Hi {name}').map((n) => n.type), ['text', 'arg']);
  const [p] = parseIcu('{n, plural, offset:1 =0 {none} one {# row} other {# rows in <b>{t}</b>}}');
  assert.deepEqual([p.type, p.offset, Object.keys(p.options)], ['plural', 1, ['=0', 'one', 'other']]);
  assert.deepEqual(parseIcu('{d, date, medium}')[0], { type: 'arg', name: 'd', format: 'date', style: 'medium' });
  assert.equal(visibleText(parseIcu("It''s '{'not an arg'}' isn't")), "It's {not an arg} isn't");
  assert.equal(visibleText(parseIcu('a < b, 3 > 2 # 1')), 'a < b, 3 > 2 # 1');
  assert.equal(parseIcu('one<br/>two')[1].name, 'br');
  for (const bad of ['{', '{a', 'a }', '{a, plural, one {x}}', '{a, plural, lots {x} other {y}}', '<b>x', 'x</b>', '<b>x</i>', '<a href="x">y</a>', '{a, foo}', '{a, select, x {1} x {2} other {3}}', '{a, plural, other {<b>x}</b>}']) {
    assert.throws(() => parseIcu(bad), undefined, bad);
  }
});

test('pseudo: brackets, accents, about 35% longer', () => {
  const out = pseudoMessage('Create a new project');
  assert.match(out, /^\[Çŕéåţé å ñéŵ þŕöĵéçţ .+\]$/);
  for (const s of ['Create a new project', 'Your plan needs a card; add one to keep it active and running.', 'x'.repeat(300)]) {
    const ratio = [...pseudoMessage(s)].length / s.length;
    assert.ok(ratio > 1.3 && ratio < 1.55, `${ratio} for ${s.length} characters`);
  }
  assert.equal(pseudoMessage(''), '');
});

test('pseudo: arguments, branches, tags and quoting survive', () => {
  for (const s of [
    'Hello {name}, you have {count, number} new <link>messages</link>',
    '{count, plural, =0 {No rows} one {# row} other {# rows in <b>{table}</b>}}',
    '{kind, select, team {Team settings} other {Organization settings}}',
    "Use '{'braces'}' and don''t worry, {name}",
    '{when, date, medium}',
  ]) {
    const out = pseudoMessage(s);
    assert.deepEqual(compareMessages(s, out, 'en-XA').errors, [], out);
  }
  assert.match(pseudoMessage('{count, plural, one {# row} other {# rows}}'), /^\[\{count, plural, one \{# ŕöŵ\} other \{# ŕöŵš\}\} .+\]$/);
  assert.equal(longestReading(parseIcu('{a, select, x {12345} other {1}}')), 5);
  assert.deepEqual(Object.keys(pseudoCatalog({ a: { b: 'Hi' }, c: 'Yo' }).a), ['b']);
});

test('pseudo: writes en-XA next to en and removes catalogs that are gone', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pseudo-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const io = { root, log: () => {}, err: () => {} };
  assert.equal(main([], io), 0, 'no catalogs');
  const dir = path.join(root, 'apps/website/messages');
  fs.mkdirSync(path.join(dir, 'en'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'en-XA'));
  fs.writeFileSync(path.join(dir, 'en-XA/old.json'), '{}');
  fs.writeFileSync(path.join(dir, 'en/home.json'), JSON.stringify({ hero: { title: 'Hi {name}' } }));
  assert.equal(main([], io), 0);
  assert.deepEqual(fs.readdirSync(path.join(dir, 'en-XA')), ['home.json']);
  assert.match(JSON.parse(fs.readFileSync(path.join(dir, 'en-XA/home.json'), 'utf8')).hero.title, /^\[Ĥî \{name\}/);
  assert.equal(main(['--app', 'nope'], io), 1);
  const mail = path.join(root, 'apps/platform-api/messages');
  fs.mkdirSync(path.join(mail, 'en'), { recursive: true });
  fs.writeFileSync(path.join(mail, 'en/team.json'), JSON.stringify({ title: 'Hi' }));
  assert.equal(main(['--app', 'platform-api'], io), 0);
  assert.deepEqual(fs.readdirSync(path.join(mail, 'en-XA')), ['team.json']);
});
