// Tests for scripts/i18n-lint.mjs. Run: node --test scripts/i18n-lint.test.mjs
// Needs the typescript package of an app (npm ci in apps/admin-ui).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as config from './i18n-lint.config.mjs';
import { scanText, bucketOf, armedBuckets, bucketTotals, compareToBaseline, countFiles, main, nextBaseline, strictViolations } from './i18n-lint.mjs';

const DASH = 'apps/admin-ui/components/example.tsx';
const scan = (src, file = DASH, cfg = config) => scanText(file, src, cfg);
const texts = (src) => scan(src).map((v) => `${v.kind}:${v.text}`);
const jsx = (body) => `export const X = () => (${body});`;
const none = (src) => assert.deepEqual(texts(src), [], src);

test('JSX text', () => {
  assert.deepEqual(texts(jsx('<p>Save <b>all</b> changes</p>')), ['jsx-text:Save', 'jsx-text:all', 'jsx-text:changes']);
  assert.deepEqual(texts(jsx('<p>Don&apos;t   stop\n  now</p>')), ["jsx-text:Don't stop now"]);
  for (const body of ['<p>·</p>', '<p>&nbsp;/ 3</p>', '<p>{n}</p>', '<p>basefyio</p>', '<p>PostgreSQL</p>', '<p>{n} MB</p>', '<p>app.basefyio.com</p>', '<p>https://basefyio.com/a b</p>'.replace(' b', '')]) none(jsx(body));
});

test('generics, comparisons and types are not text', () => {
  none('const a = useState<string | null>(null); if (a < b && c > d) run(); type P = { title: "Big title"; label?: "Some label" };');
});

test('strings rendered in expressions: results count, conditions and arguments do not', () => {
  assert.deepEqual(
    texts(jsx("<p>{busy === 'Not this' ? 'Saving now' : done ? `Saved ${n} rows` : err || 'Try again'}{ok && 'All good'}{fmt('Not an output')}</p>")),
    ['jsx-expression:Saving now', 'jsx-expression:Saved 0 rows', 'jsx-expression:Try again', 'jsx-expression:All good'],
  );
});

test('attributes', () => {
  assert.deepEqual(
    texts(jsx('<Field placeholder="Your name" title={open ? "Close it" : "Open it"} aria-label="Search" alt="A chart" label="Email" description="Shown once" />')),
    ['attribute:Your name', 'attribute:Close it', 'attribute:Open it', 'attribute:Search', 'attribute:A chart', 'attribute:Email', 'attribute:Shown once'],
  );
  none(jsx('<Field className="text-sm font-medium" id="Some id" placeholder="my-bucket" title={title} label="created_at" alt="" href="/a b" type="text" />'));
  none(jsx('<Field placeholder="you@example.com" title="https://example.com" label="orders" />'));
});

