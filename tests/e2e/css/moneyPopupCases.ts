import { expect, test, type Page } from '@playwright/test';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { buildMoneyPopups } from '../support/moneyPopups/buildMoneyPopups.mjs';

/**
 * EVERY MONEY AND ENTRY POPUP SHOWS ITS ACTIONS THE FIRST TIME IT OPENS (2026-12-24)
 *
 * The sign up card once opened with Confirm scrolled out of sight. Fourteen more
 * popups that move money were built the same way: the whole card scrolled, so
 * its buttons left with the rows. Cash Out opened with Request Cashout 0%
 * visible at every size below.
 *
 * This mounts the REAL components in the live dress with a cold cache, lets the
 * balances and the artwork arrive late, then asks whether the actions are fully
 * in view and take a click. A popup may scroll its rows; never its actions.
 */
const SCREENS = [
  { width: 1280, height: 600 },
  { width: 1366, height: 625 },
  { width: 1536, height: 730 },
  { width: 390, height: 664 },
  { width: 375, height: 553 },
  { width: 844, height: 390 },
];

/** Popup name in the fixture: the words on the buttons that must be in view. */
const ACTIONS: Record<string, string[]> = {
  'cash-buy-in': ['Close Buy-In', 'Buy Chips'],
  'cash-buy-in-short': ['Top Up Account', 'Insufficient Balance'],
  'cash-rebuy': ['Leave Table', 'Rebuy 400'],
  'tournament-rebuy': ['Decline Rebuy', 'Rebuy 11'],
  'add-on': ['Decline', 'Accept For 1'],
  'table-top-up': ['Close Cashier', 'Add 0'],
  insurance: ['No', 'Insure'],
  'time-bank': ['Not Now', 'Buy'],
  'leave-table': ['Stay', 'Leave Table'],
  'hit-and-run': ['Leave', 'Stay And Play'],
  // A page since 2026-12-24: the way back is in view, the rest scrolls with it.
  'cash-out': ['Back To Cashier'],
  deposit: ['Done'],
  withdraw: ['Done'],
  'chip-mint': ['Cancel Chip Mint', 'Mint Chips'],
  'wallet-cashier': ['Close The Cashier', 'Send Chips'],
  // A statement: its Close word ends the rows, the X is checked below.
  'player-wallet': [],
  'diamond-wallet': ['Buy Diamonds', 'Send Diamonds'],
  'diamond-send': ['Back', 'Buy Diamonds'],
  'union-send': ['Back', 'Send To Fixture Club'],
  'chip-transfer': ['Close', 'Confirm Transfer'],
  'union-wallet': ['Close', 'Pull Back - Pick A Club', 'Send Out - Pick A Member Or Club'],
  // A shop shelf: the packs scroll by design, the way out never does.
  'diamond-top-up': ['Close Diamond Store'],
  'confirm-modal': ['Cancel', 'Send'],
  'confirm-dialog': ['Cancel', 'Send'],
  'maintenance-break': ['Close', 'Break Over, Enter Now'],
  dispute: ['Cancel', 'Submit Dispute'],
  'second-factor': ['Cancel', 'Turn On Two-Factor'],
  'seat-buy-in': ['Cancel', 'Buy In'],
  'trade-dialog': ['Cancel', 'Send Request'],
  'cashier-dialog': ['Close', 'Cancel', 'Buy Diamonds'],
  // One row per request, each with its own buttons: the rows scroll.
  'trade-cash-out-queue': ['Close'],
  'trade-send': ['Cancel', 'Send 25,000 Chips'],
  // 'cashier-confirm-send' left this list on 2026-12-31: the classic cashier's
  // high-value Send confirm is removed (one tap, CLAUDE.md 10.91), held by
  // tests/unit/cashier-classic-launch-audit.test.tsx (P-05).
};

/** On a page the action may start below the fold, but scrolling must reach it whole. */
const REACHED_BY_SCROLLING: Record<string, string[]> = {
  'cash-out': ['Check Or Request Cashout', 'Copy Support Summary'],
};

const ORIGIN = 'http://money-popups.fixture/';
const ART_DELAY_MS = 150;

