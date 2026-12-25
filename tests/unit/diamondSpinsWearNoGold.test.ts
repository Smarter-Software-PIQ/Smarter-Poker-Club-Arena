/**
 * NO YELLOW OR GOLD ON THE DIAMOND SPINS PAGES (owner ruling 2026-12-17).
 *
 * The prize bays, the lobby's figures, the setup's guarantee line, the Crash
 * jet and the lobby's art were gold until 2026-12-22. A list of banned hex
 * codes would miss the next shade, so every colour these files spell is read
 * by its hue: a clearly saturated, clearly visible yellow or gold fails.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '../..');
const FOLDERS = ['games', 'wheel', 'crash', 'plinko'].map((d) => `src/components/${d}`);
const FILES = [
  ...FOLDERS.flatMap((dir) =>
    readdirSync(join(ROOT, dir))
      .filter((f) => /\.(css|tsx)$/.test(f))
      .map((f) => `${dir}/${f}`)
  ),
  'src/pages/DiamondGamesPage.module.css',
  'src/pages/diamondGames.module.css',
  'src/pages/diamondPlinko.module.css',
  ...['Wheel', 'Games', 'Plinko', 'Crash', 'Choice'].map((n) => `src/pages/Diamond${n}Page.tsx`),
];
const code = (p: string) =>
  readFileSync(join(ROOT, p), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/[^\n]*/g, '$1');

/** Warm light inside a picture, not a colour the page wears: fire and headlights. */
const PICTURED: Record<string, string[]> = {
  'src/components/games/ChoiceScene.tsx': ['ffd7a3'],
  'src/components/games/MinesGrid.module.css': ['ffdf89a8', 'ffa34366'],
  'src/components/crash/CrashCurve.module.css': ['ffa03c'],
};

/** True for a colour a person would call yellow or gold. */
function isGold(hex: string): boolean {
  const full = hex.length < 6 ? [...hex.slice(0, 3)].map((c) => c + c).join('') : hex.slice(0, 6);
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16));
  const max = Math.max(r, g, b);
  const spread = max - Math.min(r, g, b);
  if (max < 110 || spread / max < 0.3 || max !== r) return false;
  const hue = (60 * (g - b)) / spread;
  return hue >= 30 && hue <= 65;
}

describe('the Diamond Spins pages wear no gold', () => {
  it('knows gold when it sees it', () => {
    for (const gold of ['ffd700', 'ffc93c', 'ffd98a', 'ffd992', 'ffb22e66', 'ead09e', 'fc3'])
      expect(isGold(gold), gold).toBe(true);
    for (const ours of ['a0e6ff', '45adff', 'f4f7fb', 'ff5b6e', 'c8ffd2', '141d2b', 'fff'])
      expect(isGold(ours), ours).toBe(false);
  });

  it.each(FILES)('%s spells no gold', (file) => {
    const source = code(file);
    const hexes = [...source.matchAll(/(?:#|0x)([0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3})\b/gi)].map(
      (m) => m[1].toLowerCase()
    );
    const channels = [...source.matchAll(/rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/g)].map((m) =>
      m
        .slice(1, 4)
        .map((n) => Number(n).toString(16).padStart(2, '0'))
        .join('')
    );
    const found = [...hexes, ...channels].filter((c) => isGold(c) && !PICTURED[file]?.includes(c));
    expect(found).toEqual([]);
    expect(code(file)).not.toMatch(/var\(--realism-gold/);
  });

  it('the lobby shows neither the golden eagle nor the gold laurel', () => {
    const css = code('src/pages/DiamondGamesPage.module.css');
    expect(css).not.toMatch(/golden-eagle|console-art\/diamond\.webp/);
    expect(css).toContain('membership-obsidian-spade.webp');
    expect(css).toContain('diamond-chrome-laurel.webp');
  });
});
