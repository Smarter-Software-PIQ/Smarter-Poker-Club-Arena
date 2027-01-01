/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  LAW: CHIP PAYOUTS ALWAYS DISPLAY TWO DECIMAL PLACES (2026-12-27)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Owner direction (2026-12-27):
 *   "MAKE SURE THAT PAYOUTS INCLUDE THE DECIMAL PLACES WHEN EVER DISPLAYED.
 *    THE 830.3 SHOULD BE 830.30 THE 111.9 SHOULD BE 119.90 AND THE 94 SHOULD
 *    BE 94.00. MAKE THOSE CORRECTIONS NOW. AND THEN HARDEN IT SO IT CAN'T
 *    BREAK OR REGRESS AGAIN"
 *
 * What went wrong:
 *   1. `formatPrizeAtUnit(amount, CHIP_UNIT_CENTS)` delegated to
 *      `formatTableChips(amount)`, which used `toLocaleString('en-US',
 *      { maximumFractionDigits: 2 })` without `minimumFractionDigits: 2`.
 *      Trailing zeros were stripped: `830.30` printed as `830.3`, `111.90`
 *      printed as `111.9`, and `94.00` printed as `94`.
 *   2. `formatPrizeCentsAtUnit(cents, CHIP_UNIT_CENTS)` had an `if (rem === 0)`
 *      branch that stripped `.00` from whole-chip payouts.
 *   3. Five payout display surfaces bypassed `formatPrizeAtUnit`:
 *      - `RewardsTab.tsx` (`heroBustNowPrize` used `chips()`)
 *      - `DetailOverviewTab.tsx` (`podiumPrize` used `chipsCompact()` on ints)
 *      - `TournamentResultsPage.tsx` (`unitAmount` used `formatAmount()`)
 *      - `TournamentInfoPanel.tsx` (Prizes tab used `compactChips()`)
 *      - `TournamentPage.tsx` (payout rows & final standings used `compactChips()`)
 *
 * This law pins both the shared formatters and every payout display surface so
 * trailing zeros can never be dropped again. Diamond payouts (`unit > 1`) stay
 * whole indivisible integers with no decimal point.
 */

import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { formatPrizeAtUnit, formatPrizeCentsAtUnit } from '../src/utils/format';
import { formatTournamentPrize } from '../src/lib/tournamentFormatting';
import { placePrize } from '../src/components/tournament/details/types';
import { CHIP_UNIT_CENTS, DIAMOND_UNIT_CENTS } from '../server/src/tournament/tournamentUnit';

const ROOT = path.resolve(__dirname, '..');
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const TWO_DECIMAL_PATTERN = /^-?\d{1,3}(?:,\d{3})*\.\d{2}$/;

