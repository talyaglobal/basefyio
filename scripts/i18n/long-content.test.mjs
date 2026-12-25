// Tests for the long texts (scripts/i18n/long-content.mjs). Run: node --test scripts/i18n/long-content.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { batches, CATALOG_PAGES, compareLong, KINDS, main, outline, renderManifest, sourcePages, translatedPages, verifyLong, withHeadingIds } from './long-content.mjs';
import { main as verify } from '../i18n-verify.mjs';
import { checkBold, checkWording } from './wording.mjs';

const EN = `---
title: "Keys"
heading: "Keys"
description: "How keys work."
nav: "Keys"
icon: "key"
keywords: ["keys","api"]
---

Every project has two keys. See [Auth](/docs/auth).

## Get a key

- Open **Settings**.
- Copy the \`anon\` key.

\`\`\`bash title="Terminal"
curl "{{API_URL}}/x" # a comment
\`\`\`

<Callout tone="note" label="Careful">

Never publish the service key.

</Callout>

## Get a key

| Key | Use |
| --- | --- |
| anon | Browser |
`;
const TR = `---
title: "Anahtarlar"
heading: "Anahtarlar"
description: "Anahtarlar nasıl çalışır."
nav: "Anahtarlar"
icon: "key"
keywords: ["anahtarlar","api"]
---

Her projenin iki anahtarı vardır. [Kimlik doğrulama](/docs/auth) sayfasına bakın.

## Bir anahtar alın \\{#get-a-key\\}

- **Ayarlar** sayfasını açın.
- \`anon\` anahtarını kopyalayın.

\`\`\`bash title="Terminal"
curl "{{API_URL}}/x" # a comment
\`\`\`

<Callout tone="note" label="Dikkat">

Servis anahtarını asla yayımlamayın.

</Callout>

## Bir anahtar alın \\{#get-a-key-1\\}

| Anahtar | Kullanım |
| --- | --- |
| anon | Tarayıcı |
`;
const errorsOf = (kind, en, tr) => compareLong(kind, en, tr, 'tr').errors.join('\n');

test('a faithful translation has nothing to report', () => {
  assert.deepEqual(compareLong('docs', EN, TR, 'tr'), { errors: [], warnings: [] });
});

test('every difference a reader would notice is an error', () => {
  const cases = [
    [(s) => s.replace('## Bir anahtar alın \\{#get-a-key-1\\}', 'Bir anahtar alın'), /headings differ/],
    [(s) => s.replace(' \\{#get-a-key\\}', ''), /must end with the English anchor .*get-a-key/],
    [(s) => s.replace('{#get-a-key\\}', '{#anahtar-al\\}'), /must end with the English anchor/],
    [(s) => s.replace('# a comment', '# bir yorum'), /code block 1 is not the English one byte for byte/],
    [(s) => s.replace('title="Terminal"', 'title="Uçbirim"'), /code block 1/],
    [(s) => s.replace(/```bash[\s\S]*?```\n/, ''), /code blocks differ: expected 1, found 0/],
    [(s) => s.replace('(/docs/auth)', '(/docs/kimlik)'), /link targets differ/],
    [(s) => s.replace('`anon`', '`anonim`'), /code in the text/],
    [(s) => s.replace('icon: "key"\n', ''), /front matter keys differ/],
    [(s) => s.replace('icon: "key"', 'icon: "anahtar"'), /front matter icon is not translated/],
    [(s) => s.replace('["anahtarlar","api"]', '"anahtarlar, api"'), /a list stays a list/],
    [(s) => s.replace('title: "Anahtarlar"', 'title: ""'), /title is empty/],
    [(s) => s.replace('tone="note"', 'tone="warning"'), /components/],
    [(s) => s.replace('- **Ayarlar** sayfasını açın.\n', ''), /blocks differ/],
    [(s) => s.replace('| Anahtar | Kullanım |', '| Anahtar |'), /blocks differ/],
    [(s) => s.replace('Her projenin', 'Her Basefyio projesinin'), /before the first heading.*basefyio/i],
  ];
  for (const [change, expected] of cases) {
    const changed = change(TR);
    assert.notEqual(changed, TR, `the case changes nothing: ${expected}`);
    assert.match(errorsOf('docs', EN, changed), expected);
  }
});

test('a changelog value is printed as written, so it takes no escaped quotes', () => {
  const entry = (title) => `---\ndate: 2026-12-24\nslug: release-1\ntitle: ${title}\nsummary: Text\n---\n\n## New\n\n- One.\n`;
  assert.equal(errorsOf('changelog', entry('"A name"'), entry('"“Bir” ad"')), '');
  assert.match(errorsOf('changelog', entry('"A name"'), entry('"\\"Bir\\" ad"')), /typographic quotes/);
});

test('a word piece repeated right after itself is an error', () => {
  assert.match(errorsOf('docs', EN, TR.replace('Her projenin', 'Her projenin kimlikdoğrulamaoğrulama')), /repeats "[^"]+" right after itself/);
  assert.match(checkWording('authentificationentification')[0], /right after itself/);
  assert.deepEqual(checkWording('rata-rata, the data and databases'), []);
});

