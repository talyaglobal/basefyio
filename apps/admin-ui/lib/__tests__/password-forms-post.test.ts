import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// A form sent before the page has hydrated goes the browser's own way. Without method="post" that is a
// GET, which puts the password into the address bar, the history and the server's access log.
const PAGES = [
  'app/login/page.tsx',
  'app/signup/page.tsx',
  'app/reset-password/page.tsx',
  'app/set-new-password/page.tsx',
  'app/cli-authorize/cli-password-confirm.tsx',
  'app/mobile-authorize/confirm-step.tsx',
];

describe('password forms', () => {
  it.each(PAGES)('%s posts if it is sent before hydration', (page) => {
    const forms = readFileSync(resolve(__dirname, '../..', page), 'utf8').match(/<form\b[^>]*/g) ?? [];
    expect(forms.length).toBeGreaterThan(0);
    for (const form of forms) expect(form).toContain('method="post"');
  });
});
