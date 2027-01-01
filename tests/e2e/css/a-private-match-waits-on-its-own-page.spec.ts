/**
 * THE WAIT, INSIDE THE REAL TABLE (2026-12-31).
 *
 * tests/unit/privateMatchWait.test.tsx renders the page by itself. This opens
 * the real TablePage in a browser, with only the database and the sign-in
 * swapped (support/privateMatchWait), and follows a match through the wiring a
 * unit test cannot see: the page comes up over the felt by itself, a friend's
 * seat arrives from the table's own roster read, closing asks once and shows
 * the server's answer, a refund by the server is told from a close by the
 * host, and the lobby's address opens the same question.
 */
import { expect, test, type Page } from '@playwright/test';
import { existsSync, readFileSync } from 'node:fs';
import { extname, resolve } from 'node:path';
import { buildPrivateMatchScene } from '../support/privateMatchWait/buildScene.mjs';
// The live proof reads and presses this page with these two (certify-private-match-wait.mjs).
import {
  clockMs,
  closeOnThePage,
  seeTheWait,
} from '../../../scripts/ci/certify-private-match-wait.mjs';
import type { MatchWorld } from '../support/privateMatchWait/supabaseStub';

const ROOT = process.cwd();
const ORIGIN = 'http://private-match.fixture';
const FRIEND = 'a0000000-0000-4000-8000-000000000005';
const TYPES: Record<string, string> = {
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.jpg': 'image/jpeg',
};

let scene: { js: string; css: string };
test.beforeAll(async () => {
  scene = await buildPrivateMatchScene(ROOT);
});
// Seats and the match's end reach the page on the table's own ten second read.
test.setTimeout(120_000);
test.use({ viewport: { width: 393, height: 852 }, storageState: undefined });

async function open(page: Page, match: Partial<MatchWorld> = {}, query = '') {
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith('/health')) return route.fulfill({ json: { privateGameHolds: 1 } });
    if (url.origin !== ORIGIN) return route.abort();
    if (url.pathname === '/')
      return route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/scene.css"><div id="root"></div>',
      });
    if (url.pathname === '/scene.css')
      return route.fulfill({ contentType: 'text/css', body: scene.css });
    const file = url.pathname.startsWith('/__repo/')
      ? resolve(ROOT, url.pathname.slice('/__repo/'.length))
      : resolve(ROOT, 'public', url.pathname.slice(1));
    return existsSync(file) && TYPES[extname(file)]
      ? route.fulfill({ body: readFileSync(file), contentType: TYPES[extname(file)] })
      : route.abort();
  });
  await page.addInitScript(
    ([hero, over]) => {
      localStorage.setItem('ca-first-visit', '1');
      window.__match = {
        seats: [hero],
        status: 'REGISTERING',
        creator: hero,
        closedByCreator: false,
        dueInMs: 95 * 60_000,
        refuse: null,
        calls: [],
        ...over,
      };
    },
    ['a0000000-0000-4000-8000-000000000002', match] as const
  );
  await page.goto(`${ORIGIN}/${query ? `?q=${encodeURIComponent(query)}` : ''}`);
  await page.addScriptTag({ content: scene.js });
  // The table's own loading cover stands over everything until its art is in.
  await expect(page.locator('.table-art-cover')).toHaveCount(0, { timeout: 30_000 });
}
const wait = (page: Page) => page.getByTestId('private-wait-screen');
const change = (page: Page, over: Partial<MatchWorld>) =>
  page.evaluate((next) => void Object.assign(window.__match, next), over);
const closes = (page: Page) =>
  page.evaluate(
    () => window.__match.calls.filter((c) => c === 'fn_close_private_seat_first_match').length
  );

test('the page covers the felt, counts to the server time, and gives the table back', async ({
  page,
}) => {
  await open(page);
  await expect(wait(page).getByRole('heading', { level: 2 })).toHaveText(/Waiting For 2 Friends/);
  // 95 minutes from the server, not the hold's rolling 15.
  await expect(page.getByTestId('private-wait-countdown')).toHaveText(/^1:3[45]:\d\d$/);
  // Nothing of the table paints over it.
  const uncovered = await wait(page).evaluate((el) => {
    const box = el.getBoundingClientRect();
    const missed: string[] = [];
    for (let x = 8; x < box.width; x += 40)
      for (let y = 8; y < box.height; y += 40) {
        const top = document.elementFromPoint(box.left + x, box.top + y);
        if (top && !el.contains(top)) missed.push(`${x},${y} ${top.className}`);
      }
    return { missed, wide: el.scrollWidth - el.clientWidth };
  });
  expect(uncovered).toEqual({ missed: [], wide: 0 });

  await wait(page).getByRole('button', { name: 'See The Table' }).click();
  await expect(wait(page)).toBeHidden();
  await page.getByRole('button', { name: 'Match Details' }).click();
  await expect(wait(page)).toBeVisible();
});

