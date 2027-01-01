import { expect, test, type Page } from '@playwright/test';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join } from 'node:path';

/**
 * CHIPS FOLLOW THE DIAMONDS THAT PAID FOR THEM (Ruling 27), on the shipping page.
 *
 * The player reads the split before the spin and again on the result, and both are
 * the server's figures. Only the database is replaced (diamond-spins-contract-7-fixture).
 * Set SPLIT_SCREENS to a folder to keep a picture of every step.
 */
test.use({ storageState: { cookies: [], origins: [] } });
test.describe.configure({ timeout: 120_000 });
const TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
};
const SCREENS = process.env.SPLIT_SCREENS;

async function open(page: Page, split: [number, number], before27 = false) {
  const { contract7Fixture } = await import('../helpers/diamond-spins-contract-7-fixture.mjs');
  const bundle = await contract7Fixture();
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.hostname !== 'spins.local') return route.abort();
    if (url.pathname === '/app.html')
      return route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/app.css"></head><body style="margin:0;background:#000"><div id="root"></div><script src="/app.js"></script></body></html>',
      });
    if (url.pathname === '/app.css')
      return route.fulfill({ contentType: 'text/css', body: bundle.css });
    if (url.pathname === '/app.js')
      return route.fulfill({ contentType: 'text/javascript', body: bundle.javascript });
    const file = join('public', decodeURIComponent(url.pathname));
    if (existsSync(file) && statSync(file).isFile())
      return route.fulfill({
        path: file,
        contentType: TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream',
      });
    return route.fulfill({ status: 404, body: '' });
  });
  const cfg = encodeURIComponent(JSON.stringify({ spin: 'spin_chips', split, before27 }));
  await page.goto(`https://spins.local/app.html?path=/clubs/fixture/wheel&cfg=${cfg}`);
}

const CASES = [
  ['purchased', [1500, 0], 'Chip Prizes Pay Regular Chips', '15 Regular Chips'],
  [
    'mixed',
    [1000, 500],
    'Chip Prizes Pay 66.6% Regular Chips, 33.4% Promo Chips',
    '10 Regular Chips And 5 Promo Chips',
  ],
  ['reward', [0, 1500], 'Chip Prizes Pay Promo Chips (4x Play-Through)', '15 Promo Chips'],
] as const;

for (const [size, width, height] of [
  ['phone', 390, 844],
  ['desktop', 1280, 900],
] as const)
  for (const [name, split, before, after] of CASES)
    test(`${size}: a ${name} spin says its split before it and on its result`, async ({ page }) => {
      const shot = async (step: string) => {
        if (SCREENS) await page.screenshot({ path: join(SCREENS, `${size}-${name}-${step}.png`) });
      };
      await page.setViewportSize({ width, height });
      await open(page, [...split] as [number, number]);
      await expect(page.locator('[data-spin-pays]')).toHaveText(before, { timeout: 40_000 });
      const spin = page.getByRole('button', { name: 'Spin 1,500', exact: true });
      await expect(spin).toBeEnabled({ timeout: 30_000 });
      await page.waitForLoadState('networkidle');
      await page.waitForTimeout(1500);
      await shot('1-before');
      await page.getByRole('button', { name: 'Prizes & More' }).click();
      const line = page.getByTestId('diamond-spin-split');
      await line.scrollIntoViewIfNeeded();
      await expect(line).toHaveText(
        name === 'mixed'
          ? 'A 15 Chip Prize On This Spin Pays 10 Regular Chips And 5 Promo Chips.'
          : 'Purchased Diamonds Win Regular Chips. Reward Diamonds Win Promo Chips With A 4x Play-Through.'
      );
      await page.waitForTimeout(400);
      await shot('2-before-details');
      await page.keyboard.press('Escape');
      await spin.click();
      await expect(page.locator('[role="dialog"]').getByText(`${after}.`)).toBeVisible({
        timeout: 60_000,
      });
      // The split is a line under the prize, never its rival.
      const fontSize = (selector: string) =>
        page
          .locator(`[role="dialog"] ${selector}`)
          .first()
          .evaluate((node) => parseFloat(getComputedStyle(node).fontSize));
      expect(await fontSize('[role="status"]')).toBeLessThan((await fontSize('h2')) * 0.6);
      await page.waitForTimeout(700);
      await shot('3-result');
      await page.keyboard.press('Escape');
      await expect(page.locator('[data-prize-split]')).toHaveText(after, { timeout: 20_000 });
      await page.waitForTimeout(400);
      await shot('4-after');
    });

// The page and the server are released on their own clocks. A server that has not taken the
// ruling up yet pays a mixed spin in one kind, and then the page names that kind and no share.
for (const [split, kind, paid] of [
  [[1000, 500], 'Regular Chips', 'Paid Into Regular Chips'],
  [[500, 1000], 'Promo Chips (4x Play-Through)', 'Paid Into Promo Chips (4x Play-Through)'],
] as const)
  test(`on a server from before the ruling, ${split.join(' and ')} pays one kind`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await open(page, [...split] as [number, number], true);
    await expect(page.locator('[data-spin-pays]')).toHaveText(`Chip Prizes Pay ${kind}`, {
      timeout: 40_000,
    });
    await page.getByRole('button', { name: 'Spin 1,500', exact: true }).click();
    await expect(
      page.locator('[role="dialog"]').getByText('Paid To Your Club Balance.')
    ).toBeVisible({ timeout: 60_000 });
    await page.keyboard.press('Escape');
    await expect(page.locator('[data-prize-split]')).toHaveCount(0);
    await page.getByRole('button', { name: 'Prizes & More' }).click();
    await expect(page.getByText(paid).first()).toBeAttached();
  });
