import { test, expect, type Page } from '@playwright/test';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join } from 'node:path';

/**
 * WHEEL CONTRACT 7, PLAYED ON THE SHIPPING PAGES.
 *
 * A sealed game is drawn, paid and closed in the transaction that starts it, and
 * the page plays the receipt out. So one press is the whole game: the exits are
 * held until it has been shown, a lost answer is sent again and answered by the
 * same receipt, and a refusal lets the player go. Only the database is replaced
 * (tests/e2e/helpers/diamond-spins-contract-7-fixture.mjs).
 *
 * Set C7_SCREENS to a folder to keep a picture of every step.
 */
test.use({ storageState: { cookies: [], origins: [] } });
const TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.json': 'application/json',
  '.glb': 'model/gltf-binary',
};
const RECORDED = JSON.parse(readFileSync('tests/fixtures/diamond-spins-contract-7.json', 'utf8'));
const awardOf = (play: string): string => RECORDED[`quote_${play}`].award.id;
const SCREENS = process.env.C7_SCREENS;
const SIZES = [
  ['phone', 390, 844],
  ['desktop', 1280, 900],
] as const;

// A software WebGL page can take 30 s to draw its first frame, and tests here wait up to 60 s for
// a game to end. The limit for a test is longer than any wait inside it.
test.describe.configure({ timeout: 120_000 });

async function open(page: Page, path: string, cfg: Record<string, unknown> = {}) {
  const { contract7Fixture } = await import('../helpers/diamond-spins-contract-7-fixture.mjs');
  const bundle = await contract7Fixture();
  await page.unrouteAll({ behavior: 'ignoreErrors' });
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
  await page.goto(
    `https://spins.local/app.html?path=${encodeURIComponent(path)}&cfg=${encodeURIComponent(JSON.stringify(cfg))}`
  );
}
const shot = async (page: Page, name: string, fullPage = false) => {
  if (SCREENS) await page.screenshot({ path: join(SCREENS, `${name}.png`), fullPage });
};
const c7 = (page: Page) =>
  page.evaluate(() => {
    const s = (window as unknown as { __c7: { opened: number; sent: string[]; toasts: string[] } })
      .__c7;
    return { opened: s.opened, sent: s.sent, toasts: s.toasts };
  });
const ASK = 'Play Your Bonus Game To Continue.';
const routeOf = (page: Page) => page.evaluate(() => document.documentElement.dataset.route);
const leave = (page: Page, to: string) =>
  page.evaluate((x) => (window as unknown as { __leave(t: string): void }).__leave(x), to);

/** What each recorded game paid, and the most it was sealed at, by the state of the pool. */
const PATHS = {
  crash: ['crash', 'Launch'],
  crossing: ['crossing', 'Start Crossing'],
  mines: ['mines', 'Open The Board'],
} as const;
const recorded = (play: string) => RECORDED[`play_${play}`];
const paidBy = (play: string): number =>
  recorded(play).outcome?.payout_chips ?? recorded(play).payout_chips;
const topOf = (play: string) =>
  `${Math.floor(RECORDED[`quote_${play}`].award.cap_cents / 10) / 10}x`;
const GAMES = (['', '_typical', '_empty'] as const).flatMap((pool) =>
  (Object.keys(PATHS) as (keyof typeof PATHS)[]).map((game) => ({
    play: `${game}${pool}`,
    path: PATHS[game][0],
    start: PATHS[game][1],
    chips: String(paidBy(`${game}${pool}`)),
    top: topOf(`${game}${pool}`),
  }))
);

test('the help panel reads at its own size on a wide screen', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  for (const g of [
    { path: 'crossing', play: 'crossing' },
    { path: 'mines', play: 'mines' },
    { path: 'crash', play: 'crash' },
    { path: 'plinko', play: 'plinko' },
  ]) {
    await open(page, `/clubs/fixture/${g.path}?wheelAward=${awardOf(g.play)}`, { play: g.play });
    await page.getByRole('button', { name: 'Page Help' }).click({ timeout: 30_000 });
    const copy = page.locator('.ca-tutorial-popup__details .sc-copy');
    await expect(copy.first()).toBeAttached();
    await page
      .locator('.ca-tutorial-popup__details details')
      .evaluateAll((all) => all.forEach((d) => ((d as HTMLDetailsElement).open = true)));
    expect(
      await copy.evaluateAll((all) => all.map((e) => getComputedStyle(e).fontSize)),
      g.path
    ).toEqual(Array(await copy.count()).fill('13px'));
    await page.waitForTimeout(600);
    await shot(page, `desktop-${g.path}-help`);
  }
});

