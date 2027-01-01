/**
 * LAW: EVERY DECISION nashPushFoldIcm CHANGES SAYS SO, PER HAND, AND SAYING SO CHANGES NOTHING
 * (nashPushFoldIcm, default OFF; HorseLogic.decide, receipt pay_jump_push_fold_changed).
 *
 * Why (2026-12-27; docs/horse-root-causes.d/an-option-that-could-never-be-switched-never-named-the-hands-it-changes.md): the option was
 * off-only from the day it was built, so it never had to name the hands it changes: it only counted the decisions
 * in which it read the pay jump (pay_jump_push_fold_seen). With its hold lifted it can be watched and, with
 * evidence, switched on; both need to know WHICH decisions it changed. HorseLogic.decide now makes the decision once
 * more with the option off, on the same draw, wherever the pay-jump read ran, and records the difference.
 *
 * Every decision here is made by HorseLogic.decide on a spot built by the tournament spot builder; the receipt is
 * read from the telemetry the decision itself wrote, never typed by hand.
 */
// The production switch snapshot is read through productionDecideOpts, where no scanner sees it: a change to it runs this test.
// @reads-docs: docs/horse-option-switch-state.json
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { HorseLogic } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { saveFastRandom, seedFastRandom } from './HorseEval.js';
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
import {
  HAND_OPTION_RECEIPT_OPTIONS,
  HAND_OPTION_RULE_RECEIPTS,
} from './HorseHandOptionReceipts.js';
import { optionActedReceiptTable } from './HorseOptionActedReceipts.js';
import { OPTION_SWITCH_REGISTRY } from './HorseOptionSwitch.js';

const OPT = 'nashPushFoldIcm';
const SEEN = 'pay_jump_push_fold_seen';
const CHANGED = 'pay_jump_push_fold_changed';
const BB = 100;
const DECISION_TIME_MS = 1795000000000;
const NINE = [1, 2, 3, 4, 5, 6, 7, 8, 9];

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
  ['cutoff 8 bb first in', spot(6, 8, folds([1, 2, 3, 4, 5]), comboOf(cls))],
  ['button 12 bb first in', spot(7, 12, folds([1, 2, 3, 4, 5, 6]), comboOf(cls))],
  ['small blind 6 bb first in', spot(8, 6, folds([1, 2, 3, 4, 5, 6, 7]), comboOf(cls))],
  [
    'big blind against a lone all in',
    spot(9, 30, [[1, 'all_in', 15 * BB] as Act, ...folds([2, 3, 4, 5, 6, 7, 8])], comboOf(cls)),
  ],
];

function seed(n: number) {
  seedFastRandom(n);
  seedHorseBetSizeRandom(n ^ 0x5bd1e995);
  seedHorseTimingRandom(n ^ 0x9e3779b9);
}
function decideOnce(spec: RaiseDefenceSpotSpec, extra: Record<string, unknown>) {
  const { player, gs } = buildRaiseDefenceSpot(spec);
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
  return { d, fires: drainFires().map((f) => f.feature), rng: saveFastRandom() };
}
function decide(spec: RaiseDefenceSpotSpec, extra: Record<string, unknown>, n = 1) {
  HorseMind.reset();
  seed(n);
  return decideOnce(spec, extra);
}

describe('registration', () => {
  it('the receipt belongs to the option, the option names its changes per hand, and the watch knows the receipt', () => {
    expect((HAND_OPTION_RULE_RECEIPTS as Record<string, string>)[CHANGED]).toBe(OPT);
    expect(HAND_OPTION_RECEIPT_OPTIONS).toContain(OPT);
    expect(optionActedReceiptTable(OPTION_SWITCH_REGISTRY)[OPT]?.keys).toContain(CHANGED);
  });
});

describe('through HorseLogic.decide', () => {
  it('a changed decision carries exactly one receipt, an unchanged one none, and off never one', () => {
    let changed = 0;
    let same = 0;
    for (const n of [1, 7])
      for (const cls of HOLDEM_CLASSES)
        for (const [name, spec] of SPECS(cls)) {
          const tag = `${cls} ${name} seed ${n}`;
          const off = decide(spec, {}, n);
          const on = decide(spec, { [OPT]: true }, n);
          expect(off.fires, tag).not.toContain(CHANGED);
          expect(off.fires, tag).not.toContain(SEEN);
          const receipts = on.fires.filter((f) => f === CHANGED);
          if (on.d.action !== off.d.action) {
            expect(receipts, tag).toHaveLength(1);
            expect(on.fires, tag).toContain(SEEN);
            changed++;
          } else {
            expect(receipts, tag).toHaveLength(0);
            same++;
          }
        }
    console.info(`pay-jump push/fold: ${changed} decisions changed and said so, ${same} unchanged`);
    expect(changed).toBeGreaterThan(10);
    expect(same).toBeGreaterThan(100);
  }, 900_000);

  it('recording the receipt changes nothing: the same answer and the same draw position as with telemetry off, and the next decision is the same', () => {
    let withReceipt = 0;
    for (const cls of HOLDEM_CLASSES.filter((_, i) => i % 3 === 0))
      for (const [name, spec] of SPECS(cls)) {
        const tag = `${cls} ${name}`;
        const next = SPECS(
          HOLDEM_CLASSES[(HOLDEM_CLASSES.indexOf(cls) + 5) % HOLDEM_CLASSES.length]
        )[1][1];
        const run = (telemetry: boolean) => {
          HorseMind.reset();
          seed(3);
          const first = decideOnce(spec, { [OPT]: true, telemetry });
          const second = decideOnce(next, { [OPT]: true, telemetry });
          return { first, second };
        };
        const armed = run(true);
        const dark = run(false);
        if (armed.first.fires.includes(CHANGED)) withReceipt++;
        expect([armed.first.d.action, armed.first.d.amount ?? null], tag).toEqual([
          dark.first.d.action,
          dark.first.d.amount ?? null,
        ]);
        expect(armed.first.rng, tag).toBe(dark.first.rng);
        expect([armed.second.d.action, armed.second.d.amount ?? null], tag).toEqual([
          dark.second.d.action,
          dark.second.d.amount ?? null,
        ]);
        expect(armed.second.rng, tag).toBe(dark.second.rng);
      }
    expect(withReceipt).toBeGreaterThan(0);
  }, 900_000);
});
