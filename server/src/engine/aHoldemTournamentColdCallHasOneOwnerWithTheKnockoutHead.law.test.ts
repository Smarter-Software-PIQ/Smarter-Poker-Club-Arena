/**
 * LAW (PLO lead-27 worker coldcall30, 2026-12-26): IN A HOLD'EM TOURNAMENT THE FIRST CALL OF A LONE FIRST-IN ALL IN WITH
 * PLAYERS BEHIND HAS ONE PRICED OWNER BESIDE THE KNOCKOUT HEAD, WHATEVER THE FIRST-CALLER TABLE DRAWS
 * (holdemTournamentColdCallHasOneOwnerWithTheKnockoutHead, default OFF; successor of
 * holdemTournamentColdCallPricesThePlayersBehind; wired in HorseLogic.ts: coldCallGivesWay, coldCallOwnsTheHeadChartCall,
 * holdemExactHeadChartCall and the three older chart-call prices).
 *
 * Why it exists: the predecessor's second grade (2026-12-26) was NOT MET on determinism, 9 of 45,589 decisions. The
 * first-caller table answers by a seeded draw; the chip price with the players behind was wired to the CALL the table
 * drew, and holdemTournamentKnockoutHeadIsExactAndTheJamIsReadByRole (ON since 2026-12-24) to the FOLD it drew. Where
 * the chip price folds the call and the exact head calls the fold, the draw chose the answer
 * (docs/horse-root-causes.d/the-first-call-had-two-priced-owners-and-the-tables-draw-chose.md). Each option's own law ran
 * its option alone and saw nothing.
 *
 * So every decision test here runs HorseLogic.decide with the knockout option ON, over 16 seeds, and the same readings
 * are run on the predecessor inside this law: they must FIND the draw and the broken seeds there, or this law is blind.
 *
 * Inputs: the regular pool per final chip is computed by the producer (TournamentBrainContext.finalPoolPerChipOfRow)
 * from an event's terms, never typed; the bounty block is the repository's test support; the recorded decisions are the
 * repository's real nodes as recorded (a recorded stage carries no pool figure, so the knockout head stands aside on
 * them: the built first calls are where the two prices meet). The live context builder itself (deriveContext) reads the
 * database and cannot be called here.
 */
// The production switch snapshot is read through productionDecideOpts, where no scanner sees it: a change to it runs this test.
// @reads-docs: docs/horse-option-switch-state.json
// @reads-docs: docs/horse-option-preemption.json
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  HorseLogic,
  coldCallBehindOfLastDecision,
  holdemColdCallBehindRead,
  holdemExactHeadOfLastDecision,
} from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { fastRandom, seedFastRandom } from './HorseEval.js';
import { seedHorseBetSizeRandom } from './horsePublicBetSize.js';
import { seedHorseTimingRandom } from './horsePublicActionTime.js';
import { drainFires, enableBrainTelemetry } from './BrainTelemetry.js';
import { HOLDEM_CLASSES } from './HorseHoldemTournamentAllInCall.js';
import {
  BOUNTY_FREEZEOUT,
  NO_BOUNTY,
  buildSpot,
  repositoryPayoutLadder,
  uid,
  type SpotSpec,
} from './AShortStackJamPricesThePayJump.test-support.js';
import { productionDecideOpts } from './HorseHoldemTournamentRaiseDefence.spots.js';
import { KNOCKOUT_HEAD_OWNERS_OFF, liveFileHolding } from './testing/knockoutHeadSwitchStates.js';
import {
  finalPoolPerChipOfRow,
  type TournamentRowLite,
} from '../services/TournamentBrainContext.js';
import { OPTION_SWITCH_RELEASE_DEFAULT_OFF } from './HorseOptionSwitch.js';
import { OPTION_COST_LAWS } from './HorseOptionCostProof.js';
import {
  HAND_OPTION_RECEIPT_OPTIONS,
  HAND_OPTION_RULE_RECEIPTS,
} from './HorseHandOptionReceipts.js';
import { measureRelativeCost } from '../testing/relativeCost.js';
import {
  pairViolationsPerSeed,
  type PairAnswer,
  type PairSeedRow,
} from '../testing/optionPairPerSeed.js';
import {
  PREEMPTION_RECORD,
  functionText,
  type PreemptionRecord,
} from '../testing/horseOptionDecisionChains.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, '..', '..', '..');
const REAL_NODES = join(REPO, 'scripts', 'ops', 'horse-flag-off-real-nodes');
const OPT = 'holdemTournamentColdCallHasOneOwnerWithTheKnockoutHead';
const OLD = 'holdemTournamentColdCallPricesThePlayersBehind';
const KO = 'holdemTournamentKnockoutHeadIsExactAndTheJamIsReadByRole';
const PRICED = 'holdemTournamentAllInCallIsPriced';
const PRIZE = 'holdemTournamentAllInCallIsPricedOnPrizeAndOverCalls';
const FOLD = 'holdem_tournament_cold_call_one_owner_fold';
const HEAD_FOLD = 'holdem_tournament_cold_call_one_owner_head_call_fold';
/** Bar B8: at least 16 seeds. The first three are the grade's. */
const SEEDS = [1, 7, 42, 2, 3, 5, 11, 13, 17, 19, 23, 29, 31, 37, 41, 43] as const;
const PAIR_SEEDS = [1, 7, 42] as const;
const FIXED_NOW_MS = Date.UTC(2026, 11, 26, 12);
const STYLE = JSON.parse(
  readFileSync(join(HERE, 'ABountyOnlyEventKeepsTheReferenceAction.fixture.json'), 'utf8')
) as { style: unknown; mods: unknown };

