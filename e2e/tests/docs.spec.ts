import { test, expect, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

/**
 * The docs site in a real browser (docs plan §4.7): four widths, light and dark, six pages.
 * No account needed. Point it at a local `npm run dev` of apps/website, a preview or the live docs:
 *
 *   E2E_DOCS_URL=http://localhost:3103 npx playwright test --project docs
 *
 * Per page it asserts: nothing scrolls sideways; "On this page" exists at every width (a rail from
 * 1280px, a disclosure below); from 1024px exactly one sidebar row is filled while another is
 * hovered, and the current row is inside the visible sidebar; below 1024px the drawer opens, shows
 * the current page, closes on Escape and gives focus back; search opens with the keyboard and
 * answers. With SCREENSHOTS=1 (@screenshots) it also writes a picture of every combination to
 * e2e/screenshots/docs/ so a person can look at them.
 */
const BASE = process.env.E2E_DOCS_URL ?? '';
const PAGES = ['/docs', '/docs/connect', '/docs/api', '/docs/sdk', '/docs/functions-send-mail', '/docs/pricing-and-limits'];
const SIZES = [
  { width: 375, height: 812 },
  { width: 768, height: 1024 },
  { width: 1024, height: 768 },
  { width: 1280, height: 800 },
];
const THEMES = ['light', 'dark'] as const;
const SHOTS = join(__dirname, '..', 'screenshots', 'docs');

const filled = (color: string) => {
  const m = /rgba?\(([^)]+)\)/.exec(color);
  if (!m) return false;
  const parts = m[1].split(/[ ,/]+/).filter(Boolean);
  const alpha = parts.length > 3 ? Number(parts[3]) : 1;
  return alpha > 0;
};

// The docs are their own site: E2E_BASE_URL names the dashboard, so these run only when a docs site is named.
test.skip(!BASE, 'E2E_DOCS_URL is not set');

async function open(page: Page, path: string) {
  await page.goto(BASE + path, { waitUntil: 'domcontentloaded' });
  await expect(page.locator('h1').first()).toBeVisible({ timeout: 60_000 });
  // The dev server compiles on demand; wait until the client has hydrated the search button.
  await expect(page.getByRole('button', { name: /Search docs/ }).first()).toBeVisible();
  await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {});
}

for (const size of SIZES) {
  for (const theme of THEMES) {
    test.describe(`@screenshots docs at ${size.width}x${size.height}, ${theme}`, () => {
      test.use({ viewport: size, colorScheme: theme });

      for (const path of PAGES) {
        test(`${path}`, async ({ page }) => {
          await open(page, path);
          const wide = size.width >= 1024;
          const current = path === '/docs' ? '/docs' : path;

          // 1. Nothing scrolls sideways.
          const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
          expect(overflow, 'horizontal overflow').toBeLessThanOrEqual(0);

          // 2. "On this page" at every width.
          if (size.width >= 1280) {
            await expect(page.locator('aside[aria-labelledby="on-this-page"]')).toBeVisible();
          } else {
            await expect(page.getByText('On this page', { exact: false }).first()).toBeVisible();
            await expect(page.locator('aside[aria-labelledby="on-this-page"]')).toBeHidden();
          }

          if (wide) {
            // 3. One filled row while another is hovered; the current row is in view.
            const side = page.locator('aside[data-docs-scroll]').first();
            const links = side.locator('nav a');
            const currentLink = side.locator('nav a[aria-current="page"]');
            await expect(currentLink).toHaveCount(1);
            const box = await side.boundingBox();
            const cur = await currentLink.boundingBox();
            expect(box && cur, 'sidebar and current row have a box').toBeTruthy();
            expect(cur!.y, 'current row is below the top of the sidebar').toBeGreaterThanOrEqual(box!.y - 1);
            expect(cur!.y + cur!.height, 'current row is above the bottom of the sidebar').toBeLessThanOrEqual(box!.y + box!.height + 1);

            const other = links.filter({ hasNot: page.locator('[aria-current="page"]') }).first();
            await other.hover();
            const fills = await links.evaluateAll((els) => els.map((el) => getComputedStyle(el).backgroundColor));
            const count = fills.filter(filled).length;
            expect(count, `filled sidebar rows while hovering another (${fills.filter(filled).join(' | ')})`).toBe(1);
            const currentFill = await currentLink.evaluate((el) => getComputedStyle(el).backgroundColor);
            expect(filled(currentFill), 'the filled row is the current one').toBe(true);
            await page.mouse.move(size.width - 5, size.height - 5);
          } else {
            // 4. The drawer: opens, shows the current page, Escape closes it and focus returns.
            const trigger = page.getByRole('button', { name: 'Pages' });
            await trigger.click();
            const drawer = page.getByRole('dialog', { name: 'Documentation menu' });
            await expect(drawer).toBeVisible();
            const currentLink = drawer.locator('a[aria-current="page"]');
            await expect(currentLink).toHaveCount(1);
            await page.waitForTimeout(100);
            const vp = page.viewportSize()!;
            const box = await currentLink.boundingBox();
            expect(box!.y, 'current row is on screen').toBeGreaterThanOrEqual(0);
            expect(box!.y + box!.height, 'current row is on screen').toBeLessThanOrEqual(vp.height);
            if (process.env.SCREENSHOTS === '1') {
              mkdirSync(SHOTS, { recursive: true });
              await page.screenshot({ path: join(SHOTS, `${slug(path)}-${size.width}-${theme}-drawer.png`) });
            }
            await page.keyboard.press('Escape');
            await expect(drawer).toBeHidden();
            await expect(trigger).toBeFocused();
          }

          // 5. Search: keyboard open, results, Escape.
          await page.keyboard.press('ControlOrMeta+k');
          const dialog = page.getByRole('dialog', { name: 'Search the documentation' });
          await expect(dialog).toBeVisible();
          await dialog.getByRole('combobox').fill('connect');
          await expect(dialog.getByRole('option').first()).toBeVisible();
          expect(await dialog.getByRole('option').count()).toBeGreaterThan(0);
          await expect(dialog.getByRole('option').first().locator('a')).toHaveAttribute('href', /.+/);
          await page.keyboard.press('Escape');
          await expect(dialog).toBeHidden();

          if (process.env.SCREENSHOTS === '1') {
            mkdirSync(SHOTS, { recursive: true });
            await page.screenshot({ path: join(SHOTS, `${slug(path)}-${size.width}-${theme}.png`), fullPage: false });
          }
          void current;
        });
      }
    });
  }
}

test.describe('docs search', () => {
  test('a typo finds the page, and text inside a word does not match', async ({ page }) => {
    await open(page, '/docs');
    await page.keyboard.press('ControlOrMeta+k');
    const dialog = page.getByRole('dialog', { name: 'Search the documentation' });
    const box = dialog.getByRole('combobox');
    await box.fill('conection');
    await expect(dialog.getByText(/Showing results for/)).toBeVisible();
    await expect(dialog.getByRole('option').first()).toContainText(/connect/i);
    await box.fill('ssw');
    await expect(dialog.getByRole('option')).toHaveCount(0);
  });
});

function slug(path: string) {
  return path.replace(/[^a-z0-9]+/gi, '_').replace(/^_|_$/g, '') || 'home';
}
