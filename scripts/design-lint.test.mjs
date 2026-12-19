// Tests for scripts/design-lint.mjs. Run: node --test scripts/design-lint.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  scanText, countViolations, compareToBaseline, nextBaseline, strictViolations, isStrict, main, RULES, stripComments,
} from './design-lint.mjs';

const ADMIN = 'apps/admin-ui/components/example.tsx';
const SITE = 'apps/website/src/app/example/page.tsx';
const rulesOf = (file, src) => scanText(file, src).map((v) => v.rule);
const has = (file, src, rule) => assert.ok(rulesOf(file, src).includes(rule), `expected ${rule} for: ${src}`);
const lacks = (file, src, rule) => assert.ok(!rulesOf(file, src).includes(rule), `did not expect ${rule} for: ${src}`);
const cls = (c) => `export const X = () => <div className="${c}" />;`;

// [rule, reported fixtures, near misses]
const CASES = [
  ['gradient', ['bg-gradient-to-r', 'from-zinc-50', 'via-primary/30', 'to-transparent', 'bg-brand-gradient', 'hover:bg-linear-to-t', 'from-gold', 'to-surface-navy', 'via-brand-subtle/40'], ['bg-primary', 'to-do-list', 'from-scratch', 'from the top']],
  ['clip-text', ['bg-clip-text'], ['bg-clip-border']],
  ['blur', ['backdrop-blur-sm', 'blur-md', 'backdrop-blur'], ['blurb', 'text-blur']],
  ['shadow', ['shadow-md', 'shadow', 'hover:shadow-lg', 'shadow-blue-500/40', 'drop-shadow-sm', 'shadow-[0_0_12px]', 'shadow-brand/40', 'shadow-windows', 'shadow-raised-lg'], ['shadow-float', 'shadow-none', 'shadow-raised', 'shadow-brand', 'shadow-window', 'hover:shadow-window', 'dark:shadow-raised']],
  ['radius', ['rounded-xl', 'rounded-2xl', 'rounded-3xl', 'rounded-t-xl', 'md:rounded-2xl'], ['rounded-lg', 'rounded-md', 'rounded-sm']],
  ['rounded-full', ['rounded-full', 'rounded-l-full'], ['rounded-lg']],
  ['transition-all', ['transition-all', 'transition-all duration-150'], ['transition-colors', 'transition-opacity']],
  ['hover-transform', ['hover:scale-105', 'hover:-translate-y-1', 'hover:translate-x-2', 'hover:rotate-3', 'group-hover:scale-110'], ['scale-105', 'hover:bg-hover', 'active:scale-95']],
  ['attention-animation', ['animate-pulse', 'animate-ping', 'animate-bounce'], ['animate-spin', 'animate-none']],
  ['arbitrary-text-size', ['text-[13px]', 'text-[0.8rem]', 'text-[clamp(1rem,2vw,2rem)]'], ['text-sm', 'text-body', 'text-[var(--x)]']],
  ['small-text', ['text-[10px]', 'text-[11px]', 'text-[0.7rem]'], ['text-[12px]', 'text-[14px]', 'text-xs']],
  ['heavy-weight', ['font-bold', 'font-extrabold', 'font-black', 'font-[800]'], ['font-semibold', 'font-medium', 'font-[600]']],
  ['mono-outside-code', ['font-mono'], ['font-sans']],
  ['raw-palette', ['text-blue-500', 'bg-blue-500', 'text-amber-600/80', 'border-zinc-200', 'dark:bg-slate-900', 'hover:text-emerald-400', 'ring-red-500'], ['text-link', 'bg-subtle', 'text-neutral-text', 'bg-neutral-subtle', 'text-muted-foreground', 'text-white']],
];

for (const [rule, bad, good] of CASES) {
  test(`${rule}: reports offenders and ignores near misses`, () => {
    for (const c of bad) has(ADMIN, cls(c), rule);
    for (const c of good) lacks(ADMIN, cls(c), rule);
  });
}

