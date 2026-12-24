/**
 * LAW: A HOLD'EM TOURNAMENT ALL-IN IN THE PRIZE ZONE IS PRICED ON PRIZE EQUITY AGAINST THE PLAYERS INVOLVED
 * (holdemTournamentAllInIsPricedOnPrizeAgainstThePlayersInvolved, default OFF; HorseHoldemTournamentAllInPrizeAgainstThePlayers.ts,
 * wired in HorseLogic.holdemTournamentAllInPrizeDecision).
 *
 * Why (lane audit nlh7-icm-code, 2026-12-13): the engine's bubble factor is measured against the largest other stack
 * in the field (covering stacks charged 1.586 against a true pairwise 1.217, n 7,627 real pairs), reaches decisions as
 * a premium a third of the true shift on strength bars, and the lone-jam call and the open-jam read chip-only Nash
 * tables with a random roll in the money. Here: the factor is pairwise against the actual opponent (checked against
 * an independent brute-force Malmuth-Harville), the price decides, nothing is rolled, and off is off.
 *
 * Every decision goes through HorseLogic.decide with the production switch snapshot and the re-dealt production
 * tournament request (HorseHoldemTournamentRaiseDefence.spots.ts).
 */
// The production switch snapshot is read through productionDecideOpts, where no scanner sees it: a change to it runs this test.
// @reads-docs: docs/horse-option-switch-state.json
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  HorseLogic,
  allInPrizeLastNote,
  resetAllInPrizeLastForTest,
  type HorseGameStateV2,
} from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { seedFastRandom } from './HorseEval.js';
import { withFrozenDecisionClock } from './testing/frozenDecisionClock.js';
import { seedHorseBetSizeRandom } from './horsePublicBetSize.js';
import { seedHorseTimingRandom } from './horsePublicActionTime.js';
import { drainFires, enableBrainTelemetry } from './BrainTelemetry.js';
import { HOLDEM_CLASSES } from './HorseHoldemTournamentAllInCall.js';
import {
  ALL_IN_PRIZE_OPTION,
  allInPrizeField,
  allInPrizeRunwayChips,
  allInPrizeWeight,
  inAllInPrizeZone,
  pairwisePrizeFactor,
  placesBeforeTheMoney,
  priceAllInOnPrize,
} from './HorseHoldemTournamentAllInPrizeAgainstThePlayers.js';
import { bubbleFactor, withIcmBustPaysPlace } from './IcmModel.js';
import {
  BASE_MODS,
  BASE_STYLE,
  buildRaiseDefenceSpot,
  productionDecideOpts,
  type Act,
  type RaiseDefenceSpotSpec,
} from './HorseHoldemTournamentRaiseDefence.spots.js';
import { OPTION_SWITCH_RELEASE_DEFAULT_OFF } from './HorseOptionSwitch.js';
import { OPTION_COST_LAWS } from './HorseOptionCostProof.js';
import {
  HAND_OPTION_RECEIPT_OPTIONS,
  HAND_OPTION_RULE_RECEIPTS,
} from './HorseHandOptionReceipts.js';
import { measureRelativeCost } from '../testing/relativeCost.js';
import type { SeatPlayer } from '../types.js';

const OPT = ALL_IN_PRIZE_OPTION;
const BB = 100;
const DECISION_TIME_MS = 1795000000000;
let PROD: Record<string, unknown> = {};
beforeAll(async () => {
  PROD = await productionDecideOpts();
  enableBrainTelemetry();
});
afterEach(() => HorseMind.reset());

// ── an independent Malmuth-Harville: every finishing order, no shared code with the engine ──
function bruteMh(stacks: number[], pay: number[], i: number): number {
  const alive = stacks.map((s, k) => (s > 0 ? k : -1)).filter((k) => k >= 0);
  if (!(stacks[i]! > 0)) return pay[alive.length - 1] ?? 0;
  let total = 0;
  const rec = (left: number[], place: number, p: number) => {
    if (p === 0) return;
    const sum = left.reduce((a, k) => a + stacks[k]!, 0);
    for (const k of left) {
      const q = (p * stacks[k]!) / sum;
      if (k === i) {
        total += q * (pay[place] ?? 0);
        continue;
      }
      rec(
        left.filter((x) => x !== k),
        place + 1,
        q
      );
    }
  };
  rec(alive, 0, 1);
  return total;
}
function brutePairwise(stacks: number[], pay: number[], a: number, b: number): number {
  const risk = Math.min(stacks[a]!, stacks[b]!);
  const up = stacks.slice();
  up[a] += risk;
  up[b] -= risk;
  const dn = stacks.slice();
  dn[a] -= risk;
  dn[b] += risk;
  const now = bruteMh(stacks, pay, a);
  const alive = stacks.filter((s) => s > 0).length;
  const lose = dn[a]! > 0 ? bruteMh(dn, pay, a) : (pay[alive - 1] ?? 0);
  return (now - lose) / (bruteMh(up, pay, a) - now);
}
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

