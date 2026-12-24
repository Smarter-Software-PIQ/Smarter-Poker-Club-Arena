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
 * This law holds the PAGES: a player page may not print a chance, an average or a
 * return. That the browser is not handed the wheel's numbers at all is held by
 * tests/the-browser-holds-no-wheel-odds.law.test.ts. The draw is still proven: the
 * tests keep the law's own weights (tests/helpers/wheelDraw) and refuse a receipt
 * that departs from them. Operator pages are not in scope.
 *
 * Registry: docs/laws.d/diamond-spins-show-no-odds.md
 */
import { describe, expect, it, vi } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import fixture from './fixtures/diamond-spins/wheel-v6-postgres-receipts.json';
import { assertWheelAward } from '../src/utils/wheelAward';
import { verifyReceiptAgainstTheLaw as verifyWheelReceiptFairness } from './helpers/wheelDraw/receiptFairness';
import { parseWheelSpinReceipt } from '../src/services/DiamondWheelService';

vi.mock('../src/lib/supabase', () => ({ supabase: {} }));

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

  /* THE ODDS ARE HIDDEN, NOT UNVERIFIED. The real verifiers are run on receipts
     PostgreSQL sealed: the honest one passes, and the same receipt with one
     stated probability changed is refused. Reading the verifiers' text could
     not tell a check that runs from a check that is merely written. */
  it('a sealed receipt still verifies, and one with a changed probability is refused', async () => {
    const raw = Object.values(fixture.receipts as unknown as Record<string, object>).find(
      (receipt) => 'secondary' in receipt && receipt.secondary
    );
    expect(raw, 'the fixture holds an upgraded spin').toBeTruthy();
    // The same door every live spin comes through; it runs assertWheelAward.
    const upgraded = parseWheelSpinReceipt(raw);
    expect((await verifyWheelReceiptFairness(upgraded)).fair).toBe(true);

    const main = structuredClone(upgraded);
    main.segments![0].probability += 0.01;
    expect((await verifyWheelReceiptFairness(main)).fair).toBe(false);

    const upgrade = structuredClone(upgraded);
    upgrade.secondary!.segments[0].probability += 0.01;
    expect(() => assertWheelAward(upgrade)).toThrow('The Wheel Award Could Not Be Confirmed');
  });
});
