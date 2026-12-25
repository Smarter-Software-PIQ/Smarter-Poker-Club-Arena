/**
 * LAW: THE FOUR FIRST-IN OPTIONS, ALL ON, HAVE ONE OWNER PER DECISION ON EVERY SEED (PLO lead-25 worker train28,
 * 2026-12-24).
 *
 * Two builds price a tournament first-in decision at the same site of HorseLogic (publicSized):
 *   - the short stack's pair (firstin24): holdemTournamentShortOpenShoveIsPricedAgainstTheSmallOpen and
 *     holdemTournamentShortFirstInFoldIsPricedAgainstTheSmallOpen, three or more dealt;
 *   - the heads-up pair (spins27): holdemTournamentHeadsUpOpenShoveIsPricedOnItsMeasuredCallRate and
 *     omahaTournamentHeadsUpFirstInFoldIsPriced, exactly two dealt, read outermost.
 * Each was proven alone. Switched on together they must still give every decision ONE owner: where the short-stack pair
 * prices the decision on a seed, all four on is the short-stack pair alone on that seed; where the heads-up pair prices
 * it, all four on is the heads-up pair alone; and no decision on any seed is priced by both.
 *
 * Read one seed at a time (server/src/testing/optionPairPerSeed.ts): a tally over seeds joined to one seed's owner
 * note reports violations that do not exist (docs/horse-root-causes.d/a-pair-was-judged-on-three-seeds-with-one-seeds-owner.md).
 *
 * THE SWITCH STATES THIS LAW TESTS are the ones it writes below: the four options, each arm stated, and nothing else
 * on. It reads no switch snapshot.
 */
import { readFileSync } from 'node:fs';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { HorseLogic, type HorseGameStateV2 } from '../HorseLogic.js';
import { HorseMind } from '../HorseMind.js';
import { seedFastRandom } from '../HorseEval.js';
import { drainFires, enableBrainTelemetry } from '../BrainTelemetry.js';
import { withIcmBustPaysPlace } from '../IcmModel.js';
import { horseVariantRulesFor } from '../VariantRules.js';
import {
  BASE_DECISION_TIME_MS,
  BASE_MODS,
  BASE_STYLE,
  buildSpot as buildHeadsUp,
} from '../AHoldemTournamentAllInCallIsPriced.fixtures.js';
import {
  NO_BOUNTY,
  buildSpot as buildNineDealt,
  repositoryPayoutLadder,
  uid,
  type SpotSpec,
} from '../AShortStackJamPricesThePayJump.test-support.js';
import { HOLDEM_CLASSES } from '../HorseHoldemTournamentAllInCall.js';
import { pairViolationsPerSeed, type PairSeedRow } from '../../testing/optionPairPerSeed.js';
import type { SeatPlayer } from '../../types.js';

const SHORT_SHOVE = 'holdemTournamentShortOpenShoveIsPricedAgainstTheSmallOpen';
const SHORT_FOLD = 'holdemTournamentShortFirstInFoldIsPricedAgainstTheSmallOpen';
const HU_SHOVE = 'holdemTournamentHeadsUpOpenShoveIsPricedOnItsMeasuredCallRate';
const HU_OMAHA = 'omahaTournamentHeadsUpFirstInFoldIsPriced';
/** The receipt each option writes when IT changes the decision (its own note of that seed's run). */
const SHORT_CHANGED = [
  'holdem_tournament_first_in_shove_became_the_open',
  'holdem_tournament_first_in_fold_became_the_open',
];
const HU_CHANGED = [
  'holdem_tournament_hu_open_shove_small_open',
  'omaha_tournament_hu_first_in_raise',
];