describe('LAW: chip payouts always display two decimal places', () => {
  it('formats the exact reported regression figures with two decimal places', () => {
    expect(formatPrizeAtUnit(980.24, CHIP_UNIT_CENTS)).toBe('980.24');
    expect(formatPrizeAtUnit(830.3, CHIP_UNIT_CENTS)).toBe('830.30');
    expect(formatPrizeAtUnit(111.9, CHIP_UNIT_CENTS)).toBe('111.90');
    expect(formatPrizeAtUnit(94, CHIP_UNIT_CENTS)).toBe('94.00');
    expect(formatPrizeAtUnit(76.09, CHIP_UNIT_CENTS)).toBe('76.09');

    expect(formatPrizeCentsAtUnit(98024, CHIP_UNIT_CENTS)).toBe('980.24');
    expect(formatPrizeCentsAtUnit(83030, CHIP_UNIT_CENTS)).toBe('830.30');
    expect(formatPrizeCentsAtUnit(11190, CHIP_UNIT_CENTS)).toBe('111.90');
    expect(formatPrizeCentsAtUnit(9400, CHIP_UNIT_CENTS)).toBe('94.00');
    expect(formatPrizeCentsAtUnit(7609, CHIP_UNIT_CENTS)).toBe('76.09');

    expect(formatTournamentPrize(830.3, CHIP_UNIT_CENTS)).toBe('830.30');
    expect(formatTournamentPrize(111.9, CHIP_UNIT_CENTS)).toBe('111.90');
    expect(formatTournamentPrize(94, CHIP_UNIT_CENTS)).toBe('94.00');
  });

  it('always emits .XX for every chip payout value including whole numbers, tenths, zero and negatives', () => {
    const cases: Array<[number | null | undefined, string]> = [
      [0, '0.00'],
      [-0, '0.00'],
      [null, '0.00'],
      [undefined, '0.00'],
      [Number.NaN, '0.00'],
      [Number.POSITIVE_INFINITY, '0.00'],
      [0.01, '0.01'],
      [0.1, '0.10'],
      [0.5, '0.50'],
      [1, '1.00'],
      [17.5, '17.50'],
      [94, '94.00'],
      [111.9, '111.90'],
      [830.3, '830.30'],
      [1000, '1,000.00'],
      [12345.6, '12,345.60'],
      [17.955, '17.96'],
      [-7.5, '-7.50'],
      [-94, '-94.00'],
    ];

    for (const [input, expected] of cases) {
      const formatted = formatPrizeAtUnit(input, CHIP_UNIT_CENTS);
      expect(formatted, `formatPrizeAtUnit(${String(input)}, 1)`).toBe(expected);
      expect(formatted).toMatch(TWO_DECIMAL_PATTERN);
    }

    const centCases: Array<[number | null | undefined, string]> = [
      [0, '0.00'],
      [null, '0.00'],
      [undefined, '0.00'],
      [1, '0.01'],
      [50, '0.50'],
      [100, '1.00'],
      [9400, '94.00'],
      [11190, '111.90'],
      [83030, '830.30'],
      [500_000, '5,000.00'],
      [-750, '-7.50'],
    ];

    for (const [input, expected] of centCases) {
      const formatted = formatPrizeCentsAtUnit(input, CHIP_UNIT_CENTS);
      expect(formatted, `formatPrizeCentsAtUnit(${String(input)}, 1)`).toBe(expected);
      expect(formatted).toMatch(TWO_DECIMAL_PATTERN);
    }
  });

  it('produces two decimal places on every rung of a multi-place chip payout ladder', () => {
    const ladder = [
      { place: 1, percentage: 25 },
      { place: 2, percentage: 16 },
      { place: 3, percentage: 12 },
      { place: 4, percentage: 9 },
      { place: 5, percentage: 4.38 },
      { place: 6, percentage: 3.71 },
      { place: 7, percentage: 3.23 },
      { place: 8, percentage: 2.85 },
      { place: 9, percentage: 2.57 },
      { place: 10, percentage: 1.64 },
      { place: 11, percentage: 0.5 },
      { place: 12, percentage: 0.42 },
      { place: 13, percentage: 18.7 },
    ];
    for (const pool of [100, 513, 1000, 22380, 22380.1, 50000]) {
      for (const row of ladder) {
        const prize = placePrize(pool, ladder, row.place, CHIP_UNIT_CENTS);
        const text = formatPrizeAtUnit(prize, CHIP_UNIT_CENTS);
        expect(text, `pool=${pool} place=${row.place} prize=${prize}`).toMatch(TWO_DECIMAL_PATTERN);
      }
    }
  });

  it('keeps Diamond payouts as whole integers without decimal places', () => {
    expect(formatPrizeAtUnit(94, DIAMOND_UNIT_CENTS)).toBe('94');
    expect(formatPrizeAtUnit(1250, DIAMOND_UNIT_CENTS)).toBe('1,250');
    expect(formatPrizeAtUnit(0, DIAMOND_UNIT_CENTS)).toBe('0');
    expect(formatPrizeCentsAtUnit(500_000, DIAMOND_UNIT_CENTS)).toBe('5,000');
    expect(formatPrizeCentsAtUnit(0, DIAMOND_UNIT_CENTS)).toBe('0');
  });

  it('pins every payout display surface to formatPrizeAtUnit / formatPrizeCentsAtUnit with no zero-stripping bypass', () => {
    const rewardsTab = read('src/components/tournament/details/RewardsTab.tsx');
    expect(rewardsTab).toContain('formatPrizeAtUnit');
    expect(rewardsTab).not.toContain('chips(heroBustNowPrize)');

    const detailOverview = read('src/components/tournament/details/DetailOverviewTab.tsx');
    expect(detailOverview).toContain('formatPrizeAtUnit(n, overviewUnitCents)');
    expect(detailOverview).not.toMatch(/podiumPrize[\s\S]{0,200}chipsCompact\(/);

    const resultsPage = read('src/pages/tournament/TournamentResultsPage.tsx');
    expect(resultsPage).toContain(
      'const unitAmount = (n: number) => formatPrizeAtUnit(n, selectedUnitCents);'
    );

    const infoPanel = read('src/components/tournament/TournamentInfoPanel.tsx');
    expect(infoPanel).toContain('formatPrizeAtUnit(amount, unitCents)');
    expect(infoPanel).not.toMatch(/tip__prize[\s\S]{0,120}compactChips\(amount\)/);

    const tournamentPage = read('src/pages/TournamentPage.tsx');
    expect(tournamentPage).toContain('formatPrizeAtUnit(amount, selectedUnitCents)');
    expect(tournamentPage).not.toMatch(/tourn-value--gold[\s\S]{0,120}compactChips\(amount\)/);

    const formatSrc = read('src/utils/format.ts');
    expect(formatSrc).not.toMatch(
      /formatPrizeAtUnit[\s\S]{0,220}return formatTableChips\(amount\)/
    );
  });
});