/** The switch states this law tests are stated here, never taken from the live file (only the rest of the snapshot is). */
const STATED = {
  ...KNOCKOUT_HEAD_OWNERS_OFF,
  [PRICED]: true,
  [PRIZE]: false,
  [OLD]: false,
  [OPT]: false,
};
let LIVE: Record<string, unknown> = {};
let BASE: Record<string, unknown> = {};
beforeAll(async () => {
  enableBrainTelemetry();
  LIVE = await productionDecideOpts();
  BASE = { ...LIVE, telemetry: true, observeMind: false, decisionTimeMs: FIXED_NOW_MS, ...STATED };
});

interface State {
  player: unknown;
  gs: unknown;
  style: unknown;
  mods: unknown;
}
interface Run {
  answer: PairAnswer;
  fires: string[];
  next: number;
  coldChanged: boolean;
  coldAsked: 'table_call' | 'head_call' | null;
  coldNote: boolean;
  headCalls: boolean;
}
function decide(
  st: State,
  opts: Record<string, unknown>,
  seed: number,
  base: Record<string, unknown> = BASE
): Run {
  const s = structuredClone(st);
  HorseMind.reset();
  seedFastRandom(seed);
  seedHorseBetSizeRandom(seed ^ 0x5bd1e995);
  seedHorseTimingRandom(seed ^ 0x9e3779b9);
  drainFires();
  const all = { ...base, ...opts };
  const d = HorseLogic.decide(
    s.player as never,
    s.gs as never,
    s.style as never,
    s.mods as never,
    all as never
  ) as { action: string; amount?: number };
  const coldOn = all[OPT] === true || all[OLD] === true;
  const cold = coldOn ? coldCallBehindOfLastDecision() : null;
  const head = all[KO] === true ? holdemExactHeadOfLastDecision() : null;
  return {
    answer: [d.action, d.amount ?? null],
    fires: drainFires().map((f) => f.feature),
    next: fastRandom(),
    coldChanged: cold?.changed === true,
    coldAsked: cold?.asked ?? null,
    coldNote: cold !== null,
    headCalls: head?.path === 'chart_call' && head.changed === true,
  };
}
/** What the chip price with the players behind says of the state itself (no seed, no note): it folds the first call. */
function priceFolds(st: State): boolean {
  const s = structuredClone(st);
  HorseMind.reset();
  const noteBefore = coldCallBehindOfLastDecision();
  drainFires();
  const read = holdemColdCallBehindRead(
    s.player as never,
    s.gs as never,
    {
      ...BASE,
      [OPT]: true,
    } as never
  );
  // it only reads: no receipt fires and the decision's own note is left as it was
  expect(drainFires()).toEqual([]);
  expect(coldCallBehindOfLastDecision()).toBe(noteBefore);
  return read?.gives === true;
}
const answersOf = (st: State, opts: Record<string, unknown>) =>
  new Set(SEEDS.map((seed) => decide(st, opts, seed).answer.join(':')));

