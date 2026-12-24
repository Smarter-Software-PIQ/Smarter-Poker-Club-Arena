/**
 * LAW: THE OPENER FACING A RE-RAISE IS PRICED ON EVERY ANSWER (holdemTournamentOpenerFacingReraiseIsPricedOnEveryAnswer,
 * default OFF; lead-21 worker reraise21, 2026-12-17; HorseHoldemTournamentOpenerReraise.ts, wired in
 * HorseLogic.holdemOpenerReraiseFinal).
 *
 * Why: the predecessor holdemTournamentOpenerFacingReraiseIsPriced passed every bar of its one grade (Dec 14 hands: chips
 * +0.987 +/- 0.222 bb per changed decision, n 2,280) but determinism (B8): at hand 828881f8 seat 6 the option-off answer
 * was a non-all-in 4-bet on two seeds and an all in on the third, and the predecessor keeps a non-all-in 4-bet it is
 * handed, so the seed passed through. The successor answers every priced node with the best of fold, call and all in
 * whatever it is handed, in one canonical form; the measured prices are the predecessor's (its law proves B1 on them).
 *
 * Bars: reraise21/BARS.md (sha256 d10a5b62b664cc2e12dde98d9d3a989042b4cf9d035cf152e26e4c1b0a16c4de).
 */
// The production switch snapshot is read through productionDecideOpts, where no scanner sees it: a change to it runs this test.
// @reads-docs: docs/horse-option-switch-state.json
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { HorseLogic, type HorseDecideOpts, type HorseGameStateV2 } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { seedFastRandom } from './HorseEval.js';
import { withFrozenDecisionClock } from './testing/frozenDecisionClock.js';
import { seedHorseBetSizeRandom } from './horsePublicBetSize.js';
import { seedHorseTimingRandom } from './horsePublicActionTime.js';
import { drainFires, enableBrainTelemetry } from './BrainTelemetry.js';
import { HOLDEM_CLASSES } from './HorseHoldemTournamentAllInCall.js';
import {
  OPENER_RERAISE_EVERY_ANSWER_OPTION,
  OPENER_RERAISE_JAM_MAX_BB,
  holdemOpenerReraiseReference,
  openerReraiseBest,
  openerReraiseEvs,
  openerReraiseOfLastDecision,
} from './HorseHoldemTournamentOpenerReraise.js';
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
import { possibleOffAnswers, classifyFinalStep } from './testing/finalStepOptionProbe.js';
import type { SeatPlayer } from '../types.js';

const OPT = 'holdemTournamentOpenerFacingReraiseIsPricedOnEveryAnswer';
const PRED = 'holdemTournamentOpenerFacingReraiseIsPriced';
const BB = 100;
const DECISION_TIME_MS = 1795000000000;
let PROD: Record<string, unknown> = {};
beforeAll(async () => {
  PROD = await productionDecideOpts();
  enableBrainTelemetry();
});
afterEach(() => HorseMind.reset());

type Shape = 'fold' | 'call' | 'all_in' | 'raise';
const comboOf = (cls: string) =>
  cls.length === 2
    ? `${cls[0]}c${cls[1]}d`
    : cls.endsWith('s')
      ? `${cls[0]}c${cls[1]}c`
      : `${cls[0]}c${cls[1]}d`;