test('brand direction (owner, 2026-12-15): illustrations, icon tiles, tinted and navy bands, brand buttons pass', () => {
  const allowed = [
    // Tinted and navy bands, tinted cards and panels with an 8px corner and a hairline.
    'bg-brand-subtle border border-brand-border rounded-[8px]',
    'band-navy bg-surface-navy text-surface-navy-foreground',
    'bg-gold-subtle text-gold-text rounded-[8px] size-8',
    // Brand-colour buttons, headings accents and rules.
    'bg-primary text-primary-foreground hover:bg-brand-hover',
    'text-brand-text lg:text-display',
    'h-1 w-10 rounded-[2px] bg-gold',
    'border-t-[1.5px] border-primary',
    // Line-art illustration strokes and fills from tokens.
    'stroke-foreground fill-background',
    'stroke-primary fill-brand-subtle-strong',
    'fill-gold stroke-foreground',
    // The stage and the named shadows (marketing v3, 2026-12-15).
    'bg-stage text-stage-foreground border-stage-line',
    'bg-stage-chip text-stage-muted rounded-lg shadow-window',
    'bg-primary shadow-brand hover:bg-brand-hover',
    'bg-background border-border-strong shadow-raised hover:shadow-window',
  ];
  for (const c of allowed) assert.deepEqual(rulesOf(SITE, cls(c)), [], `expected no violation for: ${c}`);
  const svg = '<svg viewBox="0 0 240 160" fill="none" strokeWidth={1.5}><rect className="fill-background stroke-primary" rx="6" /></svg>';
  assert.deepEqual(rulesOf(SITE, `export const A = () => ${svg};`), []);
  // The same direction keeps these out: brand gradients, glows, glass, decorative shadows, big radii.
  has(SITE, cls('bg-gradient-to-r from-brand to-gold'), 'gradient');
  has(SITE, cls('bg-gradient-to-b from-stage to-stage-chip'), 'gradient');
  has(SITE, cls('shadow-lg shadow-primary/40'), 'shadow');
  has(SITE, cls('backdrop-blur-md bg-background/60'), 'blur');
  has(SITE, cls('rounded-2xl'), 'radius');
});

test('mono-outside-code: code components are exempt', () => {
  lacks('apps/admin-ui/components/code-block.tsx', cls('font-mono'), 'mono-outside-code');
  lacks('apps/admin-ui/components/sql-editor.tsx', cls('font-mono'), 'mono-outside-code');
  has('apps/admin-ui/components/billing-card.tsx', cls('font-mono'), 'mono-outside-code');
});

const CSS = 'apps/admin-ui/app/example.css';
const css = (body) => `.x { ${body} }`;

test('CSS and style-prop declarations', () => {
  has(CSS, css('background: linear-gradient(red, blue);'), 'gradient');
  has(CSS, css('background: radial-gradient(circle, red, blue);'), 'gradient');
  has(ADMIN, "const s = { background: 'conic-gradient(red, blue)' };", 'gradient');
  lacks(CSS, css('background: var(--background);'), 'gradient');
  has(CSS, css('filter: blur(4px);'), 'blur');
  has(CSS, css('backdrop-filter: blur(8px);'), 'blur');
  lacks(CSS, css('filter: none;'), 'blur');
  has(CSS, css('box-shadow: 0 1px 2px #0003;'), 'shadow');
  has(ADMIN, "const s = { boxShadow: '0 1px 2px black' };", 'shadow');
  lacks(CSS, css('box-shadow: var(--shadow-float);'), 'shadow');
  lacks(CSS, css('box-shadow: none;'), 'shadow');
  lacks(CSS, css('--shadow-float: 0 0 0 1px red;'), 'shadow');
  for (const name of ['raised', 'brand', 'window']) {
    lacks(CSS, css(`box-shadow: var(--shadow-${name});`), 'shadow');
    lacks(ADMIN, `const s = { boxShadow: 'var(--shadow-${name})' };`, 'shadow');
  }
  has(CSS, css('box-shadow: var(--shadow-glow);'), 'shadow');
  has(CSS, css('box-shadow: var(--shadow-window), 0 0 40px blue;'), 'shadow');
  has(ADMIN, "const s = { boxShadow: 'var(--shadow-lifted)' };", 'shadow');
  has(CSS, css('transition: all 150ms;'), 'transition-all');
  has(CSS, css('transition-property: all;'), 'transition-all');
  lacks(CSS, css('transition: color 150ms;'), 'transition-all');
  has(CSS, css('font-weight: 700;'), 'heavy-weight');
  has(CSS, css('font-weight: bold;'), 'heavy-weight');
  has(ADMIN, 'const s = { fontWeight: 800 };', 'heavy-weight');
  lacks(CSS, css('font-weight: 600;'), 'heavy-weight');
  has(CSS, css('font-size: 11px;'), 'small-text');
  has(CSS, css('font-size: 0.7rem;'), 'small-text');
  has(ADMIN, 'const s = { fontSize: 10 };', 'small-text');
  lacks(CSS, css('font-size: 12px;'), 'small-text');
  lacks(CSS, css('font-size: 0.875rem;'), 'small-text');
  lacks(ADMIN, 'const s = { fontSize: 14 };', 'small-text');
});

