import { expect, test, type Locator, type Page } from '@playwright/test';

export function requireTournamentSignIn(page: Page) {
  if (/\/auth\b/.test(page.url())) {
    if (process.env.E2E_REQUIRE_AUTH === '1') {
      throw new Error('Authenticated tournament verification redirected to sign-in');
    }
    test.skip(true, 'signed out — set SP_EMAIL / SP_PASS for this spec to run');
  }
}

const register = /^\s*(?:Late )?Register(?:\s*\([^)]*\))?\s*$/i;
const watch = /^\s*(?:Watch|Open Tournament)\s*$/i;
/** What every Join button reads while entry is held (src/utils/entryFreeze.ts). */
const held = /^\s*(?:Opens In \d+:\d{2}|Opening Shortly)\s*$/i;
/** Longer than a whole engine cutover, its five-minute break included. */
const LONGEST_HOLD_MS = 7 * 60_000;

/**
 * Eight times a day the engine is replaced and every Join button counts down instead of offering entry.
 * That is the page working. On January 1, 2027 five checks that opened at 10:01 AM Chicago read it as a
 * broken row (post-deploy 53159410254). Wait for the door; a hold that outlasts a cutover still fails.
 */
async function waitOutEntryHold(page: Page, rows: Locator, holdMs: number) {
  const holding = rows.filter({ has: page.locator('button').filter({ hasText: held }) });
  if ((await holding.count()) === 0) return;
  test.setTimeout(test.info().timeout + holdMs);
  await expect(holding, 'entry was still held after a whole cutover').toHaveCount(0, {
    timeout: holdMs,
  });
}

/**
 * TournamentLobbyPage keeps the card actions inside a closed details element.
 * Find the right row in the DOM, expand its summary like a player, then require
 * an accessible, enabled button there. Only a settled, ineligible list can
 * return an unavailable result. A missing control, load failure or broken disclosure must fail.
 */
export async function findTournamentLobbyAction(
  page: Page,
  action: 'register' | 'watch',
  holdMs = LONGEST_HOLD_MS
): Promise<{ button: Locator } | { button: null; reason: 'empty' | 'alternate-actions' }> {
  const board = page.locator('[data-arena-surface="lobby-board"][data-lobby-view="cards"]');
  await expect(board).toBeVisible({ timeout: 30_000 });
  const close = page.getByRole('button', { name: 'Close', exact: true }).first();
  if (await close.isVisible()) {
    await close.click();
    await expect(close).toBeHidden();
  }

  // Live Now excludes bagged events whose Open Tournament leads to a schedule.
  const live = action === 'watch';
  const filter = board
    .getByRole('navigation', { name: 'Quick Tournament Filters' })
    .getByRole('button', { name: live ? 'Live Now' : 'Upcoming', exact: true });
  // The choice is saved on the account, and every shard shares one account. The
  // page opens on its default, then shows what another shard saved last. Choosing
  // claims the filter, even when it already looks chosen (post-deploy 51870854606).
  await filter.click();
  await expect(async () => {
    if ((await filter.getAttribute('aria-pressed')) !== 'true') await filter.click();
    await expect(filter).toHaveAttribute('aria-pressed', 'true', { timeout: 2_000 });
  }).toPass({ timeout: 20_000 });

  const summary = page.locator('summary.lobby-row');
  const rows = board.locator('details').filter({ has: summary });
  const empty = board.getByText('No Tournaments Found', { exact: true });
  const failed = board.getByText('The Tournament List Could Not Be Loaded', { exact: true });
  await expect(rows.or(empty).or(failed).first()).toBeVisible({ timeout: 30_000 });
  if (await failed.isVisible()) throw new Error('Tournament list failed to load');
  if (await empty.isVisible()) return { button: null, reason: 'empty' };

  await waitOutEntryHold(page, rows, holdMs);

  const name = live ? watch : register;
  const eligible = rows.filter({ has: page.locator('button').filter({ hasText: name }) });
  if ((await eligible.count()) === 0) {
    const other = live
      ? // A live event still taking entries offers Late Register, not Watch. By day
        // every live event can be one of those (2026-12-24, post-deploy 51601914479).
        /^\s*(?:Return To Table|Check Re-Entry|Late Register(?:\s*\([^)]*\))?)\s*$/i
      : /^\s*(?:Watch|Open Tournament|View Schedule|Return To Table|Check Re-Entry|Unregister|Tournament Full|Entry Unavailable|Take A Seat(?:\s*\([^)]*\))?)\s*$/i;
    await expect(rows.first()).toBeVisible();
    const unknown = rows.filter({ hasNot: page.locator('button').filter({ hasText: other }) });
    if (await unknown.count()) {
      throw new Error('Tournament row missing an expected ' + action + ' or alternative action');
    }
    return { button: null, reason: 'alternate-actions' };
  }

  const row = eligible.first();
  if ((await row.getAttribute('open')) === null) await row.locator(summary).click();
  const button = row.getByRole('button', { name });
  await expect(button).toBeVisible();
  await expect(button).toBeEnabled();
  return { button };
}

export async function tournamentLobbyAction(page: Page, action: 'register' | 'watch') {
  return (await findTournamentLobbyAction(page, action)).button;
}
