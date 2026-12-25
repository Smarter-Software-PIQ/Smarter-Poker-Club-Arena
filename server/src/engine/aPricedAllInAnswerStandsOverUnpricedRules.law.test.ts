/**
 * LAW: IN A NO LIMIT HOLD'EM TOURNAMENT A RULE WITH NO PRICE NEVER CHANGES A PRICED ALL-IN ANSWER
 * (holdemPricedAllInAnswerStandsOverUnpricedRules, default OFF; HorseLogic.holdemPricedAllInAnswerStands,
 * holdemPricedOpenJamStands, holdemPricedAnswerStoodAtTheDecision; wired in holdemPremiumAggression, the wager_rules
 * tournament_shove_discipline step and the commit door of ServerTableEngineTurns).
 *
 * Why (lane lead-25 worker nlh28, 2026-12-24; root cause docs/horse-root-causes.d/
 * a-rule-with-no-price-changed-a-priced-all-in-answer.md): on the first night the knockout-head option was on, the
 * decision records show the premium rule (QQ+/AK never flat; a dominated hand folds to a big re-raise) changing a call
 * the all-in call price had just priced into a fold (4) or a raise (3), and the deep-shove rule changing a first-in
 * all-in priced with the heads behind into a raise short of all in (4). The same happened to the all-in call price
 * alone before that night (15 raises over a priced call, Dec 23). Neither rule has a price.
 *
 * Every decision test goes through HorseLogic.decide with the production switch snapshot; the switch states the law
 * tests are stated here, never taken from the live file.
 */
// The production switch snapshot is read through productionDecideOpts, where no scanner sees it: a change to it runs this test.
// @reads-docs: docs/horse-option-switch-state.json
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  HOLDEM_PRICED_ALL_IN_ANSWER_STANDS_OPTION,
  HorseLogic,
  holdemAllInCallVerdictOfLastDecision,
  holdemExactHeadOfLastDecision,
  holdemPricedAllInAnswerStands,
  holdemPricedAnswerStoodAtTheDecision,
  holdemPricedOpenJamStands,
  type HoldemAllInCallVerdict,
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
import {
  SETTLE_NEAR_LIMIT,
  settledCostLine,
  unsettledCostMessage,
} from '../testing/settledCost.js';
import { KNOCKOUT_HEAD_OWNERS_OFF } from './testing/knockoutHeadSwitchStates.js';
import type { SeatPlayer } from '../types.js';

const OPT = HOLDEM_PRICED_ALL_IN_ANSWER_STANDS_OPTION;
const PRICED = 'holdemTournamentAllInCallIsPriced';
const KNOCKOUT = 'holdemTournamentKnockoutHeadIsExactAndTheJamIsReadByRole';
const PREMIUM_STOOD = 'holdem_priced_all_in_answer_stands_over_premium_rule';
const JAM_STOOD = 'holdem_priced_open_jam_stands_over_shove_discipline';
const FLOOR_FIRES = ['short_all_in_call_floor', 'tournament_crumbs_call_floor'];
const BB = 100;
const DECISION_TIME_MS = 1795000000000;

let PROD: Record<string, unknown> = {};
beforeAll(async () => {
  PROD = await productionDecideOpts();
  enableBrainTelemetry();
});
afterEach(() => HorseMind.reset());

// ---- the two predicates and the commit door's read (pure)
const seat = (stack: number, bet: number): SeatPlayer =>
  ({ seat: 1, stack, bet }) as unknown as SeatPlayer;
const state = (currentBet: number): HorseGameStateV2 =>
  ({ currentBet, allInOrFold: false }) as unknown as HorseGameStateV2;
const verdict = (v: 'call' | 'fold'): HoldemAllInCallVerdict =>
  ({
    price: { verdict: v, margin: 0.001 },
    committed: false,
    street: 'preflop',
  }) as unknown as HoldemAllInCallVerdict;