for (const [size, width, height] of SIZES) {
  test.describe(size, () => {
    test.use({ viewport: { width, height } });

    for (const g of GAMES)
      test(`${g.play} is one press, held until it has been shown, and pays its receipt`, async ({
        page,
      }) => {
        await open(page, `/clubs/fixture/${g.path}?wheelAward=${awardOf(g.play)}`, {
          play: g.play,
        });
        const start = page.getByRole('button', { name: g.start, exact: true });
        await expect(start).toBeEnabled({ timeout: 30_000 });
        await expect(page.locator('[data-sealed-promise]')).toHaveText(`Pays 1.5x Up To ${g.top}`);
        await expect(page.getByRole('button', { name: /Book The Win|Cash Out/ })).toHaveCount(0);
        // No lit face of the dashboard is empty, and nothing says the game is worth zero.
        const bays = page.locator('[data-game-actions] dl > div');
        const middle = { crossing: /^Street0 Of \d+$/, crash: /^ClimbReady$/ }[g.path];
        await expect(bays).toHaveCount(middle ? 5 : 4);
        if (middle) {
          await expect(bays.nth(4)).toHaveText(middle);
          const [bay, press] = [await bays.nth(4).boundingBox(), await start.boundingBox()];
          expect(bay!.y + bay!.height).toBeLessThanOrEqual(press!.y + 2);
        } else {
          await expect(page.getByText('Pays At Least (1.50x)')).toBeVisible();
          await expect(page.getByText(/Total Profit/)).toHaveCount(0);
        }
        await page.waitForTimeout(1200);
        await shot(page, `${size}-${g.play}-1-ready`);
        await leave(page, '/clubs/fixture/diamond-games');
        await expect(page.getByText(ASK)).toBeVisible();
        expect(await routeOf(page)).toBe(`/clubs/fixture/${g.path}`);
        await start.click();
        // Held from the press on. Read on the long games only: a three-street game can be over
        // before a busy machine has asked.
        if (!g.play.includes('_')) {
          await page.waitForTimeout(700);
          await leave(page, '/clubs/fixture/diamond-games');
          await page.waitForTimeout(150);
          expect(await routeOf(page)).toBe(`/clubs/fixture/${g.path}`);
          // The press is made: the page keeps its promise on screen and asks for nothing.
          await expect(page.getByText(ASK)).toHaveCount(0);
          await expect(page.locator('[data-sealed-promise]')).toBeVisible();
          await expect(page.getByRole('dialog')).toHaveCount(0);
        }
        await page.waitForTimeout(g.path === 'crash' ? 5300 : g.play.includes('_') ? 1900 : 4500);
        await shot(page, `${size}-${g.play}-2-playing`);
        // One frame, two readouts, one street: the dashboard never trails the scene.
        if (g.path === 'crossing') {
          const [said, bay] = await page.evaluate(() => [
            document.querySelector('[data-phase] > div')?.textContent ?? '',
            document.querySelectorAll('[data-game-actions] dl > div')[4]?.textContent ?? '',
          ]);
          const street = /Street (\d+)/.exec(said)?.[1] ?? '0';
          expect(bay, said).toMatch(new RegExp(`^Street${street} Of `));
        }
        const receipt = page.getByRole('dialog');
        await expect(receipt).toBeVisible({ timeout: 40_000 });
        // Read before the pictures: the receipt goes back to the wheel by itself.
        if (g.path === 'crossing') await expect(bays.nth(4)).toHaveText(/^Street[1-9]\d* Of \d+$/);
        if (g.path === 'crash') await expect(bays.nth(4)).toHaveText(/^Climb\d+\.\d\dx$/);
        await expect(receipt).toContainText(g.chips);
        await page.waitForTimeout(900);
        await shot(page, `${size}-${g.play}-3-paid`);
        const seen = await c7(page);
        expect(seen.opened).toBe(1);
        expect(seen.sent.some((n) => /crash_settle|crash_start|choice_act/.test(n))).toBe(false);
      });

    for (const play of ['plinko', 'plinko_typical', 'plinko_empty'])
      test(`${play} drops on its sealed board and pays at least 1.5x`, async ({ page }) => {
        await open(page, `/clubs/fixture/plinko?wheelAward=${awardOf(play)}`, { play });
        await page
          .getByRole('button', { name: '10 Diamonds Per Drop, 10 Drops' })
          .click({ timeout: 30_000 });
        await page.waitForTimeout(1200);
        await shot(page, `${size}-${play}-1-ready`);
        await page.getByRole('button', { name: 'Drop All' }).click();
        await page.waitForTimeout(1800);
        await shot(page, `${size}-${play}-2-playing`);
        await expect(page.getByRole('dialog')).toBeVisible({ timeout: 60_000 });
        await page.waitForTimeout(900);
        await shot(page, `${size}-${play}-3-paid`);
        expect((await c7(page)).opened).toBe(1);
      });

    test('the wheel takes even entries, promises 50x only when it is true, and shows no odds', async ({
      page,
    }) => {
      await open(page, '/clubs/fixture/wheel', { spin: 'spin_mines' });
      await expect(page.locator('[data-headline]')).toHaveText('Bonus Games Pay Up To 50x', {
        timeout: 30_000,
      });
      await expect(page.getByRole('button', { name: '20', exact: true })).toBeVisible();
      await expect(page.getByRole('button', { name: '25', exact: true })).toHaveCount(0);
      await page.waitForTimeout(1500);
      await shot(page, `${size}-wheel-1-ready`);
      const words = await page.locator('body').innerText();
      expect(words).not.toMatch(/\d+(\.\d+)?%|probab|\bodds\b/i);
      await page.getByRole('button', { name: /^Spin/ }).last().click();
      await expect(page.getByRole('button', { name: 'Play Game' })).toBeVisible({
        timeout: 40_000,
      });
      await page.waitForTimeout(900);
      await shot(page, `${size}-wheel-2-won`);
      expect((await c7(page)).sent).toContain('fn_wheel_spin_v7');
      await open(page, '/clubs/fixture/wheel', { pool: 'empty', entry: 25 });
      await expect(page.getByRole('button', { name: '20', exact: true })).toBeVisible({
        timeout: 30_000,
      });
      await expect(page.locator('[data-headline]')).toHaveCount(0);
      // A saved 25 is the 20 button now, never the dearer one above it.
      await expect(page.getByRole('button', { name: '20', exact: true })).toHaveAttribute(
        'aria-pressed',
        'true'
      );
      await page.waitForTimeout(1500);
      await shot(page, `${size}-wheel-empty-pool-20-entry`);
    });

    test('the floor names a big win', async ({ page }) => {
      await open(page, '/clubs/fixture/diamond-games');
      const big = page.getByText('Big Win', { exact: true });
      await expect(big.first()).toBeVisible({ timeout: 30_000 });
      await big.first().scrollIntoViewIfNeeded();
      await page.waitForTimeout(800);
      if (SCREENS) await page.setViewportSize({ width, height: 1800 });
      await page.waitForTimeout(300);
      await shot(page, `${size}-floor`);
    });

    test('before the switch the operator page is what it was', async ({ page }) => {
      await open(page, '/clubs/fixture/wheel-operations', { contract: 6 });
      await expect(page.getByRole('heading', { name: 'The Promo Wallet' })).toBeVisible({
        timeout: 30_000,
      });
      await expect(page.locator('[data-spin-returns]')).toHaveCount(0);
      await expect(page.getByLabel(/Horse Limit/)).toHaveCount(0);
    });

    test('an owner reads what each game collected and paid, and sets the horse limit', async ({
      page,
    }) => {
      await open(page, '/clubs/fixture/wheel-operations');
      const panel = page.locator('[data-spin-returns]');
      await expect(panel).toBeVisible({ timeout: 30_000 });
      await expect(panel.getByRole('table', { name: 'Returns By Game' })).toContainText(
        'Donkey Cross'
      );
      await page.waitForTimeout(500);
      // A window as tall as the page, so the fixed header never lies over the panel.
      if (SCREENS) await page.setViewportSize({ width, height: 5400 });
      if (SCREENS) await panel.screenshot({ path: join(SCREENS, `${size}-returns-paid.png`) });
      if (SCREENS)
        await page
          .getByRole('region', { name: /The Prize Pool/ })
          .screenshot({ path: join(SCREENS, `${size}-returns-pool.png`) });
      await panel.getByRole('button', { name: 'Horses' }).click();
      await panel.getByRole('button', { name: 'Mines' }).click();
      await expect(panel.getByRole('table', { name: 'Diamond Mines, Day By Day' })).toBeVisible();
      if (SCREENS) await panel.screenshot({ path: join(SCREENS, `${size}-returns-horses.png`) });
      const cap = page.getByLabel(/Horse Limit/);
      await cap.fill('200');
      await page.getByRole('button', { name: 'Save The Horse Limit' }).click();
      await expect
        .poll(async () => (await c7(page)).toasts)
        .toContain('success: The Horse Limit Is Saved');
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth
        )
      ).toBeLessThanOrEqual(0);
    });
  });
}

