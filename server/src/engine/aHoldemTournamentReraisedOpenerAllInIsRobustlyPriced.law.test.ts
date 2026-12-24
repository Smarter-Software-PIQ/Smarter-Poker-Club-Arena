/**
 * LAW: THE RE-RAISED OPENER'S ALL IN MUST BE RIGHT AT TWO ANSWERS (holdemTournamentReraisedOpenerAllInIsRobustlyPriced, default
 * OFF; worker reraise25, 2026-12-22; HorseHoldemTournamentReraisedOpenerAllIn.ts, run by HorseLogic.holdemOpenerReraiseFinal).
 *
 * Why: the family's all-in price took the re-raiser's fold from Horses (37%). People who had re-raised and met a 4-bet folded
 * 10 of 172. So the all in is made only where it beats folding and calling at BOTH answers; everything else stays as handed.
 *
 * Bars: reraise25/BARS.md (sha256 708551c4ec5943a8cbf824975cdec944590fbb7676f9d896c053214bfd746718) and BARS-AMEND-1.md
 * (sha256 bc442266ba78853a262534ef01028d6399aa7abeb92c9168def7c4890c284552).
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
import { reraisedOpenerHandPlace } from './HorseHoldemTournamentOpenerReraise.js';
import {
  RERAISED_OPENER_ALL_IN_OPTION,
  holdemReraisedOpenerAllInReference,
  reraisedOpenerAllInOfLastDecision,
  reraisedOpenerAllInPrice,
  reraisedOpenerAllInUnpricedOfLastDecision,
  type ReraisedOpenerAllInSpot,
} from './HorseHoldemTournamentReraisedOpenerAllIn.js';
import {
  RERAISED_OPENER_ALL_IN_CLASSES,
  RERAISED_OPENER_ALL_IN_PEOPLE_FOLD,
  RERAISED_OPENER_ALL_IN_RANGES,
} from './HorseHoldemTournamentReraisedOpenerAllIn.data.js';
import INDEP from './aHoldemTournamentReraisedOpenerAllInIsRobustlyPriced.indep.json';
import CALIB from './aHoldemTournamentReraisedOpenerAllInIsRobustlyPriced.calib.json';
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
import { HAND_OPTION_RULE_RECEIPTS } from './HorseHandOptionReceipts.js';
import { measureRelativeCost } from '../testing/relativeCost.js';
import { classifyFinalStep, possibleOffAnswers } from './testing/finalStepOptionProbe.js';
import type { Card, SeatPlayer } from '../types.js';

const OPT = 'holdemTournamentReraisedOpenerAllInIsRobustlyPriced';
const OWN = 'holdem_reraised_opener_robust_';
const FAMILY = [
  'holdemTournamentReraisedOpenerIsPricedByHandClass',
  'holdemTournamentReraisedOpenerIsPricedBySize',
  'holdemTournamentOpenerFacingReraiseIsPricedOnEveryAnswer',
  'holdemTournamentOpenerFacingReraiseIsPriced',
];
const BB = 100;
const NINE = [1, 2, 3, 4, 5, 6, 7, 8, 9];
let PROD: Record<string, unknown> = {};
beforeAll(async () => {
  PROD = await productionDecideOpts();
  enableBrainTelemetry();
});
afterEach(() => HorseMind.reset());

const cardsOf = (cls: string): Card[] =>
  [
    { rank: cls[0], suit: 'hearts' },
    { rank: cls[1], suit: cls.endsWith('s') ? 'hearts' : 'diamonds' },
  ] as unknown as Card[];
const comboOf = (cls: string) => `${cls[0]}c${cls[1]}${cls.endsWith('s') ? 'c' : 'd'}`;
/** depth, opener seat, open to, re-raiser seat, re-raise to (0: all in); dealer 7, blinds 8 and 9. */
const spot = (
  depth: number,
  opener: number,
  open: number,
  reraiser: number,
  to: number,
  heroCards: string
): RaiseDefenceSpotSpec => ({
  bb: BB,
  seats: NINE,
  dealer: 7,
  hero: opener,
  heroCards,
  stacks: Object.fromEntries(NINE.map((s) => [s, depth * BB])),
  preflop: NINE.map(
    (s): Act =>
      s === opener
        ? [s, 'raise', open * BB]
        : s === reraiser
          ? to > 0
            ? [s, 'raise', to * BB]
            : [s, 'all_in', 0]
          : [s, 'fold', 0]
  ),
  ante: 'bba',
  playersLeft: 40,
  spotsPaid: 6,
});
const GRID: Array<[number, number, number, number, number]> = [
  [30, 5, 2.2, 9, 7],
  [22, 7, 2.1, 8, 6.5],
  [18, 6, 2.0, 9, 5.5],
  [25, 4, 2.2, 6, 5.2],
  [38, 3, 2.3, 7, 7.5],
];
/** Same line, not the option's node: too deep, or the re-raise is all in. */
const OUTSIDE: Array<[number, number, number, number, number]> = [
  [45, 3, 2.3, 7, 7.5],
  [60, 7, 2.2, 9, 8.5],
  [18, 6, 2.0, 9, 0],
];
const STRONG = ['AA', 'KK', 'QQ', 'AKs', 'AKo'];
const WEAK = HOLDEM_CLASSES.filter((c) => !STRONG.includes(c));
const SAMPLE = [...['JJ', 'TT', 'AQs', 'AQo', 'AJs', 'KQs'], ...WEAK.filter((_, i) => i % 9 === 0)];

