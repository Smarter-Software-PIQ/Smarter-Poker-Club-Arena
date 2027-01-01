/**
 * EVERY BUTTON ON A LOBBY CARD TAKES A FINGER (2027-01-01).
 *
 * Invite on a Sit N Go did nothing for players: the card's body row lay over the heading row the
 * button is printed in, so the tap went to the row. On a Spin the tap arrived and the popup opened
 * at the top of the document, off a scrolled screen, with only its blurred backdrop showing. Unit
 * tests press a button by calling it, so every one of them passed.
 *
 * This draws every kind of card with the real LobbyTable and the app's own stylesheets, in Chromium
 * and WebKit, at a phone and a desktop width, and presses every button where a finger would. Each
 * press must reach its own action. Every Invite must then show a popup that is on the screen the
 * player is looking at, and send.
 *
 * A change to any of these files runs these cases (ui-test-selection.mjs reads their names here):
 * src/components/lobby/LobbyTable.tsx, src/components/lobby/LobbyTable.css,
 * src/components/lobby/PremiumMttRows.css, src/components/lobby/CompactLobbyRows.css,
 * src/styles/metallic-popups.css, src/hooks/usePrivateGameInviteLauncher.tsx,
 * src/components/table/PrivateGameInviteModal.tsx, src/components/table/HeadsUpWaitingModal.css,
 * src/components/table/OnlineFriendInvitePicker.tsx and
 * src/components/table/OnlineFriendInvitePicker.css.
 */
import { expect, test, type Locator, type Page } from '@playwright/test';
import { existsSync, readFileSync } from 'node:fs';
import { extname, resolve } from 'node:path';
import { buildOfflineScene } from '../support/privateMatchWait/buildScene.mjs';

const ROOT = process.cwd();
const ORIGIN = 'http://lobby.fixture';
const TYPES: Record<string, string> = {
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.jpg': 'image/jpeg',
};
const SIZES = [
  { width: 390, height: 700 },
  { width: 1280, height: 720 },
];
const KINDS = ['spin', 'sng', 'mtt', 'cash'] as const;

let scene: { js: string; css: string };
test.beforeAll(async () => {
  scene = await buildOfflineScene(ROOT, resolve(ROOT, 'tests/e2e/support/lobbyInvite'));
});
test.setTimeout(180_000);
test.use({ isMobile: false, hasTouch: true, storageState: undefined });

async function open(page: Page, size: (typeof SIZES)[number]) {
  await page.setViewportSize(size);
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.protocol === 'blob:') return route.continue();
    if (url.pathname.endsWith('/health'))
      return route.fulfill({
        headers: { 'access-control-allow-origin': '*' },
        json: { privateGameHolds: 1, privateSitAndGoHolds: 1 },
      });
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
      : resolve(ROOT, 'public', url.pathname.replace('/hub/club-arena', '').slice(1));
    return existsSync(file) && TYPES[extname(file)]
      ? route.fulfill({ body: readFileSync(file), contentType: TYPES[extname(file)] })
      : route.abort();
  });
  await page.goto(ORIGIN);
  await page.addScriptTag({ content: scene.js });
  await expect(page.getByTestId('cards-cash').locator('tr[data-id]:visible').first()).toBeVisible();
}

const popup = (page: Page) => page.locator('dialog[open]');

/** What is under the middle of this button, as a finger would find it. */
const covered = (button: Locator) =>
  button.evaluate((element) => {
    const box = element.getBoundingClientRect();
    const top = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    return element.contains(top) ? null : `${top?.tagName}.${top?.getAttribute('class')}`;
  });

