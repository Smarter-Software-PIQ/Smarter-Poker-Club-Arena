/**
 * LAW: THE PAY-JUMP PUSH/FOLD READ IS FAST (nashPushFoldIcm, default OFF; HorseLogic payJumpBubbleFactor).
 *
 * Why (2026-12-27): the option was off-only from the day it was built, so the gate that asks every switchable
 * default-off option for a decision-cost proof (aPricedOptionProvesItsDecisionCost.law.test.ts) never asked it. Its
 * hold is lifted (HorseOptionSwitchPreflopHoldLift.test.ts), and with the option on a folded-to short stack and
 * the caller of a lone first-in all in read the Horse's own bubble factor from the real stack vector and payouts
 * (Malmuth-Harville) where the chip table was read before. That read is measured here, on against off, on the
 * decisions where it runs.
 *
 * The spots are built by the tournament spot builder (buildRaiseDefenceSpot); the first test proves the first-in
 * read runs on them (its telemetry name is seen with the option on and never with it off), so the cost is not
 * measured on decisions the option does not reach. Two measurements, because with telemetry armed the decision is
 * made once more with the option off for its per-hand receipt (aPayJumpPushFoldChangeIsRecordedPerHand.law.test.ts):
 * telemetry off, the read alone, at most 1.1x; telemetry on, the second decision included, under 3x in total.
 * Measured 2026-12-27 before the receipt existed: 1.010 (176.5 / 174.7 ms), a deliberately added cost 1.289; with
 * the receipt and telemetry on: 1.76.
 */
// The production switch snapshot is read through productionDecideOpts, where no scanner sees it: a change to it runs this test.
// @reads-docs: docs/horse-option-switch-state.json
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { HorseLogic } from './HorseLogic.js';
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
import { OPTION_COST_LAWS } from './HorseOptionCostProof.js';
import { measureRelativeCost } from '../testing/relativeCost.js';
import {
  SETTLE_NEAR_LIMIT,
  settledCostLine,
  unsettledCostMessage,
} from '../testing/settledCost.js';

const OPT = 'nashPushFoldIcm';
const SEEN = 'pay_jump_push_fold_seen';
const BB = 100;
const DECISION_TIME_MS = 1795000000000;
const NINE = [1, 2, 3, 4, 5, 6, 7, 8, 9];
/** With telemetry armed the decision is made once more with the option off for its per-hand receipt
 * (pay_jump_push_fold_changed), wherever the pay-jump read ran: the bound theOmahaPeopleTablesPerPlayerAreFast holds. */
const RECEIPT_RATIO = 3;

let PROD: Record<string, unknown> = {};
beforeAll(async () => {
  PROD = await productionDecideOpts();
  enableBrainTelemetry();
});
afterEach(() => HorseMind.reset());

const comboOf = (cls: string) =>
  cls.length === 2
    ? `${cls[0]}c${cls[1]}d`
    : cls.endsWith('s')
      ? `${cls[0]}c${cls[1]}c`
      : `${cls[0]}c${cls[1]}d`;

/** In the money (18 paid, 14 left), button on seat 7. */
const spot = (
  hero: number,
  heroBB: number,
  preflop: readonly Act[],
  heroCards: string
): RaiseDefenceSpotSpec => ({
  bb: BB,
  seats: NINE,
  dealer: 7,
  hero,
  heroCards,
  stacks: { ...Object.fromEntries(NINE.map((s) => [s, (12 + 3 * s) * BB])), [hero]: heroBB * BB },
  preflop,
  ante: 'bba',
  playersLeft: 14,
  spotsPaid: 18,
});
const folds = (seats: number[]): Act[] => seats.map((s) => [s, 'fold', 0] as Act);
const SPECS = (cls: string): Array<[string, RaiseDefenceSpotSpec]> => [
  // folded to a short stack: the cutoff at 8 bb, the button at 12 bb, the small blind at 6 bb
  ['cutoff 8 bb first in', spot(6, 8, folds([1, 2, 3, 4, 5]), comboOf(cls))],
  ['button 12 bb first in', spot(7, 12, folds([1, 2, 3, 4, 5, 6]), comboOf(cls))],
  ['small blind 6 bb first in', spot(8, 6, folds([1, 2, 3, 4, 5, 6, 7]), comboOf(cls))],
  // a lone first-in all in of 15 bb from seat 1, folded to the big blind
  [
    'big blind against a lone all in',
    spot(9, 30, [[1, 'all_in', 15 * BB] as Act, ...folds([2, 3, 4, 5, 6, 7, 8])], comboOf(cls)),
  ],
];