test('scroll-reveal: every IntersectionObserver is reported', () => {
  has(ADMIN, 'const o = new IntersectionObserver(() => {});', 'scroll-reveal');
  lacks(ADMIN, 'const o = new ResizeObserver(() => {});', 'scroll-reveal');
});

test('uppercase-tracking: only when both are on the same element or rule', () => {
  has(ADMIN, cls('text-xs uppercase tracking-wide'), 'uppercase-tracking');
  has(CSS, css('text-transform: uppercase; letter-spacing: 0.1em;'), 'uppercase-tracking');
  has(CSS, '.x { @apply uppercase tracking-wider; }', 'uppercase-tracking');
  lacks(ADMIN, cls('text-xs uppercase'), 'uppercase-tracking');
  lacks(ADMIN, cls('text-xs tracking-wide'), 'uppercase-tracking');
  lacks(ADMIN, `export const X = () => <><p className="uppercase">a</p><p className="tracking-wide">b</p></>;`, 'uppercase-tracking');
  lacks(CSS, `.a { text-transform: uppercase; } .b { letter-spacing: 1px; }`, 'uppercase-tracking');
});

test('raw-hex: hex and colour functions outside tokens', () => {
  has(ADMIN, "const c = '#2563eb';", 'raw-hex');
  has(ADMIN, "const c = '#fff';", 'raw-hex');
  has(ADMIN, "const c = '#000';", 'raw-hex');
  has(CSS, css('color: #FBFAF8;'), 'raw-hex');
  has(CSS, css('color: rgb(0 0 0 / 0.5);'), 'raw-hex');
  has(CSS, css('color: rgba(0, 0, 0, 0.5);'), 'raw-hex');
  has(CSS, css('color: hsl(220 10% 20%);'), 'raw-hex');
  lacks(CSS, css('color: hsl(var(--foreground));'), 'raw-hex');
  lacks(CSS, css('color: rgb(var(--x) / 0.5);'), 'raw-hex');
  lacks(ADMIN, 'const a = <a href="#section">x</a>;', 'raw-hex');
  lacks(ADMIN, "const c = 'issue #123456789';", 'raw-hex');
  lacks(ADMIN, "const u = 'https://x.dev/a#abcdef0123';", 'raw-hex');
});

test('raw-hex: the token files are never scanned', () => {
  assert.deepEqual(scanText('packages/ui/tokens.css', ':root { --background: #FBFAF8; }'), []);
  assert.deepEqual(scanText('packages/ui/tokens-scoped.css', '.bf-scope { --scrim: rgb(0 0 0 / .4); }'), []);
  has('packages/ui/base.css', css('color: #FBFAF8;'), 'raw-hex');
});

test('emoji: pictographs are reported, plain symbols are not', () => {
  has(ADMIN, "const s = 'Done \u{1F680}';", 'emoji');
  has(ADMIN, 'const s = "Ready ✅";', 'emoji');
  has(ADMIN, 'const s = "Warning ⚠️";', 'emoji');
  lacks(ADMIN, 'const s = "Next → step ✓ © 2026";', 'emoji');
  lacks(ADMIN, 'const s = "Price: 5 €, 1 2 3";', 'emoji');
});

test('raw-element: literal button, table and select outside the primitive folders', () => {
  has(ADMIN, 'export const X = () => <button>x</button>;', 'raw-element');
  has(ADMIN, 'export const X = () => <table><tbody /></table>;', 'raw-element');
  lacks(SITE, 'export const X = () => <select value="a" />;', 'raw-element');
  lacks(ADMIN, 'export const X = () => <Button>x</Button>;', 'raw-element');
  lacks(ADMIN, 'export const X = () => <Select />;', 'raw-element');
  lacks(ADMIN, 'export const X = () => <selectable />;', 'raw-element');
  lacks('apps/admin-ui/components/ui/button.tsx', 'export const X = () => <button />;', 'raw-element');
  lacks('apps/website/src/components/ui/button.tsx', 'export const X = () => <button />;', 'raw-element');
  lacks('apps/website/src/ui/button.tsx', 'export const X = () => <button />;', 'raw-element');
});

