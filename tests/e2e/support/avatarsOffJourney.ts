/**
 * AVATARS OFF, SIGNED IN, AT A LIVE TABLE (2026-12-30).
 *
 * The isolated spectator turns Show Avatars off in Table Settings, taps a
 * player's name, saves a private note, loads the page again and reads the note
 * back from the same name, then clears it. A fresh page has no memory of the
 * first, so both the setting and the note came from the account.
 *
 * It lives in the scoped phone proof because that runs for every publish. The
 * full suite is replaced by the next publish: on the day this was written it
 * finished for none of the last ten.
 */
import { expect, type Page } from '@playwright/test';

const NOTE = 'Avatars Off Certification: Folds To A Raise.';
const WAIT = 30_000;
const TABLE = '.table-page:visible';

/** The write a control made reached the account. */
export const waitForAccountSave = (page: Page, table: string) => {
  const pending = page.waitForResponse(
    (response) =>
      !['GET', 'HEAD', 'OPTIONS'].includes(response.request().method()) &&
      response.url().includes(table),
    { timeout: WAIT }
  );
  // Prevent an unhandled rejection if the subsequent tap fails before awaiting `pending`.
  pending.catch(() => {});
  return pending;
};
const saved = waitForAccountSave;

export async function proveAvatarsOffNotes(page: Page, open: () => Promise<void>) {
  await open();
  const pictures = page.locator(`${TABLE} .seat__avatar-img`);
  await expect(pictures.first()).toBeVisible({ timeout: WAIT });

  await page.getByRole('button', { name: 'Table Menu' }).tap();
  await page.getByRole('menuitem', { name: 'Table Settings', exact: true }).tap();
  const show = page.getByRole('switch', { name: 'Show Avatars', exact: true });
  await expect(show).toHaveAttribute('aria-checked', 'true', { timeout: WAIT });
  const setting = saved(page, 'user_table_setting');
  await show.tap();
  expect((await setting).ok(), 'the account kept Show Avatars off').toBe(true);
  await page.getByRole('button', { name: 'Close Table Settings' }).tap();
  await expect(pictures, 'avatars off: no picture is left').toHaveCount(0, { timeout: WAIT });

  const playerId = await page
    .locator(`${TABLE} .seat:has(.seat__name-menu)`)
    .first()
    .getAttribute('data-player-id', { timeout: WAIT });
  expect(playerId, 'a seated player with a name to tap').toBeTruthy();
  const name = page.locator(`${TABLE} .seat[data-player-id="${playerId}"] .seat__name-menu`);
  const notes = page.getByRole('dialog', { name: 'Player Notes', exact: true });
  const field = notes.getByRole('textbox', { name: 'Notes About This Player' });
  const openNote = async (door: string) => {
    // A real tap: the point is what a finger can reach.
    await name.tap({ timeout: WAIT });
    await page
      .locator('.throwable-selector')
      .getByRole('button', { name: door, exact: true })
      .tap({ timeout: WAIT });
    await expect(field).toBeEnabled({ timeout: WAIT });
  };
  const save = async (text: string) => {
    await field.fill(text);
    const write = saved(page, 'player_note');
    await notes.getByRole('button', { name: 'Save Note', exact: true }).tap();
    expect((await write).ok(), 'the account kept the note').toBe(true);
    await expect(notes).toHaveCount(0, { timeout: WAIT });
  };

  await openNote('Add A Note On This Player');
  await save(NOTE);
  await open();
  await expect(name, 'a fresh page keeps avatars off').toBeVisible({ timeout: WAIT });
  await expect(pictures).toHaveCount(0);
  await openNote('Edit Your Note On This Player');
  await expect(field, 'the note is read back on a fresh page').toHaveValue(NOTE);
  await save('');
  console.log(
    'AVATARS_OFF_LIVE',
    JSON.stringify({ setting: 'kept', note: 'saved, read, cleared' })
  );
}
