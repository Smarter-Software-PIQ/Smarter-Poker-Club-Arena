import { test, expect, type Page } from '@playwright/test';
import { existsSync, statSync } from 'node:fs';
import { extname, join } from 'node:path';

/**
 * DIAMOND SPINS: A WON GAME IS PLAYED, AND A GAME THAT FAILS MENDS ITSELF.
 *
 * Owner rulings, 2026-12-22, verbatim: "just don't give them the option to not
 * play, they have to play the game in order to leave the page, if the game
 * silently fails (it has done that for me before, it needs to self heal and
 * auto refresh)". And: "you don't need to show the odds of the game. thats
 * internal use only."
 *
 * This plays the journey a player plays, on the five shipping pages in their
 * real shell: the wheel holding a won game, Play Game, the game, a start whose
 * answer is lost twice on the way back (the server opened the round; the
 * browser never heard), the page mending itself, the round played to its
 * payout, and the receipt returning to the wheel. It is judged from both
 * sides: what the player can press, and what the server was asked to do
 * (exactly one round for the ticket, however many times it was sent).
 *
 * THE BACKEND IS LOCAL. tests/e2e/helpers/diamond-spins-journey-fixture.mjs
 * stands in for the database functions inside the page; no request leaves the
 * browser, so no wager can be placed. The services' own retry and verification
 * rules are pinned by the vitest files beside the pages.
 */
test.use({ storageState: { cookies: [], origins: [] } });

const AWARD = 'a0a0a0a0-0000-4000-8000-000000000001';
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
type Game = 'plinko' | 'crash' | 'crossing' | 'mines';
type Server = {
  calls: { start: number; roundsOpened: number; act: number; settle: number; toasts: string[] };
  spent: boolean;
  frozen: boolean;
  emit(): void;
};
declare global {
  interface Window {
    __spins: Server;
    __leave(to: string): void;
  }
}

/** The pages, their styles and their art, served from this checkout and nowhere else. */
async function openJourney(page: Page, path: string, cfg: Record<string, unknown>) {
  const { diamondSpinsJourneyFixture } =
    await import('../helpers/diamond-spins-journey-fixture.mjs');
  const bundle = await diamondSpinsJourneyFixture();
  const outside: string[] = [];
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.hostname !== 'spins.local') {
      outside.push(url.href);
      return route.abort();
    }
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
  return outside;
}
const routeOf = (page: Page) => page.evaluate(() => document.documentElement.dataset.route);
const server = (page: Page) =>
  page.evaluate(() => ({ ...window.__spins.calls, spent: window.__spins.spent }));
const standing = (page: Page) => page.locator('[data-game-standing]');
/** What a player presses to play each game to its payout. */
const PLAY: Record<Game, { start(page: Page): Promise<void>; finish(page: Page): Promise<void> }> =
  {
    plinko: {
      start: async (page) => {
        await page.getByRole('button', { name: '10 Diamonds Per Drop, 10 Drops' }).click();
        await page.getByRole('button', { name: 'Drop All' }).click();
      },
      finish: async () => {},
    },
    crash: {
      start: (page) => page.getByRole('button', { name: 'Start 100' }).click(),
      finish: async (page) => {
        const book = page.getByRole('button', { name: 'Book The Win' });
        await expect(book).toBeEnabled({ timeout: 20_000 });
        await book.click();
      },
    },
    crossing: {
      start: (page) => page.getByRole('button', { name: 'Start Round' }).click(),
      finish: async (page) => {
        await page.getByRole('button', { name: /^Cross Street 1/ }).click();
        const book = page.getByRole('button', { name: /^Book The Win For/ });
        await expect(book).toBeEnabled({ timeout: 20_000 });
        await book.click();
      },
    },
    mines: {
      start: (page) => page.getByRole('button', { name: 'Tile 1', exact: true }).click(),
      finish: async (page) => {
        const book = page.getByRole('button', { name: /^Book The Win For/ });
        await expect(book).toBeEnabled({ timeout: 20_000 });
        await book.click();
      },
    },
  };

