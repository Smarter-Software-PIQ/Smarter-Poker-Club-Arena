/**
 * LAW (icm24, PLO lead-24, 2026-12-21): on a fixed sample of real big tournament fields, the prize-pressure work of one
 * Horse decision (Monte Carlo clock populations built, and their clock draws) stays inside a declared bound.
 *
 * Root cause: docs/horse-root-causes.d/tournament-prize-pressure-cost-grew-with-the-field.md. Big-field decisions
 * slowed (Phase 7 prize pressure 13.2 ms per decision live Dec 21; 62% of full-table preflop decisions over 50 ms in
 * the 818-entrant event) and nothing measured the work per decision, so a change that built one population per
 * covered opponent (the Dec 8 table-shared cache keyed a population on each [hero, opponent] pair with every other
 * stack exact) or that raised a trial cap passed every test. This law counts the work deterministically (no clock):
 * a decision = the icmRisk premium (bubbleFactor without table indices) + the Phase 7 utility, as the engine calls them,
 * for each of nine seats of one table in one hand, on four real field snapshots (Dec 19-21; chip counts and payout
 * ladders only, players left 102 in the money, 289, 505, 801).
 *
 * Bound (today, 2026-12-21): at most 2 populations per decision and at most 2 x (240,000 + players left) clock draws
 * per decision. The law also bites: one population per covered opponent breaks it.
 */
import { readFileSync } from 'node:fs';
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
  resetIcmEstimatorCacheForTest,
} from './IcmModel.js';
import type { SeatPlayer } from '../types.js';

const MAX_POPULATIONS_PER_DECISION = 2;
const maxDrawsPerDecision = (left: number) => 2 * (240_000 + left);
const SEATS = 9;

interface Field {
  playersLeft: number;
  spotsPaid: number;
  inMoney: boolean;
  payoutPct: number[];
  stacks: number[];
}
const SAMPLE = JSON.parse(
  readFileSync(join(__dirname, 'aBigFieldPrizePressureWorkIsBounded.sample.json'), 'utf8')
) as { fields: Field[] };

/** The trial rule of IcmModel as it stands (the threshold law pins it): draws of one population of `live` players. */
const drawsPerPopulation = (live: number) =>
  Math.max(96, Math.min(1_200, Math.floor(240_000 / live))) * live;

function seat(id: string, n: number, stack: number, invested: number): SeatPlayer {
  return {
    seat: n,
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

function payoutsOf(f: Field): number[] {
  return f.payoutPct.slice(0, Math.min(f.spotsPaid, f.playersLeft));
}

function context(f: Field): TournamentUtilityContext {
  const payoutPct = payoutsOf(f);
  return {
    format: 'mtt',
    playersLeft: f.playersLeft,
    spotsPaid: f.spotsPaid,
    satellite: false,
    satelliteSeats: 0,
    payoutPct,
    fieldStacks: f.stacks,
    fieldStackByUser: Object.fromEntries(f.stacks.slice(0, SEATS).map((s, i) => [`s${i}`, s])),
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

/** Seat h of the table (the field's first nine stacks) decides facing a bet from the next seat; the rest folded. */
function spot(f: Field, h: number): TournamentUtilityInput {
  const v = (h + 1) % SEATS;
  const total = f.stacks.slice(0, SEATS);
  const bet = Math.max(1, Math.min(600, Math.floor(total[v] / 3)));
  const players = total.map((s, i) => {
    const p = seat(`s${i}`, i + 1, i === v ? s - bet : s, i === v ? bet : 0);
    if (i !== h && i !== v) p.is_folded = true;
    return p;
  });
  const hero = players[h];
  const pots = calculatePots(players);
  const ids = [players[v].user_id];
  const win = (s: number) => (s * 37 + h * 11) % 100 < 45;
  const toCall = Math.min(bet, hero.stack);
  return {
    street: 'flop',
    hero,
    players,
    pots,
    pot: pots.reduce((sum, pot) => sum + pot.amount, 0),
    currentBet: bet,
    toCall,
    legalActions: hero.stack > bet ? ['fold', 'call', 'raise', 'all_in'] : ['fold', 'call'],
    minRaiseTo: hero.stack > bet ? Math.min(hero.stack, 2 * bet) : null,
    maxRaiseTo: hero.stack > bet ? hero.stack : null,
    bettingStructure: 'no_limit',
    baseline: { action: 'call', amount: toCall, thinkTime: 0 },
    heroEquity: 0.45,
    equitySampleSize: 320,
    equityStandardError: 0.028,
    opponents: [{ userId: ids[0], range: [0.15, 0.5], foldMul: 1, actsAfterHero: true }],
    sampledOpponentIds: ids,
    showdownSamples: Array.from({ length: 40 }, (_, s) => ({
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
    context: context(f),
  } as TournamentUtilityInput;
}

/** One hand at one table: every seat decides once, as the engine calls the two prize-pressure readers. */
function handWork(
  f: Field,
  extra?: (h: number) => void
): { populations: number; draws: number; priced: number } {
  resetIcmEstimatorCacheForTest();
  let priced = 0;
  for (let h = 0; h < SEATS; h++) {
    bubbleFactor(
      f.stacks,
      payoutsOf(f),
      h,
      Math.min(f.stacks[h], Math.max(...f.stacks.slice(SEATS)))
    );
    const r = evaluateTournamentUtilityDetailed(spot(f, h));
    if (r.result) priced++;
    extra?.(h);
  }
  const populations = icmEstimatorCacheStats().builds;
  return { populations, draws: populations * drawsPerPopulation(f.playersLeft), priced };
}

describe('LAW: the prize-pressure work of a big-field decision is bounded', () => {
  it('the sample is four real big fields (102 in the money, 289, 505, 801 left)', () => {
    expect(SAMPLE.fields.map((f) => f.playersLeft)).toEqual([102, 289, 505, 801]);
    for (const f of SAMPLE.fields) expect(f.stacks.length).toBe(f.playersLeft);
  });

  for (const f of SAMPLE.fields) {
    it(`${f.playersLeft} left: at most ${MAX_POPULATIONS_PER_DECISION} populations and the declared draws per decision`, () => {
      const w = handWork(f);
      expect(
        w.priced,
        'the Phase 7 utility priced every seat (the harness reaches the real path)'
      ).toBe(SEATS);
      expect(w.populations / SEATS).toBeLessThanOrEqual(MAX_POPULATIONS_PER_DECISION);
      expect(w.draws / SEATS).toBeLessThanOrEqual(maxDrawsPerDecision(f.playersLeft));
    }, 120_000);
  }

  it('bites: one population per covered opponent breaks the bound', () => {
    const f = SAMPLE.fields[2];
    const w = handWork(f, (h) => {
      for (let o = 0; o < SEATS; o++)
        if (o !== h)
          createIcmEquityEstimator(
            f.stacks,
            payoutsOf(f),
            o,
            [h, o],
            undefined,
            `p${h}${o}`
          ).estimate(f.stacks);
    });
    expect(w.populations / SEATS).toBeGreaterThan(MAX_POPULATIONS_PER_DECISION);
  }, 120_000);
});
