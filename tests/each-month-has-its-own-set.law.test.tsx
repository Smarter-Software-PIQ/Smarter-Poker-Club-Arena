// Every month drew four of the same eight cosmetics, so a returning player opened a
// chest of things already owned (December 30, 2026). Each month now has its own set,
// and a piece reaches a month only with art, a label and a place that draws it.
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
vi.mock('../src/lib/supabase', () => ({ supabase: {} }));
import { RewardPortrait, WornBadges } from '../src/components/member-rewards/WornRewards';
import { frames, wornArt } from '../src/components/member-rewards/wornRewardState';
import {
  monthlyItems,
  monthlySets,
  monthlyTheme,
} from '../src/components/member-rewards/monthlySets';
import { currentRewardAppearance } from '../src/components/member-rewards/useRewardAppearance';

const art = 'public/rewards/daily-v2/';
const catalog = JSON.parse(readFileSync(art + 'catalog.json', 'utf8')).index;
const migration = readFileSync(
  'supabase/migrations/' +
    readdirSync('supabase/migrations').find((f) =>
      f.endsWith('_each_month_has_its_own_original_cosmetic_set.sql')
    ),
  'utf8'
);
/** Pixel size of a WebP file, from its own header. */
function size(path: string) {
  const b = readFileSync(path);
  const kind = b.toString('latin1', 12, 16);
  if (kind === 'VP8X') return [1 + b.readUIntLE(24, 3), 1 + b.readUIntLE(27, 3)];
  if (kind === 'VP8L') {
    const bits = b.readUInt32LE(21);
    return [(bits & 0x3fff) + 1, ((bits >> 14) & 0x3fff) + 1];
  }
  return [b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff];
}
afterEach(cleanup);

describe('each month has its own set', () => {
  it('is twelve months of a card back, a frame, a badge and a pin', () => {
    expect(monthlySets.map((set) => set.key)).toEqual(
      Array.from({ length: 12 }, (_, i) => 'm27' + String(i + 1).padStart(2, '0'))
    );
    expect(new Set(monthlyItems.map((item) => item.label)).size).toBe(48);
    for (const { key, theme } of monthlySets) expect(migration).toContain(`('${key}','${theme}')`);
  });
  it.each(monthlyItems)('$label has its art, its catalog entry and its reader', (item) => {
    expect(catalog.filter((row: { id: string }) => row.id === item.id)).toEqual([
      expect.objectContaining({ art: item.art, label: item.label, kind: 'Monthly Cosmetic' }),
    ]);
    expect(existsSync(art + item.art + '.webp')).toBe(true);
    expect(statSync(art + item.art + '.webp').size).toBeLessThan(60_000);
    const look = currentRewardAppearance(
      [{ item: item.id, catalogSlot: item.slot, equippedAt: '', expiresAt: null }],
      0
    );
    if (item.slot === 'deck') {
      expect(look.deckImage).toContain(item.art + '.webp');
      for (const [url, wide] of [
        [look.deckBackUrl, 320],
        [look.deckCompactBackUrl, 160],
      ] as const)
        expect(size('public/' + url.slice(url.indexOf('cards/')))).toEqual([wide, wide * 1.5]);
    } else expect(wornArt[item.id]).toEqual({ art: item.art, label: item.label });
  });
  it('gives every frame the opening the portrait is cut for', () => {
    expect(frames.size).toBe(13);
    for (const id of frames) expect(size(art + wornArt[id].art + '.webp')).toEqual([287, 305]);
  });
  it('draws a monthly frame round the portrait and never as a badge', () => {
    const worn = ['cosmetic-m2701-badge', 'cosmetic-m2701-frame'];
    render(
      <RewardPortrait worn={worn} size={84}>
        <WornBadges worn={worn} />
      </RewardPortrait>
    );
    expect(screen.getByRole('img', { name: 'North Star Frame' })).toBeTruthy();
    expect(screen.getAllByRole('img')).toHaveLength(2);
  });
  it('names the month, and leaves the original rotation unnamed', () => {
    expect(monthlyTheme(['cosmetic-m2712-pin'])).toBe('Evergreen');
    expect(monthlyTheme(['cosmetic-rivercrest'])).toBeUndefined();
  });
});