test.describe('a won game is played before the player leaves', () => {
  test('the wheel holds a won game: no exit of its own, every other door is refused, Play Game is the way on', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const outside = await openJourney(page, '/clubs/fixture/wheel', { pending: 'plinko' });
    await expect(page.getByRole('button', { name: 'Play Game' })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText('You Have A Bonus Game To Play')).toBeVisible();
    // Its own details print no way out while the game is owed.
    await page.getByRole('button', { name: 'Prizes & More' }).click();
    await expect(page.getByRole('dialog', { name: 'Diamond Spins Details' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Daily Bonus Rewards' })).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'Earn Diamonds' })).toHaveCount(0);
    await page.keyboard.press('Escape');
    // Every other door is held: the player stays on the wheel and is told why.
    await page.evaluate(() => window.__leave('/clubs/fixture/diamond-games'));
    await page.evaluate(() => window.__leave('/bonuses'));
    expect(await routeOf(page)).toBe('/clubs/fixture/wheel');
    await expect(page.getByRole('button', { name: 'Play Game' })).toBeVisible();
    expect((await server(page)).toasts).toContain('error: Play Your Bonus Game To Continue.');
    // And the one way on is the game.
    await page.getByRole('button', { name: 'Play Game' }).click();
    await expect.poll(() => routeOf(page), { timeout: 20_000 }).toBe('/clubs/fixture/plinko');
    await expect(page.locator('[data-game-console]')).toBeVisible({ timeout: 30_000 });
    expect(outside).toEqual([]);
  });

  test('a game that cannot be played says so plainly, lets the player go, and holds again by itself when it can', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openJourney(page, `/clubs/fixture/plinko?wheelAward=${AWARD}`, {
      pending: 'plinko',
      frozen: true,
    });
    await expect(standing(page)).toHaveAttribute('data-game-standing', 'paused', {
      timeout: 30_000,
    });
    await expect(standing(page)).toContainText('Paused For The Maintenance Break');
    await expect(standing(page)).toContainText('Opens By Itself');
    // Never trapped on a game that cannot start: the way out is printed.
    await expect(page.getByRole('button', { name: '‹ Diamond Spins' })).toBeVisible();
    await expect(page.getByRole('button', { name: /Retry|Refresh|Reload|Try Again/ })).toHaveCount(
      0
    );
    // The break ends at the server. Nobody touches the page.
    await page.evaluate(() => {
      window.__spins.frozen = false;
    });
    await expect(standing(page)).toHaveCount(0, { timeout: 25_000 });
    await expect(page.getByRole('button', { name: '‹ Diamond Spins' })).toHaveCount(0);
    await expect(
      page.getByRole('button', { name: '10 Diamonds Per Drop, 10 Drops' })
    ).toBeEnabled();
    expect((await server(page)).start).toBe(0);
  });
});

/* THE GLOBAL HEADER. Back and Hub do not go through the router: Back is the
   browser's own step back and Hub replaces the whole document, so the router
   guard cannot see either. Both used to leave a held wheel. Every header door
   now asks the page first (mayLeaveCurrentPage), and each is pressed here. The
   menu's own entries ask the same question (HamburgerMenu); the menu component
   is not mounted in this fixture, so its button is pressed and its entries are
   pinned by tests/components/LiveBonusGuard.test.tsx. */
const HEADER_DOORS = [
  'Open Menu',
  'Go Back',
  'Go To The Hub',
  'My Profile',
  'My Wallet',
  'Messages',
  'Notifications',
] as const;

test('the global header refuses every door while a game is owed, and opens again when none is', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 390, height: 844 });
  const outside = await openJourney(page, '/clubs/fixture/wheel', { pending: 'plinko' });
  await expect(page.getByRole('button', { name: 'Play Game' })).toBeVisible({ timeout: 30_000 });
  const address = page.url();
  for (const door of HEADER_DOORS) {
    await page
      .getByRole('button', { name: door, exact: true })
      .or(page.getByRole('link', { name: door, exact: true }))
      .first()
      .click();
    // Long enough for a router step, a document leave or a history step to land.
    await page.waitForTimeout(700);
    expect(page.url(), `${door} left the document`).toBe(address);
    expect(await routeOf(page), `${door} left the wheel`).toBe('/clubs/fixture/wheel');
    await expect(page.getByRole('button', { name: 'Play Game' })).toBeVisible();
  }
  expect(outside, 'no door reached another site').toEqual([]);
  expect((await server(page)).toasts).toContain('error: Play Your Bonus Game To Continue.');

  // A held game page is a full-screen game: the header is not on it at all,
  // and the same doors pressed from outside it are refused.
  await page.getByRole('button', { name: 'Play Game' }).click();
  await expect.poll(() => routeOf(page), { timeout: 20_000 }).toBe('/clubs/fixture/plinko');
  await expect(page.locator('[data-game-console]')).toBeVisible({ timeout: 30_000 });
  for (const door of HEADER_DOORS)
    await expect(
      page
        .getByRole('button', { name: door, exact: true })
        .or(page.getByRole('link', { name: door, exact: true }))
    ).toHaveCount(0);
  for (const to of ['/profile', '/wallet', '/notifications', '/messages', '/clubs/fixture/wheel'])
    await page.evaluate((path) => window.__leave(path), to);
  expect(await routeOf(page)).toBe('/clubs/fixture/plinko');

  // The control: with nothing owed the same door does leave, so the clicks
  // above were real presses on live doors.
  await openJourney(page, '/clubs/fixture/wheel', {});
  await expect(page.getByRole('button', { name: 'Prizes & More' })).toBeVisible({
    timeout: 30_000,
  });
  await page.getByRole('button', { name: 'My Profile', exact: true }).click();
  await expect.poll(() => routeOf(page)).toBe('/profile');
});