test('website: a constant counts where it is shown', () => {
  const site = (src) => scan(src, 'apps/website/src/components/example.tsx').map((v) => `${v.kind}:${v.line}:${v.text}`);
  const src = [
    "const NOTE = 'Shown further down';",
    "const TITLE = `Plans of ${name}`;",
    "const STATE = { up: 'All good', down: 'Not good' } as const;",
    "const UNUSED = 'Never shown to anyone';",
    'const LOOP = LOOP2; const LOOP2 = LOOP;',
    'export const X = () => <Page title={TITLE} lead="A lead line">{NOTE}{STATE[s]}{STATE.up}{LOOP}</Page>;',
  ].join('\n');
  assert.deepEqual(site(src), ['jsx-expression:1:Shown further down', 'attribute:2:Plans of 0', 'jsx-expression:3:All good', 'jsx-expression:3:Not good', 'attribute:6:A lead line']);
  // A name declared twice, a parameter and a `let` are not followed: which value is shown is not known.
  assert.deepEqual(site("const a = 'Some text'; const X = ({ a }) => <p>{a}</p>;"), []);
  assert.deepEqual(site("let a = 'Some text'; const X = () => <p>{a}</p>;"), []);
  // The opt-out sits on the line of the constant.
  assert.deepEqual(site("const A = 'Some text'; // i18n-lint-disable-line -- a proper name\nconst X = () => <p>{A}</p>;"), []);
  // The dashboard is counted as before.
  none(src.replace(/lead="[^"]*"/, ''));
});

test('toast first arguments', () => {
  assert.deepEqual(texts("toast.success('Saved'); toast.error(e.message || `Could not save ${x}`); toast('Copied', { id: 'Not text' });"), ['toast:Saved', 'toast:Could not save 0', 'toast:Copied']);
});

test('object fields', () => {
  assert.deepEqual(
    texts("const a = [{ label: 'Overview', id: 'Not text', 'title': cond ? 'Two words' : undefined, description: 'What it does' }];"),
    ['field:Overview', 'field:Two words', 'field:What it does'],
  );
  none("const a = { text: 'text-red-500 font-medium', label: 'orders', title: 'camelCase', message: 'snake_case', heading: 'NULL' };");
});

test('dialog and help text fields, as attributes and object fields', () => {
  for (const name of ['confirmText', 'confirmLabel', 'cancelText', 'cancelLabel', 'summary', 'desc', 'hint', 'caption', 'note', 'tooltip', 'helperText', 'emptyText', 'subtitle']) {
    assert.deepEqual(texts(jsx(`<Field ${name}="Shown to people" />`)), ['attribute:Shown to people'], name);
    assert.deepEqual(texts(`const a = { ${name}: 'Shown to people' };`), ['field:Shown to people'], name);
  }
});

test('error, message and notice setters', () => {
  assert.deepEqual(
    texts("setError('Name is required'); setMessage('Saved'); setFormNotice(`Sent to ${x}`); setLoadError(e instanceof Error ? e.message : 'Could not load'); form.setError('Try again');"),
    ['setter:Name is required', 'setter:Saved', 'setter:Sent to 0', 'setter:Could not load', 'setter:Try again'],
  );
  none("setError(null); setError(''); form.setError('email', { type: 'manual' }); setErrors('Not one'); setName('Some name'); resetError('Not one'); setError(t('Some key')); throw new Error('Not counted here');");
});

test('code is skipped', () => {
  none(jsx('<div><code>npm run build it</code><pre>Some code here</pre><kbd>Enter key</kbd></div>'));
  none("const a = { text: 'SELECT id FROM users', description: 'GET /api/things', title: 'curl -X get it', message: '{\"a\": \"some value\"}', placeholder: 'x => x.a b' };");
  assert.deepEqual(texts("const a = { text: 'Update the table and save' };"), ['field:Update the table and save']);
});

test('translated text is skipped', () => {
  none(jsx("<p title={t('some key')}>{t('Save all')}{t.rich('Some key', { b: (c) => <b>{c}</b>, label: 'Some label' })}</p>"));
  none(`const tErrors = useTranslations('errors'); const a = { title: tErrors('Some key', { text: 'Raw text' }) }; toast.error(tErrors('Not found'));`);
});

test('a callback parameter called t is not a translator', () => {
  assert.deepEqual(texts(jsx('<ul>{tables.map((t) => t.columns.map((c) => <li>Column name</li>))}</ul>')), ['jsx-text:Column name']);
});

test('opt-outs need a reason and must be real comments', () => {
  none(jsx('<p>Hello there</p>') + ' // i18n-lint-disable-line -- internal only');
  none(jsx('<div>\n{/* i18n-lint-disable-next-line -- a product name */}\n<p>Table Flip</p>\n</div>'));
  none("// i18n-lint-disable-file -- exported to the catalog by a script\nconst a = { title: 'Some title' };");
  const bad = scan("const a = { title: 'Some title' }; // i18n-lint-disable-line");
  assert.deepEqual(bad.map((v) => v.kind).sort(), ['disable-reason', 'field']);
  assert.equal(strictViolations(bad).length, 1);
  assert.deepEqual(texts("const a = { title: 'Say // i18n-lint-disable-line -- x' };"), ['field:Say // i18n-lint-disable-line -- x']);
});

test('buckets and exclusions', () => {
  const cases = {
    'apps/website/src/ui/a.tsx': 'site', 'apps/website/src/components/cookie-consent.tsx': 'site', 'apps/website/src/app/careers/page.tsx': 'site',
    'apps/website/src/lib/content/blog.ts': 'site-content', 'apps/website/src/lib/content/plan-facts.ts': 'site-content',
    'apps/website/src/app/privacy/page.tsx': 'site-legal', 'apps/website/src/app/terms/page.tsx': 'site-legal', 'apps/website/src/app/subprocessors/page.tsx': 'site-legal',
    'apps/website/src/app/careers/privacy/page.tsx': 'site-legal', 'apps/website/src/components/regional-privacy.tsx': 'site-legal',
    'apps/website/src/components/regional-privacy-link.tsx': 'site-legal', 'apps/website/src/lib/subprocessors.ts': 'site-legal',
    'apps/website/src/app/design/page.tsx': null, 'apps/website/src/app/kvkk/page.tsx': null,
    'apps/admin-ui/app/login/page.tsx': 'app-auth', 'apps/admin-ui/components/auth-shell.tsx': 'app-auth',
    'apps/admin-ui/app/console/page.tsx': 'app-console', 'apps/admin-ui/app/dashboard/admin/page.tsx': 'app-console',
    'apps/admin-ui/components/console/x.tsx': 'app-console', 'apps/admin-ui/lib/decks/product.ts': 'app-console',
    'apps/admin-ui/lib/api.ts': 'app-lib', 'apps/admin-ui/contexts/a.tsx': 'app-lib', 'apps/admin-ui/lib/tours/definitions/a.ts': null, 'apps/admin-ui/lib/tours/index.ts': 'app-lib',
    'apps/admin-ui/app/%5Fmd/page.tsx': null, 'apps/admin-ui/app/dashboard/page.tsx': 'app-dashboard', 'apps/admin-ui/components/header.tsx': 'app-dashboard',
  };
  for (const [file, bucket] of Object.entries(cases)) assert.equal(bucketOf(file), bucket, file);
  assert.deepEqual(scan("const a = { title: 'Some title' };", 'apps/admin-ui/lib/a.test.ts'), []);
});

const A = 'apps/admin-ui/components/a.tsx';
const B = 'apps/admin-ui/components/b.tsx';
const L = 'apps/admin-ui/lib/c.ts';
const armedAll = { ...config, ARMED: Object.keys(config.BUCKETS) };

test('ratchet: totals only go down, moves inside a bucket are allowed but need a new baseline', () => {
  const base = { files: { [A]: 3, [L]: 1 } };
  assert.deepEqual(compareToBaseline({ [A]: 3, [L]: 1 }, base).changed, []);
  const moved = compareToBaseline({ [A]: 1, [B]: 2, [L]: 1 }, base);
  assert.equal(moved.raised.length, 0);
  assert.deepEqual(moved.changed.map((c) => c.file), [A, B]);
  // A drop in one bucket does not pay for a rise in another.
  assert.deepEqual(compareToBaseline({ [A]: 1, [L]: 2 }, base).raised.map((r) => r.bucket), ['app-lib']);
  assert.equal(nextBaseline({ [A]: 4, [L]: 1 }, base, [], armedAll).refused[0].bucket, 'app-dashboard');
  assert.equal(nextBaseline({ [A]: 4, [L]: 1 }, base, [], armedAll).baseline, base);
  assert.deepEqual(nextBaseline({ [A]: 4 }, base).baseline.files, { [A]: 4 }, 'an unarmed bucket may rise');
  assert.deepEqual(nextBaseline({ [A]: 4 }, base, ['app-dashboard'], armedAll).baseline.files, { [A]: 4 });
  assert.deepEqual(bucketTotals({ [A]: 2, [B]: 1, [L]: 5 }), { 'site-content': 0, 'site-legal': 0, site: 0, 'app-auth': 0, 'app-console': 0, 'app-lib': 5, 'app-dashboard': 3 });
});

test('strict paths have no baseline', () => {
  const strict = { ...config, STRICT_PATHS: ['apps/admin-ui/components/a.tsx'] };
  const hits = scan("const a = { title: 'Some title' };", A, strict);
  assert.equal(strictViolations(hits, strict).length, 1);
  assert.deepEqual(countFiles(hits, strict), {});
});

test('ARMED: empty by default, --strict arms everything, a typo is refused', () => {
  assert.deepEqual(config.ARMED.filter((b) => !config.BUCKETS[b]), []);
  assert.deepEqual([...armedBuckets({ ...config, ARMED: [] })], []);
  assert.deepEqual([...armedBuckets({ ...config, ARMED: [] }, true)], Object.keys(config.BUCKETS));
  assert.throws(() => armedBuckets({ ...config, ARMED: ['app-dashbord'] }), /unknown bucket in ARMED/);
});

/** A throwaway repository whose one file holds the given titles. */
function fixture(t, cfg) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'i18n-lint-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const out = [];
  return {
    out,
    run: (...argv) => main(argv, { root, config: cfg, log: (s) => out.push(s), err: (s) => out.push(s) }),
    write: (...titles) => {
      fs.mkdirSync(path.join(root, path.dirname(A)), { recursive: true });
      fs.writeFileSync(path.join(root, A), titles.map((x, i) => `export const a${i} = { title: '${x}' };`).join('\n'));
    },
  };
}