test('bold marks that would show as text are a warning', () => {
  assert.equal(checkBold('これは**重要。**です').length, 1);
  assert.equal(checkBold('详见**「设置」**页面').length, 2);
  assert.equal(checkBold('**`code`**の値').length, 1);
  assert.deepEqual(checkBold('これは**重要**です。 **Note.** Read `a ** b` and (**x**), **`y`** too.'), []);
  assert.match(compareLong('docs', EN, TR.replace('Her projenin', 'Her**(projenin)**'), 'tr').warnings.join('\n'), /would show as text/);
});

test('a record keeps its paths', () => {
  const en = JSON.stringify({ title: 'Compare', 'rows.0.feature': 'Backups' });
  assert.equal(errorsOf('compare', en, JSON.stringify({ title: 'Karşılaştırma', 'rows.0.feature': 'Yedekler' })), '');
  assert.match(errorsOf('compare', en, JSON.stringify({ title: 'Karşılaştırma' })), /rows\.0\.feature: missing/);
  assert.match(errorsOf('compare', en, JSON.stringify({ title: 'K', 'rows.0.feature': 'Y', 'rows.1.feature': 'Z' })), /rows\.1\.feature: not in the English record/);
});

test('--source gives every h2 and h3 its anchor, and only those that have none', () => {
  const page = { kind: 'docs', text: EN };
  const out = withHeadingIds(page);
  assert.match(out, /## Get a key \\\{#get-a-key\\\}\n[\s\S]*## Get a key \\\{#get-a-key-1\\\}\n/);
  assert.equal(withHeadingIds({ kind: 'docs', text: out }), out);
  assert.equal(outline('```\n## not a heading\n```\n').headings.length, 0);
});

test('--source prints the front matter as the English file has it', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'long-source-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const text = '---\ndate: 2026-12-24\nslug: release-9-9-9\ntitle: "A"\nkind: bugfix\nversion: v09.09.09\nsummary: B\n---\n\nText.\n';
  fs.mkdirSync(path.join(root, KINDS.changelog.source), { recursive: true });
  fs.writeFileSync(path.join(root, KINDS.changelog.source, '2026-12-24-release-9-9-9.md'), text);
  const lines = [];
  assert.equal(main(['--source', 'changelog/release-9-9-9'], { root, log: (m) => lines.push(m) }), 0);
  assert.equal(lines.join('\n'), text.trimEnd());
});

test('every changelog entry has a kind the dashboard knows', () => {
  // An unknown kind ("fix") is shown as "improvement", and every translation copies it.
  const repo = path.resolve(import.meta.dirname, '../..');
  const known = [.../export type ChangelogKind = ([^;]+);/.exec(fs.readFileSync(path.join(repo, 'apps/admin-ui/lib/changelog.ts'), 'utf8'))[1].matchAll(/'(\w+)'/g)].map((m) => m[1]);
  const dir = path.join(repo, KINDS.changelog.source);
  const wrong = fs.readdirSync(dir).filter((f) => f.endsWith('.md')).filter((f) => !known.includes(/^kind:\s*(\S+)\s*$/m.exec(fs.readFileSync(path.join(dir, f), 'utf8'))?.[1]));
  assert.deepEqual(wrong, []);
});

test('batches fill up to the size and never split a page', () => {
  const pages = [3000, 2500, 1000, 9000, 10].map((words, i) => ({ kind: 'docs', slug: `p${i}`, words }));
  assert.deepEqual(batches(pages, 6000).map((b) => b.pages.map((p) => p.slug)), [['p0', 'p1'], ['p2'], ['p3'], ['p4']]);
});

/** A small repository with one page of three kinds and a legal text. */
function repository(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'long-content-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const write = (file, text) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), typeof text === 'string' ? text : JSON.stringify(text));
  };
  write('apps/website/content/docs/keys.mdx', EN);
  write('apps/website/content/records/learn/crud.json', { term: 'CRUD', 'body.0': 'Four operations.' });
  const entry = (date, slug) => `---\ndate: ${date}\nslug: ${slug}\ntitle: "News"\nkind: feature\nsummary: Text\n---\n\n## New\n\n- One.\n`;
  write('apps/admin-ui/content/changelog/2026-12-22-old.md', entry('2026-12-22', 'old'));
  write('apps/admin-ui/content/changelog/2026-12-23-new.md', entry('2026-12-23', 'new'));
  write('apps/website/messages/en/legal.json', { updated: 'U', binding: 'B', privacy: { title: 'P' }, company: { title: 'C' }, terms: { title: 'T' }, subprocessors: { title: 'S' }, careersPrivacy: { title: 'A' } });
  write('apps/website/src/lib/i18n/translated.generated.ts', renderManifest(root));
  let out = [];
  const cli = (run) => (...argv) => { out = []; return run(argv, { root, log: (s) => out.push(s), err: (s) => out.push(s) }); };
  return { root, write, run: cli(main), check: cli(verify), out: () => out.join('\n') };
}