function decide(spec: RaiseDefenceSpotSpec, extra: Record<string, unknown>, seed = 1) {
  const { player, gs } = buildRaiseDefenceSpot(spec);
  HorseMind.reset();
  seedFastRandom(seed);
  seedHorseBetSizeRandom(seed ^ 0x5bd1e995);
  seedHorseTimingRandom(seed ^ 0x9e3779b9);
  drainFires();
  const d = withFrozenDecisionClock(() =>
    HorseLogic.decide(
      structuredClone(player),
      structuredClone(gs),
      BASE_STYLE as never,
      BASE_MODS as never,
      {
        ...PROD,
        [OPT]: false,
        telemetry: true,
        ...extra,
        observeMind: false,
        decisionTimeMs: DECISION_TIME_MS,
      } as never
    )
  );
  return { d, fires: drainFires().map((f) => f.feature) };
}

describe('nashPushFoldIcm: the pay-jump read', () => {
  it('is registered with this file as its cost law', () => {
    expect(OPTION_COST_LAWS[OPT]).toBe('engine/aNashPushFoldIcmIsFast.law.test.ts');
  });

  it('runs on the measured spots with the option on, and never with it off', () => {
    const ran: Record<string, number> = {};
    let changed = 0;
    for (const cls of HOLDEM_CLASSES)
      for (const [name, spec] of SPECS(cls)) {
        const off = decide(spec, {});
        const on = decide(spec, { [OPT]: true });
        expect(off.fires, `${cls} ${name}`).not.toContain(SEEN);
        if (on.fires.includes(SEEN)) ran[name] = (ran[name] ?? 0) + 1;
        else
          expect([on.d.action, on.d.amount], `${cls} ${name}`).toEqual([
            off.d.action,
            off.d.amount,
          ]);
        if (on.d.action !== off.d.action) changed++;
      }
    console.info(`pay-jump read ran: ${JSON.stringify(ran)}; decisions changed: ${changed}`);
    // the first-in read is reached on every hand class at all three seats
    expect(
      (ran['cutoff 8 bb first in'] ?? 0) +
        (ran['button 12 bb first in'] ?? 0) +
        (ran['small blind 6 bb first in'] ?? 0)
    ).toBeGreaterThan(100);
    // The call against a lone all in stays in the measured set, but nothing is asked of its count: on 2026-12-27,
    // under the production switch rows of this checkout, the pay-jump read was not reached there (0 of 169).
    expect(changed).toBeGreaterThan(0);
  }, 900_000);

  const costSpecs = () =>
    HOLDEM_CLASSES.filter((_, i) => i % 12 === 0).flatMap((cls) => SPECS(cls).map(([, s]) => s));
  it('telemetry off (the read alone): costs at most 1.1x the option-off decision measured relative to it (src/testing/relativeCost.ts: fastest of alternating rounds)', () => {
    const specs = costSpecs();
    const all = (extra: Record<string, unknown>) => () => {
      for (const s of specs) decide(s, { telemetry: false, ...extra });
    };
    const cost = measureRelativeCost(all({ [OPT]: true }), all({}), {
      warmupRounds: 3,
      rounds: 15,
      settle: SETTLE_NEAR_LIMIT,
    });
    console.info(settledCostLine('aNashPushFoldIcmIsFast, telemetry off', cost));
    expect(cost.settled, unsettledCostMessage(cost)).toBe(true);
    expect(cost.ratio).toBeLessThanOrEqual(1.1);
  }, 300_000);

  it(`telemetry on (the per-hand receipt's second decision included): on costs under ${RECEIPT_RATIO}x off in total`, () => {
    const specs = costSpecs();
    const all = (extra: Record<string, unknown>) => () => {
      for (const s of specs) decide(s, extra);
    };
    const cost = measureRelativeCost(all({ [OPT]: true }), all({}), {
      warmupRounds: 3,
      rounds: 15,
      settle: SETTLE_NEAR_LIMIT,
    });
    console.info(settledCostLine('aNashPushFoldIcmIsFast, telemetry on', cost));
    expect(cost.settled, unsettledCostMessage(cost)).toBe(true);
    expect(cost.ratio).toBeLessThan(RECEIPT_RATIO);
  }, 300_000);

  it('a real cost fails it: a quarter of the option-off decisions made once more on the option\u2019s side', () => {
    const specs = costSpecs();
    const quarter = specs.filter((_, i) => i % 4 === 0);
    const cost = measureRelativeCost(
      () => {
        for (const s of specs) decide(s, { [OPT]: true, telemetry: false });
        for (const s of quarter) decide(s, { telemetry: false });
      },
      () => {
        for (const s of specs) decide(s, { telemetry: false });
      },
      { warmupRounds: 3, rounds: 15, settle: SETTLE_NEAR_LIMIT }
    );
    console.info(settledCostLine('aNashPushFoldIcmIsFast, added cost', cost));
    expect(cost.settled, unsettledCostMessage(cost)).toBe(true);
    expect(cost.ratio).toBeGreaterThan(1.1);
  }, 300_000);
});
