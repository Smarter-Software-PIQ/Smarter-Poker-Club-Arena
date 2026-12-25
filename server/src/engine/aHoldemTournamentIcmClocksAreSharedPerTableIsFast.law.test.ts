/**
 * LAW (icm24, PLO lead-24, 2026-12-21): holdemTournamentIcmClocksAreSharedPerTable builds the prize-pressure clocks
 * once per table, not once per deciding seat, changes nothing else, and is cheaper.
 *
 * Why: the Monte Carlo generator seed held the deciding seat's index, so at one table in one hand, with nothing at any
 * other table changed, every deciding Horse built its own population of up to 240,000 clocks for the Phase 7 utility
 * and another for the icmRisk premium (icm24 profile, 60,185 real tournament decisions Dec 19-21: 8.4 Phase 7 builds
 * and 7.6 icmRisk builds per hand, one per deciding seat). Earlier attempts to share them (holdemTournamentIcmCacheIs
 * TableShared, rolled back twice on Dec 8) also raised the 60-player bluff limit to 200 and keyed a population per
 * covered opponent; docs/horse-root-causes.d/tournament-prize-pressure-cost-grew-with-the-field.md.
 *
 * Holds: (1) a nine-seat hand at a 400-player field builds at most one Phase 7 table population and one all-player
 * population ON, one of each per seat OFF (the law bites the seat seed); (2) ON, every seat's answer is the same from
 * a cold or warm cache and in any seat order (no answer depends on what a worker computed before); (3) the option never
 * turns on the older table-shared mode (its 200-player limit) and never moves a trial count; (4) the grade reference
 * scope at scale 1 and salt 0 is the live estimator, and nothing in the engine enters it; (5) the decision cost of the
 * prize-pressure work of a hand is at most 0.8 of today's (measureRelativeCost).
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { calculatePots } from './PokerEngine.js';
import {
  evaluateTournamentUtilityDetailed,
  type TournamentUtilityContext,
  type TournamentUtilityInput,
} from './HorseTournamentUtility.js';
import {
  bubbleFactor,
  createIcmEquityEstimator,
  icmEstimatorCacheStats,
  icmTableSharedCacheOn,
  monteCarloEstimatorKeyForTest,
  resetIcmEstimatorCacheForTest,
  withIcmClocksSharedPerTable,
  withIcmReferenceClocksForGrade,
} from './IcmModel.js';
import { measureRelativeCost } from '../testing/relativeCost.js';
import type { SeatPlayer } from '../types.js';

const OPTION = 'holdemTournamentIcmClocksAreSharedPerTable';
const SEATS = 9;
const FIELD = 400;

function seat(id: string, seatNumber: number, stack: number, invested = 0): SeatPlayer {
  return {
    seat: seatNumber,
    user_id: id,
    username: id,
    stack,
    bet: invested,
    totalInvested: invested,
    cards: [],
    is_folded: false,
    is_all_in: false,
    is_sitting_out: false,
  } as SeatPlayer;
}

const remoteStacks = Array.from(
  { length: FIELD - SEATS },
  (_, k) => 4_000 + ((k * 7_919) % 46_000)
);
const localStacks = Array.from({ length: SEATS }, (_, i) => 9_000 + i * 2_300);
const paid = 60;
const payoutPct = (() => {
  const raw = Array.from({ length: paid }, (_, k) => 1 / (k + 3));
  const sum = raw.reduce((a, b) => a + b, 0);
  return raw.map((v) => (100 * v) / sum);
})();

function context(): TournamentUtilityContext {
  return {
    format: 'mtt',
    playersLeft: FIELD,
    spotsPaid: paid,
    satellite: false,
    satelliteSeats: 0,
    payoutPct,
    fieldStacks: [...remoteStacks, ...localStacks],
    fieldStackByUser: Object.fromEntries(localStacks.map((s, i) => [`s${i}`, s])),
    isPko: false,
    isBounty: false,
    isMysteryBounty: false,
    mysteryBountyStage: 'none',
    bountyFactor: 0,
    bountyByUser: {},
    mysteryMeanCents: 0,
    meanBountyCents: 0,
    prizePoolCents: 100_000,
    bountyPoolCents: 0,
    reentryOpen: false,
    rebuyOpen: false,
    maxReentries: 0,
    maxRebuys: 0,
    addOnPeriodOpen: false,
    addOnCostCents: null,
    addOnChips: null,
    buyInCents: null,
    startingStackChips: null,
    rebuyCostCents: null,
    rebuyChips: null,
    rebuyPrizeContributionCents: null,
    rebuyBountyContributionCents: null,
    reloadsUsed: 0,
    addOnTaken: false,
    rebuyAffordable: false,
    addOnAffordable: false,
  } as TournamentUtilityContext;
}

/** Seat `h` deciding at the table, facing a bet from the next seat (same table, same hand, same remote field). */
function spot(h: number, shared: boolean): TournamentUtilityInput {
  const v = (h + 1) % SEATS;
  // Every other seat has folded; their chips are still at the table (the field counts them).
  const players = localStacks.map((s, i) => {
    const p = seat(`s${i}`, i + 1, i === v ? s - 600 : s, i === v ? 600 : 0);
    if (i !== h && i !== v) p.is_folded = true;
    return p;
  });
  const hero = players[h];
  const villain = players[v];
  const pots = calculatePots(players);
  const ids = [villain.user_id];
  const total = 40;
  const win = (s: number) => (s * 37 + h * 11) % 100 < 45;
  return {
    street: 'flop',
    hero,
    players,
    pots,
    pot: pots.reduce((sum, pot) => sum + pot.amount, 0),
    currentBet: 600,
    toCall: 600,
    legalActions: ['fold', 'call', 'raise', 'all_in'],
    minRaiseTo: 1_200,
    maxRaiseTo: hero.stack,
    bettingStructure: 'no_limit',
    baseline: { action: 'call', amount: 600, thinkTime: 0 },
    heroEquity: 0.45,
    equitySampleSize: 320,
    equityStandardError: 0.028,
    opponents: [{ userId: villain.user_id, range: [0.15, 0.5], foldMul: 1, actsAfterHero: true }],
    sampledOpponentIds: ids,
    showdownSamples: Array.from({ length: total }, (_, s) => ({
      boards: [
        {
          heroHigh: win(s) ? 2 : 1,
          opponentHigh: ids.map(() => (win(s) ? 1 : 2)),
          opponentDecisionStrength: ids.map(() => 0.5),
          heroLow: null,
          opponentLow: ids.map(() => null),
        },
      ],
    })),
    context: context(),
    ...(shared ? { clocksSharedPerTable: true as const } : {}),
  } as TournamentUtilityInput;
}

