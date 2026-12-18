/**
 * LAW (determ21, PLO lead-21, 2026-12-17): with horseTournamentUtilityBudgetIsWork on, the tournament utility arbiter
 * stops on a WORK count, so the same node gets the same answer at any machine load.
 *
 * Why: with a 4 ms wall-clock budget the arbiter stopped 23-31% of Phase 13 evaluations at the evening peak on 4
 * decision workers and 5.09% on quiet 8-worker days; the stopped share, and so the action, moved with load
 * (determ21 BARS.md B1; docs/horse-root-causes.d/a-horse-decision-read-the-wall-clock-to-decide.md).
 *
 * The harness injects machine load as a fake clock that advances by d ms on every budget check (d = 0, 1, 5, 25):
 * ON, every input gets the identical action and amount at every d; OFF (the 4 ms clock) the same harness changes at
 * least one answer, so the test bites. Also: the meter counts, stops and reports deterministically, the safety stop
 * is the only clock read, and the option's decision cost stays within the repo's bound.
 */
import { describe, expect, it } from 'vitest';
import { calculatePots } from './PokerEngine.js';
import {
  evaluateTournamentUtilityDetailed,
  type TournamentUtilityContext,
  type TournamentUtilityInput,
} from './HorseTournamentUtility.js';
import {
  TOURNAMENT_UTILITY_SAFETY_MS,
  TOURNAMENT_UTILITY_WORK_UNITS,
  tournamentUtilityWorkMeter,
} from './HorseTournamentUtilityWorkBudget.js';
import { measureRelativeCost } from '../testing/relativeCost.js';
import type { SeatPlayer } from '../types.js';

function seat(
  id: string,
  seatNumber: number,
  stack: number,
  invested = 0,
  allIn = false
): SeatPlayer {
  return {
    seat: seatNumber,
    user_id: id,
    username: id,
    stack,
    bet: invested,
    totalInvested: invested,
    cards: [],
    is_folded: false,
    is_all_in: allIn || stack <= 0,
    is_sitting_out: false,
  } as SeatPlayer;
}

