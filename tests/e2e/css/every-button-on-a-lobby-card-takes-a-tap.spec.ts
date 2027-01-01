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
        await button.tap({ timeout: 5_000 });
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
  });
}