type Shape = 'fold' | 'call' | 'all_in' | 'raise' | 'check';
const comboOf = (cls: string) =>
  cls.length === 2
    ? `${cls[0]}c${cls[1]}d`
    : cls.endsWith('s')
      ? `${cls[0]}c${cls[1]}c`
      : `${cls[0]}c${cls[1]}d`;
function shapeOf(d: { action: string; amount?: number }, p: SeatPlayer): Shape {
  if (d.action === 'fold') return 'fold';
  if (d.action === 'check') return 'check';
  if (d.action === 'call') return 'call';
  if (d.action === 'all_in') return 'all_in';
  return (d.amount ?? 0) >= p.stack + p.bet - 1e-9 ? 'all_in' : 'raise';
}
function prepare(spec: RaiseDefenceSpotSpec, mutate?: (t: Record<string, unknown>) => void) {
  const { gs, player } = buildRaiseDefenceSpot(spec);
  const t = gs.tournament as unknown as Record<string, unknown>;
  t.lateRegistrationOpen = false;
  t.registrationOpen = false;
  t.reentryOpen = false;
  t.rebuyOpen = false;
  t.satellite = false;
  t.isPko = false;
  t.isBounty = false;
  t.isMysteryBounty = false;
  mutate?.(t);
  return { gs, player };
}
function run(
  spec: RaiseDefenceSpotSpec,
  extra: Record<string, unknown>,
  seed = 1,
  mutate?: (t: Record<string, unknown>) => void
) {
  const { gs, player } = prepare(spec, mutate);
  HorseMind.reset();
  seedFastRandom(seed);
  seedHorseBetSizeRandom(seed ^ 0x5bd1e995);
  seedHorseTimingRandom(seed ^ 0x9e3779b9);
  drainFires();
  resetAllInPrizeLastForTest();
  const d = withFrozenDecisionClock(() =>
    HorseLogic.decide(
      structuredClone(player),
      structuredClone(gs) as HorseGameStateV2,
      BASE_STYLE as never,
      BASE_MODS as never,
      {
        ...PROD,
        ...extra,
        telemetry: true,
        observeMind: false,
        decisionTimeMs: DECISION_TIME_MS,
      } as never
    )
  ) as unknown as { action: string; amount?: number };
  const fires = drainFires().map((f) => f.feature);
  return { shape: shapeOf(d, player), action: d.action, amount: d.amount ?? null, fires };
}
const NINE = [1, 2, 3, 4, 5, 6, 7, 8, 9];
const stacksOf = (bbs: number[]) => Object.fromEntries(NINE.map((s, i) => [s, bbs[i]! * BB]));
const STACKS_A = [22, 9, 14, 6, 30, 11, 8, 18, 12];
const STACKS_B = [7, 25, 10, 16, 5, 13, 20, 9, 24];
/** First in from `hero` (1 = first to act ... 7 = the button, 8 = the small blind). */
const firstIn = (
  hero: number,
  cards: string,
  stacks: number[],
  left: number,
  paid: number
): RaiseDefenceSpotSpec => ({
  bb: BB,
  seats: NINE,
  dealer: 7,
  hero,
  heroCards: cards,
  stacks: stacksOf(stacks),
  preflop: NINE.filter((s) => s < hero).map((s) => [s, 'fold', 0] as Act),
  ante: 'bba',
  playersLeft: left,
  spotsPaid: paid,
});
/** Seat `jammer` jams first in; everyone between folds; `hero` (a later seat or a blind) decides. */
const facingJam = (
  jammer: number,
  hero: number,
  cards: string,
  stacks: number[],
  left: number,
  paid: number
): RaiseDefenceSpotSpec => {
  const pre: Act[] = [];
  for (let s = 1; s < hero; s++) pre.push(s === jammer ? [s, 'all_in', 0] : [s, 'fold', 0]);
  return {
    bb: BB,
    seats: NINE,
    dealer: 7,
    hero,
    heroCards: cards,
    stacks: stacksOf(stacks),
    preflop: pre,
    ante: 'bba',
    playersLeft: left,
    spotsPaid: paid,
  };
};
/** Seat `opener` raises to 2.2 bb; `hero` (a later seat) decides. */
const facingOpen = (
  opener: number,
  hero: number,
  cards: string,
  stacks: number[],
  left: number,
  paid: number
): RaiseDefenceSpotSpec => {
  const pre: Act[] = [];
  for (let s = 1; s < hero; s++) pre.push(s === opener ? [s, 'raise', 2.2 * BB] : [s, 'fold', 0]);
  return {
    bb: BB,
    seats: NINE,
    dealer: 7,
    hero,
    heroCards: cards,
    stacks: stacksOf(stacks),
    preflop: pre,
    ante: 'bba',
    playersLeft: left,
    spotsPaid: paid,
  };
};
const SAMPLE = HOLDEM_CLASSES.filter((_, i) => i % 6 === 0);
/** Final table (9 left, 6 paid) and a bubble of a larger field (24 left, 18 paid). */
const STAGES: Array<[number, number]> = [
  [9, 6],
  [24, 18],
];
function spotsAt(left: number, paid: number): RaiseDefenceSpotSpec[] {
  const out: RaiseDefenceSpotSpec[] = [];
  for (const cls of SAMPLE) {
    const c = comboOf(cls);
    out.push(firstIn(5, c, STACKS_A, left, paid));
    out.push(firstIn(7, c, STACKS_B, left, paid));
    out.push(firstIn(8, c, STACKS_A, left, paid));
    out.push(facingJam(4, 9, c, STACKS_A, left, paid));
    out.push(facingJam(7, 8, c, STACKS_B, left, paid));
    out.push(facingOpen(6, 8, c, STACKS_A, left, paid));
  }
  return out;
}

