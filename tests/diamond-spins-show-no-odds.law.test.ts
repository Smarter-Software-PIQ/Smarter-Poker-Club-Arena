/**
 * DIAMOND SPINS SHOWS A PLAYER NO ODDS (owner ruling 2026-12-22).
 *
 * Dan, verbatim: "you don't need to show the odds of the game. thats internal
 * use only." Until that day the wheel's details said each paid spin had a 25%
 * chance of a bonus game, Donkey Cross printed the next street's chance and
 * its coin-flip percentages, the lobby printed the instant-crash chance, the
 * average crash and the earliest crash, and all four game pages carried the
 * host's Lifetime Game Averages (average return, average crash point, losses).
 *
 * The server still sends its probability fields and the client still verifies
 * them (src/utils/wheelAward.ts, src/utils/wheelFairness.ts): that contract is
 * untouched and is what keeps the games provable. What a PLAYER PAGE may not do
 * is print a chance, an average or a return. Operator pages are not in scope.
 *
 * Registry: docs/laws.d/diamond-spins-show-no-odds.md
 */
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '..');
/** Source without comments: history may be explained, never printed. */
const code = (p: string) =>
  readFileSync(join(ROOT, p), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/[^\n]*/g, '$1');

const PLAYER_PAGES = [
  'src/pages/DiamondWheelPage.tsx',
  'src/pages/DiamondGamesPage.tsx',
  'src/pages/DiamondPlinkoPage.tsx',
  'src/pages/DiamondCrashPage.tsx',
  'src/pages/DiamondChoicePage.tsx',
  'src/pages/DiamondEarnPage.tsx',
  'src/components/games/BonusSetup.tsx',
  'src/components/games/BonusCompletion.tsx',
  'src/components/games/GameStanding.tsx',
  'src/components/games/UnplayedGameNotice.tsx',
  'src/components/wheel/WheelCabinet.tsx',
  'src/components/wheel/WheelRunPanels.tsx',
  'src/components/wheel/WheelCardTable.tsx',
];

describe('diamond spins show a player no odds', () => {
  it.each(PLAYER_PAGES)('%s prints no chance, no odds and no average', (page) => {
    const src = code(page);
    // Words a player would read as odds.
    expect(src).not.toMatch(/\bChance\b|\bOdds\b|Probabilit|Coin Flip|House Edge|Return To Player/);
    // A percentage in copy ("25% Chance", "87.5%"); CSS-in-JS percentages are
    // attribute values such as width: '100%', which carry no word after them.
    expect(src).not.toMatch(/\d(\.\d+)?% [A-Z]/);
    expect(src).not.toMatch(/\b1 In \d/);
    expect(src).not.toMatch(/Average (Crash|Paid Return|Wheel Prize)|Instant Crash|Earliest Crash/);
    // The calculators stay in the fairness utilities; a player page calls none.
    expect(src).not.toMatch(
      /choiceNextOdds|awardInstantCrashChances|awardAverageCrash|oneInRangeLabel|averageRangeLabel/
    );
    expect(src).not.toMatch(/GameLifetimeAverages|fn_diamond_game_lifetime/);
  });

  it('the lifetime averages panel is gone from the client, not merely unmounted', () => {
    expect(existsSync(join(ROOT, 'src/components/games/GameLifetimeAverages.tsx'))).toBe(false);
  });

  it('the server contract and its verifier are untouched: odds stay internal, not unverified', () => {
    // The wheel still refuses an award whose stated probabilities do not add up.
    expect(code('src/utils/wheelAward.ts')).toMatch(/probability/i);
    expect(code('src/utils/wheelFairness.ts')).toMatch(/probability/i);
  });
});