type Arm = 'off' | 'short' | 'headsUp' | 'all';
const ARM: Record<Arm, Record<string, boolean>> = {
  off: { [SHORT_SHOVE]: false, [SHORT_FOLD]: false, [HU_SHOVE]: false, [HU_OMAHA]: false },
  short: { [SHORT_SHOVE]: true, [SHORT_FOLD]: true, [HU_SHOVE]: false, [HU_OMAHA]: false },
  headsUp: { [SHORT_SHOVE]: false, [SHORT_FOLD]: false, [HU_SHOVE]: true, [HU_OMAHA]: true },
  all: { [SHORT_SHOVE]: true, [SHORT_FOLD]: true, [HU_SHOVE]: true, [HU_OMAHA]: true },
};
const SEEDS = [1, 2, 3];
type Deal = { gs: HorseGameStateV2; player: SeatPlayer; style: unknown; mods: unknown };
type Answer = { answer: readonly [string, number | null]; fires: string[] };

function decide(deal: Deal, arm: Arm, seed: number): Answer {
  HorseMind.reset();
  seedFastRandom(seed);
  drainFires();
  const d = withIcmBustPaysPlace(true, () =>
    HorseLogic.decide(
      structuredClone(deal.player),
      structuredClone(deal.gs),
      deal.style as never,
      deal.mods as never,
      {
        decisionTimeMs: BASE_DECISION_TIME_MS,
        telemetry: true,
        observeMind: false,
        ...ARM[arm],
      } as never
    )
  ) as unknown as { action: string; amount?: number };
  return { answer: [d.action, d.amount ?? null], fires: drainFires().map((f) => f.feature) };
}
const has = (a: Answer, names: string[]) => names.some((n) => a.fires.includes(n));

/** Every seed of one decision: who priced it, and whether all four on is that owner's answer. */
function read(deal: Deal) {
  const shortFirst: PairSeedRow[] = [];
  const headsUpFirst: PairSeedRow[] = [];
  let shortPriced = 0;
  let headsUpPriced = 0;
  let bothPriced = 0;
  let strangerMoved = 0;
  for (const seed of SEEDS) {
    const off = decide(deal, 'off', seed);
    const short = decide(deal, 'short', seed);
    const headsUp = decide(deal, 'headsUp', seed);
    const all = decide(deal, 'all', seed);
    const s = has(short, SHORT_CHANGED);
    const h = has(headsUp, HU_CHANGED);
    if (s) shortPriced++;
    if (h) headsUpPriced++;
    if (s && h) bothPriced++;
    // a pair that did not price the decision on this seed left it exactly as it was
    if (!s && (short.answer[0] !== off.answer[0] || short.answer[1] !== off.answer[1]))
      strangerMoved++;
    if (!h && (headsUp.answer[0] !== off.answer[0] || headsUp.answer[1] !== off.answer[1]))
      strangerMoved++;
    shortFirst.push({
      seed,
      first: short.answer,
      then: headsUp.answer,
      both: all.answer,
      firstPrices: s,
    });
    headsUpFirst.push({
      seed,
      first: headsUp.answer,
      then: short.answer,
      both: all.answer,
      firstPrices: h,
    });
  }
  return {
    shortPriced,
    headsUpPriced,
    bothPriced,
    strangerMoved,
    violations:
      pairViolationsPerSeed(shortFirst).length + pairViolationsPerSeed(headsUpFirst).length,
  };
}