describe('the price itself (pure)', () => {
  it('the zone starts ceil(paid / 2) places before the money and runs through the final table', () => {
    expect(placesBeforeTheMoney(6)).toBe(3);
    expect(placesBeforeTheMoney(1)).toBe(1);
    expect(inAllInPrizeZone(9, 6)).toBe(true);
    expect(inAllInPrizeZone(10, 6)).toBe(false);
    expect(inAllInPrizeZone(3, 6)).toBe(true);
    expect(inAllInPrizeZone(2, 6)).toBe(false);
    expect(inAllInPrizeZone(135, 90)).toBe(true);
    expect(inAllInPrizeZone(136, 90)).toBe(false);
  });

  it('the pairwise factor against the actual opponent equals an independent brute-force Malmuth-Harville (1e-9)', () => {
    const r = rng(20261213);
    let n = 0;
    for (let k = 0; k < 60; k++) {
      const players = 3 + Math.floor(r() * 5);
      const stacks = Array.from({ length: players }, () => Math.round(500 + r() * 9500));
      const paid = Math.max(2, Math.min(players - 1, 1 + Math.floor(r() * players)));
      const raw = Array.from({ length: paid }, (_, i) => 1 / Math.pow(i + 1, 0.9));
      const sum = raw.reduce((a, b) => a + b, 0);
      const pay = raw.map((x) => (100 * x) / sum);
      const field = allInPrizeField({
        stacks,
        stackByUser: Object.fromEntries(stacks.map((s, i) => [`u${i}`, s])),
        payoutPct: pay,
        table: stacks.map((s, i) => ({ userId: `u${i}`, chips: s })),
      })!;
      for (let a = 0; a < players; a++)
        for (let b = 0; b < players; b++) {
          if (a === b) continue;
          const f = pairwisePrizeFactor({
            field,
            actorIdx: a,
            oppIdx: b,
            base: new Map(stacks.map((s, i) => [i, s])),
            riskChips: Math.min(stacks[a]!, stacks[b]!),
            heroIdx: a,
          });
          expect(f).not.toBeNull();
          expect(Math.abs(f! - brutePairwise(stacks, pay, a, b))).toBeLessThan(1e-9);
          n++;
        }
    }
    expect(n).toBeGreaterThan(500);
  });

  it('a covering stack pays less prize pressure against the stack it covers than that stack pays against it, and less than the largest-stack factor charges it', () => {
    const stacks = [9000, 3000, 2500, 2000, 1500, 1000];
    const pay = [50, 30, 20];
    const field = allInPrizeField({
      stacks,
      stackByUser: Object.fromEntries(stacks.map((s, i) => [`u${i}`, s])),
      payoutPct: pay,
      table: stacks.map((s, i) => ({ userId: `u${i}`, chips: s })),
    })!;
    const base = new Map(stacks.map((s, i) => [i, s]));
    const cover = pairwisePrizeFactor({
      field,
      actorIdx: 1,
      oppIdx: 4,
      base,
      riskChips: 1500,
      heroIdx: 1,
    })!;
    const covered = pairwisePrizeFactor({
      field,
      actorIdx: 4,
      oppIdx: 1,
      base,
      riskChips: 1500,
      heroIdx: 4,
    })!;
    expect(cover).toBeLessThan(covered);
    const legacy = withIcmBustPaysPlace(true, () => bubbleFactor(stacks, pay, 1, 3000));
    expect(cover).toBeLessThan(legacy);
  });

  it('the prize part is weighted by the prize pool over the prize pool plus the heads still in play', () => {
    expect(allInPrizeWeight({})).toBe(1);
    expect(
      allInPrizeWeight({
        isPko: true,
        prizePoolCents: 6000,
        bountyPoolCents: 90000,
        bountyByUser: { a: 1000, b: 3000, c: 2000 },
        stackByUser: { a: 10, b: 0, c: 5 },
      })
    ).toBeCloseTo(6000 / 9000, 12);
    expect(
      allInPrizeWeight({
        isMysteryBounty: true,
        mysteryBountyStage: 'pending',
        prizePoolCents: 3,
        bountyPoolCents: 1,
      })
    ).toBeCloseTo(0.75, 12);
    expect(
      allInPrizeWeight({ isMysteryBounty: true, mysteryBountyStage: 'complete', prizePoolCents: 3 })
    ).toBe(1);
  });

  it('charges the forced bets to the next pay jump, so a stack the blinds would take keeps gambling', () => {
    const runway = allInPrizeRunwayChips({
      playersLeft: 19,
      spotsPaid: 18,
      payoutPct: Array.from({ length: 18 }, () => 100 / 18),
      seatsPerTable: 9,
      tablePlayers: 9,
      smallBlind: 50,
      bigBlind: 100,
      anteChipsPerHand: 100,
    });
    expect(runway).toBeGreaterThan(0);
    // a stack the forced bets to the next jump would take whole: no prize price (the engine's decision stands);
    // a deeper stack: the forced bets make folding worth less, never more
    const stacks = [500, 5000, 3000, 2500, 2000];
    const pay = [40, 30, 20, 10];
    const field = allInPrizeField({
      stacks,
      stackByUser: Object.fromEntries(stacks.map((s, i) => [`u${i}`, s])),
      payoutPct: pay,
      table: stacks.map((s, i) => ({ userId: `u${i}`, chips: s })),
    })!;
    const base = new Map(stacks.map((s, i) => [i, s]));
    const price = (runwayChips: number) =>
      priceAllInOnPrize({
        field,
        heroIdx: 0,
        base,
        act: [
          {
            p: 0.45,
            chips: new Map([
              [0, 1150],
              [1, 4350],
            ]),
          },
          {
            p: 0.55,
            chips: new Map([
              [0, 0],
              [1, 5650],
            ]),
          },
        ],
        fold: [{ p: 1, chips: new Map([[0, 350]]) }],
        bigBlind: 100,
        runwayChips,
        weight: 1,
      });
    expect(price(400)).toBeNull();
    const free = price(0)!;
    const taxed = price(300)!;
    expect(taxed.act - taxed.fold).toBeGreaterThan(free.act - free.fold);
  });
});