for (const [mode, cfg, flags] of [
  ['armed bucket', { ...config, ARMED: ['app-dashboard'] }, []],
  ['--strict', { ...config, ARMED: [] }, ['--strict']],
]) {
  test(`command line, ${mode}: create, pass, fail on a rise, fail on a stale baseline, refuse, force`, (t) => {
    const { out, write, run: cli } = fixture(t, cfg);
    const run = (...argv) => cli(...flags, ...argv);
    write('First title', 'Second title');
    assert.equal(run(), 1, 'no baseline');
    assert.equal(run('--update-baseline'), 0);
    assert.equal(run(), 0);
    write('First title', 'Second title', 'Third title');
    assert.equal(run(), 1);
    assert.ok(out.join('\n').includes(`${A}: 3 > 2`));
    assert.equal(run('--update-baseline'), 1, 'refused');
    assert.equal(run('--update-baseline', '--force-raise', 'app-dashboard'), 0);
    write('First title');
    assert.equal(run(), 1, 'stale');
    assert.equal(run('--update-baseline'), 0);
    assert.equal(run('--json'), 0);
    assert.equal(JSON.parse(out.at(-1)).buckets.find((b) => b.bucket === 'app-dashboard').count, 1);
    assert.equal(run('--update-baseline', '--path', A), 1);
    assert.equal(run('--bucket', 'nope'), 1);
  });
}

