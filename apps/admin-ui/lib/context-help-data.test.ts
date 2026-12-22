import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { HELP_MAP } from './context-help-data';

/**
 * The help panel links into docs.basefyio.com. Every docPath has to be a page
 * that exists in the docs manifest (apps/website), otherwise the panel ends in
 * a 404 for the customer.
 */
const manifest = JSON.parse(
  readFileSync(join(__dirname, '../../website/src/lib/docs/manifest.json'), 'utf8'),
) as { pages: Record<string, unknown> };
const slugs = new Set(Object.keys(manifest.pages));

describe('context help panel docPath', () => {
  const entries = Object.entries(HELP_MAP);

  it('has entries to check', () => {
    expect(entries.length).toBeGreaterThan(5);
  });

  it.each(entries)('%j points at an existing docs page', (_key, help) => {
    const m = /^\/docs(?:\/([a-z0-9-]+))?(?:#[a-z0-9-]+)?$/.exec(help.docPath);
    expect(m, `${help.docPath} must be /docs/<slug>[#anchor]`).not.toBeNull();
    const slug = m![1] ?? 'index';
    expect(slugs.has(slug), `${help.docPath}: "${slug}" is not in the docs manifest`).toBe(true);
  });
});