test.describe('when something fails', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('a start whose answer is lost twice is one round, and plays itself', async ({ page }) => {
    await open(page, `/clubs/fixture/mines?wheelAward=${awardOf('mines')}`, {
      play: 'mines',
      loseStarts: 2,
    });
    await page.getByRole('button', { name: 'Open The Board', exact: true }).click({
      timeout: 30_000,
    });
    await expect(page.getByRole('dialog')).toBeVisible({ timeout: 60_000 });
    const seen = await c7(page);
    expect(seen.opened).toBe(1);
    expect(seen.sent.filter((n) => n === 'fn_wheel_bonus_start').length).toBe(3);
  });

  test('a ticket that is not dealt is dealt again, with nothing to press', async ({ page }) => {
    await open(page, `/clubs/fixture/crash?wheelAward=${awardOf('crash')}`, {
      play: 'crash',
      loseCommits: 2,
    });
    await expect(page.getByRole('button', { name: 'Launch', exact: true })).toBeEnabled({
      timeout: 30_000,
    });
  });

  test('a refused start says why, keeps the game, and lets the player go', async ({ page }) => {
    await open(page, `/clubs/fixture/crossing?wheelAward=${awardOf('crossing')}`, {
      play: 'crossing',
      refuse: 'The Club Is Topping Up Its Prize Wallet. Your Game Is Saved',
    });
    await page.getByRole('button', { name: 'Start Crossing', exact: true }).click({
      timeout: 30_000,
    });
    await expect(page.locator('[data-game-standing]')).toContainText(
      'The Club Is Topping Up Its Prize Wallet'
    );
    await shot(page, 'phone-crossing-refused');
    await leave(page, '/clubs/fixture/diamond-games');
    await expect.poll(() => routeOf(page)).toBe('/clubs/fixture/diamond-games');
  });
});