function realStates(): State[] {
  const out: State[] = [];
  for (const f of readdirSync(REAL_NODES)
    .filter((n) => /^states-journal_[a-z0-9_]+\.ndjson\.gz$/.test(n))
    .sort())
    for (const line of gunzipSync(readFileSync(join(REAL_NODES, f)))
      .toString('utf8')
      .split('\n')) {
      if (!line.trim()) continue;
      const st = JSON.parse(line) as State & { gs: { gameVariant: string; stage: string } };
      if (st.gs.gameVariant === 'nlh' && st.gs.stage === 'preflop') out.push(st);
    }
  return out;
}

// ---- built first calls in a bounty event
const TABLE: Record<number, number> = {
  1: 74_000,
  2: 69_000,
  3: 310_000,
  4: 126_000,
  5: 124_000,
  6: 48_000,
  7: 120_000,
  8: 90_000,
  9: 160_000,
};
/** A free-buy progressive knockout event with entry open: the terms the producer prices the regular pool from. */
const EVENT_ROW = {
  free_buy: true,
  buy_in_amount: 0,
  buy_in_fee: 0,
  rebuy_cost: 1,
  rebuy_chips: 1_500,
  starting_chips: 1_500,
  addon_cost: 1,
  addon_chips: 1_500,
  add_on_available: true,
  is_pko: true,
  is_bounty: true,
  bounty_amount: 1,
  guaranteed_prize: 0,
  prize_pool: 0,
} as TournamentRowLite;
const POOL_PER_CHIP = () =>
  finalPoolPerChipOfRow(
    EVENT_ROW,
    { entries: 437, recoveries: 736, addOns: 0 },
    { seatedWithoutAddOn: 300, addOnOver: false },
    'mtt'
  );
/** The head every player carries, in cents: the event's own bounty of 1.00 (EVENT_ROW.bounty_amount), about 1.6 big blinds
 *  of chips here: enough for the exact head to call a marginal hand, not enough to pay for the players behind. */
const HEAD_CENTS = 100;
/**
 * Seat 6 is first in, all in for `jam` chips (big blind 6,000); the Horse is on the button (seat 7, 20 bb) and covers
 * it; both blinds can still act behind. At 26,000 and 28,000 the first-caller table DRAWS its answer for a band of
 * hands (the call probability is strictly between 0 and 1); at 48,000 its answer for a hand is the same on every seed.
 */
function built(
  hand: string,
  jam: number,
  extra: Record<string, unknown> = {},
  heroStack = TABLE[7]!
): State {
  const stacks = { ...TABLE, 6: jam, 7: heroStack };
  const byUser: Record<string, number> = {};
  for (const [s, v] of Object.entries(stacks)) byUser[uid(Number(s))] = v;
  const tournament = {
    ...NO_BOUNTY,
    ...BOUNTY_FREEZEOUT,
    satellite: false,
    playersLeft: 100,
    spotsPaid: 13,
    inMoney: false,
    finalTable: false,
    nearBubble: false,
    lateRegistrationOpen: true,
    reentryOpen: true,
    rebuyOpen: false,
    payoutPct: repositoryPayoutLadder(100),
    stacks: [...Object.values(stacks), ...Array.from({ length: 91 }, (_, i) => 40_000 + 1_000 * i)],
    stackByUser: byUser,
    contextStatus: 'complete',
    finalPoolCentsPerChip: POOL_PER_CHIP(),
    meanBountyCents: HEAD_CENTS,
    bountyByUser: Object.fromEntries(Object.keys(stacks).map((s) => [uid(Number(s)), HEAD_CENTS])),
    ...extra,
  };
  const { gs, hero } = buildSpot({ stacks, hero: 7, hand, jammer: 6, tournament } as SpotSpec);
  return { player: hero, gs, style: STYLE.style, mods: STYLE.mods };
}
const JAMS = [26_000, 28_000, 48_000] as const;
const CLASSES = HOLDEM_CLASSES.filter((_, i) => i % 2 === 0);
const builtStates = (): State[] => JAMS.flatMap((jam) => CLASSES.map((h) => built(h, jam)));