test('a friend sits, then the last one, without a reload', async ({ page }) => {
  await open(page);
  await expect(wait(page)).toContainText('1 Of 3 Seated');
  await change(page, { seats: ['a0000000-0000-4000-8000-000000000002', FRIEND] });
  await expect(wait(page)).toContainText('Waiting For 1 Friend', { timeout: 20_000 });
  await expect(wait(page)).toContainText('Rivera');
});

test('closing asks once, says a refusal in words, then shows the refund', async ({ page }) => {
  await open(page, { refuse: 'platform_frozen' });
  await wait(page)
    .getByRole('button', { name: /Close And Refund/ })
    .click();
  await expect(wait(page)).toContainText('Close This Match?');
  expect(await closes(page)).toBe(0);
  await wait(page).getByRole('button', { name: 'Close And Refund' }).click();
  await expect(wait(page).getByRole('alert')).toContainText('No Chips Moved');
  await change(page, { refuse: null });
  await wait(page).getByRole('button', { name: 'Try Again' }).click();
  await expect(wait(page)).toContainText('Match Closed');
  await expect(wait(page)).toContainText('5 Chips');
  expect(await closes(page)).toBe(2);
  // The table's own reads see the cancelled match and must not take the result away.
  await page.waitForTimeout(11_000);
  await expect(wait(page)).toContainText('Match Closed');
  await wait(page).getByRole('button', { name: 'Back To Lobby' }).click();
  await expect(page.getByTestId('lobby')).toBeVisible();
});

test('the footer and the lobby address both open the same question', async ({ page }) => {
  await open(page, {}, '?close=1');
  await expect(wait(page)).toContainText('Close This Match?');
  await wait(page).getByRole('button', { name: 'Keep Waiting' }).click();
  await wait(page).getByRole('button', { name: 'See The Table' }).click();
  await page.locator('.spectator-footer-bar__cta--leave').click();
  await expect(wait(page)).toContainText('Close This Match?');
  expect(await closes(page)).toBe(0);
});

test('a refund by the server and a close by the host are told apart', async ({ page }) => {
  await open(page);
  await expect(wait(page)).toBeVisible();
  await change(page, { status: 'CANCELLED' });
  await expect(wait(page)).toContainText('It Did Not Fill In Time', { timeout: 20_000 });

  await open(page, { creator: FRIEND, seats: [FRIEND, 'a0000000-0000-4000-8000-000000000002'] });
  await expect(wait(page)).toContainText('Hosted By Rivera');
  await expect(wait(page).getByRole('button', { name: /Leave And Refund/ })).toBeVisible();
  await change(page, { status: 'CANCELLED', closedByCreator: true });
  await expect(wait(page)).toContainText('Rivera Closed This Match', { timeout: 20_000 });
});

test('the live proof reads this page and closes it', async ({ page }) => {
  await open(page);
  const clock = page.getByTestId('private-wait-countdown');
  await expect(clock).toHaveText(/^1:3[45]:\d\d$/);
  const refundAt = Date.now() + (clockMs(await clock.textContent()) ?? 0);
  const seen = await seeTheWait({ page, seats: 3, paid: '5 Chips', refundAt });
  expect(seen).toMatchObject({
    heading: true,
    seated: true,
    buyIn: true,
    clock: true,
    ticks: true,
  });
  const late = await seeTheWait({ page, seats: 2, paid: '6 Chips', refundAt: refundAt + 600_000 });
  expect(late).toMatchObject({ heading: false, seated: false, buyIn: false, clock: false });
  const press = (button: { click: () => Promise<void> }) => button.click();
  expect(await closeOnThePage({ page, paid: '5 Chips', press })).toEqual({
    asked: true,
    ended: true,
  });
  expect(await closes(page)).toBe(1);
});