type Answer = { action: string; amount?: number };
let factor: number | null = null;
const reference = (
  d: Answer,
  gs: HorseGameStateV2,
  player: SeatPlayer,
  opts: Record<string, unknown> = { [OPT]: true }
) =>
  holdemReraisedOpenerAllInReference(
    structuredClone(d) as never,
    structuredClone(player),
    structuredClone(gs),
    opts as HorseDecideOpts,
    { inScope: true, pairwiseFactor: () => factor }
  );
function run(spec: RaiseDefenceSpotSpec, extra: Record<string, unknown>, seed = 1, cash = false) {
  const { gs, player } = buildRaiseDefenceSpot(spec);
  const state = cash
    ? { ...gs, gameMode: 'cash', tournament: undefined, tournamentId: undefined }
    : gs;
  HorseMind.reset();
  seedFastRandom(seed);
  seedHorseBetSizeRandom(seed ^ 0x5bd1e995);
  seedHorseTimingRandom(seed ^ 0x9e3779b9);
  drainFires();
  const d = withFrozenDecisionClock(() =>
    HorseLogic.decide(
      structuredClone(player),
      structuredClone(state) as never,
      BASE_STYLE as never,
      BASE_MODS as never,
      {
        ...PROD,
        ...extra,
        telemetry: true,
        observeMind: false,
        decisionTimeMs: 1795000000000,
      } as never
    )
  ) as unknown as Answer;
  return { answer: [d.action, d.amount], fires: drainFires().map((f) => f.feature) };
}
/** Every class at every node of a grid, handed every answer the engine could give there. */
function probe(grid: typeof GRID, classes: readonly string[]) {
  return grid.flatMap((g) =>
    classes.map((cls) => {
      const { gs, player } = buildRaiseDefenceSpot(spot(...g, comboOf(cls)));
      const handed = possibleOffAnswers(gs, player);
      const verdicts: ReturnType<typeof reraisedOpenerAllInOfLastDecision>[] = [];
      const why: string[] = [];
      const answers = handed.map((d) => {
        const out = reference(d, gs, player);
        verdicts.push(reraisedOpenerAllInOfLastDecision());
        why.push(String(reraisedOpenerAllInUnpricedOfLastDecision()));
        return out;
      });
      return { cls, handed, answers, verdicts, why, kind: classifyFinalStep(handed, answers) };
    })
  );
}