test('banned-copy: website only, case-insensitive', () => {
  for (const phrase of ['Next-gen backend', 'a next generation platform', 'Blazing fast', 'seamless sync', 'Built for developers', 'live in minutes', 'An alternative to X', 'Supabase-style API', 'a firebase-style SDK']) {
    has(SITE, `export const t = "${phrase}";`, 'banned-copy');
    lacks(ADMIN, `export const t = "${phrase}";`, 'banned-copy');
  }
  has(SITE, 'export const X = () => <p>Ship in   minutes</p>;', 'banned-copy');
  lacks(SITE, 'export const t = "Ship in 5 minutes";', 'banned-copy');
  lacks(SITE, 'export const t = "A seam in the fabric, a blaze of light";', 'banned-copy');
  lacks(SITE, 'export const t = "a Postgres-style query";', 'banned-copy');
  lacks(SITE, 'export const t = "alternatively, use the CLI";', 'banned-copy');
  has('apps/website/src/content/post.mdx', 'This is seamless.', 'banned-copy');
});

test('comments and test files are not scanned', () => {
  assert.deepEqual(scanText(ADMIN, '// bg-gradient-to-r from-zinc-50 and a gradient\nexport const a = 1;'), []);
  assert.deepEqual(scanText(ADMIN, '/* shadow-lg rounded-2xl #fff */\nexport const a = 1;'), []);
  assert.deepEqual(scanText(ADMIN, 'export const X = () => <div>{/* animate-pulse */}</div>;'), []);
  assert.deepEqual(scanText(CSS, '/* linear-gradient(red, blue) */ .a { color: red; }'), []);
  assert.deepEqual(scanText('apps/admin-ui/lib/__tests__/x.test.ts', "const a = 'bg-blue-500 #fff';"), []);
  assert.deepEqual(scanText('apps/admin-ui/lib/thing.spec.ts', "const a = 'bg-blue-500';"), []);
  // A string that contains /* is not a comment.
  has(ADMIN, 'const a = "image/*"; const b = "bg-blue-500";', 'raw-palette');
  assert.ok(!stripComments('const u = "https://x.dev";', '.ts').includes('  '));
});

test('mdx: fenced code is an example, not UI', () => {
  const mdx = 'Text\n\n```tsx\n<div className="bg-blue-500 shadow-lg" />\n```\n\n<div className="bg-red-500" />\n';
  const found = scanText('apps/website/src/content/doc.mdx', mdx);
  assert.deepEqual(found.map((v) => v.rule), ['raw-palette']);
  assert.equal(found[0].line, 7);
});

test('line numbers and the offending text are reported', () => {
  const [v] = scanText(ADMIN, 'const a = 1;\n\nconst c = <p className="x text-blue-500">a</p>;\n');
  assert.deepEqual({ rule: v.rule, file: v.file, line: v.line, text: v.text }, { rule: 'raw-palette', file: ADMIN, line: 3, text: 'text-blue-500' });
});

test('disable comment: needs a rule id and a reason', () => {
  const line = (c) => `export const X = () => <p className="text-blue-500">a</p>; ${c}`;
  assert.deepEqual(scanText(ADMIN, line('// design-lint-disable-line raw-palette -- brand colour of a third party')), []);
  assert.deepEqual(scanText(ADMIN, line('/* design-lint-disable-line raw-palette -- partner logo */')), []);
  assert.deepEqual(scanText(ADMIN, `export const X = () => <p className="text-blue-500">a</p>; {/* design-lint-disable-line raw-palette -- partner logo */}`), []);
  assert.deepEqual(scanText(ADMIN, line('// design-lint-disable-line raw-palette, shadow -- reason here')), []);
  // No reason: the violation stays, and the comment itself is reported.
  assert.deepEqual(rulesOf(ADMIN, line('// design-lint-disable-line raw-palette')).sort(), ['disable-reason', 'raw-palette']);
  assert.deepEqual(rulesOf(ADMIN, line('// design-lint-disable-line raw-palette --')).sort(), ['disable-reason', 'raw-palette']);
  // Unknown rule id.
  assert.ok(rulesOf(ADMIN, line('// design-lint-disable-line nonsense -- why')).includes('disable-reason'));
  // Only the named rule on that line is silenced.
  assert.deepEqual(rulesOf(ADMIN, 'export const X = () => <p className="text-blue-500 shadow-lg">a</p>; // design-lint-disable-line shadow -- float').sort(), ['raw-palette']);
  // Other lines are not silenced.
  assert.deepEqual(rulesOf(ADMIN, `// design-lint-disable-line raw-palette -- reason
${line('')}`), ['raw-palette']);
});