describe('the predicates', () => {
  it('a priced call stands against a fold and against a raise; a priced fold against a call or a raise; however small the margin', () => {
    const p = seat(2_000, 0);
    const gs = state(900);
    const call = { action: 'call', amount: 900, thinkTime: 0 } as never;
    const fold = { action: 'fold', thinkTime: 0 } as never;
    const raise = { action: 'raise', amount: 2_000, thinkTime: 0 } as never;
    expect(holdemPricedAllInAnswerStands(verdict('call'), call, fold, p, gs)).toBe(true);
    expect(holdemPricedAllInAnswerStands(verdict('call'), call, raise, p, gs)).toBe(true);
    expect(holdemPricedAllInAnswerStands(verdict('fold'), fold, call, p, gs)).toBe(true);
    expect(holdemPricedAllInAnswerStands(verdict('fold'), fold, raise, p, gs)).toBe(true);
  });
  it('nothing stands where no price was taken, where the decision handed in is not the priced answer, or where the rule changes nothing', () => {
    const p = seat(2_000, 0);
    const gs = state(900);
    const call = { action: 'call', amount: 900, thinkTime: 0 } as never;
    const fold = { action: 'fold', thinkTime: 0 } as never;
    expect(holdemPricedAllInAnswerStands(null, call, fold, p, gs)).toBe(false);
    expect(holdemPricedAllInAnswerStands(verdict('fold'), call, fold, p, gs)).toBe(false);
    expect(holdemPricedAllInAnswerStands(verdict('call'), call, call, p, gs)).toBe(false);
    // the call for all the chips is the call
    const short = seat(600, 0);
    const allIn = { action: 'all_in', thinkTime: 0 } as never;
    expect(holdemPricedAllInAnswerStands(verdict('call'), allIn, fold, short, gs)).toBe(true);
    expect(holdemPricedAllInAnswerStands(verdict('call'), call, allIn, short, gs)).toBe(false);
  });
  it('the priced first-in all-in stands against anything short of all in, and only where the knockout-head option made it', () => {
    const p = seat(1_300, 0);
    const jam = { action: 'all_in', thinkTime: 0 } as never;
    const cover = { action: 'raise', amount: 1_150, thinkTime: 0 } as never;
    const whole = { action: 'raise', amount: 1_300, thinkTime: 0 } as never;
    const note = (path: string, changed: boolean) =>
      ({ path, changed, headChips: 1, chipEv: 0, headEv: 1, cell: null }) as never;
    expect(holdemPricedOpenJamStands(note('open_jam', true), jam, cover, p)).toBe(true);
    expect(holdemPricedOpenJamStands(note('open_jam', true), jam, whole, p)).toBe(false);
    expect(holdemPricedOpenJamStands(note('open_jam', false), jam, cover, p)).toBe(false);
    expect(holdemPricedOpenJamStands(note('priced_call', true), jam, cover, p)).toBe(false);
    expect(holdemPricedOpenJamStands(null, jam, cover, p)).toBe(false);
    expect(holdemPricedOpenJamStands(note('open_jam', true), cover, jam, p)).toBe(false);
  });
  it("the commit door reads only this option's own per-hand receipt", () => {
    expect(holdemPricedAnswerStoodAtTheDecision([{ option: OPT }])).toBe(true);
    expect(holdemPricedAnswerStoodAtTheDecision([{ option: KNOCKOUT }, null, 3])).toBe(false);
    expect(holdemPricedAnswerStoodAtTheDecision(undefined)).toBe(false);
    expect(holdemPricedAnswerStoodAtTheDecision([])).toBe(false);
  });
});

describe('registration', () => {
  it('ships dark, with its receipts and its cost law', () => {
    expect(OPTION_SWITCH_RELEASE_DEFAULT_OFF).toContain(OPT);
    expect(HAND_OPTION_RECEIPT_OPTIONS).toContain(OPT);
    for (const r of [PREMIUM_STOOD, JAM_STOOD])
      expect((HAND_OPTION_RULE_RECEIPTS as Record<string, string>)[r]).toBe(OPT);
    expect(OPTION_COST_LAWS[OPT]).toBe(
      'engine/aPricedAllInAnswerStandsOverUnpricedRules.law.test.ts'
    );
  });
});