test('from missing to locked to stale and back', (t) => {
  const { root, write, run, check, out } = repository(t);
  const FILE = 'apps/website/content/i18n/tr/docs/keys.mdx';
  const only = ['--only', 'content', '--locales', 'tr'];

  assert.deepEqual(sourcePages(root).map((p) => `${p.kind}/${p.slug}`), ['docs/keys', 'changelog/old', 'changelog/new', 'learn/crud'], 'every changelog entry is translated, the old ones too');
  assert.equal(check(...only), 1);
  assert.equal(check(...only, '--structure-only'), 0, 'a missing translation is no error of structure');
  check(...only, '--missing', '--json');
  assert.deepEqual(JSON.parse(out()).content.map((e) => [e.kind, e.slug, e.reason]).sort(), [['changelog', 'new', 'missing'], ['changelog', 'old', 'missing'], ['docs', 'keys', 'missing'], ['learn', 'crud', 'missing']]);

  write(FILE, TR);
  assert.equal(check(...only, '--structure-only'), 1);
  assert.match(out(), /out of date/, 'the site would not show the new page');
  assert.equal(run('--lock'), 0);
  assert.equal(run('--manifest', '--check'), 0);
  assert.deepEqual(translatedPages(root).docs, { keys: ['tr'] });
  check(...only, '--missing', '--json');
  assert.ok(!JSON.parse(out()).content.some((e) => e.kind === 'docs'));

  // English gains a section: reported as stale with what changed, and no error before somebody translates it.
  write('apps/website/content/docs/keys.mdx', `${EN}\n## Revoke a key\n\nPress Revoke.\n`);
  assert.equal(check(...only, '--structure-only'), 0, out());
  check(...only, '--missing', '--json');
  assert.deepEqual(JSON.parse(out()).content.find((e) => e.kind === 'docs').changed, ['#revoke-a-key']);
  run('--lock');
  assert.match(out(), /still stale.*tr\/docs\/keys/);
  // Half a translation is an error again; a whole one is locked.
  write(FILE, `${TR}\n## Bir anahtarı iptal edin\n\nİptal et düğmesine basın.\n`);
  assert.equal(check(...only, '--structure-only'), 1);
  write(FILE, `${TR}\n## Bir anahtarı iptal edin \\{#revoke-a-key\\}\n\nİptal et düğmesine basın.\n`);
  run('--lock');
  assert.equal(check(...only, '--structure-only'), 0, out());
  check(...only, '--missing', '--json');
  assert.ok(!JSON.parse(out()).content.some((e) => e.kind === 'docs'));
});

test('a file without an English page, and a folder that is no language, are errors', (t) => {
  const { root, write } = repository(t);
  write('apps/website/content/i18n/tr/docs/gone.mdx', TR);
  write('apps/website/content/i18n/xx/docs/keys.mdx', TR);
  const messages = verifyLong({ root }).problems.map((p) => `${p.file}: ${p.message}`).join('\n');
  assert.match(messages, /tr\/docs\/gone\.mdx: there is no English page/);
  assert.match(messages, /i18n\/xx: not a locale/);
});

test('a record whose rows no longer fit is English until it is translated again', (t) => {
  const { root, write } = repository(t);
  write('apps/website/content/i18n/tr/learn/crud.json', { term: 'CRUD', 'body.0': 'Dört işlem.' });
  assert.deepEqual(translatedPages(root).learn, { crud: ['tr'] });
  write('apps/website/content/records/learn/crud.json', { term: 'CRUD', 'body.0': 'New first line.', 'body.1': 'Four operations.' });
  assert.equal(translatedPages(root).learn, undefined);
});

test('a legal page is offered in a language only when all of its messages are there', (t) => {
  const { root, write } = repository(t);
  const tr = { updated: 'U', binding: 'B', privacy: { title: 'G' }, company: { title: 'Ş' } };
  write('apps/website/messages/tr/legal.json', tr);
  assert.deepEqual(translatedPages(root).legal, { privacy: ['tr'] });
  write('apps/website/messages/tr/legal.json', { ...tr, binding: undefined });
  assert.equal(translatedPages(root).legal, undefined);
});

test('the real tree: every catalog page finds its messages, and the manifest is up to date', () => {
  const repo = path.resolve(import.meta.dirname ?? path.dirname(new URL(import.meta.url).pathname), '../..');
  for (const { slug, namespace, groups } of CATALOG_PAGES) {
    const en = JSON.parse(fs.readFileSync(path.join(repo, 'apps/website/messages/en', `${namespace}.json`), 'utf8'));
    for (const g of groups) if (g) assert.ok(Object.hasOwn(en, g), `${slug}: ${namespace}.${g}`);
  }
  assert.equal(fs.readFileSync(path.join(repo, 'apps/website/src/lib/i18n/translated.generated.ts'), 'utf8'), renderManifest(repo));
  // The checker accepts every English text as a translation of itself, so it knows all the marks they use.
  for (const page of sourcePages(repo)) assert.deepEqual(compareLong(page.kind, page.text, withHeadingIds(page), 'tr').errors, [], page.file);
  assert.ok(Object.keys(KINDS).every((kind) => kind === 'blog' || sourcePages(repo).some((p) => p.kind === kind)));
});
