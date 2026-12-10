/**
 * LAW: THE SHOWN-STRENGTH FACING-BET DEFENCE COUNTS EACH PLAYER ONCE, PRICES THE STRENGTH PEOPLE SHOWED, RANKS A
 * STRADDLE WITHIN THE STRADDLING HANDS AND DRAWS NOTHING (2026-12-10, PLO lead-17 worker defend-v2; option
 * omahaFacingBetDefenceIsShownStrengthPriced, default OFF; HorseOmahaShownDefence.ts).
 *
 * The causes of the first build's failed grade (omahaFacingBetIsDefendedAtIndifference), each pinned here:
 *  1. THE RANK READ THE WRONG SET. 695 of 842 straddles called where the price-indifference frequency averaged 0.56.
 *     Here a straddle is ranked among straddling hands: on a row of straddle positions, the share that continues IS
 *     the frequency.
 *  2. ONE SHARE SPREAD EVENLY. A raise cell was one number spread evenly over a stated value region. Here the cell is
 *     the histogram people showed, and a river hand wins exactly the mass of the histogram below its own percentile.
 *  3. A LINE WITHOUT A CELL. A bet after the bettor's own earlier check-raise reads only its own cells, never the
 *     pooled bet cells; a raise never reads a bet cell.
 * And the band: the bettor in the hand is one player, not the mean of people, so the band carries the spread
 * between players as well as the error of the mean.
 * Plus the standing rules: nobody above 30% of a served cell, a refused cell's parent answers, no random source.
 */
import { describe, expect, it } from 'vitest';
import { OMAHA_SHOWN_DEFENCE_DATA } from './HorseOmahaShownDefence.data.js';
import {
  OMAHA_SHOWN_DEFENCE_BAND_SE,
  OMAHA_SHOWN_DEFENCE_MIN_PLAYERS,
  OMAHA_SHOWN_DEFENCE_MIN_SHOWN,
  OMAHA_SHOWN_DEFENCE_ROW_MIN,
  OMAHA_SHOWN_DEFENCE_ROW_STEPS,
  OMAHA_SHOWN_DEFENCE_TOP_WEIGHT,
  omahaShownDefenceCell,
  omahaShownDefenceCellKeys,
  omahaShownDefenceDecide,
  omahaShownDefenceEstimate,
  omahaShownDefenceLineOf,
  omahaShownDefenceRank,
  omahaShownDefenceRiverBins,
  omahaShownDefenceSpreadOn,
  omahaShownDefenceStraddleRow,
  omahaShownDefenceTurnBins,
  type OmahaShownDefenceCell,
} from './HorseOmahaShownDefence.js';
import { OMAHA_MEASURED_BIN_EDGES, OMAHA_MEASURED_BINS } from './HorseOmahaMeasuredBettorRange.js';

const B = OMAHA_MEASURED_BINS;
const COV = (B * (B + 1)) / 2;
const zeros = (n: number): number[] => new Array<number>(n).fill(0);
/** a cell with all its mass in two bins: the nuts bin and the weakest bin */
function cellOf(nuts: number, sd = 0, between = 0): OmahaShownDefenceCell {
  const hist = zeros(B);
  hist[0] = nuts;
  hist[B - 1] = 1 - nuts;
  const weak = zeros(B);
  weak[B - 1] = 1 - nuts;
  const cov = zeros(COV);
  // the two bins move against each other: var(first) = var(last) = sd^2, cov(first, last) = -sd^2
  cov[0] = sd * sd;
  cov[B - 1] = -sd * sd;
  cov[COV - 1] = sd * sd;
  // the spread between players, in the same two bins
  const spread = zeros(COV);
  spread[0] = between * between;
  spread[B - 1] = -between * between;
  spread[COV - 1] = between * between;
  return { key: 'k', level: 0, players: 9, shown: 60, topWeight: 0.3, hist, weak, cov, spread };
}