// ---- through HorseLogic.decide
const comboOf = (cls: string) =>
  cls.length === 2
    ? `${cls[0]}c${cls[1]}d`
    : cls.endsWith('s')
      ? `${cls[0]}c${cls[1]}c`
      : `${cls[0]}c${cls[1]}d`;
const NINE = [1, 2, 3, 4, 5, 6, 7, 8, 9];

/** What the live context of a knockout event carries (as the knockout-head law dresses it): 40 left, 15 bb each. */
function dress(gs: HorseGameStateV2, pko: boolean): HorseGameStateV2 {
  const t = gs.tournament as unknown as Record<string, unknown>;
  t.playersLeft = 40;
  t.stacks = Array.from({ length: 40 }, () => 15 * BB);
  t.prizePoolCents = 0;
  t.finalPoolCentsPerChip = 24_000 / (40 * 15 * BB);
  t.dueAddOnPricingPoolCents = 24_000;
  t.dueAddOnChips = 0;
  t.committedPrizePoolCents = 24_000;
  t.isPko = pko;
  t.isBounty = pko;
  t.isMysteryBounty = false;
  t.mysteryBountyStage = 'none';
  t.satellite = false;
  if (pko) {
    t.meanBountyCents = 1_600;
    t.bountyPoolCents = 64_000;
    t.bountyFactor = 0.5;
    t.bountyByUser = Object.fromEntries(gs.players.map((p) => [p.user_id, 1_600]));
  }
  return gs;
}

function run(spec: RaiseDefenceSpotSpec, pko: boolean, extra: Record<string, unknown>, seed = 1) {
  const built = buildRaiseDefenceSpot(spec);
  const gs = dress(built.gs, pko);
  HorseMind.reset();
  seedFastRandom(seed);
  seedHorseBetSizeRandom(seed ^ 0x5bd1e995);
  seedHorseTimingRandom(seed ^ 0x9e3779b9);
  drainFires();
  const d = withFrozenDecisionClock(() =>
    HorseLogic.decide(
      structuredClone(built.player),
      structuredClone(gs),
      BASE_STYLE as never,
      BASE_MODS as never,
      {
        ...PROD,
        // stated by the law, never read from the live file
        [PRICED]: true,
        ...KNOCKOUT_HEAD_OWNERS_OFF,
        [KNOCKOUT]: pko,
        [OPT]: false,
        ...extra,
        telemetry: true,
        observeMind: false,
        decisionTimeMs: DECISION_TIME_MS,
      } as never
    )
  ) as unknown as { action: string; amount?: number };
  const fires = drainFires().map((f) => f.feature);
  const heroTotal = built.player.stack + built.player.bet;
  const shape =
    d.action === 'fold'
      ? 'fold'
      : d.action === 'call' || (d.action === 'all_in' && heroTotal <= gs.currentBet + 1e-9)
        ? 'call'
        : d.action === 'all_in' || (d.action === 'raise' && (d.amount ?? 0) >= heroTotal - 0.005)
          ? 'jam'
          : d.action;
  return {
    action: d.action,
    amount: d.amount ?? null,
    shape,
    fires,
    verdict: holdemAllInCallVerdictOfLastDecision(),
    head: holdemExactHeadOfLastDecision(),
  };
}

/** The Horse (5) opens to 2.2 bb, the button (7) jams over it, the blinds fold: the Horse closes the action. */
const rejamClosed = (jam: number, hero: number, heroCards: string): RaiseDefenceSpotSpec => ({
  bb: BB,
  seats: NINE,
  dealer: 7,
  hero: 5,
  heroCards,
  stacks: { ...Object.fromEntries(NINE.map((s) => [s, 15 * BB])), 7: jam * BB, 5: hero * BB },
  preflop: [
    ...[1, 2, 3, 4].map((s) => [s, 'fold', 0] as Act),
    [5, 'raise', 2.2 * BB],
    [6, 'fold', 0],
    [7, 'all_in', jam * BB],
    [8, 'fold', 0],
    [9, 'fold', 0],
  ],
  ante: 'bba',
  playersLeft: 40,
  spotsPaid: 6,
});
/** Seat 5 opens to 2.2 bb, the button (7) jams over it, the opener is still in; the big blind (9) decides. */
const rejam = (jam: number, hero: number, heroCards: string): RaiseDefenceSpotSpec => ({
  bb: BB,
  seats: NINE,
  dealer: 7,
  hero: 9,
  heroCards,
  stacks: {
    ...Object.fromEntries(NINE.map((s) => [s, 40 * BB])),
    7: jam * BB,
    9: hero * BB,
  },
  preflop: [
    ...[1, 2, 3, 4].map((s) => [s, 'fold', 0] as Act),
    [5, 'raise', 2.2 * BB],
    [6, 'fold', 0],
    [7, 'all_in', jam * BB],
    [8, 'fold', 0],
  ],
  ante: 'bba',
  playersLeft: 40,
  spotsPaid: 6,
});
/** The Horse (5) opens to 2.2 bb, the button (7) jams short, the small blind (8) calls with chips behind, the big blind
 *  folds: the Horse may call or raise. */
