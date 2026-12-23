import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Enter in the email or password field only submits a form that has a submit button. The sign-in
 * button was type="button" with its own onClick, so Enter did nothing. Source-level guard, since
 * the page needs a browser to render.
 */
describe('login form', () => {
  const src = readFileSync(join(__dirname, '../../app/login/page.tsx'), 'utf8');
  const form = src.slice(src.indexOf('<form method="post" onSubmit={handleSubmit}'), src.indexOf('</form>'));

  it('has a submit button and no second submit path on that button', () => {
    expect(form).toMatch(/<Button\s+type="submit"/);
    expect(form).not.toMatch(/void submitLogin\(\)/);
  });

  it('routes the form through the guarded handler', () => {
    expect(src).toMatch(/function handleSubmit[\s\S]*?submittingRef\.current[\s\S]*?void submitLogin\(\)/);
  });
});