describe('LAW: the shown-strength defence counts each player once', () => {
  it('every served cell of the shipped table obeys the cap and the minimums and is a histogram', () => {
    const cells = Object.entries(OMAHA_SHOWN_DEFENCE_DATA.cells);
    expect(cells.length).toBeGreaterThanOrEqual(20);
    for (const [key, c] of cells) {
      expect(c.topWeight, key).toBeLessThanOrEqual(OMAHA_SHOWN_DEFENCE_TOP_WEIGHT + 1e-9);
      expect(c.players, key).toBeGreaterThanOrEqual(OMAHA_SHOWN_DEFENCE_MIN_PLAYERS);
      expect(c.shown, key).toBeGreaterThanOrEqual(OMAHA_SHOWN_DEFENCE_MIN_SHOWN);
      expect(c.hist, key).toHaveLength(B);
      expect(c.cov, key).toHaveLength(COV);
      expect(c.spread, key).toHaveLength(COV);
      expect(c.hist.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 3);
      for (let b = 0; b < B; b++) expect(c.weak[b]!, key).toBeLessThanOrEqual(c.hist[b]! + 1e-6);
    }
  });

  it('a refused cell falls back to its parent, and a table cell above the cap is never served', () => {
    const row = cellOf(0.3, 0.05);
    const cells = {
      'turn|first|big': { ...row, topWeight: 0.62 },
      'turn|first|all': row,
    };
    const served = omahaShownDefenceCell('turn', 'first', 0.9, cells)!;
    expect(served.key).toBe('turn|first|all');
    expect(served.level).toBe(1);
    expect(
      omahaShownDefenceCell('turn', 'first', 0.9, { 'turn|first|big': cells['turn|first|big'] })
    ).toBeNull();
    // too few players or shown wagers: refused
    expect(
      omahaShownDefenceCell('turn', 'first', 0.9, { 'turn|first|big': { ...row, players: 4 } })
    ).toBeNull();
    expect(
      omahaShownDefenceCell('turn', 'first', 0.9, { 'turn|first|big': { ...row, shown: 19 } })
    ).toBeNull();
  });
});

describe('LAW: the shown-strength defence gives a line its own cell', () => {
  it('a raise never reads a bet cell, and a bet after his earlier check-raise reads only its own cells', () => {
    for (const street of ['turn', 'river'] as const) {
      for (const line of ['raise', 'checkraise'] as const)
        for (const key of omahaShownDefenceCellKeys(street, line, 0.8))
          expect(key).toMatch(/\|(raise|checkraise|anyraise)\|/);
      for (const line of ['first', 'again'] as const)
        for (const key of omahaShownDefenceCellKeys(street, line, 0.8))
          expect(key).toMatch(/\|(first|again|anybet)\|/);
      // a bet after his earlier check-raise: the cell of its own size and nothing else
      expect(omahaShownDefenceCellKeys(street, 'crbet', 0.8)).toEqual([`${street}|crbet|big`]);
    }
    const bets = { 'river|anybet|all': cellOf(0.3, 0.05), 'river|first|all': cellOf(0.3, 0.05) };
    expect(omahaShownDefenceCell('river', 'raise', 1, bets)).toBeNull();
    expect(omahaShownDefenceCell('river', 'checkraise', 1, bets)).toBeNull();
    // the line that cost the first build its river calls: with no cell of its own it is not priced at all
    expect(omahaShownDefenceCell('river', 'crbet', 1, bets)).toBeNull();
    expect(omahaShownDefenceCell('river', 'first', 1, bets)).not.toBeNull();
  });

  it('reads the line from the public log', () => {
    const h = [
      { stage: 'flop', seat: 5, action: 'check', amount: 0 },
      { stage: 'flop', seat: 2, action: 'bet', amount: 4 },
      { stage: 'flop', seat: 5, action: 'raise', amount: 12 },
      { stage: 'flop', seat: 2, action: 'call', amount: 8 },
      { stage: 'turn', seat: 5, action: 'check', amount: 0 },
      { stage: 'turn', seat: 2, action: 'bet', amount: 9 },
    ];
    // seat 5 check-raised the flop: any later bet of his is the check-raiser's bet
    expect(omahaShownDefenceLineOf(h, 'turn', 5, false)).toBe('crbet');
    expect(omahaShownDefenceLineOf(h, 'river', 5, false)).toBe('crbet');
    expect(omahaShownDefenceLineOf(h, 'turn', 5, true)).toBe('checkraise');
    // seat 2 bet the flop and bets the turn: fires again; on the river after betting the turn too
    expect(omahaShownDefenceLineOf(h, 'turn', 2, false)).toBe('again');
    expect(omahaShownDefenceLineOf(h, 'river', 2, true)).toBe('raise');
    // a bet over nobody's wager after a check is a bet, not a check-raise
    const lead = [
      { stage: 'flop', seat: 5, action: 'check', amount: 0 },
      { stage: 'flop', seat: 2, action: 'check', amount: 0 },
      { stage: 'turn', seat: 5, action: 'bet', amount: 6 },
    ];
    expect(omahaShownDefenceLineOf(lead, 'turn', 5, false)).toBe('first');
    expect(omahaShownDefenceLineOf(lead, 'river', 5, false)).toBe('again');
  });
});