describe("the re-raised opener's all in is priced at the worse of two answers (holdemTournamentReraisedOpenerAllInIsRobustlyPriced)", () => {
  it('ships dark, with its own receipt and its cost law', () => {
    expect(RERAISED_OPENER_ALL_IN_OPTION).toBe(OPT);
    expect(OPTION_SWITCH_RELEASE_DEFAULT_OFF).toContain(OPT);
    expect((HAND_OPTION_RULE_RECEIPTS as Record<string, string>)[`${OWN}all_in`]).toBe(OPT);
    expect(OPTION_COST_LAWS[OPT]).toBe(
      `engine/a${OPT[0].toUpperCase()}${OPT.slice(1)}.law.test.ts`
    );
  });
  it('B1: the three prices, the equity and both cells equal an independent calculation', () => {
    expect([...RERAISED_OPENER_ALL_IN_CLASSES]).toEqual([...HOLDEM_CLASSES]);
    expect(INDEP.nodes.length).toBeGreaterThan(200);
    for (const { spot: s, want } of INDEP.nodes) {
      const got = reraisedOpenerAllInPrice({
        ...s,
        hero: cardsOf(s.hero),
      } as ReraisedOpenerAllInSpot);
      expect(got, JSON.stringify(s)).not.toBeNull();
      for (const k of ['horse', 'people', 'call', 'equityCall'] as const)
        expect(Math.abs(got![k] - want[k]), `${k} ${JSON.stringify(s)}`).toBeLessThan(1e-9);
      expect([got!.rangeCell, got!.realisationCell]).toEqual([
        want.rangeCell,
        want.realisationCell,
      ]);
    }
  });
  it("the people's fold is their measured rate, not the Horses'", () => {
    expect(RERAISED_OPENER_ALL_IN_PEOPLE_FOLD).toBeCloseTo(
      INDEP.peopleFold.folds / INDEP.peopleFold.answers,
      4
    );
    expect(RERAISED_OPENER_ALL_IN_PEOPLE_FOLD).toBeLessThan(0.11);
  });
  it('the ranges are calibrated against their own fit sample through the pricing path, by depth and by the opener hand strength; every own cell holds 10 players, none over 30%', () => {
    for (const [k, c] of Object.entries(RERAISED_OPENER_ALL_IN_RANGES)) {
      expect(c.w?.length, k).toBe(c.own ? 169 : undefined);
      if (c.own) expect(c.players >= 10 && c.top <= 0.3, k).toBe(true);
    }
    const sums: Record<string, { n: number; e: number }> = {};
    const DEPTH = [10, 20, 30, 60];
    const RATIO = [2, 3, 4];
    for (const [cell, hist] of Object.entries(
      CALIB.hist as Record<string, Record<string, number>>
    )) {
      const [, d, seat, z, p] = cell.split('|');
      expect([d, seat, z].includes(undefined as never), cell).toBe(false);
      for (const [cls, n] of Object.entries(hist)) {
        const price = reraisedOpenerAllInPrice({
          hero: cardsOf(cls),
          depthBB: DEPTH[Number(d)],
          seat: seat as 'sb',
          sizeRatio: RATIO[Number(z)],
          actedAfterOpen: p === undefined ? 0 : Number(p) + 1,
          potBB: 10,
          callBB: 4,
          heroAddBB: 20,
          villainAddBB: 16,
          inPosition: true,
          spr: 1,
          bubbleCall: 1,
          bubbleAllIn: 1,
        })!;
        expect(price.rangeCell).toBe(cell);
        const place = reraisedOpenerHandPlace(cardsOf(cls))!;
        for (const g of [`depth ${d}`, `band ${place < 0.05 ? 0 : place < 0.2 ? 1 : 2}`]) {
          sums[g] ??= { n: 0, e: 0 };
          sums[g].n += n;
          sums[g].e += n * price.equityCall;
        }
      }
    }
    for (const [g, c] of Object.entries(CALIB.pooled)) {
      expect(sums[g].n, g).toBe(c.n);
      expect(Math.abs(c.obs - sums[g].e / c.n), g).toBeLessThanOrEqual(2 * c.se + 0.003);
    }
  });
  it('B2 / B8: at every node one answer (the all in) or every handed answer untouched; the all in exactly where the worse answer beats fold, call and the measured 4-bet line', () => {
    let allIn = 0;
    let stood = 0;
    let peopleRefused = 0;
    for (const r of probe(GRID, WEAK)) {
      const v = r.verdicts[0]!;
      expect(v, r.cls).not.toBeNull();
      const floor = Math.max(0, v.call);
      const rule =
        Math.min(v.horse, v.people) > floor + 1e-12 &&
        (v.lineValueBB === null || Math.min(v.horse, v.people) >= v.lineValueBB);
      for (const x of r.verdicts) expect(x!.allIn, r.cls).toBe(rule);
      expect(r.kind, r.cls).toBe(rule ? 'one_answer' : 'pass_through');
      if (rule) {
        expect(new Set(r.answers.map((a) => a.action))).toEqual(new Set(['all_in']));
        allIn++;
      } else {
        stood++;
        if (v.horse > floor && v.people <= floor) peopleRefused++;
      }
    }
    expect(allIn).toBeGreaterThan(20);
    expect(stood).toBeGreaterThan(100);
    // the hole this option closes: all ins that only a folding re-raiser pays for
    expect(peopleRefused).toBeGreaterThan(50);
  });
  it('B3c: aces, kings, queens and ace-king: nothing priced, every handed answer stands', () => {
    for (const r of probe(GRID, STRONG)) {
      expect(r.answers, r.cls).toEqual(r.handed);
      expect(r.verdicts.every((v) => v === null)).toBe(true);
      expect(new Set(r.why)).toEqual(new Set(['strong_hand']));
    }
  });
  it('B2: over 40 big blinds, against an all-in re-raise, a limp-re-raise or a cold caller nothing is priced', () => {
    for (const r of probe(OUTSIDE, SAMPLE)) {
      expect(r.answers, r.cls).toEqual(r.handed);
      expect(r.verdicts.every((v) => v === null)).toBe(true);
    }
    for (const other of [
      [2, 'call', BB],
      [6, 'call', 2.2 * BB],
    ] as Act[]) {
      const s = spot(30, 5, 2.2, 9, 7, 'JcJd');
      const { gs, player } = buildRaiseDefenceSpot({
        ...s,
        preflop: s.preflop.map((a) => (a[0] === other[0] ? other : a)),
      });
      expect(reference({ action: 'fold' }, gs, player)).toEqual({ action: 'fold' });
      expect(reraisedOpenerAllInOfLastDecision()).toBeNull();
    }
  });
  it('B5: in the prize zone the losses weigh more: the all in is never worth more than off the zone', () => {
    const { gs, player } = buildRaiseDefenceSpot(spot(25, 5, 2.2, 9, 6.6, 'TcTd'));
    const at = (f: number | null) => {
      factor = f;
      try {
        reference({ action: 'fold' }, gs, player);
        return reraisedOpenerAllInOfLastDecision()!;
      } finally {
        factor = null;
      }
    };
    const [a, b, c] = [at(null), at(1.3), at(5)];
    expect(b.horse).toBeLessThan(a.horse);
    expect(b.people).toBeLessThan(a.people);
    expect(a.allIn).toBe(true);
    expect(c.allIn).toBe(false);
  });
  it('through HorseLogic.decide: off is off; on, only an all in with its receipt; the same on seeds 1, 7, 42 and with Math.random replaced; first over the older options', () => {
    let changed = 0;
    for (const g of GRID)
      for (const cls of SAMPLE.slice(0, 14)) {
        const s = spot(...g, comboOf(cls));
        const absent = run(s, {});
        expect(run(s, { [OPT]: false }).answer).toEqual(absent.answer);
        const on = run(s, { [OPT]: true });
        const own = on.fires.filter((f) => f.startsWith(OWN));
        expect(own).toContain(`${OWN}priced_seen`);
        const acted = own.includes(`${OWN}all_in`);
        if (acted) {
          changed++;
          expect(on.answer[0]).toBe('all_in');
        } else if (!own.includes(`${OWN}stood_seen`)) expect(on.answer[0]).toBe('all_in');
        else expect(on.answer).toEqual(absent.answer);
        expect(
          run(s, { [OPT]: true, ...Object.fromEntries(FAMILY.map((o) => [o, true])) }).answer
        ).toEqual(on.answer);
        const stood = own.includes(`${OWN}stood_seen`);
        for (const seed of [7, 42])
          expect(run(s, { [OPT]: true }, seed).answer).toEqual(
            stood ? run(s, {}, seed).answer : on.answer
          );
        if (!stood) {
          const rnd = Math.random;
          Math.random = () => 0.999;
          try {
            expect(run(s, { [OPT]: true }).answer).toEqual(on.answer);
          } finally {
            Math.random = rnd;
          }
        }
      }
    expect(changed).toBeGreaterThan(3);
  }, 600_000);
  it('cash and strong hands decide as with the option off through HorseLogic.decide', () => {
    for (const g of GRID.slice(0, 3)) {
      for (const cls of SAMPLE.slice(0, 8)) {
        const on = run(spot(...g, comboOf(cls)), { [OPT]: true }, 1, true);
        expect(on.answer).toEqual(run(spot(...g, comboOf(cls)), {}, 1, true).answer);
        expect(on.fires.some((f) => f.startsWith(OWN))).toBe(false);
      }
      for (const cls of STRONG) {
        const on = run(spot(...g, comboOf(cls)), { [OPT]: true });
        expect(on.answer).toEqual(run(spot(...g, comboOf(cls)), {}).answer);
        expect(on.fires.filter((f) => f.startsWith(OWN))).toEqual([`${OWN}strong_hand_seen`]);
      }
    }
  }, 300_000);
  it('costs at most 1.5x the option-off decision (src/testing/relativeCost.ts)', () => {
    const specs = GRID.flatMap((g) => SAMPLE.slice(0, 10).map((c) => spot(...g, comboOf(c))));
    const all = (extra: Record<string, unknown>) => () => specs.forEach((s) => run(s, extra));
    const cost = measureRelativeCost(all({ [OPT]: true }), all({}), {
      warmupRounds: 3,
      rounds: 15,
    });
    // eslint-disable-next-line no-console
    console.log(`reraise25 cost ratio vs off ${cost.ratio.toFixed(3)}`);
    expect(cost.ratio).toBeLessThanOrEqual(1.5);
  }, 300_000);
});
