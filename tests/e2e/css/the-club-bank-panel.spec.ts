/**
 * EMPTY THE CLUB BANK AND THE SPINS WALLET, on the real Club Settings page, on a phone and a desktop.
 * The owner sees every amount and the cost before a control appears, nothing runs off the screen, and
 * no word is green or yellow (Dan, 2026-12-17 and 2026-12-31).
 * Set BANK_SCREENS to a folder to keep the pictures.
 */
import { expect, test, type Page } from '@playwright/test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const SHOTS = process.env.BANK_SCREENS;

async function open(page: Page, query: string) {
  const { clubBankFixture } = await import('../helpers/club-bank-fixture.mjs');
  const bundle = await clubBankFixture();
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.hostname !== 'bank.local') return route.abort();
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
    return existsSync(file) ? route.fulfill({ body: readFileSync(file) }) : route.abort();
  });
  await page.goto(`http://bank.local/app.html?${query}`);
}

/** Every word's ink in a panel that is greener, or yellower, than it is anything else. */
const wrongInk = (page: Page, panel: string) =>
  page.locator(panel).evaluate((root) =>
    [root, ...root.querySelectorAll('*')]
      .filter((node) => [...node.childNodes].some((n) => n.nodeType === 3 && n.textContent?.trim()))
      .map(
        (node) => [node.textContent?.trim(), getComputedStyle(node).webkitTextFillColor] as const
      )
      .filter(([, ink]) => {
        const [r, g, b] = (ink.match(/\d+/g) ?? []).map(Number);
        return (g > r + 20 && g > b + 20) || (r > b + 60 && g > b + 60);
      })
  );

for (const [size, width, height] of [
  ['phone', 393, 852],
  ['desktop', 1280, 900],
] as const) {
  test(`${size}: the owner reads what it costs, types the name, and the bank is empty`, async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width, height });
    const shot = async (panel: string, name: string) => {
      if (SHOTS) await page.locator(panel).screenshot({ path: join(SHOTS, `${size}-${name}.png`) });
    };
    await open(page, 'bank=fresh&spins=on');
    const bank = page.locator('.club-bank');
    await expect(bank).toContainText('100,000.00');
    await expect(bank).toContainText('They Are Gone For Good.');
    await expect(bank.locator('dd')).toHaveText(['99,700.00', '200.00', '100.00']);
    await bank.evaluate((node) => node.scrollIntoView({ block: 'center' }));
    expect(await wrongInk(page, '.club-bank')).toEqual([]);
    expect(await wrongInk(page, '.sap')).toEqual([]);
    await expect(page.locator('.sap')).toContainText(
      'And Goes To The Club Bank When You Turn Spins Off'
    );
    if (SHOTS) await page.screenshot({ path: join(SHOTS, `${size}-0-on-the-page.png`) });
    await shot('.club-bank', '1-what-it-holds');
    await shot('.sap', '5-spins-on');

    await bank.getByRole('button', { name: 'Empty The Club Bank' }).click();
    const final = bank.getByRole('button', { name: 'Empty It For Good' });
    await expect(final).toBeDisabled();
    await bank.getByRole('textbox').fill('River');
    await expect(final).toBeDisabled();
    await bank.getByRole('textbox').fill('River Club');
    await expect(final).toBeEnabled();
    expect(await wrongInk(page, '.club-bank')).toEqual([]);
    await shot('.club-bank', '2-confirm');
    await final.click();
    await expect(bank).toContainText('This Club Is Empty');
    await expect(bank.getByRole('button')).toHaveCount(0);
    await shot('.club-bank', '3-empty');
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)
    ).toBeLessThanOrEqual(0);

    await open(page, 'bank=waiting&spins=off');
    await expect(bank).toContainText('Claim Them Back To The Club Bank First.');
    await expect(bank.getByRole('button')).toHaveCount(0);
    await expect(page.locator('.sap')).toContainText('Turning Spins Off Returns This Whole Wallet');
    await shot('.club-bank', '4-somebody-holds-chips');
    await shot('.sap', '6-spins-off');
  });
}