describe('LAW: the shown-strength defence prices the strength people showed', () => {
  it('on the river a hand wins exactly the histogram mass below its own percentile', () => {
    // beaten by the strongest 10% of holdings, tied with nobody
    const bins = omahaShownDefenceRiverBins(0.1, 0)!;
    for (let b = 0; b < B; b++) {
      const a = OMAHA_MEASURED_BIN_EDGES[b]!;
      const z = OMAHA_MEASURED_BIN_EDGES[b + 1]!;
      const expected = z <= 0.1 ? 0 : a >= 0.1 ? 1 : (z - 0.1) / (z - a);
      expect(bins.win[b]!).toBeCloseTo(expected, 9);
      expect(bins.tie[b]!).toBe(0);
    }
    // a bettor who shows the top 1% of holdings 60% of the time is beaten 40% of the time by a hand only that 1% beats
    const price = { paid: 10, win: 20, realization: 1, margin: 0 };
    const nutty = omahaShownDefenceEstimate(
      cellOf(0.6),
      omahaShownDefenceRiverBins(0.01, 0)!,
      price,
      null,
      true
    )!;
    expect(nutty.pWin).toBeCloseTo(0.4, 9);
    expect(nutty.ev).toBeCloseTo(0.4 * 20 - 0.6 * 10, 9);
    // the same hand against the same share spread evenly over a 10% value region would win far more: not here
    expect(nutty.pWin).toBeLessThan(0.4 + 0.6 * 0.9);
    // a block of tied holdings is a tie, not a win
    const tied = omahaShownDefenceRiverBins(0, 0.01)!;
    expect(tied.win[0]).toBeCloseTo(0, 9);
    expect(tied.tie[0]).toBeCloseTo(1, 9);
  });

  it('on the turn an empty bin is priced as the next stronger bin that holds holdings', () => {
    const win = Array.from({ length: B }, (_, b) => b / 10);
    const mass = win.map(() => 0.1);
    mass[1] = 0;
    mass[2] = 0;
    const bins = omahaShownDefenceTurnBins({ win, tie: zeros(B), mass })!;
    expect(bins.win[1]).toBe(win[0]);
    expect(bins.win[2]).toBe(win[0]);
    expect(bins.win[3]).toBe(win[3]);
    expect(omahaShownDefenceTurnBins(null)).toBeNull();
  });

  it("the band is this hand's own error over players, and his record moves only the weak part", () => {
    const price = { paid: 10, win: 20, realization: 1, margin: 0 };
    const bins = omahaShownDefenceRiverBins(0.02, 0)!;
    const est = omahaShownDefenceEstimate(cellOf(0.5, 0.05), bins, price, null, true)!;
    // g(nuts bin) = 0 wins there except its part beyond 2%... the weakest bin always wins: EV moves 30 per unit mass
    expect(est.se).toBeGreaterThan(0);
    expect(est.evHi - est.ev).toBeCloseTo(OMAHA_SHOWN_DEFENCE_BAND_SE * est.se, 9);
    expect(est.ev - est.evLo).toBeCloseTo(OMAHA_SHOWN_DEFENCE_BAND_SE * est.se, 9);
    // with no spread over players there is no band
    const sure = omahaShownDefenceEstimate(cellOf(0.5, 0), bins, price, null, true)!;
    expect(sure.evLo).toBeCloseTo(sure.evHi, 9);
    // THE BETTOR IS ONE PLAYER, NOT THE MEAN OF PEOPLE: the spread between players widens the band (variances add),
    // and a negative spread in a direction (noise larger than the spread seen) never narrows it
    const one = omahaShownDefenceEstimate(cellOf(0.5, 0.05, 0.12), bins, price, null, true)!;
    expect(one.ev).toBeCloseTo(est.ev, 9);
    expect(one.se).toBeCloseTo(Math.sqrt(est.se ** 2 + (est.se * (0.12 / 0.05)) ** 2), 9);
    // a raise line never carries the spread: the same cell without it is the error of the mean alone
    expect(
      omahaShownDefenceEstimate(cellOf(0.5, 0.05, 0.12), bins, price, null, false)!.se
    ).toBeCloseTo(est.se, 9);
    for (const line of ['raise', 'checkraise', 'crbet'] as const)
      expect(omahaShownDefenceSpreadOn(line)).toBe(false);
    for (const line of ['first', 'again'] as const)
      expect(omahaShownDefenceSpreadOn(line)).toBe(true);
    const neg = cellOf(0.5, 0.05);
    neg.spread = neg.cov.map((x) => -4 * x);
    expect(omahaShownDefenceEstimate(neg, bins, price, null, true)!.se).toBeCloseTo(est.se, 9);
    // his record, read: twice people's weak rate doubles the weak part (0.5 -> 0.95 cap applies above 0.95 only)
    const rec = { read: true, shown: 60, rate: 0.8, ratio: 1.6, lo: 1.4, hi: 1.8, z: 4 };
    const moved = omahaShownDefenceEstimate(cellOf(0.5, 0.05), bins, price, rec, true)!;
    expect(moved.pWin).toBeGreaterThan(est.pWin);
    expect(moved.evLo).toBeLessThan(moved.ev);
    expect(moved.evHi).toBeGreaterThan(moved.ev);
    // a record that is not read moves nothing
    const idle = { read: false, shown: 10, rate: 0.9, ratio: 1, lo: 1, hi: 1, z: 1 };
    expect(omahaShownDefenceEstimate(cellOf(0.5, 0.05), bins, price, idle, true)).toEqual(est);
  });
});

