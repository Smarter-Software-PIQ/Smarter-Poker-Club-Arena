/**
 * AVATARS OFF, SIGNED IN, ON THE DEPLOYED TABLE (2026-12-30).
 *
 * A certification account turns Show Avatars off, opens the opponent's menu
 * from the name, saves a note, reloads, and reads it back from the same name;
 * then opens its own Player Hub from its own name. The stored row is read from
 * the database, so the editor's memory proves nothing here. The setting and
 * the note are put back before it returns.
 */
import { expect, type Locator, type Page } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';

const NOTE = 'Avatars Off Certification: Folds To A Raise.';

export async function proveAvatarsOffNotes(options: {
  page: Page;
  table: Locator;
  client: SupabaseClient;
  userId: string;
  opponentId: string;
  /** Loads the table again and waits until it is ready to use. */
  reload: () => Promise<void>;
  timeoutMs: number;
}): Promise<void> {
  const { page, table, client, userId, opponentId, reload, timeoutMs } = options;
  const setAvatars = async (show: boolean) => {
    const { error } = await client
      .from('user_table_settings')
      .upsert({ user_id: userId, show_avatars: show }, { onConflict: 'user_id' });
    if (error) throw error;
    await reload();
    const pictures = table.locator('.seat__avatar-img');
    if (show) await expect(pictures.first()).toBeVisible({ timeout: timeoutMs });
    else await expect(pictures).toHaveCount(0, { timeout: timeoutMs });
  };
  const opponentName = table.locator('[data-seat-wrapper="2"] .seat__name-menu');
  const notes = page.getByRole('dialog', { name: 'Player Notes', exact: true });
  const field = notes.getByRole('textbox', { name: 'Notes About This Player' });
  const openNote = async () => {
    // A real tap: the point of this journey is what a finger can reach.
    await opponentName.tap({ timeout: timeoutMs });
    await page
      .locator('.throwable-selector')
      .getByRole('button', { name: /^(Add A Note|Edit Your Note) On This Player$/ })
      .click({ timeout: timeoutMs });
    await expect(field).toBeEnabled({ timeout: timeoutMs });
  };
  const save = async (text: string) => {
    await field.fill(text);
    await notes.getByRole('button', { name: 'Save Note', exact: true }).click();
    await expect(notes).toHaveCount(0, { timeout: timeoutMs });
    const { data, error } = await client
      .from('player_notes')
      .select('notes')
      .eq('user_id', userId)
      .eq('target_user_id', opponentId)
      .maybeSingle();
    if (error) throw error;
    return (data?.notes as string | undefined) ?? null;
  };

  await setAvatars(false);
  await openNote();
  expect(await save(NOTE), 'avatars off: the note is stored').toBe(NOTE);
  await reload();
  await expect(table.locator('.seat__avatar-img')).toHaveCount(0, { timeout: timeoutMs });
  await openNote();
  await expect(field, 'avatars off: the note is read back after a reload').toHaveValue(NOTE);
  expect(await save(''), 'avatars off: the note is cleared').toBeNull();

  await table.locator('.seat-wrapper--hero .seat__name-menu').tap({ timeout: timeoutMs });
  const hub = page.getByRole('dialog', { name: 'Player Hub', exact: true });
  await expect(hub, 'avatars off: the hero opens their own hub').toBeVisible({
    timeout: timeoutMs,
  });
  await page.keyboard.press('Escape');
  await expect(hub).toHaveCount(0);

  await setAvatars(true);
  console.log(
    '[avatars-off] signed in with avatars off: opponent menu from the name, note saved, read back after a reload and cleared, own hub opened from the hero name, setting restored'
  );
}
