/**
 * EVERY BUTTON OF THE PRIVATE MATCH'S WAITING PAGE TAKES A FINGER (2027-01-01).
 *
 * The live proof's iPhone run could not press Close And Refund, and the report
 * read like a dead strip at the foot of the page. This opens the real TablePage
 * on a touch phone, in Chromium and WebKit, at five phone heights. Real touches
 * go down the whole page and each must arrive under the finger; every button
 * the page shows is tapped and must be the one that answers; then the match is
 * closed by taps, with the same press the live proof uses.
 *
 * The page is laid out 600 px wide and drawn smaller, so WebKit's touches are
 * in screen px and its page is not: scripts/ci/finger-tap.mjs says why that
 * matters to a tool and not to a player.
 *
 * A change to any of these files runs these cases (ui-test-selection.mjs reads
 * their names here): src/components/table/PrivateMatchWaitScreen.tsx,
 * src/components/table/PrivateMatchWaitScreen.css and
 * src/hooks/useTableEnvironment.ts.
 */
import { expect, test, type Locator, type Page } from '@playwright/test';
import { buildPrivateMatchScene } from '../support/privateMatchWait/buildScene.mjs';
import { openPrivateMatch } from '../support/privateMatchWait/openMatch';
import { closeOnThePage, pressAs } from '../../../scripts/ci/certify-private-match-wait.mjs';
import { fingerTap } from '../../../scripts/ci/finger-tap.mjs';

let scene: { js: string; css: string };
test.beforeAll(async () => {
  scene = await buildPrivateMatchScene(process.cwd());
});
// One case opens the whole table and taps it from top to bottom.
test.setTimeout(240_000);
test.use({ isMobile: true, hasTouch: true, storageState: undefined });

const wait = (page: Page) => page.getByTestId('private-wait-screen');
const button = (page: Page, name: string | RegExp) =>
  wait(page).getByRole('button', { name, exact: true });
const closes = (page: Page) =>
  page.evaluate(
    () => window.__match.calls.filter((c) => c === 'fn_close_private_seat_first_match').length
  );

/** Touches the page from top to bottom. Returns every touch that did not arrive under the finger. */
async function strayTouches(page: Page) {
  const view = await page.evaluate(() => {
    const seen: { x: number; y: number; inside: boolean }[] = [];
    Object.assign(window, { __touches: seen });
    const note = (event: TouchEvent) => {
      const at = event.touches[0];
      const target = event.target as Element;
      const inside = !!target.closest('[data-testid="private-wait-screen"]');
      seen.push({ x: at.clientX, y: at.clientY, inside });
      // A touch here looks for dead places. It presses nothing.
      event.preventDefault();
    };
    window.addEventListener('touchstart', note, { capture: true, passive: false });
    Object.assign(window, {
      __stopTouches: () => window.removeEventListener('touchstart', note, { capture: true }),
    });
    return { scale: visualViewport!.scale, width: innerWidth, height: innerHeight };
  });
  expect(view.width, 'the table is laid out 600 px wide').toBe(600);
  expect(view.scale).toBeLessThan(1);
  // WebKit's touches are in screen px, Chromium's in layout px.
  const glass = page.context().browser()?.browserType().name() === 'webkit' ? view.scale : 1;
  const sent: [number, number][] = [];
  for (let y = 4; y < view.height; y += 24) sent.push([view.width / 2, y]);
  for (const [x, y] of sent) await page.touchscreen.tap(x * glass, y * glass);
  await page.evaluate(() => (window as unknown as { __stopTouches(): void }).__stopTouches());
  const seen = await page.evaluate(
    () =>
      (window as unknown as { __touches: { x: number; y: number; inside: boolean }[] }).__touches
  );
  expect(seen).toHaveLength(sent.length);
  return seen.filter(
    (t, i) => !t.inside || Math.abs(t.x - sent[i][0]) > 3 || Math.abs(t.y - sent[i][1]) > 3
  );
}

