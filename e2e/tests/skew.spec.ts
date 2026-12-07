import { test, expect, type Page } from '@playwright/test';

/**
 * Version skew (docs/ops/next-skew-protection.md): a tab opened before a release asks for
 * a /_next/static chunk the server does not have. The page must recover by itself (one
 * reload of the same URL) and never show "Something went wrong" or a login wall; with
 * unsaved input it must not reload but show the "new version" banner.
 *
 * No account needed. Against an environment that does not have the skew guard yet
 * (no /api/version), the spec skips itself.
 *
 *   E2E_BASE_URL=https://<preview> npx playwright test --project skew
 */

const RELOAD_KEY = 'basefyio:skew-reload';

async function requireSkewGuard(page: Page) {
  const res = await page.request.get('/api/version');
  test.skip(!res.ok(), '/api/version is missing: this build has no skew protection yet');
  const body = await res.json();
  expect(typeof body.buildId).toBe('string');
}

/** Counts full page loads (a reload is one more). */
function countLoads(page: Page) {
  const counter = { loads: 0 };
  page.on('load', () => {
    counter.loads += 1;
  });
  return counter;
}

async function expectNoErrorWall(page: Page) {
  await expect(page.getByText('Something went wrong')).toHaveCount(0);
  await expect(page).not.toHaveURL(/\/login\?.*expired/);
}

test.describe('version skew recovery', () => {
  test.beforeEach(async ({ page }) => {
    await requireSkewGuard(page);
  });

  test('a chunk from another release that 404s reloads the page once, keeping the URL', async ({ page }) => {
    const counter = countLoads(page);
    await page.goto('/login?skewtest=1#section');
    await expect(page.locator('input[type="email"]').first()).toBeVisible();
    await page.evaluate((key) => sessionStorage.removeItem(key), RELOAD_KEY);
    const before = counter.loads;

    // A lazily imported chunk the server no longer has, the way an old tab asks for one.
    const reloaded = page.waitForEvent('load');
    await page.evaluate(() => {
      void import(`/_next/static/chunks/skew-test-${Date.now()}.js`);
    });
    await reloaded;

    expect(counter.loads).toBe(before + 1);
    await expect(page).toHaveURL(/\/login\?skewtest=1#section$/);
    await expect(page.locator('input[type="email"]').first()).toBeVisible();
    await expectNoErrorWall(page);
    const mark = await page.evaluate((key) => sessionStorage.getItem(key), RELOAD_KEY);
    expect(mark).toBeTruthy();

    // A second failure on the same build does not loop: the banner offers the reload.
    await page.evaluate(() => {
      const s = document.createElement('script');
      s.src = `/_next/static/chunks/skew-test-again-${Date.now()}.js`;
      document.head.appendChild(s);
    });
    await expect(page.getByTestId('new-version-banner')).toBeVisible();
    await page.waitForTimeout(1500);
    expect(counter.loads).toBe(before + 1);
  });

  test('a client navigation whose chunk is missing still lands on the page', async ({ page }) => {
    await page.goto('/login');
    await expect(page.locator('input[type="email"]').first()).toBeVisible();
    await page.evaluate((key) => sessionStorage.removeItem(key), RELOAD_KEY);

    // From here on, the first JS chunk the page asks for answers 404 once, as a new
    // image without the old build's chunks would.
    let blocked = '';
    await page.route('**/_next/static/chunks/**/*.js', async (route) => {
      if (!blocked) {
        blocked = route.request().url();
        await route.fulfill({ status: 404, contentType: 'text/plain', body: 'Not Found' });
        return;
      }
      await route.continue();
    });

    await page.getByRole('link', { name: /forgot password/i }).click();
    await expect(page).toHaveURL(/\/forgot-password/, { timeout: 20_000 });
    await expect(page.locator('input[type="email"]').first()).toBeVisible();
    await expectNoErrorWall(page);
    test.info().annotations.push({
      type: 'blocked chunk',
      description: blocked || 'none: the route was already loaded, nothing to block',
    });
  });

  test('with unsaved input it shows the banner instead of reloading', async ({ page }) => {
    const counter = countLoads(page);
    await page.goto('/login');
    const email = page.locator('input[type="email"]').first();
    await expect(email).toBeVisible();
    await page.evaluate((key) => sessionStorage.removeItem(key), RELOAD_KEY);
    await email.fill('someone@example.com');
    const before = counter.loads;

    await page.evaluate(() => {
      void import(`/_next/static/chunks/skew-test-dirty-${Date.now()}.js`);
    });

    await expect(page.getByTestId('new-version-banner')).toBeVisible();
    await page.waitForTimeout(1500);
    expect(counter.loads).toBe(before);
    await expect(email).toHaveValue('someone@example.com');
  });
});