test('every rule id has a fixture above', () => {
  const covered = new Set([...CASES.map((c) => c[0]), 'gradient', 'blur', 'shadow', 'transition-all', 'heavy-weight', 'small-text', 'scroll-reveal', 'uppercase-tracking', 'raw-hex', 'emoji', 'raw-element', 'native-select', 'banned-copy', 'disable-reason']);
  for (const r of RULES) assert.ok(covered.has(r), `no fixture for ${r}`);
});

test('native-select: zero tolerance outside the primitive folders, in every app', () => {
  has(ADMIN, 'export const X = () => <select value="a"><option>a</option></select>;', 'native-select');
  has(SITE, 'export const X = () => <select value="a" />;', 'native-select');
  lacks(ADMIN, 'export const X = () => <FormSelect value="a" />;', 'native-select');
  lacks(ADMIN, 'export const X = () => <Select />;', 'native-select');
  lacks('apps/admin-ui/components/ui/select.tsx', 'export const X = () => <select />;', 'native-select');
  // Not strict by path, but still a hard failure, and never part of the baseline.
  const found = scanText(ADMIN, 'export const X = () => <select />;');
  assert.ok(!isStrict(ADMIN));
  assert.deepEqual(strictViolations(found).map((v) => v.rule), ['native-select']);
  assert.equal(countViolations(found)['admin-ui']['native-select'], 0);
});

// ---------- strict and ratchet ----------

test('strict paths: any violation counts as strict, rounded-full and mono only feed the ratchet', () => {
  assert.ok(isStrict('apps/website/src/ui/button.tsx'));
  assert.ok(isStrict('apps/website/src/app/design/page.tsx'));
  assert.ok(isStrict('packages/ui/base.css'));
  assert.ok(!isStrict('apps/website/src/components/ui/button.tsx'));
  assert.ok(!isStrict('apps/admin-ui/components/foo.tsx'));
  const bad = scanText('packages/ui/x.tsx', cls('shadow-lg rounded-full font-mono'));
  assert.deepEqual(strictViolations(bad).map((v) => v.rule), ['shadow']);
  const counts = countViolations(bad);
  assert.equal(counts.ui.shadow, 0, 'strict violations do not enter the ratchet');
  assert.equal(counts.ui['rounded-full'], 1);
  assert.equal(counts.ui['mono-outside-code'], 1);
});

const zero = () => Object.fromEntries(RULES.map((r) => [r, 0]));
const mk = (over = {}) => ({ website: { ...zero(), ...(over.website || {}) }, 'admin-ui': { ...zero(), ...(over['admin-ui'] || {}) }, ui: zero() });
const baselineOf = (counts) => ({ version: 1, counts });

test('ratchet: a higher count fails, a lower count passes and is reported', () => {
  const baseline = baselineOf(mk({ website: { shadow: 5, gradient: 3 } }));
  const up = compareToBaseline(mk({ website: { shadow: 6, gradient: 3 } }), baseline);
  assert.deepEqual(up.increases.map((r) => `${r.app}/${r.rule}`), ['website/shadow']);
  const down = compareToBaseline(mk({ website: { shadow: 4, gradient: 3 } }), baseline);
  assert.equal(down.increases.length, 0);
  assert.deepEqual(down.decreases.map((r) => `${r.app}/${r.rule}`), ['website/shadow']);
  const same = compareToBaseline(mk({ website: { shadow: 5, gradient: 3 } }), baseline);
  assert.equal(same.increases.length + same.decreases.length, 0);
  // A rule that was never in the baseline counts as zero.
  const fresh = compareToBaseline(mk({ website: { emoji: 1 } }), baselineOf({ website: {} }));
  assert.equal(fresh.increases.length, 1);
});

