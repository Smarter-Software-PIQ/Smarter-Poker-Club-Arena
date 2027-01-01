/**
 * AN AWARDED CUSTOM AVATAR IS SAVED TO ITS PLAYER (owner order, 2026-12-02)
 *
 * Dan: "When a player is awarded a custom avatar, it should auto save as their
 * Custom Avatar that they can always change back into."
 *
 * What broke: the November 11 awards were written only to
 * profiles.arena_avatar_url. The gallery lists saved custom art from
 * avatar_unlocks, so a player who picked a library avatar lost the only pointer
 * to her own art. The award must write the ownership row itself, in the exact
 * shape AvatarService reads back.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const sql = readFileSync(
  resolve(
    __dirname,
    '../supabase/migrations/20261231092310_an_awarded_custom_avatar_is_kept_by_its_player.sql'
  ),
  'utf8'
);
const service = readFileSync(resolve(__dirname, '../src/services/AvatarService.ts'), 'utf8');

describe('an awarded custom avatar is saved to its player', () => {
  it('saves on every award: insert or change of the arena avatar', () => {
    expect(sql).toMatch(
      /CREATE TRIGGER zz_ca_awarded_avatar_is_saved\s+AFTER INSERT OR UPDATE OF arena_avatar_url ON public\.profiles\s+FOR EACH ROW EXECUTE FUNCTION public\.fn_ca_awarded_avatar_is_saved\(\)/
    );
  });

  it('only an award saves: a browser edit cannot mint ownership', () => {
    expect(sql).toMatch(/NOT public\.fn_is_service_context\(\) THEN\s+RETURN NEW;/);
    expect(sql).toContain(
      'REVOKE ALL ON FUNCTION public.fn_ca_awarded_avatar_is_saved() FROM PUBLIC,anon,authenticated;'
    );
  });

  it('writes the row in the shape the gallery reads back', () => {
    expect(sql).toContain("VALUES (NEW.id, 'custom-art:' || v_path, 'operator_upload')");
    expect(sql).toContain('ON CONFLICT (user_id, avatar_id) DO NOTHING');
    expect(service).toContain("const CUSTOM_ART_UNLOCK_PREFIX = 'custom-art:';");
    expect(service).toContain(".eq('unlock_method', 'operator_upload')");
  });

  it('saves only paths the gallery will show', () => {
    // The two expressions in the trigger, and the reader's own acceptance test.
    const published =
      /^(?:https:\/\/smarter\.poker)?(\/avatars\/table\/custom_[a-z0-9_@.-]+\.(?:webp|png))$/;
    const galleryAccepts = /^\/avatars\/table\/[a-z0-9_@.-]+\.(?:webp|png)$/;
    expect(sql).toContain(
      "'^(?:https://smarter\\.poker)?(/avatars/table/custom_[a-z0-9_@.-]+\\.(?:webp|png))$'"
    );
    expect(service).toContain('/^\\/avatars\\/table\\/[a-z0-9_@.-]+\\.(?:webp|png)$/');
    for (const url of [
      'https://smarter.poker/avatars/table/custom_twin2983_532ff2c9e09d@2x.webp',
      '/avatars/table/custom_kaelastacks_20261105.png',
    ]) {
      const path = published.exec(url)?.[1];
      expect(path, url).toBeTruthy();
      expect(galleryAccepts.test(path!), url).toBe(true);
    }
    for (const url of [
      '/avatars/table/free_fox@2x.webp',
      'https://evil.example/avatars/table/custom_a.webp',
    ]) {
      expect(published.test(url), url).toBe(false);
    }
    // Generated art is saved only under the player's own storage key.
    expect(sql).toContain("(generated/' || NEW.id::text || '_[a-z0-9_]+\\.png)$'");
  });

  it('never rolls an appearance change back over a save', () => {
    expect(sql).toMatch(/EXCEPTION WHEN OTHERS THEN\s+RAISE WARNING/);
  });

  it('installs in the daily window and restores the awards that were never saved', () => {
    expect(sql).toContain('-- @install-window: daily-maintenance');
    expect(sql).toContain('-- @locks: public.profiles');
    expect(sql).toContain('/avatars/table/custom_twin2983_532ff2c9e09d@2x.webp');
  });
});
