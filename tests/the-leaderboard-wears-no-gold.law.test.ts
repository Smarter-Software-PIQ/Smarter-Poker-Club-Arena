import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/*
 * Dan, 2026-12-17: "we don't use yellow anywhere on smarter.poker". The
 * 2026-12-23 redesign brought gold headings, prizes and first place back under
 * thirty different colour codes, so this reads the hue and not the name.
 * Third place keeps its bronze, which is an orange brown.
 */
const COMPONENTS = 'src/components/leaderboard';
const FILES = [
  'src/pages/LeaderboardPage.css',
  'src/pages/LeaderboardPage.tsx',
  ...readdirSync(join(process.cwd(), COMPONENTS)).map((name) => `${COMPONENTS}/${name}`),
];
const COLOUR = /#([0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})\b|rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/gi;

function channels(match: RegExpMatchArray): number[] {
  if (!match[1]) return [match[2], match[3], match[4]].map(Number);
  const hex = match[1].length < 6 ? [...match[1]].map((digit) => digit + digit).join('') : match[1];
  return [0, 2, 4].map((at) => parseInt(hex.slice(at, at + 2), 16));
}

/** Yellow through gold: hue 35 to 70 degrees, with enough colour in it to see. */
export function isGold([red, green, blue]: number[]): boolean {
  const high = Math.max(red, green, blue);
  const spread = high - Math.min(red, green, blue);
  if (high === 0 || spread / high <= 0.12 || high !== red) return false;
  const hue = 60 * ((green - blue) / spread);
  return hue >= 35 && hue <= 70;
}

describe('the leaderboard wears no gold', () => {
  it('knows gold from bronze, chrome and blue', () => {
    expect(isGold([240, 194, 89])).toBe(true);
    expect(isGold([255, 215, 0])).toBe(true);
    expect(isGold([79, 52, 9])).toBe(true);
    expect(isGold([222, 143, 82])).toBe(false);
    expect(isGold([232, 243, 255])).toBe(false);
    expect(isGold([92, 167, 242])).toBe(false);
  });

  it.each(FILES)('%s', (file) => {
    const source = readFileSync(join(process.cwd(), file), 'utf8');
    const found = source
      .split('\n')
      .flatMap((line, index) =>
        [...line.matchAll(COLOUR)]
          .filter((match) => isGold(channels(match)))
          .map((match) => `line ${index + 1}: ${match[0]}`)
      );
    expect(found).toEqual([]);
    expect(source).not.toMatch(/:\s*(gold|goldenrod|yellow)\b/i);
  });
});