/* THE WAY BACK. If the release is ever returned to contract 6, its answers carry no odds
   either, so the real pages have to open the wheel, take the spin and play the game it wins
   from exactly what the rolled back functions answered (recorded by the SQL proof diamond-spins-send-no-odds). */
/* And from what they answer once an older round also says what the server checked
   (20261224210457): the page holds no price of either game, before it or after. */
for (const [game, first, checked] of [
  ['mines', 'Tile 1', false],
  ['crossing', /^(Start|Cross Street 1)/, false],
  ['mines', 'Tile 1', true],
  ['crossing', /^(Start|Cross Street 1)/, true],
] as const)
  test(`after the way back to contract 6 a player spins, wins ${game}, plays it and is paid${checked ? ', with the round checked by the server' : ''}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await open(page, '/clubs/fixture/wheel', { wayBack: game, checked });
    const spin = page.getByRole('button', { name: /^Spin/ }).first();
    await expect(spin).toBeEnabled({ timeout: 30_000 });
    await spin.click();
    const play = page.getByRole('button', { name: /^Play / }).first();
    await expect(play).toBeEnabled({ timeout: 60_000 });
    await shot(page, `way-back-${game}-won`);
    await play.click();
    await expect.poll(() => routeOf(page)).toContain(`/${game}`);
    const move = page
      .getByRole('button', { name: first, exact: typeof first === 'string' })
      .first();
    await expect(move).toBeEnabled({ timeout: 30_000 });
    await move.click();
    const book = page.getByRole('button', { name: /^Book The Win For 1\.55 Chips/ });
    await expect(book).toBeEnabled({ timeout: 30_000 });
    await shot(page, `way-back-${game}-playing`);
    await book.click();
    // The receipt is shown as soon as it lands, and the wheel follows it by itself.
    await expect(page.getByText(/1\.55/).filter({ visible: true }).first()).toBeVisible();
    await shot(page, `way-back-${game}-paid`);
    await expect
      .poll(async () => (await c7(page)).sent.filter((n) => n === 'fn_choice_act').length)
      .toBe(2);
    expect((await c7(page)).opened).toBe(1);
    await expect.poll(() => routeOf(page), { timeout: 30_000 }).toContain('/wheel');
  });
