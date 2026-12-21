/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  THE BUY-IN CONFIRMATION — the only test that can prove it is styled
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Dan 2026-08-25 (binding): "the buy in confirmation is trash and needs to be
 * updated... there needs to be a space after every : it currently has
 * Buy In:50 instead of Buy In: 50."
 *
 * Both halves of that complaint are LAYOUT facts, and layout is exactly what a
 * unit test cannot see. jsdom does not lay anything out: every element it
 * renders has a zero-size bounding box, so a vitest spec can prove the two
 * spans exist and can never prove there is a gap between them. The unit specs
 * for this dialog therefore assert its SOURCE — that the rule declares
 * `display: flex` and a `gap` — and one of them was, for a while, satisfied by
 * a completely different rule further down the stylesheet.
 *
 * This file measures the rendered result in a real browser.
 *
 * ─── IT MUST NOT SPEND A SINGLE CHIP ─────────────────────────────────────────
 *
 * CI runs this suite against PRODUCTION (BASE_URL=https://smarter.poker/...)
 * and, because SP_EMAIL/SP_PASS are set, it runs SIGNED IN as a real player.
 * CLAUDE.md section 11.5 is binding and was written after an agent spent 48
 * real chips proving a rule: never exercise a money path for real.
 *
 * So: this spec OPENS the dialog and CANCELS it. Opening costs nothing — the
 * debit happens in `tournamentService.registerPlayer`, which only runs after
 * Confirm resolves the promise true. Confirm is located and asserted upon, and
 * is NEVER clicked. If you are editing this file and find yourself reaching for
 * `confirmBtn.click()`, stop: that is a real buy-in on a real account.
 */

import { test, expect, type Page } from '@playwright/test';
import { requireTournamentSignIn, tournamentLobbyAction } from './support/tournamentLobbyAction';

/** Paths are RELATIVE — `baseURL` already carries /hub/club-arena/. */
const url = (path: string) => path.replace(/^\//, '');

/** A missing fixture is different from a Register action that fails to open its prompt. */
async function openBuyInDialog(page: Page) {
  await page.goto(url('tournaments'), { waitUntil: 'domcontentloaded' });
  requireTournamentSignIn(page);
  const registerBtn = await tournamentLobbyAction(page, 'register');
  test.skip(!registerBtn, 'no registerable tournament on production right now');
  await registerBtn!.click();

  const dialog = page.locator('.signup-modal');
  await expect(dialog).toBeVisible({ timeout: 8000 });
  return { dialog, registerBtn: registerBtn! };
}

/** Always leave the felt as we found it. */
async function cancel(page: Page) {
  const cancelBtn = page.locator('.signup-modal .btn-cancel');
  if (await cancelBtn.isVisible()) {
    await cancelBtn.click();
    await expect(page.locator('.signup-modal')).toHaveCount(0);
  }
}

test.describe('Tournament buy-in confirmation', () => {
  /* Production, signed in, over a real network. The default 30s is a local-dev
     budget; every spec here spends most of it waiting for the lobby to load. */
  test.setTimeout(90_000);

  test.afterEach(async ({ page }) => {
    await cancel(page);
  });

  test('opens exactly ONE dialog, and it is centred on the screen', async ({ page }) => {
    const { dialog } = await openBuyInDialog(page);

    /* Dan: "you don't need a secondary confirmation for buy ins." Two dialogs
       for one buy-in is the bug; zero would be far worse, so this pins both
       ends — exactly one. */
    await expect(page.locator('.signup-modal')).toHaveCount(1);
    await expect(page.locator('.signup-overlay')).toHaveCount(1);

    const box = await dialog.boundingBox();
    const vp = page.viewportSize();
    expect(box, 'the card must actually be laid out').not.toBeNull();
    expect(vp).not.toBeNull();

    // "Middle of the screen" — the card's centre within 12% of the viewport's,
    // on both axes. Loose enough to survive a design tweak, tight enough that
    // the old top-left unstyled block could never pass it.
    const cx = box!.x + box!.width / 2;
    const cy = box!.y + box!.height / 2;
    expect(Math.abs(cx - vp!.width / 2), 'horizontally centred').toBeLessThan(vp!.width * 0.12);
    expect(Math.abs(cy - vp!.height / 2), 'vertically centred').toBeLessThan(vp!.height * 0.12);
  });

  test('there is a real gap after every colon', async ({ page }) => {
    const { dialog } = await openBuyInDialog(page);

    const rows = dialog.locator('.signup-row');
    const n = await rows.count();
    expect(n, 'the card must have rows').toBeGreaterThan(0);

    for (let i = 0; i < n; i++) {
      const row = rows.nth(i);
      const label = row.locator('.signup-label');
      const value = row.locator('.signup-value');
      if ((await label.count()) === 0 || (await value.count()) === 0) continue;

      const labelText = (await label.innerText()).trim();
      const lb = await label.boundingBox();
      const vb = await value.boundingBox();
      expect(lb, `${labelText} label must be laid out`).not.toBeNull();
      expect(vb, `${labelText} value must be laid out`).not.toBeNull();

      /* THE ACTUAL COMPLAINT, measured. "Entry Fee:50" was two adjacent inline
         spans with no whitespace between them in the JSX — so the gap has to be
         a LAYOUT fact. Anything under 4px is the bug. */
      const gap = vb!.x - (lb!.x + lb!.width);
      expect(gap, `"${labelText}" and its value must not touch (gap was ${gap}px)`).toBeGreaterThan(
        4
      );
    }
  });

  test('nothing in the app can paint over it', async ({ page }) => {
    const { dialog } = await openBuyInDialog(page);

    /* It shipped at z-index 1000 in an app with ~20 overlays above that and an
       offline banner at 9999 — ordinary chrome could cover the one prompt that
       takes a player's money. */
    const z = await page
      .locator('.signup-overlay')
      .evaluate((el) => Number(getComputedStyle(el).zIndex) || 0);
    expect(z, 'the buy-in prompt must be the top layer').toBeGreaterThan(9999);

    // And the card must be the thing under the cursor at its own centre —
    // a stacking-context mistake would leave it visible but unclickable.
    const box = await dialog.boundingBox();
    const hit = await page.evaluate(
      ([x, y]) => {
        const el = document.elementFromPoint(x as number, y as number);
        return !!el?.closest('.signup-modal');
      },
      [box!.x + box!.width / 2, box!.y + 8]
    );
    expect(hit, 'the card must be hit-testable at its own top edge').toBe(true);
  });

  test('Cancel closes it and takes nothing', async ({ page }) => {
    const { dialog, registerBtn } = await openBuyInDialog(page);

    // Confirm is asserted to EXIST and is deliberately never clicked — see the
    // header. Clicking it is a real buy-in on a real account.
    await expect(dialog.locator('.btn-confirm')).toBeVisible();

    await dialog.locator('.btn-cancel').click();
    await expect(page.locator('.signup-modal')).toHaveCount(0);

    /* Cancelling must also release the hook's re-entrancy guard, or the
       Register button is dead for the rest of the session. Prove it by opening
       the dialog a second time. */
    await registerBtn.click({ timeout: 8000 });
    await expect(page.locator('.signup-modal')).toBeVisible({ timeout: 8000 });
  });

  test('Escape closes it, and does not break the page behind it', async ({ page }) => {
    await openBuyInDialog(page);

    await page.keyboard.press('Escape');
    await expect(page.locator('.signup-modal')).toHaveCount(0);

    // The Escape handler is a capture-phase listener on `window`; it used to
    // stopPropagation, which blocked Escape for every other listener in the
    // app while the dialog was open. The page must still be alive and usable.
    await expect(page.locator('body')).toBeVisible();
  });
});