test('update-baseline never raises a number unless the rule is forced', () => {
  const previous = baselineOf(mk({ website: { shadow: 5, gradient: 3 } }));
  const lowered = nextBaseline(mk({ website: { shadow: 2, gradient: 3 } }), previous);
  assert.equal(lowered.baseline.counts.website.shadow, 2);
  assert.deepEqual(lowered.refused, []);
  const raised = nextBaseline(mk({ website: { shadow: 7, gradient: 1 } }), previous);
  assert.equal(raised.baseline.counts.website.shadow, 5, 'kept at the old number');
  assert.equal(raised.baseline.counts.website.gradient, 1, 'lowered');
  assert.deepEqual(raised.refused.map((r) => r.rule), ['shadow']);
  const forced = nextBaseline(mk({ website: { shadow: 7 } }), previous, ['shadow']);
  assert.equal(forced.baseline.counts.website.shadow, 7);
  assert.deepEqual(forced.refused, []);
  const other = nextBaseline(mk({ website: { shadow: 7 } }), previous, ['gradient']);
  assert.deepEqual(other.refused.map((r) => r.rule), ['shadow']);
  const first = nextBaseline(mk({ website: { shadow: 7 } }), null);
  assert.equal(first.baseline.counts.website.shadow, 7);
});

// ---------- end to end on a small tree ----------

function tree(files, baseline) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'design-lint-'));
  for (const [rel, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), body);
  }
  if (baseline) {
    fs.mkdirSync(path.join(root, 'scripts'), { recursive: true });
    fs.writeFileSync(path.join(root, 'scripts/design-lint.baseline.json'), JSON.stringify(baseline));
  }
  return root;
}
const run = (root, args) => {
  const out = [];
  const code = main(args, { root, log: (s) => out.push(String(s)), err: (s) => out.push(String(s)) });
  return { code, out: out.join('\n') };
};

