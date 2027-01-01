import { sizedStorageUrl } from '../src/utils/avatarGenerator';
import { describe, expect, it } from 'vitest';
import { seatPortrait } from '../src/components/table/seatPortrait';
import { AVATAR_CROWN_TOP } from '../src/components/table/avatarCrownBounds';
import { readFileSync } from 'node:fs';

describe('chest portraits on the rail', () => {
  it('keeps both ears inside the center pair of nine-handed seats at both densities', () => {
    for (const [name, half] of [
      ['free_owl', 77],
      ['vip_tiger_boss', 55],
    ] as const)
      for (const density of ['', '@2x']) {
        const url = '/avatars/table/' + name + density + '.webp';
        const base = seatPortrait(url)!;
        const crop = seatPortrait(url, 'middle')!;
        expect(crop.start).toBe(base.start);
        expect(crop.aspect * crop.height).toBeCloseTo(base.aspect * base.height);
        expect(half / (340 * crop.height)).toBeLessThan(0.275);
      }
  });
  it('frames all shipped density variants and all personally commissioned portraits', () => {
    const files = Object.keys(AVATAR_CROWN_TOP);
    expect(files.filter((f) => f.startsWith('custom_')).length).toBeGreaterThanOrEqual(32);
    expect(files.length).toBeGreaterThanOrEqual(282);
    expect(files.filter((f) => f.startsWith('vip_club25_'))).toHaveLength(50);
    for (const file of files) {
      const crop = seatPortrait('/avatars/table/' + file + '?art=1')!;
      if (/^(free|vip)_/.test(file))
        expect(crop.start, file).toBeCloseTo(Math.max(0, AVATAR_CROWN_TOP[file] - 0.012), 5);
      expect(crop.height + AVATAR_CROWN_TOP[file], file).toBeLessThanOrEqual(1);
      expect(crop.height, file).toBeLessThan(0.7);
      expect(crop.aspect, file).toBeGreaterThan(1);
    }
    expect(
      seatPortrait('/storage/v1/object/public/custom-avatars/generated/abc.png')
    ).toBeDefined();
    expect(seatPortrait('/custom-avatars/avatars/free/owner_abc.png?width=384')).toEqual({
      start: 0.1,
      height: 0.68,
      aspect: 1 / 0.68,
    });
    const generated =
      'https://example.com/storage/v1/object/public/custom-avatars/generated/abc.png';
    const rendered = sizedStorageUrl(generated, 84);
    expect(rendered).toContain('resize=contain');
    expect(seatPortrait(rendered)).toEqual(seatPortrait(generated));
    expect(seatPortrait('/uploads/photo.jpg')).toBeUndefined();
  });
  it('keeps a bounty from reducing the portrait and keeps the table details legible', () => {
    const css = readFileSync('src/components/table/SeatSlot.css', 'utf8');
    expect(css).not.toContain('--sp-bounty-room');
    expect(css).toContain('100% - var(--vh-fan-w) - var(--frame-inset, 8px)');
    expect(readFileSync('src/pages/TablePage.css', 'utf8')).toContain(
      'clamp(0.8125rem, 6.6cqw, 1.125rem)'
    );
  });
});