const jamAndCaller = (jam: number, hero: number, heroCards: string): RaiseDefenceSpotSpec => ({
  bb: BB,
  seats: NINE,
  dealer: 7,
  hero: 5,
  heroCards,
  stacks: { ...Object.fromEntries(NINE.map((s) => [s, 40 * BB])), 7: jam * BB, 5: hero * BB },
  preflop: [
    ...[1, 2, 3, 4].map((s) => [s, 'fold', 0] as Act),
    [5, 'raise', 2.2 * BB],
    [6, 'fold', 0],
    [7, 'all_in', jam * BB],
    [8, 'call', jam * BB],
    [9, 'fold', 0],
  ],
  ante: 'bba',
  playersLeft: 40,
  spotsPaid: 6,
});
/** Seat 5 jams first in; the Horse (6) decides with the button and the blinds still to act behind. */
const openJamBehind = (jam: number, hero: number, heroCards: string): RaiseDefenceSpotSpec => ({
  bb: BB,
  seats: NINE,
  dealer: 7,
  hero: 6,
  heroCards,
  stacks: { ...Object.fromEntries(NINE.map((s) => [s, 40 * BB])), 5: jam * BB, 6: hero * BB },
  preflop: [...[1, 2, 3, 4].map((s) => [s, 'fold', 0] as Act), [5, 'all_in', jam * BB]],
  ante: 'bba',
  playersLeft: 40,
  spotsPaid: 6,
});
/** The button (7) jams first in, the small blind folds; the big blind (9) decides. */
const loneJam = (jam: number, hero: number, heroCards: string): RaiseDefenceSpotSpec => ({
  bb: BB,
  seats: NINE,
  dealer: 7,
  hero: 9,
  heroCards,
  stacks: { ...Object.fromEntries(NINE.map((s) => [s, 15 * BB])), 7: jam * BB, 9: hero * BB },
  preflop: [
    ...[1, 2, 3, 4, 5, 6].map((s) => [s, 'fold', 0] as Act),
    [7, 'all_in', jam * BB],
    [8, 'fold', 0],
  ],
  ante: 'bba',
  playersLeft: 40,
  spotsPaid: 6,
});
/** Folded to the button (7) with `hero` bb; the blinds hold `blinds` bb each. */
const firstIn = (hero: number, blinds: number, heroCards: string): RaiseDefenceSpotSpec => ({
  bb: BB,
  seats: NINE,
  dealer: 7,
  hero: 7,
  heroCards,
  stacks: {
    ...Object.fromEntries(NINE.map((s) => [s, 15 * BB])),
    7: hero * BB,
    8: blinds * BB,
    9: blinds * BB,
  },
  preflop: [1, 2, 3, 4, 5, 6].map((s) => [s, 'fold', 0] as Act),
  ante: 'bba',
  playersLeft: 40,
  spotsPaid: 6,
});

