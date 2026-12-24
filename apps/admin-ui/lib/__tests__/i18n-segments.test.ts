import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { AUTH_PATHS } from '@/lib/i18n/surface';
import { ROOT_NAMESPACES, loadMessages, mergeWithEnglish, pickMessages } from '@/lib/i18n/messages';

/**
 * Which texts reach the browser (components/segment-messages.tsx). A client component that reads a
 * namespace no layout above its page provides compiles, and shows nothing in production; a namespace
 * nobody reads is downloaded for nothing. Both fail here, from the source: every page and layout is
 * followed through its imports.
 */
const APP = resolve(__dirname, '../..');
const read = (file: string) => readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const file = (path: string) =>
  [path, `${path}.tsx`, `${path}.ts`, join(path, 'index.ts'), join(path, 'index.tsx')].find((f) => existsSync(f) && statSync(f).isFile());

/** A component behind onDemand(), and the namespaces that come with it. */
interface Lazy { target: string; brings: string[] }
interface Module { imports: string[]; reads: string[]; lazy: Lazy[] }
const ON_DEMAND = /\bonDemand(?:<[^>]*>)?\(\{[\s\S]*?\n\}\)/g;
const modules = new Map<string, Module>();
function moduleOf(path: string): Module {
  let found = modules.get(path);
  if (!found) {
    const whole = read(path);
    const source = whole.replace(ON_DEMAND, '');
    const target = (t: string) => {
      const base = t.startsWith('@/') ? join(APP, t.slice(2)) : t.startsWith('.') ? join(dirname(path), t) : null;
      const hit = base && file(base);
      return hit && /\.tsx?$/.test(hit) ? [hit] : [];
    };
    const targets = [...source.matchAll(/(?:^|\n)\s*(?:import|export)\s+(?!type\b)(?:[^'";]*?\sfrom\s+)?['"]([^'"]+)['"]|\bimport\(\s*['"]([^'"]+)['"]/g)].map((m) => m[1] ?? m[2]);
    found = {
      imports: targets.flatMap(target),
      reads: [...source.matchAll(/\buseTranslations\(\s*['"]([^'".]+)/g)].map((m) => m[1]),
      lazy: [...whole.matchAll(ON_DEMAND)].flatMap(([block]) => {
        const brings = [...block.matchAll(/(\w+): \(locale\) =>\s*import\(`[^`]*\/\$\{locale\}\/(\w+)\.json`\)/g)].map((m) => {
          if (m[1] !== m[2]) throw new Error(`${relative(APP, path)}: "${m[1]}" loads ${m[2]}.json`);
          return m[1];
        });
        return [...block.matchAll(/load: \(\) =>\s*import\(['"]([^'"]+)['"]/g)].flatMap((m) => target(m[1])).map((t) => ({ target: t, brings }));
      }),
    };
    modules.set(path, found);
  }
  return found;
}

/**
 * The namespaces the client components reachable from a file need from the layouts, each with one file that
 * reads it. What an on-demand component brings itself is not needed from them.
 */
function namespacesReadBy(entry: string, opening: string[] = []): Map<string, string> {
  const reads = new Map<string, string>();
  const seen = new Set<string>();
  const visit = (path: string) => {
    if (seen.has(path)) return;
    seen.add(path);
    const { imports, reads: own, lazy } = moduleOf(path);
    for (const n of own) if (!reads.has(n)) reads.set(n, relative(APP, path));
    imports.forEach(visit);
    for (const { target, brings } of lazy) {
      if (opening.includes(target)) continue;
      for (const [n, reader] of namespacesReadBy(target, [...opening, target])) if (!brings.includes(n) && !reads.has(n)) reads.set(n, reader);
    }
  };
  visit(entry);
  return reads;
}

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name)]));
}
/** The namespaces a layout hands to <SegmentMessages>. */
const providedBy = (layout: string) =>
  [...read(layout).matchAll(/<SegmentMessages\s+namespaces=\{\[([^\]]*)\]\}/g)].flatMap((m) => [...m[1].matchAll(/['"]([^'"]+)['"]/g)].map((n) => n[1]));

const appDir = join(APP, 'app');
const sources = ['app', 'components', 'lib', 'contexts'].flatMap((d) => (existsSync(join(APP, d)) ? files(join(APP, d)) : [])).filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f));
const all = files(appDir);
const layouts = all.filter((f) => /\/layout\.tsx$/.test(f));
/** The layouts around a file, a layout not counting for itself. */
const above = (f: string) => layouts.filter((l) => l !== f && f.startsWith(dirname(l) + '/'));

describe('segments', () => {
  const screens = all.filter((f) => /\/(?:page|layout|error|not-found|loading|template)\.tsx$/.test(f));

  it('gives every page the namespaces it reads', () => {
    const missing = screens.flatMap((f) => {
      // What a layout renders itself, outside its own provider, is not told apart from its children.
      const provided = new Set<string>([...ROOT_NAMESPACES, ...above(f).flatMap(providedBy), ...providedBy(f)]);
      return [...namespacesReadBy(f)].filter(([n]) => !provided.has(n)).map(([n, reader]) => `${relative(APP, f)} reads "${n}" (in ${reader})`);
    });
    expect(missing).toEqual([]);
  });

  it('gives no segment a namespace that nothing below it reads', () => {
    const unused = layouts.flatMap((l) => {
      const read = new Set(screens.filter((f) => f.startsWith(dirname(l) + '/')).flatMap((f) => [...namespacesReadBy(f).keys()]));
      return providedBy(l).filter((n) => !read.has(n)).map((n) => `${relative(APP, l)} provides "${n}"`);
    });
    expect(unused).toEqual([]);
  });

  it('gives the sign-in pages the root texts and their own, nothing of the dashboard', () => {
    for (const path of AUTH_PATHS) {
      const page = join(appDir, path, 'page.tsx');
      expect(above(page).flatMap(providedBy).filter((n) => n !== 'auth'), path).toEqual([]);
    }
  });

  it('follows imports: the check would notice a missing namespace', () => {
    expect([...namespacesReadBy(join(appDir, 'login/page.tsx')).keys()].sort()).toEqual(['auth', 'common', 'errors']);
    expect(providedBy(join(appDir, 'login/layout.tsx'))).toEqual(['auth']);
  });

  const lazy = sources.flatMap((f) => moduleOf(f).lazy.map((l) => ({ from: relative(APP, f), ...l })));

  it('sees every onDemand component', () => {
    const calls = sources.filter((f) => f !== join(APP, 'components/on-demand.tsx')).flatMap((f) => read(f).match(/= onDemand\b/g) ?? []);
    expect(lazy.length).toBe(calls.length);
    expect(lazy.find((l) => l.target.endsWith('/feedback-modal.tsx'))).toMatchObject({ from: 'components/header.tsx', brings: ['feedbackComposer'] });
    expect(namespacesReadBy(join(APP, 'components/feedback-modal.tsx')).has('feedbackComposer')).toBe(true);
    expect(namespacesReadBy(join(APP, 'components/header.tsx')).has('feedbackComposer')).toBe(false);
  });

  it('brings no text with an onDemand component that it does not read', () => {
    const unused = lazy.flatMap(({ from, target, brings }) => {
      const read = namespacesReadBy(target);
      return brings.filter((n) => !read.has(n)).map((n) => `${from} brings "${n}"`);
    });
    expect(unused).toEqual([]);
  });

  it('downloads an onDemand component only when it opens', () => {
    const early = lazy.flatMap(({ target }) =>
      sources.filter((f) => moduleOf(f).imports.includes(target) && !lazy.some((l) => l.target === f)).map((f) => `${relative(APP, f)} imports ${relative(APP, target)}`),
    );
    expect(early).toEqual([]);
  });

  it('keeps the text of the operator pages out of the customer pages', () => {
    const operator = /^app\/(?:console|dashboard\/admin)\//;
    const leaks = layouts.filter((l) => !operator.test(relative(APP, l))).flatMap((l) => providedBy(l).filter((n) => n.startsWith('console')));
    expect(leaks).toEqual([]);
    expect(lazy.filter((l) => l.brings.some((n) => n.startsWith('console'))).map((l) => relative(APP, l.target))).toEqual([
      'components/console/admin-page-guide.tsx',
      // Drawn for operators only, in the header and on the overview (components/root-alerts-on-demand.tsx).
      'components/root-alerts-indicator.tsx',
      'components/root-alerts-panel.tsx',
    ]);
  });

  it('never sends the catalog registry to the browser', () => {
    const value = /(?:^|\n)import\s+(?!type\b)[^;]*?from\s+['"](?:@\/lib\/i18n\/messages|\.\/messages|[./\w]*messages\/en\/\w+\.json)['"]/;
    const importers = sources.filter((f) => value.test(read(f)));
    // The global error page has no provider and carries its own five sentences.
    expect(importers.map((f) => relative(APP, f)).sort()).toEqual(['app/global-error.tsx', 'app/layout.tsx', 'components/segment-messages.tsx', 'lib/i18n/messages.ts']);
    expect(importers.filter((f) => /^\s*['"]use client['"]/.test(read(f))).map((f) => relative(APP, f))).toEqual(['app/global-error.tsx']);
  });
});

describe('pickMessages', () => {
  it('hands over the named namespaces and nothing else', async () => {
    expect(Object.keys(await pickMessages('en', ['auth']))).toEqual(['auth']);
    expect(Object.keys(await pickMessages('en', ROOT_NAMESPACES))).toEqual(['common', 'errors', 'notifications']);
  });

  it('lays English under a partial translation', async () => {
    const english = await loadMessages('en');
    const translated = { login: { title: 'Willkommen', submit: ' ' } };
    const { auth, errors } = await mergeWithEnglish('de', async (_locale, n) => (n === 'auth' ? translated : undefined));
    expect(auth.login.title).toBe('Willkommen');
    expect(auth.login.submit).toBe(english.auth.login.submit);
    expect(auth.signup).toEqual(english.auth.signup);
    expect(errors).toEqual(english.errors);
  });

  it('merges a language once', () => {
    expect(loadMessages('de')).toBe(loadMessages('de'));
  });
});