/**
 * Taps every button the page shows now. Each click is named and goes no further.
 *
 * The page hears no click of its own until every tap has been answered. A guard that gave up after
 * three seconds let a slow machine's late click through: it pressed the button for real, and the
 * next button was gone or under the "?" help (CI run 53142345432).
 */
async function buttonsThatMissTheirTap(page: Page) {
  await page.evaluate(() => {
    const heard: EventTarget[] = [];
    const hear = (event: Event) => {
      event.stopImmediatePropagation();
      event.preventDefault();
      if (event.target) heard.push(event.target);
    };
    window.addEventListener('click', hear, { capture: true });
    Object.assign(window, {
      __heard: heard,
      __stopHearing: () => window.removeEventListener('click', hear, { capture: true }),
    });
  });
  const buttons: Locator[] = await wait(page).getByRole('button').all();
  const missed: string[] = [];
  const names: string[] = [];
  for (const [i, one] of buttons.entries()) {
    const name = ((await one.getAttribute('aria-label')) ?? (await one.innerText())).trim();
    names.push(name.replace(/\s+/g, ' '));
    await fingerTap(one);
    const clicks = () =>
      page.evaluate(() => (window as unknown as { __heard: EventTarget[] }).__heard.length);
    await expect.poll(clicks, { message: `a click after the tap on ${name}` }).toBe(i + 1);
    const answered = await one.evaluate((element) =>
      element.contains((window as unknown as { __heard: EventTarget[] }).__heard.at(-1) as Node)
    );
    if (!answered) missed.push(name);
  }
  await page.evaluate(() => (window as unknown as { __stopHearing(): void }).__stopHearing());
  return { names, missed };
}

for (const [width, height] of [
  [320, 568],
  [390, 664],
  [360, 740],
  [390, 844],
  [430, 932],
]) {
  test.describe(`on a ${width} by ${height} phone`, () => {
    test.use({ viewport: { width, height } });

    test('no part of the page is dead, and every button answers its own tap', async ({ page }) => {
      await openPrivateMatch(page, scene);
      await expect(wait(page)).toBeVisible();
      expect(await strayTouches(page)).toEqual([]);

      const first = await buttonsThatMissTheirTap(page);
      expect(first.missed).toEqual([]);
      for (const name of ['See The Table', 'Invite Friends', 'Close And Refund'])
        expect(first.names.join(' | ')).toContain(name);
      expect(first.names.length).toBeGreaterThanOrEqual(5);

      await fingerTap(button(page, /^Close And Refund/));
      await expect(wait(page)).toContainText('Close This Match?');
      expect(await strayTouches(page)).toEqual([]);
      const second = await buttonsThatMissTheirTap(page);
      expect(second.missed).toEqual([]);
      expect(second.names.join(' | ')).toContain('Keep Waiting');
      expect(await closes(page)).toBe(0);
    });

    test('a finger does everything the page offers, and the live proof closes it', async ({
      page,
    }) => {
      await openPrivateMatch(page, scene);
      await fingerTap(button(page, 'See The Table'));
      await expect(wait(page)).toBeHidden();
      await fingerTap(page.getByRole('button', { name: 'Match Details' }));
      await expect(wait(page)).toBeVisible();

      await fingerTap(button(page, 'Invite Friends'));
      await fingerTap(button(page, 'Hide Friends'));
      await expect(button(page, 'Invite Friends')).toBeVisible();

      await fingerTap(button(page, /^Close And Refund/));
      await fingerTap(button(page, 'Keep Waiting'));
      await expect(wait(page)).toHaveAttribute('data-step', 'waiting');

      // The press of the live proof's iPhone run, which is what failed.
      const press = pressAs({ touch: true });
      expect(await closeOnThePage({ page, paid: '5 Chips', press })).toEqual({
        asked: true,
        ended: true,
      });
      expect(await closes(page)).toBe(1);
      expect((await buttonsThatMissTheirTap(page)).missed).toEqual([]);
      await fingerTap(button(page, 'Back To Lobby'));
      await expect(page.getByTestId('lobby')).toBeVisible();
    });
  });
}
