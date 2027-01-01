/**
 * Dan, 2026-12-31: the check-in header showed a flat glyph pushed off the center of
 * its medallion, over a service bell and speaker, while the banner below it had the
 * painted gift box. Two rules had fought over the emblem: the shared one insets it
 * 10% and each page made it relative again, so the inset became a shift.
 */
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const read = (path: string) => readFileSync(path, 'utf8');
const pages = [
  'src/components/member-rewards/MemberRewardCard.tsx',
  'src/pages/DailyBonusPage.tsx',
];

it.each(pages)('%s wears the painted gift box over the diamonds', (page) => {
  const source = read(page);
  expect(source).toContain('src={checkInEmblem}');
  expect(source).toContain('checkInPanorama');
  expect(source).not.toMatch(/glyph-gift|signal-desk-hero/);
});

it('serves two real pictures', () => {
  const art = read('src/components/member-rewards/checkInArt.ts');
  const files = [...art.matchAll(/from '\.\/([^']+\.webp)'/g)].map((m) => m[1]);
  expect(files).toHaveLength(2);
  for (const file of files) {
    const bytes = readFileSync('src/components/member-rewards/' + file);
    expect(bytes.toString('latin1', 8, 12)).toBe('WEBP');
    expect(bytes.length).toBeGreaterThan(8000);
  }
});

it('leaves centering the emblem to the one shared rule', () => {
  const shared = read('src/styles/vipRewards.css').match(
    /\.vip-rewards \.arena-mast-medallion > img \{([^}]*)\}/
  )?.[1];
  expect(shared).toContain('position: absolute');
  expect(shared).toContain('inset: 10%');
  for (const css of [
    'src/components/member-rewards/memberRewardsArena.css',
    'src/pages/DailyBonusPage.css',
  ]) {
    expect(read(css)).not.toMatch(/__emblem|arena-mast-medallion/);
  }
});
