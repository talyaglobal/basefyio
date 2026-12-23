import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { AUTH_PATHS, type UiSurface } from '@/lib/i18n/surface';
import { surfaceOnScreen, type SurfaceLanguages } from '@/lib/i18n/surface-crossing';

const APP = resolve(__dirname, '../../app');

// The lint configuration and its baseline live at the repository root. They are read when the
// test runs and never imported: the image build type-checks this app without the rest of the
// repository, and an import of a file outside the app stops that build.
const SCRIPTS = resolve(__dirname, '../../../../scripts');
type LintConfig = { ARMED: string[]; BUCKETS: Record<string, string[]> };

/** The addresses of the pages under a folder of app/. */
function pagesUnder(dir: string): string[] {
  const here = existsSync(join(APP, dir, 'page.tsx')) ? [`/${dir}`] : [];
  const below = readdirSync(join(APP, dir), { withFileTypes: true }).filter((e) => e.isDirectory());
  return [...here, ...below.flatMap((e) => pagesUnder(`${dir}/${e.name}`))];
}

describe('AUTH_PATHS', () => {
  it('is exactly the pages of the app-auth lint bucket, which is armed and at zero', async () => {
    const config = pathToFileURL(join(SCRIPTS, 'i18n-lint.config.mjs')).href;
    const { ARMED, BUCKETS } = (await import(/* @vite-ignore */ config)) as LintConfig;
    const baseline: unknown = JSON.parse(readFileSync(join(SCRIPTS, 'i18n-lint.baseline.json'), 'utf8'));
    const folders = BUCKETS['app-auth'].flatMap((g) => /^apps\/admin-ui\/app\/(.+)\/\*\*$/.exec(g)?.[1] ?? []);
    expect(folders.length).toBeGreaterThan(0);
    expect([...AUTH_PATHS].sort()).toEqual(folders.flatMap(pagesUnder).sort());
    expect(ARMED).toContain('app-auth');
    expect(JSON.stringify(baseline)).not.toMatch(/app\/(?:login|signup|forgot-password|reset-password|set-new-password|cli-authorize|mobile-authorize|mobile-callback|unsubscribe|auth)\//);
  });
});

describe('surfaceOnScreen', () => {
  const languages: SurfaceLanguages = {
    auth: { locale: 'tr', enabled: ['en', 'tr'] },
    app: { locale: 'en', enabled: ['en'] },
    console: { locale: 'en', enabled: ['en'] },
  };
  const at = (start: string, surface: UiSurface, now: string, shown: 'en' | 'tr', l = languages) =>
    surfaceOnScreen({ pathname: start, surface }, now, () => 'app.basefyio.com', shown, l);

  it('asks for a new document between two languages, in both directions', () => {
    expect(at('/signup', 'auth', '/dashboard', 'tr')).toEqual({ surface: 'app', reload: true });
    expect(at('/dashboard', 'app', '/login', 'en')).toEqual({ surface: 'auth', reload: true });
  });

  it('stays in place while the language is the same, with the menu of the new surface', () => {
    expect(at('/login', 'auth', '/signup', 'tr')).toEqual({ surface: 'auth', reload: false });
    const english = { ...languages, auth: { locale: 'en' as const, enabled: ['en' as const, 'tr' as const] } };
    expect(at('/signup', 'auth', '/dashboard', 'en', english)).toEqual({ surface: 'app', reload: false });
  });

  it('no loop: the page a document was loaded with never asks, whatever the server answered', () => {
    for (const surface of ['auth', 'app', 'console'] as const) for (const shown of ['en', 'tr'] as const) {
      expect(at('/dashboard', surface, '/dashboard', shown)).toEqual({ surface, reload: false });
    }
  });
});