for (const size of SIZES) {
  for (const kind of KINDS) {
    test(`${kind} cards at ${size.width}px: every button answers its own tap`, async ({ page }) => {
      await open(page, size);
      const buttons = page
        .getByTestId(`cards-${kind}`)
        .locator('tr[data-id] button:visible, tr[data-game-heading] button:visible');
      const count = await buttons.count();
      const pressed: string[] = [];
      for (let i = 0; i < count; i += 1) {
        const button = buttons.nth(i);
        const name = ((await button.getAttribute('aria-label')) ?? (await button.innerText()))
          .replace(/\s+/g, ' ')
          .trim();
        await button.scrollIntoViewIfNeeded();
        expect(await covered(button), `what covers ${name}`).toBeNull();
        const scrolled = await page.evaluate(() => window.scrollY);
        await page.evaluate(() => (window.__lobby.did.length = 0));
        await button.tap({ timeout: 20_000 });
        if (/^invite/i.test(name)) {
          await expect(popup(page), `${name} opens one popup`).toHaveCount(1);
          const at = await popup(page).evaluate((element) => {
            const box = element.getBoundingClientRect();
            return {
              position: getComputedStyle(element).position,
              top: box.top,
              bottom: box.bottom,
            };
          });
          expect(at.position, name).toBe('fixed');
          expect(at.top, name).toBeGreaterThanOrEqual(0);
          expect(at.bottom, name).toBeLessThanOrEqual(size.height);
          expect(await page.evaluate(() => window.scrollY), name).toBe(scrolled);
          expect(await page.evaluate(() => window.__lobby.did), `${name} opens no game`).toEqual(
            []
          );
          // The page's only scroller is the popup's own: nothing in it runs off sideways.
          const wide = await popup(page).evaluate((e) => e.scrollWidth - e.clientWidth);
          expect(wide, `${name} fits its width`).toBeLessThanOrEqual(0);
          await popup(page).getByRole('button', { name: 'Close' }).first().tap();
          await expect(popup(page)).toHaveCount(0);
        } else if (name === 'Show Exact Start Time') {
          // Turns the countdown into a clock time on the card itself.
          await expect(button).not.toHaveAccessibleName(name);
          expect(await page.evaluate(() => window.__lobby.did)).toEqual([]);
        } else {
          const did = await page.evaluate(() => window.__lobby.did);
          expect(did, `${name} does one thing`).toHaveLength(1);
          // Details is the one button whose own action is opening the card.
          if (/^Details/.test(name)) expect(did[0], name).toMatch(/^open:/);
          else expect(did[0], `${name} opened the card instead`).not.toMatch(/^open:/);
        }
        pressed.push(name);
      }
      expect(pressed.length, `buttons on ${kind} cards: ${pressed.join(' | ')}`).toBeGreaterThan(0);
      if (kind === 'spin' || kind === 'sng')
        expect(pressed.some((name) => /^invite/i.test(name))).toBe(true);
    });
  }

  test(`an invite from a Sit N Go card at ${size.width}px reaches an upline`, async ({ page }) => {
    await open(page, size);
    const invite = page
      .getByTestId('cards-sng')
      .locator('[data-testid="lobby-invite-btn"]:visible')
      .last();
    await invite.scrollIntoViewIfNeeded();
    await invite.tap();
    await popup(page).getByRole('button', { name: 'Share With Player' }).tap();
    await popup(page).getByRole('button', { name: 'My Upline' }).tap();
    await popup(page).getByRole('button', { name: 'Invite AgentAce' }).tap();
    await expect(popup(page).getByText('Invite Sent To AgentAce.')).toBeVisible();
    const sent = await page.evaluate(() =>
      window.__lobby.rpc.filter((call) => call.name === 'fn_send_game_invites')
    );
    expect(sent).toHaveLength(1);
    expect(sent[0].args).toMatchObject({
      p_kind: 'tournament',
      p_recipient_ids: ['a0000000-0000-4000-8000-000000000007'],
      p_invite_code: 'ABC2345',
    });
    // The player's row: its words stop before its key, and the search hint is whole.
    const fit = await popup(page).evaluate((dialog) => {
      const sub = [...dialog.querySelectorAll('.friend-invite-picker__sub > *')].at(-1)!;
      const row = sub.closest('[role="listitem"]')!;
      const key = row.querySelector(
        '.friend-invite-picker__invite-btn, .friend-invite-picker__here'
      )!;
      const search = dialog.querySelector<HTMLInputElement>('input[type="search"]')!;
      const style = getComputedStyle(search);
      const pen = document.createElement('canvas').getContext('2d')!;
      pen.font = style.font;
      return {
        gap: key.getBoundingClientRect().left - sub.getBoundingClientRect().right,
        spare:
          search.clientWidth -
          parseFloat(style.paddingLeft) -
          parseFloat(style.paddingRight) -
          pen.measureText(search.placeholder).width,
      };
    });
    expect(fit.gap, 'space between a player and the key').toBeGreaterThanOrEqual(0);
    expect(fit.spare, 'room for the search hint').toBeGreaterThanOrEqual(0);
    // A popup taller than a small phone still scrolls up to its own close key.
    await page.setViewportSize({ width: size.width, height: 480 });
    await popup(page).getByRole('button', { name: 'Close' }).first().tap({ timeout: 20_000 });
    await expect(popup(page)).toHaveCount(0);
  });
}