async function serve(page: Page): Promise<void> {
  const { js, css } = await buildMoneyPopups();
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== new URL(ORIGIN).origin) return route.abort();
    if (url.pathname === '/')
      return route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/popups.css"><body><div id="root"></div><script src="/popups.js"></script>',
      });
    if (url.pathname === '/popups.js')
      return route.fulfill({ contentType: 'text/javascript', body: js });
    if (url.pathname === '/popups.css')
      return route.fulfill({ contentType: 'text/css', body: css });
    const file = resolve('public', url.pathname.replace(/^\/(hub\/club-arena\/)?/, ''));
    if (!existsSync(file)) return route.fulfill({ status: 404, body: '' });
    await new Promise((done) => setTimeout(done, ART_DELAY_MS));
    return route.fulfill({ path: file });
  });
}

/** Every answer has landed and nothing has moved for a while. */
const settled = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<void>((done) => {
        const shape = () =>
          [...document.querySelectorAll('button, .sc__body')]
            .map((el) => {
              const r = el.getBoundingClientRect();
              return `${Math.round(r.top)}:${Math.round(r.height)}:${(el as HTMLElement).innerText}`;
            })
            .join('|')
            .replace(/\d+ ?s(ec)?\b/gi, '');
        const start = performance.now();
        let last = shape();
        let since = start;
        const tick = setInterval(() => {
          const now = performance.now();
          const next = shape();
          if (next !== last) {
            last = next;
            since = now;
          }
          if (now - start > 6000 || (now - start > 700 && now - since > 350)) {
            clearInterval(tick);
            done();
          }
        }, 50);
      })
  );

export function registerMoneyPopupCases(): void {
  test.describe('Every money popup shows its actions on first open', () => {
    for (const screen of SCREENS) {
      test(`${screen.width}x${screen.height}`, async ({ page }) => {
        test.setTimeout(180_000);
        await page.setViewportSize(screen);
        const crashes: string[] = [];
        page.on('pageerror', (error) => crashes.push(error.message));
        await serve(page);
        await page.goto(ORIGIN);
        // A popup added to the fixture must say which actions it holds.
        expect((await page.evaluate(() => (window as any).moneyPopups)).sort()).toEqual(
          Object.keys(ACTIONS).sort()
        );

        const failures: string[] = [];
        for (const [popup, actions] of Object.entries(ACTIONS)) {
          await page.evaluate((name) => (window as any).openMoneyPopup(name), popup);
          await settled(page);
          const scrolledTo = REACHED_BY_SCROLLING[popup] ?? [];
          for (const name of [...actions, ...scrolledTo]) {
            const action = page.getByRole('button', { name, exact: true }).last();
            try {
              // Only the rows on the cash-out page scroll. Use the browser's
              // native scroll without WebKit's extra stability-frame wait.
              if (scrolledTo.includes(name)) {
                await action.evaluate(
                  (el) => el.scrollIntoView({ block: 'nearest', behavior: 'instant' }),
                  undefined,
                  { timeout: 1500 }
                );
              }
              await expect(action).toBeInViewport({ ratio: 0.99, timeout: 1500 });
              // What is under the button's middle and near its corners is the
              // button. Asked directly: a trial click also waits for frames, and
              // WebKit on a busy runner timed that out on buttons in plain view.
              const covered = await action.evaluate((el) => {
                const r = el.getBoundingClientRect();
                return [0.5, 0.15, 0.85]
                  .flatMap((x) =>
                    [0.5, 0.3, 0.7].map((y) => [r.left + r.width * x, r.top + r.height * y])
                  )
                  .map(([x, y]) => document.elementFromPoint(x, y))
                  .filter(
                    (hit) =>
                      !hit || !(el.contains(hit) || (hit.contains(el) && hit.matches('button')))
                  )
                  .map((hit) => (hit ? hit.tagName + '.' + hit.className : 'nothing'))[0];
              });
              if (covered) throw new Error(`covered by ${covered}`);
            } catch (error) {
              failures.push(`${popup}: "${name}" ${String(error).split('\n')[0]}`);
            }
          }
          // A Cashier dialog's X sits in the held header, so it is always in view.
          const frame = page.locator('[data-cashier-dialog-frame]').last();
          if (await frame.count()) {
            await expect(frame.getByTestId('sc-close'))
              .toBeInViewport({ ratio: 0.99, timeout: 1500 })
              .catch((error) => failures.push(`${popup}: "X" ${String(error).split('\n')[0]}`));
          }
          if (crashes.length) failures.push(`${popup}: ${crashes.splice(0).join('; ')}`);
        }
        expect(failures).toEqual([]);
      });
    }
  });
}