function shapeOf(
  d: { action: string; amount?: number },
  gs: HorseGameStateV2,
  p: SeatPlayer
): Shape {
  const m = Math.min(
    p.stack + p.bet,
    Math.max(
      ...gs.players.filter((x) => x.seat !== p.seat && !x.is_folded).map((x) => x.stack + x.bet)
    )
  );
  if (d.action === 'fold') return 'fold';
  if (d.action === 'call' || d.action === 'check') return 'call';
  if (d.action === 'all_in') return 'all_in';
  return (d.amount ?? 0) >= m - 1e-9 ? 'all_in' : 'raise';
}
function decideOn(
  gs: HorseGameStateV2,
  player: SeatPlayer,
  extra: Record<string, unknown>,
  seed = 1
): { action: string; amount?: number } {
  HorseMind.reset();
  seedFastRandom(seed);
  seedHorseBetSizeRandom(seed ^ 0x5bd1e995);
  seedHorseTimingRandom(seed ^ 0x9e3779b9);
  drainFires();
  return withFrozenDecisionClock(() =>
    HorseLogic.decide(
      structuredClone(player),
      structuredClone(gs),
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
}
function run(spec: RaiseDefenceSpotSpec, extra: Record<string, unknown>, seed = 1) {
  const { gs, player } = buildRaiseDefenceSpot(spec);
  const d = decideOn(gs, player, extra, seed);
  const fires = drainFires().map((f) => f.feature);
  return {
    shape: shapeOf(d, gs, player),
    action: d.action,
    amount: d.amount ?? null,
    fires,
    pend: openerReraiseOfLastDecision(),
  };
}
const NINE = [1, 2, 3, 4, 5, 6, 7, 8, 9];
const stacksOf = (depth: number) => Object.fromEntries(NINE.map((s) => [s, depth * BB]));
const reraiseSpot = (
  depth: number,
  opener: number,
  open: number,
  reraiser: number,
  to: number,
  heroCards: string
): RaiseDefenceSpotSpec => {
  const pre: Act[] = [];
  for (const s of NINE) {
    if (s === opener) pre.push([s, 'raise', open * BB]);
    else if (s === reraiser) pre.push(to > 0 ? [s, 'raise', to * BB] : [s, 'all_in', 0]);
    else pre.push([s, 'fold', 0]);
  }
  return {
    bb: BB,
    seats: NINE,
    dealer: 7,
    hero: opener,
    heroCards,
    stacks: stacksOf(depth),
    preflop: pre,
    ante: 'bba',
    playersLeft: 40,
    spotsPaid: 6,
  };
};
const blindSpot = (depth: number, heroCards: string): RaiseDefenceSpotSpec => ({
  bb: BB,
  seats: NINE,
  dealer: 7,
  hero: 9,
  heroCards,
  stacks: stacksOf(depth),
  preflop: [
    ...[1, 2, 3, 4, 5, 6].map((s) => [s, 'fold', 0] as Act),
    [7, 'raise', 2.2 * BB],
    [8, 'fold', 0],
  ],
  ante: 'bba',
  playersLeft: 40,
  spotsPaid: 6,
});
/**
 * Hand 828881f8 seat 6 (Dec 14, MTT level 15, 144 left of 885, 133 paid), rebuilt from its public actions: big blind
 * 5,000 with a big-blind ante, seat 6 (A K offsuit, 143,508) opens to 11,948 under the gun, seat 8 (106,599) re-raises
 * to 35,026, everybody else folds. The predecessor answered a kept 4-bet on two seeds and a call on the third.
 */
const HAND_828881F8: RaiseDefenceSpotSpec = {
  bb: 5000,
  seats: [1, 4, 5, 6, 7, 8, 9],
  dealer: 9,
  hero: 6,
  heroCards: 'AcKd',
  stacks: { 1: 314559, 4: 115106, 5: 266694, 6: 143508, 7: 280848, 8: 106599, 9: 129786 },
  preflop: [
    [5, 'fold', 0],
    [6, 'raise', 11948],
    [7, 'fold', 0],
    [8, 'raise', 35026],
    [9, 'fold', 0],
    [1, 'fold', 0],
    [4, 'fold', 0],
  ],
  ante: 'bba',
  playersLeft: 144,
  spotsPaid: 133,
};
const SAMPLE = HOLDEM_CLASSES.filter((_, i) => i % 6 === 0);
const GRID: Array<[number, number, number, number, number]> = [
  [30, 5, 2.2, 9, 7],
  [22, 7, 2.1, 8, 6.5],
  [45, 3, 2.3, 7, 7.5],
  [18, 6, 2.0, 9, 0],
  [60, 7, 2.2, 9, 8.5],
];
const host = { inScope: true, read: () => null, pairwiseFactor: () => null };

describe('the opener facing a re-raise is priced on every answer (holdemTournamentOpenerFacingReraiseIsPricedOnEveryAnswer)', () => {
  it('the best priced action ignores the option-off answer; ties fold, then call, then all in', () => {
    expect(OPENER_RERAISE_EVERY_ANSWER_OPTION).toBe(OPT);
    expect(openerReraiseBest({ fold: 0, call: 0.01, all_in: null })).toBe('call');
    expect(openerReraiseBest({ fold: 0, call: -0.5, all_in: null })).toBe('fold');
    expect(openerReraiseBest({ fold: 0, call: 1, all_in: 1.05 })).toBe('all_in');
    expect(openerReraiseBest({ fold: 0, call: 0, all_in: 0 })).toBe('fold');
    expect(openerReraiseBest({ fold: 0, call: Number.NaN, all_in: 0.2 })).toBe('all_in');
    // the predecessor's independent spot 1 (reraise20/job/indep.py): call 1.6236, all in 6.426
    const evs = openerReraiseEvs({
      potBB: 13.5,
      callBB: 4.5,
      equityCall: 0.42,
      realisation: 0.81,
      bubbleCall: 1,
      bubbleJam: 1,
      jam: { fold: 0.55, equity: 0.38, villainAddBB: 19, heroAddBB: 23.5 },
    });
    expect(Math.abs(evs.call - 1.6236000000000002)).toBeLessThan(1e-9);
    expect(Math.abs((evs.all_in as number) - 6.426)).toBeLessThan(1e-9);
    expect(openerReraiseBest(evs)).toBe('all_in');
  });
  it('ships dark, with its own receipts and its cost law', () => {
    expect(OPTION_SWITCH_RELEASE_DEFAULT_OFF).toContain(OPT);
    expect(HAND_OPTION_RECEIPT_OPTIONS).toContain(OPT);
    for (const k of [
      'holdem_tournament_opener_reraise_every_fold',
      'holdem_tournament_opener_reraise_every_call',
      'holdem_tournament_opener_reraise_every_all_in',
    ])
      expect((HAND_OPTION_RULE_RECEIPTS as Record<string, string>)[k]).toBe(OPT);
    expect(OPTION_COST_LAWS[OPT]).toBe(
      'engine/aHoldemTournamentOpenerFacingReraiseIsPricedOnEveryAnswer.law.test.ts'
    );
  });
  it('B8: the 828881f8 node gives ONE answer for every option-off answer it can be handed', () => {
    const { gs, player } = buildRaiseDefenceSpot(HAND_828881F8);
    const handed = possibleOffAnswers(gs, player);
    expect(
      handed.some((d) => d.action === 'raise' && (d.amount as number) < player.stack + player.bet)
    ).toBe(true);
    const on = handed.map((d) =>
      holdemOpenerReraiseReference(
        structuredClone(d),
        structuredClone(player),
        structuredClone(gs),
        { [OPT]: true } as HorseDecideOpts,
        host
      )
    );
    expect(classifyFinalStep(handed, on)).toBe('one_answer');
    expect(['fold', 'call', 'all_in']).toContain(on[0].action);
    // the predecessor, handed the same answers, keeps the 4-bet and prices the rest: the graded B8 failure
    const pred = handed.map((d) =>
      holdemOpenerReraiseReference(
        structuredClone(d),
        structuredClone(player),
        structuredClone(gs),
        { [PRED]: true } as HorseDecideOpts,
        host
      )
    );
    expect(classifyFinalStep(handed, pred)).toBe('mixed');
  });
  it('B8: the 828881f8 node through HorseLogic.decide gives one answer on seeds 1, 7, 42 (and 9 more) and with Math.random replaced', () => {
    const answers = new Set<string>();
    for (const seed of [1, 7, 42, 2, 3, 5, 11, 13, 17, 19, 23, 29]) {
      const r = run(HAND_828881F8, { [OPT]: true }, seed);
      expect(r.shape).not.toBe('raise');
      answers.add(`${r.action}|${r.amount}`);
    }
    const rnd = Math.random;
    Math.random = () => 0.999;
    try {
      const r = run(HAND_828881F8, { [OPT]: true }, 1);
      answers.add(`${r.action}|${r.amount}`);
    } finally {
      Math.random = rnd;
    }
    expect(answers.size).toBe(1);
  }, 300_000);
  it('off is off (absent = false); on, a priced node answers fold / call / all in, never a non-all-in raise', () => {
    let priced = 0;
    let changed = 0;
    let replacedRaise = 0;
    for (const [depth, opener, open, reraiser, to] of GRID)
      for (const cls of SAMPLE) {
        const spec = reraiseSpot(depth, opener, open, reraiser, to, comboOf(cls));
        const absent = run(spec, {});
        const off = run(spec, { [OPT]: false });
        expect([off.action, off.amount]).toEqual([absent.action, absent.amount]);
        expect(off.fires.some((f) => f.startsWith('holdem_tournament_opener_reraise'))).toBe(false);
        const on = run(spec, { [OPT]: true });
        expect(on.fires.some((f) => /^holdem_tournament_opener_reraise_(?!every_)/.test(f))).toBe(
          false
        );
        if (on.fires.includes('holdem_tournament_opener_reraise_every_priced_seen')) {
          priced++;
          expect(['fold', 'call', 'all_in']).toContain(on.shape);
          expect(on.pend?.everyAnswer).toBe(true);
        }
        if (on.action !== off.action || on.amount !== off.amount) {
          changed++;
          expect(['fold', 'call', 'all_in']).toContain(on.shape);
          if (off.shape === 'raise') replacedRaise++;
          if (on.shape === 'all_in' && to > 0)
            expect(depth).toBeLessThanOrEqual(OPENER_RERAISE_JAM_MAX_BB);
          expect(
            on.fires.some((f) =>
              [
                'holdem_tournament_opener_reraise_every_fold',
                'holdem_tournament_opener_reraise_every_call',
                'holdem_tournament_opener_reraise_every_all_in',
              ].includes(f)
            )
          ).toBe(true);
        }
      }
    expect(priced).toBeGreaterThan(0);
    expect(changed).toBeGreaterThan(0);
    expect(replacedRaise).toBeGreaterThanOrEqual(0);
  }, 300_000);
  it('with the predecessor also on, the successor answers (it takes precedence)', () => {
    for (const [depth, opener, open, reraiser, to] of GRID.slice(0, 3))
      for (const cls of SAMPLE.slice(0, 10)) {
        const spec = reraiseSpot(depth, opener, open, reraiser, to, comboOf(cls));
        const a = run(spec, { [OPT]: true });
        const b = run(spec, { [OPT]: true, [PRED]: true });
        expect([b.action, b.amount]).toEqual([a.action, a.amount]);
      }
  }, 300_000);
  it('leaves every other node alone: a blind facing one open decides as with the option off', () => {
    for (const depth of [10, 20, 40])
      for (const cls of SAMPLE) {
        const spec = blindSpot(depth, comboOf(cls));
        const off = run(spec, {});
        const on = run(spec, { [OPT]: true });
        expect([on.action, on.amount], `${cls} ${depth}bb`).toEqual([off.action, off.amount]);
        expect(on.fires.some((f) => f.startsWith('holdem_tournament_opener_reraise'))).toBe(false);
      }
  }, 300_000);
  it('leaves cash alone: the same request as a cash hand decides as with the option off', () => {
    for (const [depth, opener, open, reraiser, to] of GRID.slice(0, 3))
      for (const cls of SAMPLE.slice(0, 10)) {
        const { gs, player } = buildRaiseDefenceSpot(
          reraiseSpot(depth, opener, open, reraiser, to, comboOf(cls))
        );
        const cash = {
          ...gs,
          gameMode: 'cash',
          tournament: undefined,
          tournamentId: undefined,
        } as unknown as HorseGameStateV2;
        const off = decideOn(cash, player, {});
        drainFires();
        const on = decideOn(cash, player, { [OPT]: true });
        const fires = drainFires().map((f) => f.feature);
        expect([on.action, on.amount]).toEqual([off.action, off.amount]);
        expect(fires.some((f) => f.startsWith('holdem_tournament_opener_reraise'))).toBe(false);
      }
  }, 300_000);
  it('B8: every grid node (changed or not) gives the same answer on seeds 1, 7, 42 and with Math.random replaced', () => {
    for (const [depth, opener, open, reraiser, to] of GRID)
      for (const cls of SAMPLE.slice(0, 12)) {
        const spec = reraiseSpot(depth, opener, open, reraiser, to, comboOf(cls));
        const a = run(spec, { [OPT]: true }, 1);
        for (const seed of [7, 42]) {
          const b = run(spec, { [OPT]: true }, seed);
          expect([b.action, b.amount]).toEqual([a.action, a.amount]);
        }
        const rnd = Math.random;
        Math.random = () => 0.999;
        try {
          const c = run(spec, { [OPT]: true }, 1);
          expect([c.action, c.amount]).toEqual([a.action, a.amount]);
        } finally {
          Math.random = rnd;
        }
      }
  }, 300_000);
  it('costs at most 1.5x the option-off decision measured relative to it (src/testing/relativeCost.ts)', () => {
    const specs = GRID.flatMap(([depth, opener, open, reraiser, to]) =>
      SAMPLE.slice(0, 10).map((cls) => reraiseSpot(depth, opener, open, reraiser, to, comboOf(cls)))
    );
    const runAll = (extra: Record<string, unknown>) => () => {
      for (const spec of specs) run(spec, extra);
    };
    const cost = measureRelativeCost(runAll({ [OPT]: true }), runAll({}), {
      warmupRounds: 3,
      rounds: 15,
    });
    // eslint-disable-next-line no-console
    console.log(`reraise21 cost ratio ${cost.ratio.toFixed(3)}`);
    expect(cost.ratio).toBeLessThanOrEqual(1.5);
  }, 300_000);
});