/**
 * Words on a card stay on the card, and nothing is printed over anything else. It holds for any card
 * design: the check it replaces measured one chassis's painted bays and had failed, unread, since
 * that chassis was retired.
 */
test('the words and buttons of every lobby card stay on it and apart', async ({ page }) => {
  await open(page, { width: 375, height: 1400 });
  for (const width of [375, 390, 430, 768, 1000, 1280]) {
    await page.setViewportSize({ width, height: 1400 });
    const look = () =>
      page.evaluate(() => {
        type Ink = { text: string; box: DOMRect; of: Element };
        const shown = (e: Element) =>
          (e as HTMLElement).checkVisibility({ opacityProperty: true, visibilityProperty: true });
        const faults: string[] = [];
        for (const body of document.querySelectorAll<HTMLElement>('tr[data-id]')) {
          if (!body.getBoundingClientRect().width) continue;
          const heading = body.parentElement!.querySelector(
            `[data-game-heading="${body.dataset.id}"]`
          );
          const rows = heading ? [heading, body] : [body];
          const edge = rows.map((row) => row.getBoundingClientRect());
          const card = {
            left: Math.min(...edge.map((e) => e.left)),
            right: Math.max(...edge.map((e) => e.right)),
            top: Math.min(...edge.map((e) => e.top)),
            bottom: Math.max(...edge.map((e) => e.bottom)),
          };
          const inks: Ink[] = [];
          for (const row of rows) {
            const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
            while (walker.nextNode()) {
              const of = walker.currentNode.parentElement!;
              const text = walker.currentNode.textContent!.trim();
              if (!text || !shown(of) || of.closest('.sr-only')) continue;
              const range = document.createRange();
              range.selectNodeContents(walker.currentNode);
              for (const box of range.getClientRects())
                if (box.width > 1 && box.height > 1) inks.push({ text, box, of });
            }
          }
          const name = heading?.textContent?.trim().slice(0, 24) ?? body.dataset.id;
          for (const { text, box } of inks)
            if (
              box.left < card.left - 1 ||
              box.right > card.right + 1 ||
              box.top < card.top - 1 ||
              box.bottom > card.bottom + 1
            )
              faults.push(
                `${name}: "${text}" leaves the card: ${[box.left - card.left, card.right - box.right, box.top - card.top, card.bottom - box.bottom].map(Math.round)}`
              );
          const over = (a: DOMRect, b: DOMRect) =>
            Math.min(a.right, b.right) - Math.max(a.left, b.left) > 2 &&
            // Lines of tight lettering touch; printed over each other is a third of a line.
            Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) >
              Math.min(a.height, b.height) * 0.34;
          inks.forEach((a, n) => {
            for (const b of inks.slice(n + 1))
              if (a.of !== b.of && over(a.box, b.box))
                faults.push(`${name}: "${a.text}" is printed over "${b.text}"`);
          });
          for (const row of rows)
            for (const button of row.querySelectorAll('button'))
              // The button that is the whole card is see-through and holds its own words.
              if (shown(button) && !/__open|lt-name/.test(button.className))
                for (const ink of inks)
                  if (!button.contains(ink.of) && over(button.getBoundingClientRect(), ink.box))
                    faults.push(
                      `${name}: "${ink.text}" is under ${button.textContent || button.ariaLabel}`
                    );
        }
        return [...new Set(faults)];
      });
    // Titles are fitted after a resize, so the card is judged once it has settled.
    await expect.poll(look, { message: `at ${width}px`, timeout: 5_000 }).toEqual([]);
  }
});