const fieldOf = () => [...remoteStacks, ...localStacks];

/** One hand: every seat decides once (Phase 7 utility + the icmRisk premium), as the engine calls them. */
function hand(on: boolean, order: number[] = Array.from({ length: SEATS }, (_, i) => i)): string[] {
  return withIcmClocksSharedPerTable(on, () =>
    order.map((h) => {
      const field = fieldOf();
      const heroIdx = remoteStacks.length + h;
      const bf = bubbleFactor(field, payoutPct, heroIdx, Math.min(field[heroIdx], 30_000));
      const r = evaluateTournamentUtilityDetailed(spot(h, on));
      const answer = r.result
        ? `${r.result.ledger.selectedAction}:${r.result.ledger.selectedAmount ?? ''}`
        : `reference:${r.unavailableReason}`;
      return `${h}|${answer}|${bf.toFixed(12)}`;
    })
  );
}

describe(`LAW: ${OPTION} builds the prize-pressure clocks once per table`, () => {
  it('a nine-seat hand builds one population per reader ON and one per seat OFF', () => {
    resetIcmEstimatorCacheForTest();
    hand(false);
    const off = icmEstimatorCacheStats().builds;
    resetIcmEstimatorCacheForTest();
    hand(true);
    const on = icmEstimatorCacheStats().builds;
    expect(off).toBeGreaterThanOrEqual(2 * SEATS);
    expect(on).toBeLessThanOrEqual(2);
  });

  it('ON, every answer is the same from a cold or warm cache and in any seat order', () => {
    resetIcmEstimatorCacheForTest();
    const cold = hand(true);
    const warm = hand(true);
    resetIcmEstimatorCacheForTest();
    const reversed = hand(
      true,
      Array.from({ length: SEATS }, (_, i) => SEATS - 1 - i)
    ).reverse();
    expect(warm).toEqual(cold);
    expect(reversed).toEqual(cold);
  });

  it('OFF is the seat-seeded estimator exactly (the scope off changes nothing)', () => {
    resetIcmEstimatorCacheForTest();
    const outside = Array.from({ length: SEATS }, (_, h) => {
      const field = fieldOf();
      const heroIdx = remoteStacks.length + h;
      const bf = bubbleFactor(field, payoutPct, heroIdx, Math.min(field[heroIdx], 30_000));
      const r = evaluateTournamentUtilityDetailed(spot(h, false));
      const answer = r.result
        ? `${r.result.ledger.selectedAction}:${r.result.ledger.selectedAmount ?? ''}`
        : `reference:${r.unavailableReason}`;
      return `${h}|${answer}|${bf.toFixed(12)}`;
    });
    resetIcmEstimatorCacheForTest();
    expect(hand(false)).toEqual(outside);
  });

  it('never turns on the older table-shared mode, its 200-player limit, or a different trial count', () => {
    withIcmClocksSharedPerTable(true, () => expect(icmTableSharedCacheOn()).toBe(false));
    const field = fieldOf();
    const local = localStacks.map((_, i) => remoteStacks.length + i);
    const seatEst = createIcmEquityEstimator(
      field,
      payoutPct,
      local[0],
      local,
      undefined,
      'a',
      false
    );
    const tableEst = withIcmClocksSharedPerTable(true, () =>
      createIcmEquityEstimator(field, payoutPct, local[0], local, undefined, 'a', true)
    );
    expect(tableEst.trials).toBe(seatEst.trials);
    const logic = readFileSync(join(__dirname, 'HorseLogic.ts'), 'utf8');
    const start = logic.indexOf('function withIcmClocksSharedDecision(');
    const body = logic.slice(start, logic.indexOf('\n}\n', start));
    expect(start).toBeGreaterThan(0);
    expect(body).not.toMatch(
      /holdemTournamentIcmCacheIsTableShared|FIELD_MAX|withIcmTableSharedCache/
    );
    const model = readFileSync(join(__dirname, 'IcmModel.ts'), 'utf8');
    const scope = model.slice(
      model.indexOf('export function withIcmClocksSharedPerTable'),
      model.indexOf('export function icmClocksSharedPerTableOn')
    );
    expect(scope).not.toMatch(/icmTableSharedCacheActive/);
  });

  it('the grade reference scope at scale 1 and salt 0 is the live estimator, and the engine never enters it', () => {
    const field = fieldOf();
    const local = localStacks.map((_, i) => remoteStacks.length + i);
    const key = monteCarloEstimatorKeyForTest(field, payoutPct, local[2], local);
    expect(
      withIcmReferenceClocksForGrade(1, 0, () =>
        monteCarloEstimatorKeyForTest(field, payoutPct, local[2], local)
      )
    ).toBe(key);
    resetIcmEstimatorCacheForTest();
    const live = createIcmEquityEstimator(field, payoutPct, local[2], local).estimate(field).equity;
    resetIcmEstimatorCacheForTest();
    const scoped = withIcmReferenceClocksForGrade(
      1,
      0,
      () => createIcmEquityEstimator(field, payoutPct, local[2], local).estimate(field).equity
    );
    expect(scoped).toBe(live);
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) walk(path);
        else if (/\.ts$/.test(name) && !/\.test\.ts$/.test(name) && name !== 'IcmModel.ts')
          if (readFileSync(path, 'utf8').includes('withIcmReferenceClocksForGrade'))
            offenders.push(path);
      }
    };
    walk(join(__dirname));
    walk(join(__dirname, '..', 'services'));
    expect(offenders).toEqual([]);
  });

  it('the prize-pressure work of a hand costs at most 0.8 of today', () => {
    const run = (on: boolean) => () => {
      resetIcmEstimatorCacheForTest();
      hand(on);
    };
    const cost = measureRelativeCost(run(true), run(false), { warmupRounds: 2, rounds: 7 });
    expect(cost.ratio).toBeLessThanOrEqual(0.8);
  }, 300_000);
});