test('CLI: ratchet failure, strict failure, update-baseline and filters', () => {
  const files = { 'apps/admin-ui/components/a.tsx': cls('shadow-lg bg-blue-500'), 'apps/website/src/ui/b.tsx': cls('text-link') };
  const root = tree(files, baselineOf(mk({ 'admin-ui': { shadow: 1, 'raw-palette': 1 } })));
  try {
    let r = run(root, []);
    assert.equal(r.code, 0, r.out);
    // A new offending line in the ratchet area fails.
    fs.writeFileSync(path.join(root, 'apps/admin-ui/components/c.tsx'), cls('shadow-md'));
    r = run(root, []);
    assert.equal(r.code, 1);
    assert.match(r.out, /admin-ui\/shadow: 2 > 1/);
    // --rule limits the comparison to one rule.
    assert.equal(run(root, ['--rule', 'raw-palette']).code, 0);
    assert.equal(run(root, ['--rule', 'shadow']).code, 1);
    fs.rmSync(path.join(root, 'apps/admin-ui/components/c.tsx'));
    // A strict path fails with no baseline involved.
    fs.writeFileSync(path.join(root, 'apps/website/src/ui/b.tsx'), cls('shadow-lg'));
    r = run(root, []);
    assert.equal(r.code, 1);
    assert.match(r.out, /STRICT[\s\S]*apps\/website\/src\/ui\/b\.tsx:1\s+shadow\s+shadow-lg/);
    fs.writeFileSync(path.join(root, 'apps/website/src/ui/b.tsx'), cls('shadow-float'));
    assert.equal(run(root, []).code, 0);
    // A lower count passes and says so; update-baseline writes it.
    fs.writeFileSync(path.join(root, 'apps/admin-ui/components/a.tsx'), cls('bg-blue-500'));
    r = run(root, []);
    assert.equal(r.code, 1, 'a stale baseline fails');
    assert.match(r.out, /admin-ui\/shadow: 0 < 1[\s\S]*--update-baseline/);
    assert.equal(run(root, ['--update-baseline']).code, 0);
    assert.equal(run(root, []).code, 0);
    const written = JSON.parse(fs.readFileSync(path.join(root, 'scripts/design-lint.baseline.json'), 'utf8'));
    assert.equal(written.counts['admin-ui'].shadow, 0);
    // update-baseline refuses to raise.
    fs.writeFileSync(path.join(root, 'apps/admin-ui/components/a.tsx'), cls('bg-blue-500 shadow-lg'));
    assert.equal(run(root, ['--update-baseline']).code, 1);
    assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'scripts/design-lint.baseline.json'), 'utf8')).counts['admin-ui'].shadow, 0);
    assert.equal(run(root, ['--update-baseline', '--force-raise', 'shadow']).code, 0);
    assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'scripts/design-lint.baseline.json'), 'utf8')).counts['admin-ui'].shadow, 1);
    // --json is machine readable.
    const j = JSON.parse(run(root, ['--json']).out);
    assert.equal(j.ok, true);
    assert.equal(j.counts['admin-ui'].shadow, 1);
    // --path filters.
    assert.match(run(root, ['--path', 'apps/website/**', '--list']).out, /--path given/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('CLI: a missing baseline fails and unknown arguments are rejected', () => {
  const root = tree({ 'apps/admin-ui/components/a.tsx': cls('text-link') });
  try {
    assert.equal(run(root, []).code, 1);
    assert.equal(run(root, ['--update-baseline']).code, 0);
    assert.equal(run(root, []).code, 0);
    assert.equal(run(root, ['--bogus']).code, 1);
    assert.equal(run(root, ['--rule', 'nope']).code, 1);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// ---- review fixes ----

test('stale baseline: a drop without an update fails, so freed headroom cannot hide a new violation', () => {
  const root = tree({ 'apps/admin-ui/components/a.tsx': cls('text-link') }, baselineOf(mk({ website: { shadow: 1 } })));
  try {
    const r = run(root, []);
    assert.equal(r.code, 1);
    assert.match(r.out, /website\/shadow: 0 < 1/);
    assert.equal(run(root, ['--update-baseline']).code, 0);
    assert.equal(run(root, []).code, 0);
    fs.mkdirSync(path.join(root, 'apps/website/src'), { recursive: true });
    fs.writeFileSync(path.join(root, 'apps/website/src/x.tsx'), cls('shadow-lg'));
    assert.equal(run(root, []).code, 1);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('strict paths: build, out, dist, coverage, fixtures and __tests__ folders are scanned', () => {
  for (const dir of ['build', 'out', 'dist', 'coverage', 'fixtures', '__tests__', '__mocks__']) {
    assert.ok(rulesOf(`apps/website/src/ui/${dir}/x.tsx`, cls('bg-gradient-to-r')).includes('gradient'), dir);
  }
  // Outside strict paths the helper folders are still skipped, test files always.
  assert.deepEqual(rulesOf('apps/admin-ui/lib/__tests__/x.ts', cls('shadow-lg')), []);
  assert.deepEqual(rulesOf('apps/website/src/ui/x.test.tsx', cls('shadow-lg')), []);
});

test('scope: every folder under apps/<app>/ is scanned, including contexts, middleware and content', () => {
  const root = tree({
    'apps/admin-ui/contexts/c.tsx': cls('shadow-lg'),
    'apps/admin-ui/middleware.ts': 'const a = "shadow-lg";',
    'apps/website/src/content/blog/a.mdx': 'This is seamless.',
    'apps/website/scripts/s.ts': 'const a = "shadow-lg";',
  }, baselineOf(mk({})));
  try {
    const r = JSON.parse(run(root, ['--json']).out);
    assert.equal(r.counts['admin-ui'].shadow, 2);
    assert.equal(r.counts.website['banned-copy'], 1);
    assert.equal(r.counts.website.shadow, 1);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('false negatives that the review found are now reported', () => {
  const F = 'apps/website/src/ui/x.tsx';
  const C = 'apps/website/src/ui/x.css';
  has(C, '.a{border-radius:24px}', 'radius');
  has(C, '.a{border-radius:1rem}', 'radius');
  lacks(C, '.a{border-radius:8px}', 'radius');
  lacks(C, '.a{border-radius:var(--radius)}', 'radius');
  has(F, 'const s = <i style={{borderRadius:20}} />;', 'radius');
  has(F, cls('rounded-[24px]'), 'radius');
  lacks(F, cls('rounded-[6px]'), 'radius');
  has(C, '.a{border-radius:9999px}', 'rounded-full');
  has(C, '.a{background-clip:text}', 'clip-text');
  has(C, '.a{-webkit-background-clip: text}', 'clip-text');
  has(F, "const s = { backgroundClip: 'text' };", 'clip-text');
  has(C, '.a{animation: pulse 2s infinite}', 'attention-animation');
  lacks(C, '.a{animation: spin 1s linear infinite}', 'attention-animation');
  has(F, 'const a = cn("uppercase", "tracking-widest");', 'uppercase-tracking');
  has(F, 'const a = <p className={cn(x && "uppercase",\n  y, "tracking-wide")} />;', 'uppercase-tracking');
  lacks(F, 'const a = cn("uppercase", "text-sm");', 'uppercase-tracking');
  has(F, 'const a = <motion.div whileInView={{ opacity: 1 }} />;', 'scroll-reveal');
  has(F, cls('blur'), 'blur');
  has(F, "const a = cn('blur', x);", 'blur');
  lacks(F, "el.addEventListener('blur', f);", 'blur');
  has(F, cls('hover:[transform:scale(1.1)]'), 'hover-transform');
  lacks(F, cls('[transform:scale(1.1)]'), 'hover-transform');
  has(C, '.card:hover { transform: translateY(-2px); }', 'hover-transform');
  lacks(C, '.card { transform: translateY(-2px); }', 'hover-transform');
});

test('a URL in JSX text does not hide the rest of the line; real comments still do', () => {
  const F = 'apps/website/src/ui/x.tsx';
  has(F, '<p>see http://x.com <b className="bg-blue-500"/></p>', 'raw-palette');
  lacks(F, 'const a = 1; // shadow-lg', 'shadow');
  // A regex literal with a quote does not open a string that swallows a later comment.
  assert.deepEqual(rulesOf(F, "const r = /\"/g;\n// shadow-lg\nconst b = 1;"), []);
});

test('primitives may use font-bf-mono (a mono prop); other files are counted', () => {
  lacks('apps/website/src/ui/input.tsx', cls('font-bf-mono'), 'mono-outside-code');
  has('apps/website/src/components/foo.tsx', cls('font-bf-mono'), 'mono-outside-code');
});

test('a disable directive inside a string literal does not silence the line', () => {
  has(ADMIN, 'const s = "design-lint-disable-line shadow -- reason"; const a = "shadow-lg";', 'shadow');
  lacks(ADMIN, 'const a = "shadow-lg"; // design-lint-disable-line shadow -- reason', 'shadow');
});

// Material 3 primitives (apps/admin-ui components/ui, app/globals.css): the pointer ripple is a
// user-triggered keyframe, not an attention animation, and needs no gradient or rounded box (it is
// a clip-path circle); the few full pills (switch, badge dot, progress, avatar) use the lint's own
// disable comment with a reason, so the rounded-full ratchet is never raised for them.
test('md ripple: the press keyframe is neither an attention animation nor a gradient or pill', () => {
  const css = `.md-state[data-md-ripple]::after { animation: md-ripple var(--md-ripple-duration) var(--md-easing-standard) forwards; }
@keyframes md-ripple {
  from { opacity: var(--md-ripple-opacity); clip-path: circle(0px at var(--md-ripple-x, 50%) var(--md-ripple-y, 50%)); }
  to { opacity: 0; clip-path: circle(var(--md-ripple-r, 100%) at var(--md-ripple-x, 50%) var(--md-ripple-y, 50%)); }
}`;
  assert.deepEqual(scanText('apps/admin-ui/app/globals.css', css), []);
  // The same shape with a real attention animation is still reported.
  has('apps/admin-ui/app/globals.css', '.x { animation: pulse 2s infinite; }', 'attention-animation');
});

test('md pills: an allowed full pill carries a disable comment with a reason; a bare one still counts', () => {
  const allowed = `export const D = () => <span className="size-1.5 rounded-full bg-md-error" />; // design-lint-disable-line rounded-full -- M3 badge dot (owner: pills only for switch, badge dot, progress, avatar)`;
  assert.deepEqual(scanText('apps/admin-ui/components/ui/badge.tsx', allowed), []);
  has('apps/admin-ui/components/ui/chip.tsx', cls('h-control rounded-full px-3'), 'rounded-full');
  // Without a reason the comment itself fails.
  assert.ok(rulesOf(ADMIN, `export const D = () => <span className="rounded-full" />; // design-lint-disable-line rounded-full`).includes('disable-reason'));
});
