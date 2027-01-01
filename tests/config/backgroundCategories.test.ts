import { readFileSync } from 'node:fs';
import { liveDesignId, vipExclusiveDesign, isFeltUnlocked } from '../../src/lib/tableTheme';
import {
  TABLE_SKIN_IDS,
  TABLE_SKIN_THUMBNAILS,
  TABLE_BACKGROUND_THUMBNAILS,
} from '../../src/assets/tableAssets';
import { TABLE_BACKGROUND_IDS } from '../../src/assets/tableAssets';
import { BACKGROUND_SKIN_IDS } from '../../src/components/table/ThemeSettingsModal';

describe('background customization categories', () => {
  it('provides ten recognizable place backgrounds', () => {
    expect(TABLE_BACKGROUND_IDS.filter((id) => id.startsWith('place_'))).toHaveLength(10);
  });

  it('provides ten poker-pattern skins', () => {
    expect(BACKGROUND_SKIN_IDS.size).toBe(10);
    expect([...BACKGROUND_SKIN_IDS].every((id) => TABLE_BACKGROUND_IDS.includes(id))).toBe(true);
  });

  it('keeps rooms and places separate from pattern skins', () => {
    expect(TABLE_BACKGROUND_IDS.filter((id) => !BACKGROUND_SKIN_IDS.has(id))).toHaveLength(25);
  });
});

describe('VIP scenery follows the current entitlement', () => {
  const sql = readFileSync(
    'supabase/migrations/20261230065524_vip_exclusive_table_and_room_designs.sql',
    'utf8'
  );
  for (const [tab, ids, thumbs, fallback] of [
    ['table', TABLE_SKIN_IDS, TABLE_SKIN_THUMBNAILS, 'classic_black'],
    ['background', TABLE_BACKGROUND_IDS, TABLE_BACKGROUND_THUMBNAILS, 'midnight'],
  ] as const) {
    it('lends five ' + tab + ' designs with no permanent purchase SKU', () => {
      const exclusive = ids.filter((id) => vipExclusiveDesign(tab, id));
      expect(exclusive).toHaveLength(5);
      for (const id of exclusive) {
        expect(liveDesignId(tab, id, true)).toBe(id);
        expect(liveDesignId(tab, id, false)).toBe(fallback);
        expect(thumbs[id]).toBeTruthy();
        expect(sql).toContain(`('${tab}_id', '${id}', 'vip')`);
        if (tab === 'table') expect(isFeltUnlocked(id)).toBe(false);
      }
      for (const id of ids.filter((id) => !exclusive.includes(id)))
        expect(liveDesignId(tab, id, false)).toBe(id);
      expect(sql).not.toMatch(/INSERT INTO public.(?:theme_asset_unlocks|feature_pricing)/i);
    });
  }
});
