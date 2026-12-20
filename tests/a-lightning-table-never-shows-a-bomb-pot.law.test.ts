/**
 * LAW - A LIGHTNING TABLE NEVER SHOWS A BOMB POT (Dan 2026-12-17 20:56 Chicago).
 *
 * "ALSO LIGHTNING GAMES DO NOT HAVE BOMB POTS, SO REMOVE THIS FROM THE TABLE
 * AND FROM THE GAME FUNCTIONALITY" - raised on a screenshot of NLH 0.50/1
 * Lightning showing "Bomb Pot In 24:26".
 *
 * The database holds the rule (20261218031113 stamps bombs off for every
 * Lightning game; 20261218151736 makes the game row refuse the combination).
 * The felt is the third layer: the bomb masthead line, the live bomb banner
 * and the bomb wheel are drawn only when the table's game is not a Lightning
 * game, so a stale snapshot or a future server regression cannot put a bomb
 * clock back on a Lightning table.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = readFileSync(join(__dirname, '..', 'src', 'pages', 'TablePage.tsx'), 'utf8');

describe('a Lightning table never shows a bomb pot', () => {
  it('is decided once, from the game being Lightning-capable', () => {
    expect(SRC).toContain('const bombPotsShown = lightningCapableClusterId === null;');
    const decided = SRC.indexOf('const bombPotsShown');
    const capable = SRC.indexOf('const lightningCapableClusterId =');
    expect(capable).toBeGreaterThan(0);
    expect(decided).toBeGreaterThan(capable);
  });

  it('gates every place the felt draws a bomb pot', () => {
    expect(SRC).toContain("{bombPotsShown && bombPotBadge && bombPotBadge.state !== 'live' && (");
    expect(SRC).toContain("{bombPotsShown && bombPotBadge?.state === 'live' && (");
    expect(SRC).toMatch(
      /\{bombPotsShown && bombWheelHands !== null && \(\s*<Suspense fallback=\{null\}>\s*<BombPotWheel/
    );
    // No other render of the badge or the wheel escapes the gate.
    // The kill-hand banner reads the badge only to stay out of its way and
    // draws no bomb, so it is the one render that needs no gate.
    const badgeRenders = (SRC.match(/\{[^{}\n]*bombPotBadge[^{}\n]*&& \(/g) ?? []).filter(
      (r) => !r.startsWith('{tableState.killHand &&')
    );
    expect(badgeRenders.length).toBe(2);
    for (const r of badgeRenders) expect(r, r).toContain('bombPotsShown');
    expect((SRC.match(/<BombPotWheel\b/g) ?? []).length).toBe(1);
  });
});
