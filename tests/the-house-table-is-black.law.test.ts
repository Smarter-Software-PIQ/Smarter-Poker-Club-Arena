/**
 * LAW: the house table is black. Owner ruling: "The poker table felt is BLACK by
 * default, not green. The player can change it."
 *
 * Why it broke: the default was spelled out as `classic_green` in the theme hook,
 * the studio modal, two previews, the fallback resolver, the House Classic preset
 * and the database column. No test held the ruling, and the note beside the
 * default asked only that the copies agree with each other, so they agreed on green.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_TABLE_SKIN_ID, TABLE_SKINS, TABLE_SKIN_IDS } from '../src/assets/tableAssets';
import { feltDesign, resolveSkin, THEME_PRESET_CATALOG } from '../src/lib/tableTheme';

const ROOT = resolve(__dirname, '..');
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');

describe('the house table is black', () => {
  it('is a real, free table a player can pick again', () => {
    expect(DEFAULT_TABLE_SKIN_ID).toBe('classic_black');
    expect(TABLE_SKIN_IDS).toContain('classic_black');
    expect(TABLE_SKINS.classic_black).not.toBe(TABLE_SKINS.classic_green);
    expect(feltDesign('classic_black').tier).toBe('standard');
    expect(feltDesign('classic_green').tier).toBe('standard');
  });

  it('is what an unknown or missing table paints', () => {
    for (const id of ['', 'nope']) expect(resolveSkin(id)).toBe(TABLE_SKINS.classic_black);
    expect(feltDesign(null).id).toBe('classic_black');
    expect(THEME_PRESET_CATALOG.find((p) => p.id === 'default-dark')?.table_id).toBe(
      'classic_black'
    );
  });

  it('is never spelled out again as green in a default or a fallback', () => {
    for (const file of [
      'src/hooks/useUserThemeSettings.ts',
      'src/components/table/ThemeSettingsModal.tsx',
      'src/components/table/TableStudioGameplayPreview.tsx',
      'src/lib/tableTheme.ts',
    ]) {
      expect(read(file), file).not.toMatch(
        /table_id: 'classic_green'|\|\| TABLE_SKINS\.classic_green/
      );
    }
  });

  it('is what the live post-deploy checks expect of House Classic', () => {
    // #13989 moved the default and left these on green, so every release check failed.
    const wanted = THEME_PRESET_CATALOG.find((p) => p.id === 'default-dark')?.table_id;
    const runtime = read('tests/e2e/gameplay-customization-runtime.spec.ts');
    expect(/const BASELINE = \{[^}]*table_id: '([^']+)'/.exec(runtime)?.[1]).toBe(wanted);
    const studio = read('tests/e2e/production-customization-realtime.spec.ts');
    expect(/'House Classic': \{\s*table: '([^']+)'/.exec(studio)?.[1]).toBe(wanted);
  });

  it('matches the last default the database was given', () => {
    const dir = 'supabase/migrations';
    const last = readdirSync(join(ROOT, dir))
      .sort()
      .flatMap((name) => [
        ...read(join(dir, name)).matchAll(/ALTER COLUMN table_id SET DEFAULT '([^']+)'/g),
      ])
      .at(-1)?.[1];
    expect(last).toBe(DEFAULT_TABLE_SKIN_ID);
  });
});