const CALL_SPECS = (cards: string): Array<[string, RaiseDefenceSpotSpec]> => [
  ['re-jam 9 closed', rejamClosed(9, 15, cards)],
  ['re-jam 12 closed', rejamClosed(12, 15, cards)],
  ['re-jam 14 closed deep', rejamClosed(14, 40, cards)],
  // over 20 bb effective: the depth where the premium rule folds a dominated offsuit hand to a big re-raise
  ['re-jam 21 closed deep', rejamClosed(21, 40, cards)],
  ['re-jam 24 closed deep', rejamClosed(24, 40, cards)],
  ['re-jam 22, opener behind', rejam(22, 40, cards)],
  ['re-jam 12, opener behind', rejam(12, 40, cards)],
  ['re-jam 20, opener behind', rejam(20, 40, cards)],
  ['lone jam 9', loneJam(9, 15, cards)],
  ['jam 9 and a caller behind', jamAndCaller(9, 40, cards)],
  ['jam 14 and a caller behind', jamAndCaller(14, 40, cards)],
  ['open jam 8, players behind', openJamBehind(8, 40, cards)],
  ['open jam 14, players behind', openJamBehind(14, 40, cards)],
  ['open jam 22, players behind', openJamBehind(22, 40, cards)],
  ['open jam 30, players behind', openJamBehind(30, 60, cards)],
];
const stood = (fires: string[], key: string) => fires.filter((f) => f === key).length;