describe('LAW: the first call of a lone first-in all in has one priced owner beside the knockout head', () => {
  it('ships dark, with its two per-hand rule receipts and its cost law', () => {
    expect(OPTION_SWITCH_RELEASE_DEFAULT_OFF).toContain(OPT);
    expect(HAND_OPTION_RECEIPT_OPTIONS).toContain(OPT);
    const ruleReceipts = HAND_OPTION_RULE_RECEIPTS as Record<string, string>;
    expect(ruleReceipts[FOLD]).toBe(OPT);
    expect(ruleReceipts[HEAD_FOLD]).toBe(OPT);
    expect(OPTION_COST_LAWS[OPT]).toBe(
      'engine/aHoldemTournamentColdCallHasOneOwnerWithTheKnockoutHead.law.test.ts'
    );
    // the pool figure the built events carry is the producer's, and it is a real figure
    expect(POOL_PER_CHIP()).toBeGreaterThan(0);
  });

  it('B8: with the knockout option on, one answer over 16 seeds wherever the option-off arm has one; the predecessor draws', () => {
    const real = realStates();
    expect(real.length).toBeGreaterThanOrEqual(1500);
    const states = [...real, ...builtStates()];
    let settled = 0;
    let conflict = 0;
    let drawnBefore = 0;
    const drawn: string[] = [];
    states.forEach((st, i) => {
      const off = answersOf(st, { [KO]: true });
      if (off.size !== 1) return;
      settled++;
      const on = SEEDS.map((seed) => decide(st, { [KO]: true, [OPT]: true }, seed));
      const answers = new Set(on.map((r) => r.answer.join(':')));
      if (answers.size !== 1) drawn.push(`state ${i}: ${[...answers].join(' | ')}`);
      // a decision of the conflict set: the hand-off folded a call the exact head would have made
      if (on.some((r) => r.coldAsked === 'head_call' && r.coldChanged)) {
        conflict++;
        // #14025's wiring on the same decision, both options on
        if (answersOf(st, { [KO]: true, [OLD]: true }).size > 1) drawnBefore++;
      }
    });
    console.info(
      `B8: ${states.length} decisions (${real.length} recorded), ${settled} with one option-off answer over ${SEEDS.length} seeds; ` +
        `conflict set ${conflict}; drawn with this option ${drawn.length}; drawn with the predecessor ${drawnBefore}`
    );
    expect(drawn).toEqual([]);
    // not vacuous: decisions of the conflict set are in it
    expect(conflict).toBeGreaterThanOrEqual(30);
    // the law finds the draw: on #14025's wiring, with both options on, the same reading fails
    expect(drawnBefore).toBeGreaterThanOrEqual(5);
  }, 1_500_000);

  it('B14L: the pair with the knockout option, one seed at a time: 0 broken seeds; with the hand-off taken out it breaks', () => {
    const real = realStates();
    expect(real.length).toBeGreaterThanOrEqual(1500);
    const states = [...real, ...builtStates()];
    let seeds = 0;
    let conflictSeeds = 0;
    let onTableCall = 0;
    let withoutHandOff = 0;
    let predecessorBroken = 0;
    const broken: string[] = [];
    states.forEach((st, i) => {
      const folds = priceFolds(st);
      const rows: PairSeedRow[] = [];
      const noHandOff: PairSeedRow[] = [];
      const before: PairSeedRow[] = [];
      for (const seed of PAIR_SEEDS) {
        const first = decide(st, { [OPT]: true }, seed);
        const then = decide(st, { [KO]: true }, seed);
        const both = decide(st, { [KO]: true, [OPT]: true }, seed);
        // the conflict holds on this seed: the price folds the call and the exact-head chart would call the table's fold
        const conflict = folds && then.headCalls;
        // this option's own note of this seed says it changed the table's call
        const firstPrices = conflict || first.coldChanged;
        const row = {
          seed,
          first: first.answer,
          then: then.answer,
          both: both.answer,
          firstPrices,
        };
        rows.push(row);
        if (conflict) conflictSeeds++;
        if (first.coldChanged) onTableCall++;
        // the hand-off taken out: on a conflict seed the exact head's call stands
        noHandOff.push({ ...row, both: conflict ? then.answer : both.answer });
        // #14025's wiring, both on, read the same way
        before.push({ ...row, both: decide(st, { [KO]: true, [OLD]: true }, seed).answer });
      }
      seeds += rows.length;
      for (const v of pairViolationsPerSeed(rows))
        broken.push(
          `state ${i} seed ${v.seed}: both ${v.both} first ${v.first} then ${v.then} priced ${v.firstPrices}`
        );
      withoutHandOff += pairViolationsPerSeed(noHandOff).length;
      predecessorBroken += pairViolationsPerSeed(before).length;
    });
    console.info(
      `B14L: ${states.length} decisions (${real.length} recorded), ${seeds} seeds; conflict seeds ${conflictSeeds}; ` +
        `folded at the table's call ${onTableCall}; broken ${broken.length}; broken without the hand-off ${withoutHandOff}; ` +
        `broken on the predecessor ${predecessorBroken}`
    );
    expect(broken).toEqual([]);
    expect(seeds).toBe(states.length * PAIR_SEEDS.length);
    // not vacuous, and the law bites: the hand-off removed, or the predecessor's wiring, breaks the pair
    expect(conflictSeeds).toBeGreaterThanOrEqual(30);
    expect(onTableCall).toBeGreaterThan(0);
    expect(withoutHandOff).toBeGreaterThan(0);
    expect(predecessorBroken).toBeGreaterThan(0);
  }, 1_500_000);

  it("B14L: det28's 18 decisions of 2026-12-23 read broken on #14025's code and whole on the successor (answers and notes only)", () => {
    // before: the graded tree of #14025 (22bdf46c695), both options on; after: this option in its place (lane coldcall30/dev18)
    const rows = JSON.parse(
      readFileSync(
        join(HERE, 'aHoldemTournamentColdCallHasOneOwnerWithTheKnockoutHead.fixture.json'),
        'utf8'
      )
    ) as { decision: string; before: PairSeedRow[]; after: PairSeedRow[] }[];
    expect(rows).toHaveLength(18);
    let brokenSeeds = 0;
    for (const d of rows) {
      expect(d.before.map((r) => r.seed)).toEqual([1, 7, 42]);
      expect(d.after.map((r) => r.seed)).toEqual([1, 7, 42]);
      const before = pairViolationsPerSeed(d.before);
      expect(before.length, d.decision).toBeGreaterThan(0);
      brokenSeeds += before.length;
      // every broken seed is the one mechanism: the table drew the fold and the exact head called what the price folds
      for (const v of before) {
        expect(v.firstPrices).toBe(true);
        expect(v.first[0]).toBe('fold');
        expect(v.both[0]).toBe('call');
      }
      // the answer followed the draw
      expect(new Set(d.before.map((r) => r.both[0])).size, d.decision).toBe(2);
      expect(pairViolationsPerSeed(d.after), d.decision).toEqual([]);
      expect(new Set(d.after.map((r) => r.both[0])), d.decision).toEqual(new Set(['fold']));
    }
    expect(brokenSeeds).toBe(28);
  });

  it('off is off: absent and false decide, fire and draw alike, and nothing is read; every decision of the repository', () => {
    const states = [...realStates(), ...builtStates()];
    let compared = 0;
    for (const st of states)
      for (const seed of PAIR_SEEDS)
        for (const ko of [true, false]) {
          const absent: Record<string, unknown> = { ...BASE };
          delete absent[OPT];
          const a = decide(st, { [KO]: ko }, seed, absent);
          const b = decide(st, { [KO]: ko, [OPT]: false }, seed);
          expect(b.answer).toEqual(a.answer);
          expect(b.fires).toEqual(a.fires);
          expect(b.next).toBe(a.next);
          expect(coldCallBehindOfLastDecision()).toBeNull();
          compared++;
        }
    expect(compared).toBe(states.length * PAIR_SEEDS.length * 2);
  }, 1_500_000);

  it('with the knockout option off it is its predecessor, answer for answer and draw for draw', () => {
    const states = [...realStates(), ...builtStates()];
    let folds = 0;
    for (const st of states)
      for (const seed of PAIR_SEEDS) {
        const a = decide(st, { [OLD]: true }, seed);
        const b = decide(st, { [OPT]: true }, seed);
        expect(b.answer).toEqual(a.answer);
        expect(b.next).toBe(a.next);
        expect(b.coldChanged).toBe(a.coldChanged);
        // the same receipts under this option's names
        expect(b.fires.map((f) => f.replace('cold_call_one_owner', 'cold_call_behind'))).toEqual(
          a.fires
        );
        if (b.coldChanged) {
          folds++;
          expect(b.coldAsked).toBe('table_call');
        }
      }
    expect(folds).toBeGreaterThan(0);
  }, 1_500_000);

  it('it only turns a call into the fold; the hand-off carries its own receipt and the exact head writes no change', () => {
    let handOffs = 0;
    let tableFolds = 0;
    for (const st of builtStates())
      for (const seed of PAIR_SEEDS) {
        const off = decide(st, { [KO]: true }, seed);
        const on = decide(st, { [KO]: true, [OPT]: true }, seed);
        if (on.answer.join(':') === off.answer.join(':')) {
          expect(on.fires).not.toContain(FOLD);
          expect(on.fires).not.toContain(HEAD_FOLD);
          continue;
        }
        expect(off.answer[0]).toBe('call');
        expect(on.answer[0]).toBe('fold');
        expect(on.coldChanged).toBe(true);
        const change = /^holdem_tournament_exact_head_call_/;
        if (on.coldAsked === 'head_call') {
          handOffs++;
          expect(on.fires).toContain(HEAD_FOLD);
          expect(on.fires).not.toContain(FOLD);
          // the exact head priced it and would have called; its change receipt is not written for a fold
          expect(on.headCalls).toBe(true);
          expect(off.fires.some((f) => change.test(f))).toBe(true);
          expect(on.fires.some((f) => change.test(f))).toBe(false);
        } else {
          tableFolds++;
          expect(on.coldAsked).toBe('table_call');
          expect(on.fires).toContain(FOLD);
          expect(on.fires).not.toContain(HEAD_FOLD);
        }
      }
    expect(handOffs).toBeGreaterThan(0);
    expect(tableFolds).toBeGreaterThan(0);
  }, 600_000);

  it('the prize price still owns a call it prices: there this option stands aside, at either site', () => {
    // no head to win, entry closed, far from the money: the prize price prices the call
    // (aHoldemTournamentAllInCallPairHasOneOwnerPerSeed); in a bounty event it stands aside and this option decides
    const plain = {
      ...NO_BOUNTY,
      bountyByUser: {},
      playersLeft: 60,
      lateRegistrationOpen: false,
      reentryOpen: false,
    };
    const ownedOf = (st: State) => {
      const s = structuredClone(st);
      return (
        holdemColdCallBehindRead(
          s.player as never,
          s.gs as never,
          {
            ...BASE,
            [OPT]: true,
            [PRIZE]: true,
          } as never
        )?.owned === true
      );
    };
    let stoodAside = 0;
    let checked = 0;
    for (const st of [...CLASSES.map((h) => built(h, 48_000, plain, 90_000)), ...builtStates()])
      for (const seed of PAIR_SEEDS) {
        const both = decide(st, { [KO]: true, [OPT]: true, [PRIZE]: true }, seed);
        checked++;
        if (!ownedOf(st)) continue;
        // owned: no fold of this option's, at the table's call or at a head price's call; the prize price's answer stands
        stoodAside++;
        expect(both.coldChanged).toBe(false);
        expect(both.fires).not.toContain(FOLD);
        expect(both.fires).not.toContain(HEAD_FOLD);
        expect(both.answer).toEqual(decide(st, { [KO]: true, [PRIZE]: true }, seed).answer);
      }
    expect(checked).toBeGreaterThan(0);
    expect(stoodAside).toBeGreaterThan(0);
  }, 600_000);

  it("the stated switch states are the law's own: the live file holding every head owner on or off changes nothing", () => {
    const sample = JAMS.map((jam) => built('T5s', jam));
    for (const state of [true, false]) {
      const base = {
        ...liveFileHolding(LIVE, state),
        telemetry: true,
        observeMind: false,
        decisionTimeMs: FIXED_NOW_MS,
        ...STATED,
      };
      for (const st of sample)
        for (const seed of PAIR_SEEDS)
          for (const arm of [{ [KO]: true }, { [KO]: true, [OPT]: true }, { [OPT]: true }])
            expect(decide(st, arm, seed, base).answer).toEqual(decide(st, arm, seed).answer);
    }
  }, 600_000);

  it('B9: costs at most 1.5x the option-off decision measured relative to it (src/testing/relativeCost.ts)', () => {
    // where the hand-off is asked: the exact head on in both arms, both blinds behind
    const states = CLASSES.map((h) => built(h, 48_000));
    const all = (opts: Record<string, unknown>) => () => {
      for (const st of states) decide(st, opts, 1);
    };
    const cost = measureRelativeCost(all({ [KO]: true, [OPT]: true }), all({ [KO]: true }), {
      warmupRounds: 3,
      rounds: 15,
    });
    console.info(`B9: cost ratio ${cost.ratio.toFixed(3)}`);
    expect(cost.ratio).toBeLessThanOrEqual(1.5);
  }, 600_000);

  it('B10: the pre-emption record holds the pair, and its site is the line that asks the hand-off', () => {
    const record = JSON.parse(
      readFileSync(join(REPO, PREEMPTION_RECORD), 'utf8')
    ) as PreemptionRecord;
    const pair = record.preemptions.filter((p) => p.first === OPT && p.then === KO);
    expect(pair).toHaveLength(1);
    const p = pair[0]!;
    expect(p.how).toBe('defers');
    expect(p.measuredAt).toBe('2026-12-26');
    expect(p.evidence).toMatch(/-1\.272/);
    expect(p.site?.function).toBe('holdemExactHeadChartCall');
    const src = readFileSync(join(REPO, p.site!.file), 'utf8');
    const flat = (x: string) => x.replace(/\s+/g, ' ');
    // the exact head and its three predecessors' chart calls each ask the one hand-off before taking the decision
    for (const fn of [
      'holdemExactHeadChartCall',
      'holdemDueHeadChartCall',
      'holdemPoolHeadChartCall',
      'holdemBountyHeadChartCall',
    ]) {
      const body = flat(functionText(p.site!.file, src, fn) ?? '');
      const ask = body.indexOf(flat(p.site!.text));
      expect(ask, fn).toBeGreaterThan(0);
      expect(body.indexOf('holdemAllInCallVerdictPending = priced;'), fn).toBeGreaterThan(ask);
    }
    // the prize price keeps its record for this option, as for the predecessor
    expect(record.preemptions.filter((x) => x.first === PRIZE && x.then === OPT)).toHaveLength(1);
    expect(record.preemptions.filter((x) => x.first === PRIZE && x.then === OLD)).toHaveLength(1);
  });
});