test('command line, unarmed bucket: a rise and a stale baseline only warn', (t) => {
  const { out, write, run } = fixture(t, { ...config, ARMED: ['app-lib'] });
  write('First title', 'Second title');
  assert.equal(run(), 1, 'no baseline still fails');
  assert.equal(run('--update-baseline'), 0);
  write('First title', 'Second title', 'Third title');
  out.length = 0;
  assert.equal(run(), 0);
  assert.match(out.join('\n'), /WARNING[^\n]*more hardcoded text/);
  assert.ok(out.join('\n').includes(`${A}: 3 > 2`));
  assert.match(out.join('\n'), /app-dashboard\s+3\s+2\s+\+1/);
  write('First title');
  out.length = 0;
  assert.equal(run(), 0);
  assert.match(out.join('\n'), /WARNING[^\n]*out of date/);
  assert.equal(run('--strict'), 1);
  write('First title', 'Second title', 'Third title');
  assert.equal(run('--update-baseline'), 0, 'may rise without --force-raise');
  assert.equal(run('--strict'), 0);
});

test('command line: an unknown name in ARMED fails the run', (t) => {
  const { out, run } = fixture(t, { ...config, ARMED: ['nope'] });
  assert.equal(run(), 1);
  assert.match(out.join('\n'), /unknown bucket in ARMED/);
});