for (const game of ['plinko', 'crash', 'crossing', 'mines'] as const) {
  test(`${game}: wheel, Play Game, a start whose answer is lost twice, the page heals, the round pays, and the wheel is free again`, async ({
    page,
  }) => {
    // Donkey Cross walks its whole scene twice (the crossing, then the reveal);
    // on a busy runner that alone can take a minute.
    test.setTimeout(240_000);
    await page.setViewportSize({ width: 390, height: 844 });
    const outside = await openJourney(page, '/clubs/fixture/wheel', {
      pending: game,
      failStart: 2,
    });
    await page.getByRole('button', { name: 'Play Game' }).click({ timeout: 30_000 });
    await expect.poll(() => routeOf(page), { timeout: 20_000 }).toBe(`/clubs/fixture/${game}`);
    await expect(page.locator('[data-game-console]')).toBeVisible({ timeout: 30_000 });

    // HELD: the page prints no exit, and a way out from outside it is refused.
    await expect(page.getByRole('button', { name: '‹ Diamond Spins' })).toHaveCount(0);
    await expect(page.getByRole('navigation', { name: 'Diamond Spins' })).toHaveCount(0);
    await page.evaluate(() => window.__leave('/clubs/fixture/diamond-games'));
    await page.evaluate(() => window.__leave('/clubs/fixture/wheel'));
    expect(await routeOf(page)).toBe(`/clubs/fixture/${game}`);
    await expect(page.locator('[data-game-console]')).toBeVisible();

    // THE FAILURE: the round opens at the server and the answer never arrives.
    await PLAY[game].start(page);
    await expect(standing(page)).toHaveAttribute('data-game-standing', 'resuming');
    await expect(standing(page)).toContainText('Resuming Your Game');
    // Nothing asks the player to do anything about it.
    await expect(
      page.getByRole('button', { name: /Retry|Refresh|Reload|Try Again|Check Round/ })
    ).toHaveCount(0);

    // THE HEAL: the same wager goes again by itself (1s, then 2s) and is answered.
    await expect(standing(page)).toHaveCount(0, { timeout: 20_000 });
    await PLAY[game].finish(page);

    // THE PAYOUT.
    const receipt = page.getByRole('dialog', { name: /Chips$/ });
    await expect(receipt).toBeVisible({ timeout: 40_000 });
    await expect(receipt).toContainText('Paid');

    // THE SERVER: three sends of one ticket, and exactly one round.
    const did = await server(page);
    expect(did.start).toBe(3);
    expect(did.roundsOpened).toBe(1);
    expect(did.spent).toBe(true);

    // BACK AT THE WHEEL, with nothing owed: it holds nothing.
    await expect.poll(() => routeOf(page), { timeout: 40_000 }).toBe('/clubs/fixture/wheel');
    await expect(page.getByRole('button', { name: 'Prizes & More' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Play Game' })).toHaveCount(0);
    expect(outside).toEqual([]);
  });
}

test('the last resort: a game that keeps failing refreshes itself once and lands back in the same game', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await openJourney(page, `/clubs/fixture/crash?wheelAward=${AWARD}`, {
    pending: 'crash',
    failStart: 99,
  });
  await page.getByRole('button', { name: 'Start 100' }).click({ timeout: 30_000 });
  await expect(standing(page)).toHaveAttribute('data-game-standing', 'resuming');
  // 1s, 2s, 4s, 8s of replays that never hear back, then the page refreshes
  // itself: the document is loaded again at its own address.
  await page.waitForURL(/[?&]_cb=\d+/, { timeout: 40_000 });
  await expect(page.locator('[data-game-console]')).toBeVisible({ timeout: 30_000 });
  expect(await routeOf(page)).toBe('/clubs/fixture/crash');
  // The same game is on the glass again, ready to be played, and still held.
  await expect(page.getByRole('button', { name: 'Start 100' })).toBeEnabled();
  await expect(page.getByRole('button', { name: '‹ Diamond Spins' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Retry|Refresh|Reload|Try Again/ })).toHaveCount(0);
});

test('no odds are printed on the lobby or in the wheel details', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openJourney(page, '/clubs/fixture/diamond-games', {});
  await expect(page.getByRole('heading', { name: 'Games', exact: true })).toBeVisible({
    timeout: 30_000,
  });
  let read = '';
  for (const row of await page.locator('details > summary').all()) {
    await row.click();
    read += (await page.locator('body').innerText()) + '\n';
  }
  for (const rules of await page.getByRole('button', { name: /How It (Pays|Plays)/ }).all()) {
    await rules.click();
    read += (await page.locator('body').innerText()) + '\n';
  }
  expect(read).toContain('Up To');
  expect(read).not.toMatch(/\bOdds\b|\bChance\b|Coin Flip|\b1 In \d|\d\s?%/i);
  expect(read).not.toMatch(/Instant Crash|Average Crash|Earliest Crash|Lifetime Game Averages/);

  await openJourney(page, '/clubs/fixture/wheel', {});
  await page.getByRole('button', { name: 'Prizes & More' }).click({ timeout: 30_000 });
  const details = page.getByRole('dialog', { name: 'Diamond Spins Details' });
  await expect(details).toBeVisible();
  const text = await details.innerText();
  expect(text).not.toMatch(/\bOdds\b|\bChance\b|\d\s?%|Lifetime Game Averages|Average/i);
});
