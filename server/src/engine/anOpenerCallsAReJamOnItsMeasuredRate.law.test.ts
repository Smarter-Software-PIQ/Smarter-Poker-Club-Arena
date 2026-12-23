/**
 * LAW: THE OPENER CALLS A RE-JAM ON ITS MEASURED RATE (option holdemTournamentOpenerCallsAReJamOnItsMeasuredRate,
 * default OFF; PLO lane worker spinsfix26, 2026-12-22; docs/horse-root-causes.d/
 * the-re-jam-width-was-one-line-for-every-table.md).
 *
 * The all-in call price gave every all in over one raise the top 18% (8 bb) to 6% (25 bb) of hands, whatever the
 * format and the players dealt. People in Spins do it 33 to 44% of the time at 10 to 20 bb heads-up; in heads-up
 * Sit & Gos 6% at 15 to 20 bb. A Horse that had opened folded hands whose call beats the fold even against the range
 * of the measured width that is worst for its own hand (20 of 85 heads-up Spin folds, 28.5 +/- 12.1 bb).
 *
 * What holds:
 *   1. the width (HorseHoldemTournamentOpenerRejamRate) equals an independent calculation on every cell of the table,
 *      at every depth: one error toward the engine's width, nothing inside the error, a thin cell is not a cell;
 *   2. the re-jammer's own record scales it and nothing else about him is read;
 *   3. the decision: heads-up in a Spin the recorded folds call with the option on (RED without it), a heads-up
 *      Sit & Go folds more where people re-jam less, an unmeasured format and every pot that is not the measured one
 *      (a limp before, a third player still in) decide exactly as before; off and absent are the same;
 *   4. receipts name the changed verdict; the answer does not depend on the seed; the cost is bounded.
 */
import { afterEach, describe, expect, it } from 'vitest';
import {
  HorseLogic,
  holdemAllInCallVerdictOfLastDecision,
  type HorseGameStateV2,
} from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { seedFastRandom } from './HorseEval.js';
import { disarmBrainTelemetryForTest, drainFires, enableBrainTelemetry } from './BrainTelemetry.js';
import { rejamWidth } from './HorseHoldemTournamentAllInCall.js';
import {
  BASE_DECISION_TIME_MS,
  BASE_MODS,
  BASE_STYLE,
  buildSpot,
  type Act,
} from './AHoldemTournamentAllInCallIsPriced.fixtures.js';
import {
  OPENER_REJAM_ERRORS,
  OPENER_REJAM_MAX_TOP_WEIGHT,
  OPENER_REJAM_MIN_OPPORTUNITIES,
  OPENER_REJAM_MIN_PLAYERS,
  OPENER_REJAM_RATE_OPTION,
  openerRejamCell,
  openerRejamCellKey,
  openerRejamDepthBand,
  openerRejamWidth,
} from './HorseHoldemTournamentOpenerRejamRate.js';
import {
  OPENER_REJAM_RATE_DATA,
  OPENER_REJAM_RATE_DEPTH_EDGES,
} from './HorseHoldemTournamentOpenerRejamRate.data.js';
import type { SeatPlayer } from '../types.js';

const SEEDS = [1, 7, 42];
type Arm = 'absent' | false | true;