function context(fieldStacks: number[], payoutPct: number[]): TournamentUtilityContext {
  return {
    format: 'mtt',
    playersLeft: fieldStacks.length,
    spotsPaid: payoutPct.length,
    satellite: false,
    satelliteSeats: 0,
    payoutPct,
    fieldStacks,
    fieldStackByUser: {},
    isPko: false,
    isBounty: false,
    isMysteryBounty: false,
    mysteryBountyStage: 'none',
    bountyFactor: 0,
    bountyByUser: {},
    mysteryMeanCents: 0,
    meanBountyCents: 0,
    prizePoolCents: 10_000,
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

/** A deterministic family of river spots: equity, sample count, field size and payouts vary by index. */
function spot(i: number): TournamentUtilityInput {
  const heroWins = 20 + ((i * 7) % 61);
  const total = [24, 32, 40, 64, 100][i % 5];
  const remote = 1 + ((i * 5) % 40);
  const hero = seat('hero', 1, 900, 100);
  const villain = seat('villain', 2, 800, 200);
  const short = seat('short', 3, 0, 100, true);
  const players = [hero, villain, short];
  const field = [
    1_000,
    1_000,
    100,
    ...Array.from({ length: remote }, (_, k) => 300 + ((k * 137 + i * 31) % 1_700)),
  ];
  const paid = Math.max(2, Math.min(field.length - 1, 2 + (i % 9)));
  const raw = Array.from({ length: paid }, (_, k) => paid - k);
  const sum = raw.reduce((a, b) => a + b, 0);
  const payoutPct = raw.map((v) => (100 * v) / sum);
  const ids = ['villain', 'short'];
  const win = (s: number) => (s * 37) % 100 < heroWins;
  const wins = Array.from({ length: total }, (_, s) => (win(s) ? 1 : 0) as number).reduce(
    (a, b) => a + b,
    0
  );
  return {
    street: 'river',
    hero,
    players,
    pots: calculatePots(players),
    pot: 400,
    currentBet: 200,
    toCall: 100,
    legalActions: i % 2 === 0 ? ['fold', 'call'] : ['fold', 'call', 'raise', 'all_in'],
    minRaiseTo: i % 2 === 0 ? null : 300,
    maxRaiseTo: i % 2 === 0 ? null : 1_000,
    bettingStructure: 'no_limit',
    baseline: { action: 'call', amount: 100, thinkTime: 0 },
    heroEquity: wins / total,
    equitySampleSize: 320,
    equityStandardError: 0.028,
    opponents: [
      { userId: 'villain', range: [0.12, 0.44], foldMul: 1, actsAfterHero: true },
      { userId: 'short', range: [0.05, 0.35], foldMul: 1, actsAfterHero: false },
    ],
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
    context: context(field, payoutPct),
  } as TournamentUtilityInput;
}

const SPOTS = Array.from({ length: 120 }, (_, i) => i);
const DELAYS_MS = [0, 1, 5, 25];

type Answer = string;
function answerOf(input: TournamentUtilityInput): Answer {
  const r = evaluateTournamentUtilityDetailed(input);
  return r.result
    ? `${r.result.ledger.selectedAction}:${r.result.ledger.selectedAmount ?? ''}`
    : `reference:${r.unavailableReason}`;
}

/** ON: the work meter, its safety clock reading a fake clock that load advances by `delay` per check. */
function onAnswer(i: number, delay: number, units = TOURNAMENT_UTILITY_WORK_UNITS.phase13): Answer {
  let fake = 0;
  const meter = tournamentUtilityWorkMeter(units, TOURNAMENT_UTILITY_SAFETY_MS, () => fake);
  const input = spot(i);
  input.withinBudget = () => {
    fake += delay;
    return meter.withinBudget();
  };
  return answerOf(input);
}

/** OFF: today's 4 ms clock under the same injected load. */
function offAnswer(i: number, delay: number): Answer {
  let fake = 0;
  const input = spot(i);
  input.withinBudget = () => {
    fake += delay;
    return fake < 4;
  };
  return answerOf(input);
}

describe('horseTournamentUtilityBudgetIsWork: the arbiter stops on work, not the clock', () => {
  it('the meter is a pure count: it stops after exactly maxUnits checks and never reads the clock between safety reads', () => {
    let reads = 0;
    const meter = tournamentUtilityWorkMeter(40, TOURNAMENT_UTILITY_SAFETY_MS, () => {
      reads++;
      return 0;
    });
    const results = Array.from({ length: 45 }, () => meter.withinBudget());
    expect(results.filter(Boolean)).toHaveLength(40);
    expect(results.slice(40)).toEqual([false, false, false, false, false]);
    expect(meter.stop()).toBe('work');
    expect(meter.units()).toBe(41);
    expect(reads).toBe(1 + 2); // the start, and units 16 and 32
  });

  it('the safety stop is the only clock read and reports itself', () => {
    let t = 0;
    const meter = tournamentUtilityWorkMeter(10_000, TOURNAMENT_UTILITY_SAFETY_MS, () => t);
    let ok = true;
    let n = 0;
    while (ok && n < 10_000) {
      t += 1_000;
      ok = meter.withinBudget();
      n++;
    }
    expect(meter.stop()).toBe('safety');
    expect(n).toBeLessThanOrEqual(16 * Math.ceil(TOURNAMENT_UTILITY_SAFETY_MS / 16_000 + 1));
  });

  it('ON: every spot gets the same answer at every injected load (B1)', () => {
    let differing = 0;
    let evaluated = 0;
    const kinds: Record<string, number> = {};
    for (const i of SPOTS) {
      const answers = DELAYS_MS.map((d) => onAnswer(i, d));
      if (!answers[0].startsWith('reference:invalid')) evaluated++;
      const k =
        answers[0] === 'reference:operation_budget'
          ? 'stopped'
          : answers[0].startsWith('reference:')
            ? answers[0]
            : 'arbiter';
      kinds[k] = (kinds[k] ?? 0) + 1;
      if (new Set(answers).size !== 1) differing++;
    }
    expect(evaluated).toBeGreaterThanOrEqual(60);
    expect(kinds.arbiter ?? 0).toBeGreaterThanOrEqual(10);
    expect(kinds.stopped ?? 0).toBeGreaterThanOrEqual(5);
    expect(differing).toBe(0);
  });

  it('OFF: the 4 ms clock changes answers under the same injected load (the harness bites)', () => {
    let differing = 0;
    for (const i of SPOTS) {
      const answers = DELAYS_MS.map((d) => offAnswer(i, d));
      if (new Set(answers).size !== 1) differing++;
    }
    expect(differing).toBeGreaterThan(0);
  });

  it('ON is the unbounded arbiter whenever the node fits its budget, and the reference action otherwise', () => {
    let fits = 0;
    const needs: number[] = [];
    for (const i of SPOTS) {
      let need = 0;
      const unbounded = spot(i);
      unbounded.withinBudget = () => {
        need++;
        return true;
      };
      const full = answerOf(unbounded);
      const on = onAnswer(i, 0);
      needs.push(need);
      if (need <= TOURNAMENT_UTILITY_WORK_UNITS.phase13) {
        fits++;
        expect(on).toBe(full);
      } else {
        expect(on).toBe('reference:operation_budget');
      }
    }
    expect(fits).toBeGreaterThan(0);
  });

  it('decision cost: the work meter costs no more than the clock it replaces', () => {
    const runAll = (on: boolean) => () => {
      for (const i of SPOTS.slice(0, 40)) {
        if (on) onAnswer(i, 0);
        else {
          const input = spot(i);
          const started = performance.now();
          input.withinBudget = () => performance.now() - started < 4;
          answerOf(input);
        }
      }
    };
    const cost = measureRelativeCost(runAll(true), runAll(false), { warmupRounds: 3, rounds: 9 });
    expect(cost.ratio).toBeLessThanOrEqual(1.5);
  }, 300_000);
});