// ---------------------------------------------------------------------------------------- nine dealt (the short stack's)
const FIXTURE = JSON.parse(
  readFileSync(
    new URL('../ABountyOnlyEventKeepsTheReferenceAction.fixture.json', import.meta.url),
    'utf8'
  )
) as { style: unknown; mods: unknown };
const LADDER = repositoryPayoutLadder(200);
/** Nine dealt, 3,000/6,000 with a 6,000 ante, button seat 7, folded to `hero` (the short-stack law's own table). */
function nineDealt(hero: number, own: number, others: number, hand: string, paid: boolean): Deal {
  const stacks: Record<number, number> = {};
  for (let s = 1; s <= 9; s++) stacks[s] = Math.round((s === hero ? own : others + s / 50) * 6000);
  const remote = Array.from({ length: 91 }, (_, i) => 60_000 + 3_000 * (i % 20));
  const byUser: Record<string, number> = {};
  for (const [s, v] of Object.entries(stacks)) byUser[uid(Number(s))] = v;
  remote.forEach((v, i) => (byUser[`remote-${i}`] = v));
  const spec: SpotSpec = {
    stacks,
    hero,
    hand,
    foldedBefore: [1, 2, 3, 4, 5, 6, 7, 8].filter((s) => s < hero),
    tournament: {
      ...NO_BOUNTY,
      playersLeft: 100,
      spotsPaid: paid ? 120 : 30,
      entrants: 200,
      inMoney: paid,
      finalTable: false,
      nearBubble: false,
      payoutPct: paid ? repositoryPayoutLadder(800) : LADDER,
      stacks: [...Object.values(stacks), ...remote],
      stackByUser: byUser,
      contextStatus: 'complete',
      lateRegistrationOpen: false,
      reentryOpen: false,
      rebuyOpen: false,
    },
  };
  const { gs, hero: player } = buildNineDealt(spec);
  return { gs, player, style: FIXTURE.style, mods: FIXTURE.mods };
}
const NINE_HANDS = [
  'AA',
  '88',
  '44',
  'AKo',
  'ATs',
  'A5s',
  'A7o',
  'KJs',
  'KTo',
  'Q9o',
  'J8s',
  'T7o',
  '95s',
];

// ------------------------------------------------------------------------------------------ two dealt (the heads-up pair's)
const BB = 100;
const spinContext = {
  entrants: 3,
  tournamentType: 'SPIN',
  seatsPerTable: 3,
  satellite: false,
  registrationOpen: false,
  lateRegistrationOpen: false,
  rebuyOpen: false,
  reentryOpen: false,
};
/** A heads-up Spin, Hold'em: the small blind on the button first in (the heads-up shove law's own table). */
function headsUpHoldem(heroCards: string, depthBB: number): Deal {
  const { gs, player } = buildHeadsUp({
    bb: BB,
    seats: [1, 2],
    dealer: 1,
    hero: 1,
    heroCards,
    stacks: { 1: depthBB * BB, 2: 20 * BB },
    streets: { preflop: [] },
    playersLeft: 2,
    spotsPaid: 1,
  });
  const him = gs.players.find((p) => p.seat === 2)!;
  him.stack += BB;
  him.totalInvested -= BB;
  him.deadInvested = 0;
  Object.assign(gs, {
    format: 'spin',
    ante: 0,
    bigBlindAnte: false,
    pot: 1.5 * BB,
    contestablePot: 1.5 * BB,
    pots: [{ amount: 1.5 * BB, eligiblePlayers: gs.players.map((p) => p.user_id) }],
  });
  Object.assign(gs.tournament as unknown as Record<string, unknown>, {
    ...spinContext,
    currentAnte: 0,
  });
  return { gs, player, style: BASE_STYLE, mods: BASE_MODS };
}
/** A heads-up Spin, Omaha: the small blind first in (the heads-up Omaha law's own table). */
function headsUpOmaha(heroCards: string, depthBB: number): Deal {
  const { gs, player } = buildHeadsUp({
    bb: BB,
    seats: [1, 2],
    dealer: 1,
    hero: 1,
    heroCards,
    stacks: { 1: depthBB * BB, 2: depthBB * BB + BB },
    streets: { preflop: [] },
    playersLeft: 2,
    spotsPaid: 1,
  });
  const variant = `plo${heroCards.length / 2}`;
  Object.assign(gs, {
    gameVariant: variant,
    variantRules: horseVariantRulesFor(variant),
    format: 'spin',
    minRaiseTo: 2 * BB,
    maxRaiseTo: 3.5 * BB,
  });
  Object.assign(gs.tournament as unknown as Record<string, unknown>, spinContext);
  return { gs, player, style: BASE_STYLE, mods: BASE_MODS };
}
/** One hand of every Hold'em class. */
const EVERY_CLASS = HOLDEM_CLASSES.map((c) =>
  c.length === 2 ? `${c[0]}c${c[1]}d` : c[2] === 's' ? `${c[0]}c${c[1]}c` : `${c[0]}c${c[1]}d`
);
/** A seeded deck of its own: the Omaha sample never moves with the engine's generator. */
function omahaHands(count: number, holeCount: number, seed: number): string[] {
  let s = seed >>> 0 || 1;
  const next = (n: number): number => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    s >>>= 0;
    return s % n;
  };
  const deck = [...'23456789TJQKA'].flatMap((r) => [...'cdhs'].map((q) => r + q));
  return Array.from({ length: count }, () => {
    const d = deck.slice();
    for (let i = 0; i < holeCount; i++) {
      const j = i + next(d.length - i);
      [d[i], d[j]] = [d[j], d[i]];
    }
    return d.slice(0, holeCount).join('');
  });
}