describe('the width', () => {
  it('the table is the generated one: bands, counts and rates that hang together', () => {
    expect(OPENER_REJAM_RATE_OPTION).toBe('holdemTournamentOpenerCallsAReJamOnItsMeasuredRate');
    expect([...OPENER_REJAM_RATE_DEPTH_EDGES]).toEqual([6, 10, 15, 20, 25]);
    const cells = Object.entries(OPENER_REJAM_RATE_DATA.cells);
    expect(cells.length).toBeGreaterThan(10);
    let opportunities = 0;
    for (const [key, c] of cells) {
      expect(key).toMatch(/^(spin|hu_sng|sng|mtt)\|[23]\|[0-5]$/);
      expect(c.jams).toBeLessThanOrEqual(c.n);
      // the rate is the people's weighted mean after the one-player cut: equal to jams / n where nobody is cut
      expect(c.weight).toBeLessThanOrEqual(c.n);
      if (c.weight === c.n) expect(Math.abs(c.rate - c.jams / c.n)).toBeLessThan(5e-5);
      else expect(c.topWeight).toBeGreaterThan(1 / 3);
      expect(c.rate).toBeGreaterThanOrEqual(0);
      expect(c.rate).toBeLessThanOrEqual(1);
      expect(c.players).toBeGreaterThanOrEqual(1);
      expect(c.topWeight).toBeGreaterThan(0);
      expect(c.topWeight).toBeLessThanOrEqual(1);
      opportunities += c.n;
    }
    expect(opportunities).toBe(OPENER_REJAM_RATE_DATA.source.opportunities);
  });

  it('equals an independent calculation on every cell at every depth', () => {
    let wider = 0;
    let tighter = 0;
    let none = 0;
    for (const [key, c] of Object.entries(OPENER_REJAM_RATE_DATA.cells)) {
      const [format, dealtText, bandText] = key.split('|');
      const dealt = Number(dealtText);
      const band = Number(bandText);
      const lo = band === 0 ? 2 : OPENER_REJAM_RATE_DEPTH_EDGES[band - 1];
      const hi =
        band < OPENER_REJAM_RATE_DEPTH_EDGES.length ? OPENER_REJAM_RATE_DEPTH_EDGES[band] : 40;
      for (let k = 0; k < 8; k++) {
        const depth = lo + ((hi - lo) * k) / 8;
        expect(openerRejamDepthBand(depth)).toBe(band);
        expect(openerRejamCellKey(format, dealt, depth)).toBe(key);
        const engine = rejamWidth(depth);
        const isCell = c.weight >= 30 && c.players >= 5 && c.topWeight <= 0.5 && c.se !== null;
        let want: number | null = null;
        if (isCell) {
          const s = c.se as number;
          if (c.rate - s > engine) want = c.rate - s;
          else if (c.rate + s < engine) want = c.rate + s;
        }
        const got = openerRejamWidth({
          format,
          dealt,
          effectiveBB: depth,
          engineWidth: engine,
          ownScale: null,
        });
        if (want === null) {
          expect(got, `${key} at ${depth}`).toBeNull();
          none += 1;
        } else {
          expect(got, `${key} at ${depth}`).not.toBeNull();
          expect(got!.width).toBeCloseTo(Math.max(0.01, Math.min(1, want)), 12);
          expect(got!.cell).toBe(key);
          expect(got!.engineWidth).toBe(engine);
          expect(got!.scale).toBe(1);
          if (want > engine) {
            expect(got!.moved).toBe('wider');
            wider += 1;
          } else {
            expect(got!.moved).toBe('tighter');
            tighter += 1;
          }
        }
      }
    }
    // both directions are in the table, and most of it moves nothing
    expect(wider).toBeGreaterThan(0);
    expect(tighter).toBeGreaterThan(0);
    expect(none).toBeGreaterThan(0);
    expect(OPENER_REJAM_ERRORS).toBe(1);
    expect(OPENER_REJAM_MIN_OPPORTUNITIES).toBe(30);
    expect(OPENER_REJAM_MIN_PLAYERS).toBe(5);
    expect(OPENER_REJAM_MAX_TOP_WEIGHT).toBe(0.5);
  });

  it('a thin or dominated cell, an unmeasured format, table size or depth is not a cell', () => {
    const cell = (n: number, players: number, topWeight: number, se: number | null = 0.03) => ({
      'spin|2|2': {
        n: n + 5,
        jams: Math.round(n * 0.4),
        players,
        topWeight,
        weight: n,
        rate: 0.4,
        se,
      },
    });
    const at = (cells: ReturnType<typeof cell>) =>
      openerRejamWidth({
        format: 'spin',
        dealt: 2,
        effectiveBB: 12,
        engineWidth: 0.15,
        ownScale: null,
        cells,
      });
    expect(at(cell(30, 5, 0.5))!.width).toBeCloseTo(0.37, 12);
    expect(at(cell(29, 5, 0.5))).toBeNull();
    expect(at(cell(30, 4, 0.5))).toBeNull();
    expect(at(cell(30, 5, 0.51))).toBeNull();
    expect(at(cell(30, 5, 0.5, null))).toBeNull();
    expect(openerRejamCell('cash', 2, 12)).toBeNull();
    expect(openerRejamCell(undefined, 2, 12)).toBeNull();
    expect(openerRejamCell('spin', 4, 12)).toBeNull();
    expect(openerRejamCell('spin', 2, Number.NaN)).toBeNull();
    expect(openerRejamCell('spin', 2, 0)).toBeNull();
  });

  it("the re-jammer's own record scales the width both ways; inside the error with no record nothing is read", () => {
    const cells = {
      'spin|2|2': { n: 60, jams: 24, players: 10, topWeight: 0.3, weight: 60, rate: 0.4, se: 0.05 },
      'spin|2|3': { n: 60, jams: 9, players: 10, topWeight: 0.3, weight: 60, rate: 0.15, se: 0.05 },
    };
    const w = (depth: number, engineWidth: number, ownScale: number | null) =>
      openerRejamWidth({
        format: 'spin',
        dealt: 2,
        effectiveBB: depth,
        engineWidth,
        ownScale,
        cells,
      });
    expect(w(12, 0.15, null)!.width).toBeCloseTo(0.35, 12);
    expect(w(12, 0.15, 2)!.width).toBeCloseTo(0.7, 12);
    expect(w(12, 0.15, 0.5)!.width).toBeCloseTo(0.175, 12);
    expect(w(12, 0.15, 3)!.width).toBe(1);
    // inside the error: untouched without a record, scaled from the engine's width with one
    expect(w(17, 0.12, null)).toBeNull();
    expect(w(17, 0.12, 0.5)!.width).toBeCloseTo(0.06, 12);
    expect(w(17, 0.12, 0.5)!.moved).toBe('none');
    expect(w(17, 0.12, 1)).toBeNull();
  });
});