describe('LAW: the shown-strength defence ranks a straddle within the straddling hands and draws nothing', () => {
  const est = (lo: number, hi: number) => ({
    ev: (lo + hi) / 2,
    evLo: lo,
    evHi: hi,
    pWin: 0.4,
    pTie: 0,
    se: (hi - lo) / 4,
  });

  it('the band decides when the whole of it is on one side, whatever the row or the frequency', () => {
    for (const f of [0, 0.5, 1, null]) {
      expect(omahaShownDefenceDecide(est(1, 5), 0.5, null, f)!.how).toBe('band_call');
      expect(omahaShownDefenceDecide(est(-5, -1), 0.5, null, f)!.how).toBe('band_fold');
      // the margin itself is not a call
      expect(omahaShownDefenceDecide(est(-5, 0.5), 0.5, null, f)!.how).toBe('band_fold');
    }
    // a straddle with no frequency is left to the standing verdict
    expect(omahaShownDefenceDecide(est(-1, 1), 0, null, null)).toBeNull();
  });

  it('on a row of straddle positions the share that continues is the frequency', () => {
    // a skewed set of straddling hands: most of them sit near the calling edge (the first build called them all)
    const positions = Array.from({ length: 400 }, (_, i) => ((i + 0.5) / 400) ** 3);
    const sorted = [...positions].sort((a, b) => a - b);
    const row = Array.from({ length: OMAHA_SHOWN_DEFENCE_ROW_STEPS + 1 }, (_, i) => {
      const x = (i / OMAHA_SHOWN_DEFENCE_ROW_STEPS) * (sorted.length - 1);
      const lo = Math.floor(x);
      const hi = Math.min(sorted.length - 1, lo + 1);
      return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (x - lo);
    });
    for (const f of [0.33, 0.5, 0.6, 0.75]) {
      let calls = 0;
      for (const t of positions) {
        // a band from -t to 1 - t around a margin of 0 puts the hand at position t
        const d = omahaShownDefenceDecide(est(-t, 1 - t), 0, row, f)!;
        expect(d.position!).toBeCloseTo(t, 9);
        if (d.call) calls++;
      }
      expect(Math.abs(calls / positions.length - f)).toBeLessThan(0.03);
      // without the row (the position taken as the rank) the same hands would continue far more often
      let raw = 0;
      for (const t of positions)
        if (omahaShownDefenceDecide(est(-t, 1 - t), 0, null, f)!.call) raw++;
      expect(raw / positions.length).toBeGreaterThan(f + 0.1);
    }
  });

  it('the rank is monotone, top down and the same answer every time', () => {
    const row = Array.from({ length: OMAHA_SHOWN_DEFENCE_ROW_STEPS + 1 }, (_, i) => (i / 20) ** 2);
    let last = -1;
    for (let i = 0; i <= 100; i++) {
      const r = omahaShownDefenceRank(i / 100, row);
      expect(r).toBe(omahaShownDefenceRank(i / 100, row));
      expect(r).toBeGreaterThanOrEqual(last);
      last = r;
    }
    let folded = false;
    for (let i = 0; i <= 100; i++) {
      const t = i / 100;
      const d = omahaShownDefenceDecide(est(-t, 1 - t), 0, row, 0.5)!;
      if (folded) expect(d.call).toBe(false);
      if (!d.call) folded = true;
    }
    expect(omahaShownDefenceRank(0.3, null)).toBe(0.3);
  });

  it('a row is served only when it was measured on enough straddles; every shipped row is ordered', () => {
    const row = Array.from({ length: OMAHA_SHOWN_DEFENCE_ROW_STEPS + 1 }, (_, i) => i / 20);
    const thin = { rows: { 'river|raise': row, any: row }, n: { 'river|raise': 5, any: 500 } };
    // the thin kind row is refused and the pooled row answers
    expect(omahaShownDefenceStraddleRow('river', 'raise', thin)).toBe(row);
    expect(
      omahaShownDefenceStraddleRow('river', 'raise', {
        rows: { 'river|raise': row },
        n: { 'river|raise': OMAHA_SHOWN_DEFENCE_ROW_MIN - 1 },
      })
    ).toBeNull();
    for (const [key, r] of Object.entries(OMAHA_SHOWN_DEFENCE_DATA.straddle.rows)) {
      expect(r, key).toHaveLength(OMAHA_SHOWN_DEFENCE_ROW_STEPS + 1);
      for (let i = 1; i < r.length; i++) expect(r[i]!, key).toBeGreaterThanOrEqual(r[i - 1]!);
    }
  });

  it('the module holds no random source and no clock', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(new URL('./HorseOmahaShownDefence.ts', import.meta.url), 'utf8');
    const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    expect(code).not.toMatch(/Math\.random|Date\.now|new Date|fastRandom|seedFastRandom/);
  });
});
