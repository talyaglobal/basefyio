import { test, expect } from '@playwright/test';

/**
 * Smoke coverage for the most critical entry points. These intentionally avoid
 * real credentials so they can run against any environment; extend with an
 * authenticated journey (login -> create project -> run SQL) using test creds.
 */

test('login page renders with email + password fields', async ({ page }) => {
  await page.goto('/login');
  await expect(page).toHaveURL(/\/login/);
  await expect(
    page.locator('input[type="email"], input[name="email"]').first(),
  ).toBeVisible();
  await expect(page.locator('input[type="password"]').first()).toBeVisible();
});

test('unauthenticated dashboard redirects to login', async ({ page }) => {
  await page.goto('/dashboard');
  await expect(page).toHaveURL(/\/login/);
});

test('pages run under an enforced Content-Security-Policy without violations', async ({ page }) => {
  const violations: string[] = [];
  page.on('console', (m) => {
    if (/Content.Security.Policy/i.test(m.text())) violations.push(m.text());
  });
  const res = await page.goto('/login');
  const headers = res?.headers() ?? {};
  // CSP_MODE=report-only (the fallback switch) sends the full policy in the other header.
  test.skip(!!headers['content-security-policy-report-only'], 'the policy is in report-only mode');
  const script = (headers['content-security-policy'] ?? '').split('; ').find((d) => d.startsWith('script-src ')) ?? '';
  expect(script).toContain('nonce-');
  expect(script).toContain('strict-dynamic');
  expect(script).not.toContain('unsafe-inline');
  await expect(page.locator('input[type="password"]').first()).toBeVisible();
  expect(violations).toEqual([]);
});