// ------------------------------------------------------------------------------------------------ the decision
interface Spot {
  gs: HorseGameStateV2;
  player: SeatPlayer;
}
/** The Horse (seat 1, the button) raises first in to 2.2 bb and is moved all in on; equal stacks of `bbs` big blinds. */
function spot(
  format: 'spin' | 'hu_sng' | 'mtt',
  dealt: 2 | 3,
  heroCards: string,
  bbs: number,
  preflop?: readonly Act[]
): Spot {
  const bb = 100;
  const seats = dealt === 2 ? [1, 2] : [1, 2, 3];
  const stacks: Record<number, number> = {};
  for (const s of seats) stacks[s] = bbs * bb;
  const line: readonly Act[] =
    preflop ??
    (dealt === 2
      ? [
          [1, 'raise', 220],
          [2, 'all_in', 0],
        ]
      : [
          [1, 'raise', 220],
          [2, 'fold', 0],
          [3, 'all_in', 0],
        ]);
  const { gs, player } = buildSpot({
    bb,
    seats,
    dealer: 1,
    hero: 1,
    heroCards,
    stacks,
    streets: { preflop: line },
    playersLeft: dealt,
    spotsPaid: 1,
  });
  (gs as unknown as { format: string }).format = format;
  Object.assign(gs.tournament as unknown as Record<string, unknown>, {
    entrants: format === 'hu_sng' ? 2 : 3,
    tournamentType: format === 'spin' ? 'SPIN' : format === 'mtt' ? 'MTT' : 'SNG',
    seatsPerTable: format === 'hu_sng' ? 2 : 3,
    registrationOpen: false,
    lateRegistrationOpen: false,
    rebuyOpen: false,
    reentryOpen: false,
    rebuyAllowed: false,
    reentryAllowed: false,
    nearBubble: false,
  });
  return { gs, player };
}
function ask(
  s: Spot,
  arm: Arm,
  seed: number
): { action: string; verdict: string | null; margin: number | null } {
  HorseMind.reset();
  seedFastRandom(seed);
  const d = HorseLogic.decide(
    structuredClone(s.player),
    structuredClone(s.gs),
    BASE_STYLE as never,
    BASE_MODS as never,
    {
      decisionTimeMs: BASE_DECISION_TIME_MS,
      telemetry: true,
      holdemTournamentAllInCallIsPriced: true,
      ...(arm === 'absent' ? {} : { [OPENER_REJAM_RATE_OPTION]: arm }),
    } as never
  ) as unknown as { action: string };
  const v = holdemAllInCallVerdictOfLastDecision();
  return { action: d.action, verdict: v?.price.verdict ?? null, margin: v?.price.margin ?? null };
}
const all = (s: Spot, arm: Arm) => SEEDS.map((seed) => ask(s, arm, seed));
const calls = (a: string) => a === 'call' || a === 'all_in';

afterEach(() => HorseMind.reset());