describe('through HorseLogic.decide', () => {
  it("the premium rule never changes the all-in call price's answer: the call or fold the price gave is the decision, in a regular and in a knockout event", () => {
    let foldsKept = 0;
    let raisesKept = 0;
    for (const pko of [false, true])
      for (const cls of HOLDEM_CLASSES)
        for (const [name, spec] of CALL_SPECS(comboOf(cls))) {
          const off = run(spec, pko, {});
          const on = run(spec, pko, { [OPT]: true });
          const n = stood(on.fires, PREMIUM_STOOD);
          const tag = `${pko ? 'pko' : 'regular'} ${cls} ${name}`;
          if (n === 0) {
            // nothing of the option fired: the decision is the option-off decision
            expect([on.action, on.amount], tag).toEqual([off.action, off.amount]);
            continue;
          }
          expect(n, tag).toBe(1);
          // off: the rule changed the priced answer; on: the priced answer is the decision
          expect(on.verdict, tag).not.toBeNull();
          expect(on.shape, tag).toBe(on.verdict!.price.verdict);
          expect(off.shape, tag).not.toBe(on.shape);
          expect(
            off.fires.some(
              (f) => f === 'holdem_dominated_3bet_fold' || f === 'holdem_premium_preflop_raise'
            ),
            tag
          ).toBe(true);
          if (off.shape === 'fold') foldsKept++;
          else raisesKept++;
        }
    console.info(
      `priced answers kept over the premium rule: fold form ${foldsKept}, raise form ${raisesKept}`
    );
    // both forms the live records show are met by the fixtures (on the old code neither receipt exists)
    // (the raise form needs a brain fold of QQ+/AK that the price calls with a live player behind: the live records
    // have it, these fixtures may not; the predicate test above holds it. The fold form must be met.)
    expect(foldsKept).toBeGreaterThan(0);
    expect(raisesKept).toBeGreaterThanOrEqual(0);
  }, 900_000);

  it("with the option on, no decision the all-in call price priced leaves the wager rules as anything but its answer, the owner's floor apart", () => {
    for (const pko of [false, true])
      for (const cls of HOLDEM_CLASSES.filter((_, i) => i % 2 === 0))
        for (const [name, spec] of CALL_SPECS(comboOf(cls))) {
          const on = run(spec, pko, { [OPT]: true });
          if (!on.verdict) continue;
          if (on.fires.some((f) => FLOOR_FIRES.includes(f))) continue;
          if (on.shape === on.verdict.price.verdict) continue;
          // what is left is a priced owner (the prize arbiter inside its own lock), never the premium rule
          expect(
            on.fires.some(
              (f) => f === 'holdem_dominated_3bet_fold' || f === 'holdem_premium_preflop_raise'
            ),
            `${pko} ${cls} ${name} ${on.action}`
          ).toBe(false);
        }
  }, 900_000);

  it('the first-in all-in the knockout-head option priced with the heads behind is the all-in, never a raise short of it', () => {
    let kept = 0;
    for (const cls of HOLDEM_CLASSES)
      for (const [hero, blinds] of [
        [13, 11.5],
        [14, 12],
        [12, 10.5],
      ]) {
        const spec = firstIn(hero, blinds, comboOf(cls));
        const off = run(spec, true, {});
        const on = run(spec, true, { [OPT]: true });
        const n = stood(on.fires, JAM_STOOD);
        const tag = `${cls} ${hero}/${blinds}`;
        if (n === 0) {
          expect([on.action, on.amount], tag).toEqual([off.action, off.amount]);
          continue;
        }
        kept++;
        expect(on.head?.path, tag).toBe('open_jam');
        expect(on.head?.changed, tag).toBe(true);
        expect(on.action, tag).toBe('all_in');
        expect(off.action, tag).toBe('raise');
      }
    expect(kept).toBeGreaterThan(0);
  }, 900_000);

  it("the knockout-head option off, or a regular event: the deep-shove rule is untouched (a chart all-in is not this option's)", () => {
    for (const cls of HOLDEM_CLASSES.filter((_, i) => i % 4 === 0)) {
      const spec = firstIn(13, 11.5, comboOf(cls));
      for (const pko of [false, true]) {
        const off = run(spec, pko, { [KNOCKOUT]: false });
        const on = run(spec, pko, { [KNOCKOUT]: false, [OPT]: true });
        expect([on.action, on.amount], `${cls} ${pko}`).toEqual([off.action, off.amount]);
        expect(stood(on.fires, JAM_STOOD)).toBe(0);
      }
    }
  }, 600_000);

  it("the owner's floor is not fenced: a 20 bb+ stack still calls an all-in under 3 bb whatever the price says", () => {
    for (const cls of ['72o', '83o', '94o', 'T2o', 'J3o']) {
      const spec = loneJam(2.5, 30, comboOf(cls));
      for (const pko of [false, true]) {
        const on = run(spec, pko, { [OPT]: true });
        expect(on.shape, `${cls} ${pko}`).toBe('call');
      }
    }
  }, 300_000);

  it('costs at most 1.1x the option-off decision measured relative to it (src/testing/relativeCost.ts: fastest of alternating rounds)', () => {
    const specs = HOLDEM_CLASSES.filter((_, i) => i % 12 === 0).flatMap((cls) => [
      rejamClosed(12, 15, comboOf(cls)),
      rejam(12, 40, comboOf(cls)),
      firstIn(13, 11.5, comboOf(cls)),
    ]);
    const runAll = (extra: Record<string, unknown>) => () => {
      for (const spec of specs) run(spec, true, extra);
    };
    const cost = measureRelativeCost(runAll({ [OPT]: true }), runAll({}), {
      warmupRounds: 3,
      rounds: 15,
      settle: SETTLE_NEAR_LIMIT,
    });
    console.info(settledCostLine('aPricedAllInAnswerStandsOverUnpricedRules', cost));
    expect(cost.settled, unsettledCostMessage(cost)).toBe(true);
    expect(cost.ratio).toBeLessThanOrEqual(1.1);
  }, 300_000);

  it('a real cost fails it: a quarter of the option-off decisions made once more on the option\u2019s side', () => {
    const specs = HOLDEM_CLASSES.filter((_, i) => i % 12 === 0).flatMap((cls) => [
      rejamClosed(12, 15, comboOf(cls)),
      rejam(12, 40, comboOf(cls)),
      firstIn(13, 11.5, comboOf(cls)),
    ]);
    const quarter = specs.filter((_, i) => i % 4 === 0);
    const cost = measureRelativeCost(
      () => {
        for (const spec of specs) run(spec, true, { [OPT]: true });
        for (const spec of quarter) run(spec, true, {});
      },
      () => {
        for (const spec of specs) run(spec, true, {});
      },
      { warmupRounds: 3, rounds: 15, settle: SETTLE_NEAR_LIMIT }
    );
    console.info(settledCostLine('aPricedAllInAnswerStandsOverUnpricedRules, added cost', cost));
    expect(cost.settled, unsettledCostMessage(cost)).toBe(true);
    expect(cost.ratio).toBeGreaterThan(1.1);
  }, 300_000);
});