beforeAll(() => enableBrainTelemetry());
afterEach(() => HorseMind.reset());

describe('LAW: the four first-in options together have one owner per decision on every seed', () => {
  it('three or more dealt: the short-stack pair owns what it prices, the heads-up pair changes nothing', () => {
    let shortPriced = 0;
    let decisions = 0;
    for (const paid of [false, true])
      for (const hand of NINE_HANDS)
        for (const [hero, own, others] of [
          [6, 17, 13.5],
          [7, 17, 13.5],
          [8, 17, 13.5],
          [7, 24, 17],
          [1, 18, 30],
        ]) {
          const r = read(nineDealt(hero, own, others, hand, paid));
          decisions += SEEDS.length;
          shortPriced += r.shortPriced;
          const at = `${hand} seat ${hero} ${own} bb ${paid ? 'paid' : 'far'}`;
          expect(r.headsUpPriced, at).toBe(0);
          expect(r.bothPriced, at).toBe(0);
          expect(r.strangerMoved, at).toBe(0);
          expect(r.violations, at).toBe(0);
        }
    expect(decisions).toBe(390);
    // not vacuous: the short-stack pair really prices decisions of this table
    expect(shortPriced).toBeGreaterThan(20);
  }, 600_000);

  it("two dealt, Hold'em: the heads-up shove option owns what it prices, the short-stack pair changes nothing", () => {
    let headsUpPriced = 0;
    let decisions = 0;
    for (const depth of [10.5, 12, 14.5])
      for (const hand of EVERY_CLASS) {
        const r = read(headsUpHoldem(hand, depth));
        decisions += SEEDS.length;
        headsUpPriced += r.headsUpPriced;
        const at = `${hand} ${depth} bb`;
        expect(r.shortPriced, at).toBe(0);
        expect(r.bothPriced, at).toBe(0);
        expect(r.strangerMoved, at).toBe(0);
        expect(r.violations, at).toBe(0);
      }
    expect(decisions).toBe(3 * 169 * 3);
    expect(headsUpPriced).toBeGreaterThan(20);
  }, 600_000);

  it('two dealt, Omaha: the heads-up fold option owns what it prices, the short-stack pair changes nothing', () => {
    let headsUpPriced = 0;
    for (const [holeCount, seed] of [
      [4, 11],
      [5, 12],
    ])
      for (const depth of [22, 35, 55])
        for (const hand of omahaHands(40, holeCount, seed)) {
          const r = read(headsUpOmaha(hand, depth));
          headsUpPriced += r.headsUpPriced;
          const at = `${hand} ${depth} bb`;
          expect(r.shortPriced, at).toBe(0);
          expect(r.bothPriced, at).toBe(0);
          expect(r.strangerMoved, at).toBe(0);
          expect(r.violations, at).toBe(0);
        }
    expect(headsUpPriced).toBeGreaterThan(20);
  }, 600_000);

  it('the reading itself catches a broken pair (a row whose both-on answer is not its owner’s)', () => {
    const fold = ['fold', null] as const;
    const open = ['raise', 220] as const;
    expect(
      pairViolationsPerSeed([{ seed: 1, first: open, then: fold, both: fold, firstPrices: true }])
    ).toHaveLength(1);
    expect(
      pairViolationsPerSeed([{ seed: 1, first: open, then: fold, both: open, firstPrices: true }])
    ).toHaveLength(0);
  });
});