describe('the decision', () => {
  it('RED then GREEN: heads-up in a Spin the opener folds A7o and KTo at 12 bb, and calls on the measured rate', () => {
    for (const cards of ['Ad7c', 'KdTc']) {
      const s = spot('spin', 2, cards, 12);
      for (const r of all(s, 'absent')) {
        expect(r.action, cards).toBe('fold');
        expect(r.margin!).toBeLessThan(0);
      }
      for (const r of all(s, true)) {
        expect(calls(r.action), cards).toBe(true);
        expect(r.verdict).toBe('call');
        expect(r.margin!).toBeGreaterThan(0);
      }
    }
  });

  it('the price moves with the measured rate in both directions, and not at all where nothing is measured', () => {
    const margin = (s: Spot, arm: Arm) => ask(s, arm, 1).margin!;
    // Spin heads-up, 17 bb: people re-jam far more than the engine's line
    const spin = spot('spin', 2, 'Ad7c', 17);
    expect(margin(spin, true)).toBeGreaterThan(margin(spin, 'absent') + 0.05);
    // heads-up Sit & Go, 17 bb: people re-jam less: the same hand is further from a call
    const sng = spot('hu_sng', 2, 'Ad7c', 17);
    expect(margin(sng, true)).toBeLessThan(margin(sng, 'absent') - 0.02);
    expect(ask(sng, true, 1).action).toBe('fold');
    // a multi-table event heads-up has no cell: untouched
    const mtt = spot('mtt', 2, 'Ad7c', 17);
    expect(ask(mtt, true, 1)).toEqual(ask(mtt, 'absent', 1));
  });

  it('another pot is another pot: a limp before the raise, or a third player still in, decides as before', () => {
    // heads-up: the small blind limps, the big blind (the Horse here is seat 2) raises, the limper moves all in
    const limped = buildSpot({
      bb: 100,
      seats: [1, 2],
      dealer: 1,
      hero: 2,
      heroCards: 'Ad7c',
      stacks: { 1: 1200, 2: 1200 },
      streets: {
        preflop: [
          [1, 'call', 0],
          [2, 'raise', 300],
          [1, 'all_in', 0],
        ],
      },
      playersLeft: 2,
      spotsPaid: 1,
    });
    (limped.gs as unknown as { format: string }).format = 'spin';
    for (const seed of SEEDS) expect(ask(limped, true, seed)).toEqual(ask(limped, 'absent', seed));
    // three-handed: the button (the Horse) raises, the small blind calls, the big blind moves all in
    const squeezed = spot('spin', 3, 'Ad7c', 12, [
      [1, 'raise', 220],
      [2, 'call', 0],
      [3, 'all_in', 0],
    ]);
    for (const seed of SEEDS)
      expect(ask(squeezed, true, seed)).toEqual(ask(squeezed, 'absent', seed));
  });

  it('off and absent are the same decision on every spot of this law', () => {
    for (const s of [
      spot('spin', 2, 'Ad7c', 12),
      spot('spin', 2, 'Td9d', 17),
      spot('hu_sng', 2, 'KdTc', 12),
      spot('spin', 3, 'KdTc', 12),
    ])
      for (const seed of SEEDS) expect(ask(s, false, seed)).toEqual(ask(s, 'absent', seed));
  });

  it('the answer does not depend on the seed where the answer without the option does not', () => {
    for (const [format, dealt, cards, bbs] of [
      ['spin', 2, 'Ad7c', 12],
      ['spin', 2, 'KdTc', 12],
      ['spin', 2, 'Ad7c', 17],
      ['spin', 2, 'Td9d', 21],
      ['hu_sng', 2, 'Ad7c', 17],
      ['spin', 3, 'KdTc', 12],
    ] as const) {
      const s = spot(format, dealt, cards, bbs);
      const off = new Set(all(s, 'absent').map((r) => r.action));
      const on = new Set(all(s, true).map((r) => r.action));
      if (off.size === 1) expect(on.size, `${format} ${dealt} ${cards} ${bbs}`).toBe(1);
    }
  });

  it('receipts: the measured width is seen, and a changed verdict is named fold -> call', () => {
    enableBrainTelemetry();
    try {
      drainFires();
      ask(spot('spin', 2, 'Ad7c', 12), true, 1);
      const fired = new Map(drainFires().map((r) => [r.feature, r.fires]));
      expect(fired.get('holdem_tournament_opener_rejam_rate_seen')).toBe(1);
      expect(fired.get('holdem_tournament_opener_rejam_rate_call')).toBe(1);
      expect(fired.has('holdem_tournament_opener_rejam_rate_fold')).toBe(false);
      // a measured width that does not change the verdict is seen and names no change
      ask(spot('spin', 2, 'Td9d', 21), true, 1);
      const kept = new Map(drainFires().map((r) => [r.feature, r.fires]));
      expect(kept.get('holdem_tournament_opener_rejam_rate_seen')).toBe(1);
      expect(kept.has('holdem_tournament_opener_rejam_rate_call')).toBe(false);
      // off: nothing of it
      ask(spot('spin', 2, 'Ad7c', 12), 'absent', 1);
      const off = drainFires().map((r) => r.feature);
      expect(off.some((f) => f.startsWith('holdem_tournament_opener_rejam_rate'))).toBe(false);
    } finally {
      drainFires();
      disarmBrainTelemetryForTest();
    }
  });

  it('cost: the decision with the option on is at most 1.5 times the decision without it', () => {
    const spots = [
      spot('spin', 2, 'Ad7c', 12),
      spot('spin', 2, 'Td9d', 17),
      spot('hu_sng', 2, 'Ad7c', 17),
    ];
    const time = (arm: Arm): number => {
      const t0 = performance.now();
      for (let i = 0; i < 4; i++) for (const s of spots) ask(s, arm, 1);
      return performance.now() - t0;
    };
    // the best of several interleaved rounds on each arm: a loaded machine slows a round, it never speeds one up
    time('absent');
    time(true);
    let on = Infinity;
    let off = Infinity;
    for (let round = 0; round < 9; round++) {
      off = Math.min(off, time('absent'));
      on = Math.min(on, time(true));
    }
    expect(on / Math.max(1e-6, off)).toBeLessThan(1.5);
  });
});