describe('registration', () => {
  it('ships dark, with its receipts and its cost law', () => {
    expect(OPTION_SWITCH_RELEASE_DEFAULT_OFF).toContain(OPT);
    expect(HAND_OPTION_RECEIPT_OPTIONS).toContain(OPT);
    for (const k of ['fold_to_call', 'call_to_fold', 'fold_to_jam', 'jam_to_fold'])
      expect(
        (HAND_OPTION_RULE_RECEIPTS as Record<string, string>)[`holdem_tournament_all_in_prize_${k}`]
      ).toBe(OPT);
    expect(OPTION_COST_LAWS[OPT]).toBe(
      'engine/aHoldemTournamentAllInIsPricedOnPrizeAgainstThePlayersInvolved.law.test.ts'
    );
  });
});

describe('through HorseLogic.decide', () => {
  it('off is off; outside the prize zone nothing changes; inside, only preflop all-in decisions change and each change is receipted', () => {
    let changed = 0;
    let priced = 0;
    for (const [left, paid] of [...STAGES, [40, 6] as [number, number]])
      for (const spec of spotsAt(left, paid)) {
        const off = run(spec, {});
        const offF = run(spec, { [OPT]: false });
        expect([offF.action, offF.amount]).toEqual([off.action, off.amount]);
        for (const f of off.fires)
          expect(f.startsWith('holdem_tournament_all_in_prize_')).toBe(false);
        const on = run(spec, { [OPT]: true });
        const note = allInPrizeLastNote();
        if (!inAllInPrizeZone(left, paid)) {
          expect([on.action, on.amount]).toEqual([off.action, off.amount]);
          expect(note).toBeNull();
          continue;
        }
        if (note) priced++;
        if (on.action === off.action && on.amount === off.amount) continue;
        changed++;
        const pair = `${off.shape}>${on.shape}`;
        expect(['fold>call', 'call>fold', 'fold>all_in', 'all_in>fold']).toContain(pair);
        expect(note?.changed).toBe(true);
        const key =
          on.shape === 'fold'
            ? off.shape === 'call'
              ? 'holdem_tournament_all_in_prize_call_to_fold'
              : 'holdem_tournament_all_in_prize_jam_to_fold'
            : on.shape === 'call'
              ? 'holdem_tournament_all_in_prize_fold_to_call'
              : 'holdem_tournament_all_in_prize_fold_to_jam';
        expect(on.fires).toContain(key);
        expect(note!.choose).toBe(on.shape === 'fold' ? 'fold' : 'act');
      }
    expect(priced).toBeGreaterThan(0);
    expect(changed).toBeGreaterThan(0);
  }, 900_000);

  it('draws no random number: where the option prices a jam-or-fold or call-or-fold, every seed gives the same answer', () => {
    for (const [left, paid] of STAGES)
      for (const spec of spotsAt(left, paid).slice(0, 48)) {
        const a = run(spec, { [OPT]: true }, 1);
        const note = allInPrizeLastNote();
        if (!note) continue;
        const offs = [1, 7, 42].map((s) => run(spec, {}, s).shape);
        if (offs.some((s) => s !== 'fold' && s !== 'all_in' && s !== 'call')) continue;
        for (const seed of [7, 42]) {
          const b = run(spec, { [OPT]: true }, seed);
          expect(b.shape).toBe(a.shape);
        }
      }
  }, 600_000);

  it("keeps the owner's rulings: a 20 bb+ stack facing an all-in under 3 bb never folds it", () => {
    for (const cls of HOLDEM_CLASSES.filter((_, i) => i % 3 === 0)) {
      const spec = facingJam(5, 9, comboOf(cls), [22, 9, 14, 6, 2.5, 11, 8, 18, 30], 9, 6);
      const on = run(spec, { [OPT]: true });
      expect(on.shape, cls).not.toBe('fold');
    }
  }, 300_000);

  it('stands down where the earlier prize options own the spot (the bounty-head option in a bounty event), in satellites and while entry is open', () => {
    const others: Array<
      [Record<string, unknown>, ((t: Record<string, unknown>) => void) | undefined]
    > = [
      [{ holdemTournamentPrizePressureIsPricedPerDecision: true }, undefined],
      [{ holdemTournamentAllInIsPricedOnOpponentPrizeEquity: true }, undefined],
      [{ holdemTournamentAllInPriceCountsTheBounty: true }, (t) => (t.isPko = true)],
      [{}, (t) => (t.satellite = true)],
      [{}, (t) => (t.lateRegistrationOpen = true)],
    ];
    for (const spec of spotsAt(9, 6).slice(0, 24))
      for (const [extra, mutate] of others) {
        const off = run(spec, extra, 1, mutate);
        const on = run(spec, { ...extra, [OPT]: true }, 1, mutate);
        expect([on.action, on.amount]).toEqual([off.action, off.amount]);
        expect(allInPrizeLastNote()).toBeNull();
      }
  }, 600_000);

  it('costs at most 1.5x the option-off decision measured relative to it (src/testing/relativeCost.ts: fastest of alternating rounds)', () => {
    const specs = [...spotsAt(9, 6).slice(0, 24), ...spotsAt(24, 18).slice(0, 24)];
    const runAll = (extra: Record<string, unknown>) => () => {
      for (const spec of specs) run(spec, extra);
    };
    const cost = measureRelativeCost(runAll({ [OPT]: true }), runAll({}), {
      warmupRounds: 3,
      rounds: 11,
    });
    expect(cost.ratio).toBeLessThanOrEqual(1.5);
  }, 600_000);
});
