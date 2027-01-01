/**
 * Dan, 2026-12-31: every reward pop-up must look premium, with depth, on every day.
 * The reward pop-up here stands the reward on World Hub's lit table (RewardPop there),
 * and each reward in the catalog has the large picture that scene needs.
 */
import { existsSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('draws the reward pop-up from the stage', () => {
  const card = readFileSync('src/components/member-rewards/MemberRewardCard.tsx', 'utf8');
  expect(card).toMatch(/mr-art-pop"[\s\S]*<RewardStage art=\{details\.art\} \/>/);
  expect(existsSync('src/components/member-rewards/reward-stage-v1.webp')).toBe(true);
});

it('has the large picture of every reward', () => {
  const { index } = JSON.parse(readFileSync('public/rewards/daily-v2/catalog.json', 'utf8')) as {
    index: { art: string }[];
  };
  expect(index.length).toBeGreaterThan(50);
  for (const art of new Set(index.map((row) => row.art))) {
    const file = `public/rewards/daily-v2/hd/${art}.webp`;
    expect(existsSync(file), file).toBe(true);
    const bytes = readFileSync(file);
    expect(bytes.toString('latin1', 12, 16), file).toBe('VP8X');
    // A pop-up shows it large and phones are sharp: 500px or more on its long side.
    const side = Math.max(bytes.readUIntLE(24, 3), bytes.readUIntLE(27, 3)) + 1;
    expect(side, file).toBeGreaterThanOrEqual(500);
  }
});
