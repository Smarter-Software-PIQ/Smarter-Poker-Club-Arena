import { expect, test } from '@playwright/test';
import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';

/**
 * THE SLOT BESIDE A TITLE ALWAYS SAYS SOMETHING, AND NO VERDICT IS GREEN.
 *
 * The painted head has a slot for one word. "Check Any Spin" and "History" passed none, so an
 * empty plate stood beside each title and read as a broken button. Dan, 2026-12-31: no green
 * anywhere, so a spin that checks out is said in blue.
 * Set SLOT_SCREENS to a folder to keep a picture of each step.
 */
test.use({ storageState: { cookies: [], origins: [] } });
test.describe.configure({ timeout: 120_000 });
const SCREENS = process.env.SLOT_SCREENS;

for (const [size, width, height] of [
  ['phone', 390, 844],
  ['desktop', 1280, 900],
] as const)
  test(`${size}: the fairness panel says Sealed, then Verified, in blue`, async ({ page }) => {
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
      if (existsSync(file) && statSync(file).isFile()) return route.fulfill({ path: file });
      return route.fulfill({ status: 404, body: '' });
    });
    await page.setViewportSize({ width, height });
    const cfg = encodeURIComponent(JSON.stringify({ spin: 'spin_chips', entry: 100, proof: true }));
    await page.goto(`https://spins.local/app.html?path=/clubs/fixture/wheel&cfg=${cfg}`);

    const panel = page.locator('.sc', { has: page.getByText('Check Any Spin', { exact: true }) });
    const shot = async (step: string) => {
      await page.waitForLoadState('networkidle');
      await page.waitForTimeout(500);
      if (SCREENS) await page.screenshot({ path: join(SCREENS, `${size}-${step}.png`) });
    };
    const spin = page.getByRole('button', { name: /^Spin \d+$/ }).first();
    await expect(spin).toBeEnabled({ timeout: 40_000 });
    await page.getByRole('button', { name: 'Prizes & More' }).click();
    await panel.last().scrollIntoViewIfNeeded();
    await panel.last().evaluate((node) => node.scrollIntoView({ block: 'start' }));
    await shot('1-sealed');
    await expect.soft(panel.last().locator('.sc__pill')).toHaveText('Sealed');

    await page.keyboard.press('Escape');
    await spin.click();
    await page.getByRole('button', { name: 'Continue' }).click({ timeout: 60_000 });
    await page.getByRole('button', { name: 'Prizes & More' }).click();
    await page.getByRole('button', { name: 'Verify Spin' }).click();
    const verdict = page.getByText(/^(Verified: The Hash|Mismatch: Hash)/);
    await expect(verdict).toBeVisible({ timeout: 20_000 });
    await verdict.evaluate((node) => node.scrollIntoView({ block: 'center' }));
    await shot('3-verdict');
    await panel.last().evaluate((node) => node.scrollIntoView({ block: 'start' }));
    await shot('2-checked');
    await expect(verdict).toHaveText(/^Verified/);
    await expect.soft(panel.last().locator('.sc__pill')).toHaveText('Verified');
    const [r, g, b] = await verdict.evaluate((node) =>
      (getComputedStyle(node).webkitTextFillColor.match(/\d+/g) ?? []).map(Number)
    );
    expect.soft(g > r && g > b, `rgb(${r}, ${g}, ${b}) is green`).toBe(false);

    for (const [title, word] of [
      ['Recent Wins', 'Latest'],
      ['Replay Summary', 'Replays'],
      ['History', 'Saved'],
    ] as const) {
      const card = page.locator('.sc', { has: page.getByText(title, { exact: true }) }).last();
      await card.evaluate((node) => node.scrollIntoView({ block: 'start' }));
      await expect.soft(card.locator('.sc__pill')).toHaveText(word);
    }
    await shot('4-history');
  });
