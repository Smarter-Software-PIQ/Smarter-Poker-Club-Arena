/**
 * LAW (PLO lead-27 worker people27, 2026-12-26; bars: lane people27/BARS.md):
 * holdemTournamentAllInCallFoldHoldsForPeopleAndForHorses.
 *
 * Its predecessor priced a call of an all in on two tables that pooled people and Horses, both refuted against people, so it could
 * never act. Where this option is on, the same price is read twice, on Horses' own numbers and on people's own, and an answer that
 * puts chips in becomes a fold only where BOTH say fold, and the two mixed pots (one population's all in, the other's players
 * behind) as well. The spots come from the real producer (buildSpot through
 * HorseLogic.decide and holdemAllInCallSpot); no context is typed by hand.
 */
// The production switch snapshot is read through productionDecideOpts, where no scanner sees it: a change to it runs this test.
// @reads-docs: docs/horse-option-switch-state.json
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  HorseLogic,
  allInCallBothOfLastDecision,
  allInCallPrizeOfLastDecision,
  holdemAllInCallBothReference,
  holdemAllInCallPrize,
  holdemAllInCallSpot,
} from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { fastRandom, seedFastRandom } from './HorseEval.js';
import { drainFires, enableBrainTelemetry } from './BrainTelemetry.js';
import {
  priceAllInCallOnPrize,
  type AllInCallSpot,
} from './HorseHoldemTournamentAllInCallPrize.js';
import {
  ALL_IN_CALL_MIXED_READS,
  ALL_IN_CALL_READS,
  allInAnswerOf,
  allInRangeCellOf,
  priceAllInCallForBoth,
} from './HorseHoldemTournamentAllInCallBothPopulations.js';
import { ALL_IN_ANSWERS_HORSES } from './HorseHoldemTournamentAllInAnswersHorses.data.js';
import { ALL_IN_ANSWERS_PEOPLE } from './HorseHoldemTournamentAllInAnswersPeople.data.js';
import { ALL_IN_RANGES_HORSES } from './HorseHoldemTournamentAllInRangesHorses.data.js';
import { ALL_IN_RANGES_PEOPLE } from './HorseHoldemTournamentAllInRangesPeople.data.js';
import {
  BOUNTY_FREEZEOUT,
  NO_BOUNTY,
  buildSpot,
  repositoryPayoutLadder,
  uid,
  type SpotSpec,
} from './AShortStackJamPricesThePayJump.test-support.js';
import { OPTION_SWITCH_RELEASE_DEFAULT_OFF } from './HorseOptionSwitch.js';
import { OPTION_COST_LAWS } from './HorseOptionCostProof.js';
import {
  HAND_OPTION_RECEIPT_OPTIONS,
  HAND_OPTION_RULE_RECEIPTS,
} from './HorseHandOptionReceipts.js';
import { measureRelativeCost } from '../testing/relativeCost.js';
import { SETTLE_NEAR_LIMIT, unsettledCostMessage } from '../testing/settledCost.js';
import { productionDecideOpts } from './HorseHoldemTournamentRaiseDefence.spots.js';
import {
  KNOCKOUT_HEAD_OWNER_OPTIONS,
  KNOCKOUT_HEAD_OWNERS_OFF,
} from './testing/knockoutHeadSwitchStates.js';

const OPT = 'holdemTournamentAllInCallFoldHoldsForPeopleAndForHorses';
const PREDECESSOR = 'holdemTournamentAllInCallIsPricedOnPrizeAndOverCalls';
const RECEIPT = 'holdem_tournament_all_in_call_both';
const FIXTURE = JSON.parse(
  readFileSync(
    new URL('./ABountyOnlyEventKeepsTheReferenceAction.fixture.json', import.meta.url),
    'utf8'
  )
);
const BB = 6000;
const PAYOUT = repositoryPayoutLadder(86);
let BASE: Record<string, unknown> = {};
let ON: Record<string, unknown> = {};
beforeAll(async () => {
  enableBrainTelemetry();
  // the production switch snapshot, with the four knockout head owners stated off; the bounty law states each of them on
  BASE = {
    ...(await productionDecideOpts()),
    ...KNOCKOUT_HEAD_OWNERS_OFF,
    telemetry: true,
    observeMind: false,
  };
  ON = { ...BASE, [OPT]: true };
});

const TABLE: Record<number, number> = {
  1: 74_000,
  2: 69_000,
  3: 310_000,
  4: 126_000,
  5: 124_000,
  6: 48_000,
  7: 60_000,
  8: 90_000,
  9: 160_000,
};
const REMOTE = [900_000, 30_000, 25_000, 41_000, 22_000];
function field(
  stacks: Record<number, number>,
  extra: Record<string, unknown> = {},
  remote: number[] = REMOTE
) {
  const byUser: Record<string, number> = {};
  for (const [s, v] of Object.entries(stacks)) byUser[uid(Number(s))] = v;
  remote.forEach((v, i) => (byUser[`remote-${i}`] = v));
  const left = Object.keys(stacks).length + remote.length;
  return {
    ...NO_BOUNTY,
    playersLeft: left,
    spotsPaid: 13,
    inMoney: false,
    finalTable: false,
    nearBubble: true,
    payoutPct: PAYOUT,
    stacks: [...Object.values(stacks), ...remote].sort((a, b) => b - a),
    stackByUser: byUser,
    contextStatus: 'complete',
    ...extra,
  };
}
/** Seat 6 (8 bb) is first in, all in, on the bubble (14 left, 13 paid); the Horse is on the button with both blinds behind. */
const buttonSpot = (
  hand: string,
  over: Record<number, number> = {},
  extra: Record<string, unknown> = {}
): SpotSpec => {
  const stacks = { ...TABLE, ...over };
  return { stacks, hero: 7, hand, jammer: 6, tournament: field(stacks, extra) };
};
/** The same all in with the Horse in the big blind, everybody else folded. */
const closingSpot = (
  hand: string,
  over: Record<number, number> = {},
  extra: Record<string, unknown> = {}
): SpotSpec => {
  const stacks = { ...TABLE, 9: 60_000, ...over };
  return {
    stacks,
    hero: 9,
    hand,
    jammer: 6,
    foldedAfterJam: [7, 8],
    tournament: field(stacks, extra),
  };
};

function run(spec: SpotSpec, opts: Record<string, unknown>, seed = 1) {
  const { gs, hero } = buildSpot(spec);
  seedFastRandom(seed);
  HorseMind.reset();
  drainFires();
  const d = HorseLogic.decide(
    hero,
    gs,
    FIXTURE.style as never,
    FIXTURE.mods as never,
    opts as never
  ) as { action: string; amount?: number };
  const note = allInCallBothOfLastDecision();
  const fires = drainFires().map((f) => f.feature);
  return { action: d.action, amount: d.amount ?? null, fires, note, next: fastRandom() };
}
const spotOf = (spec: SpotSpec) => {
  const { gs, hero } = buildSpot(spec);
  return holdemAllInCallSpot(hero, gs, false);
};
const priced = (spec: SpotSpec): AllInCallSpot => {
  const s = spotOf(spec);
  if (s === null || s === 'unpriced') throw new Error(`not on the node: ${s}`);
  return s;
};
const HANDS = [
  'AA',
  'QQ',
  '99',
  '66',
  '44',
  '22',
  'AKo',
  'AJo',
  'ATs',
  'A9o',
  'A7s',
  'A5o',
  'KQs',
  'KJo',
  'KTs',
  'QJs',
  'JTs',
  '72o',
];

const SPOTS = [
  ...HANDS.map((h) => buttonSpot(h)),
  ...HANDS.map((h) => closingSpot(h)),
  ...HANDS.map((h) => buttonSpot(h, { 7: 40_000 })),
];

describe('LAW: an all-in call is folded only where the fold holds for people and for Horses', () => {
  it('ships dark, with its per-hand rule receipt and its cost law', () => {
    expect(OPTION_SWITCH_RELEASE_DEFAULT_OFF).toContain(OPT);
    expect(HAND_OPTION_RECEIPT_OPTIONS).toContain(OPT);
    expect((HAND_OPTION_RULE_RECEIPTS as Record<string, string>)[`${RECEIPT}_fold`]).toBe(OPT);
    expect(OPTION_COST_LAWS[OPT]).toBe(
      'engine/aHoldemTournamentAllInCallFoldHoldsForPeopleAndForHorses.law.test.ts'
    );
  });

  it('off is off; on, only chips put in against the all in become a fold, and only with both prices saying so', () => {
    let changed = 0;
    let kept = 0;
    for (const spec of SPOTS)
      for (const seed of [1, 7, 42]) {
        const absent = run(spec, BASE, seed);
        const off = run(spec, { ...BASE, [OPT]: false }, seed);
        expect([off.action, off.amount]).toEqual([absent.action, absent.amount]);
        expect(off.fires.some((f) => f.startsWith(RECEIPT))).toBe(false);
        const on = run(spec, ON, seed);
        expect(on.next).toBe(off.next);
        if (on.action !== off.action) {
          changed++;
          expect(['call', 'raise', 'all_in']).toContain(off.action);
          expect(on.action).toBe('fold');
          expect(on.fires).toContain(`${RECEIPT}_fold`);
          const p = on.note!.price!;
          expect(p.mixed).toHaveLength(2);
          for (const one of [p.horses, p.people!, ...p.mixed]) {
            expect(one.verdict).toBe('fold');
            expect(one.clear).toBe(true);
          }
        } else {
          expect(on.amount).toBe(off.amount);
          expect(on.fires).not.toContain(`${RECEIPT}_fold`);
          if (on.note?.status === 'priced') kept++;
        }
      }
    expect(changed).toBeGreaterThan(0);
    expect(kept).toBeGreaterThan(0);
  }, 300_000);

  it('each price reads its own population and nothing else: it equals the one price asked with that population alone', () => {
    let split = 0;
    for (const spec of SPOTS) {
      const s = priced(spec);
      const both = priceAllInCallForBoth(s)!;
      const horses = priceAllInCallOnPrize(s, ALL_IN_CALL_READS.horses)!;
      const people = priceAllInCallOnPrize(s, ALL_IN_CALL_READS.people)!;
      // the field is shared between the two prices: sharing it changes no figure
      expect([both.horses.call, both.horses.fold]).toEqual([horses.call, horses.fold]);
      const says = (p: typeof horses) => p.verdict === 'fold' && p.clear;
      if (both.people !== null)
        expect([both.people.call, both.people.fold]).toEqual([people.call, people.fold]);
      const mixed = ALL_IN_CALL_MIXED_READS.map((r) => priceAllInCallOnPrize(s, r)!);
      if (both.mixed.length > 0)
        expect(both.mixed.map((p) => [p.call, p.fold])).toEqual(mixed.map((p) => [p.call, p.fold]));
      expect(both.verdict).toBe(
        says(horses) && says(people) && mixed.every(says) ? 'fold' : 'stands'
      );
      if (says(horses) !== says(people)) split++;
    }
    // the two do part ways on these spots: with one of them left out this law would be empty
    expect(split).toBeGreaterThan(0);
  });

  it('a cell of one population is never read for the other, and an unmeasured one falls back within its own table', () => {
    const pops = [
      ['people', ALL_IN_ANSWERS_PEOPLE, ALL_IN_RANGES_PEOPLE],
      ['horses', ALL_IN_ANSWERS_HORSES, ALL_IN_RANGES_HORSES],
    ] as const;
    for (const [who, answers, ranges] of pops) {
      for (const nc of [0, 1, 2])
        for (const kind of ['first', 'over'] as const)
          for (const role of ['open', 'sb', 'bb', 'raiser', 'caller'] as const)
            for (const add of [1, 4, 8, 12, 20, 40])
              for (const behind of [add, add * 1.5, add * 4]) {
                const r = allInAnswerOf(who, nc, kind, role, add, behind)!;
                expect(r.rate).toBe(answers[r.cell]!.rate);
                expect(r.cell.startsWith(`${nc}`)).toBe(true);
              }
      for (const role of ['open', 'rejam', 'over3'] as const)
        for (const depth of [5, 12, 20])
          for (const behind of [1, 2, 5]) {
            const cell = allInRangeCellOf(who, role, depth, behind)!;
            expect(ranges[cell]).toBeDefined();
            expect(cell.split('|')[0]).toBe(role);
          }
    }
  });

  it('every cell passes its gates, and the populations are as far apart as the refutation says', () => {
    for (const [k, c] of Object.entries(ALL_IN_ANSWERS_HORSES)) {
      expect(c.events, k).toBeGreaterThanOrEqual(60);
      expect(c.players, k).toBeGreaterThanOrEqual(12);
      expect(c.se, k).toBeLessThanOrEqual(0.07);
    }
    // people's answers are one model: every spot has its rate and its error, none reads a mean of other roles
    expect(Object.keys(ALL_IN_ANSWERS_PEOPLE)).toHaveLength(3 * 2 * 5 * 6);
    for (const t of [ALL_IN_ANSWERS_PEOPLE, ALL_IN_ANSWERS_HORSES])
      for (const [k, c] of Object.entries(t)) {
        expect(c.rate, k).toBeGreaterThanOrEqual(0);
        expect(c.rate, k).toBeLessThanOrEqual(1);
        expect(c.se, k).toBeLessThanOrEqual(0.15);
      }
    for (const t of [ALL_IN_RANGES_PEOPLE, ALL_IN_RANGES_HORSES])
      for (const [k, c] of Object.entries(t)) {
        expect(c.jams, k).toBeGreaterThanOrEqual(60);
        expect(c.players, k).toBeGreaterThanOrEqual(20);
        expect(Math.abs(c.shares.reduce((a, b) => a + b, 0) - 1), k).toBeLessThan(1e-3);
      }
    // people answer a cheap all in far less often; they re-jam far wider (a hand's equity against them is higher)
    expect(
      ALL_IN_ANSWERS_HORSES['0|first|open|0']!.rate - ALL_IN_ANSWERS_PEOPLE['0|first|open|0']!.rate
    ).toBeGreaterThan(0.3);
    const mean = (x: readonly number[]) => x.reduce((a, b) => a + b, 0) / x.length;
    expect(
      mean(ALL_IN_RANGES_PEOPLE.rejam!.eq) - mean(ALL_IN_RANGES_HORSES.rejam!.eq)
    ).toBeGreaterThan(0.03);
  });

  it('its predecessor stands aside where it is on', () => {
    for (const spec of SPOTS.slice(0, 12)) {
      const both = run(spec, { ...ON, [PREDECESSOR]: true });
      expect(allInCallPrizeOfLastDecision()).toBeNull();
      const alone = run(spec, ON);
      expect([both.action, both.amount]).toEqual([alone.action, alone.amount]);
    }
  });

  it('a bounty event: priced where no head can be won, whatever bounty option is on; left alone where one can', () => {
    const heads = { ...BOUNTY_FREEZEOUT };
    for (const owner of [null, ...KNOCKOUT_HEAD_OWNER_OPTIONS]) {
      const opts = owner === null ? ON : { ...ON, [owner]: true };
      const covered = run(buttonSpot('AJo', { 7: 40_000 }, heads), opts);
      if (covered.note !== null) expect(covered.note.status, String(owner)).toBe('priced');
      // the Horse covers the all in: the bounty options own it
      expect(run(buttonSpot('AJo', {}, heads), opts).note, String(owner)).toBeNull();
    }
    expect(spotOf(buttonSpot('AJo', { 7: 40_000 }, heads))).not.toBeNull();
    expect(spotOf(buttonSpot('AJo', {}, heads))).toBeNull();
    // the fault this closes: with a head option on, the predecessor left the whole event unpriced
    const { gs, hero } = buildSpot(buttonSpot('AJo', { 7: 40_000 }, heads));
    for (const owner of KNOCKOUT_HEAD_OWNER_OPTIONS)
      expect(holdemAllInCallPrize(hero, gs, { ...BASE, [owner]: true } as never), owner).toBeNull();
  });

  it('the stand-asides and the rulings of its predecessor hold', () => {
    expect(spotOf(buttonSpot('AJo', {}, { satellite: true }))).toBeNull();
    for (const open of ['reentryOpen', 'rebuyOpen', 'lateRegistrationOpen'])
      expect(spotOf(buttonSpot('AJo', {}, { [open]: true })), open).toBeNull();
    expect(
      spotOf(buttonSpot('AJo', {}, { schemaVersion: 1, contextStatus: 'incomplete' }))
    ).toBeNull();
    expect(spotOf(buttonSpot('AJo', { 6: 200_000, 7: 220_000 }))).toBeNull();
    for (const hand of ['72o', 'T2o', 'K3o', 'A4o'])
      for (const jam of [15_000, 30_000, 48_000])
        for (const spec of [
          closingSpot(hand, { 6: jam, 9: 150_000 }),
          buttonSpot(hand, { 6: jam, 7: 125_000 }),
        ]) {
          const a = run(spec, BASE);
          const b = run(spec, ON);
          expect([b.action, b.amount], `${hand} ${jam}`).toEqual([a.action, a.amount]);
          if (jam < 3 * BB) expect(b.action, `${hand} ${jam}`).not.toBe('fold');
        }
  }, 300_000);

  it('the chart and every other owner answer first, this step last, and only towards the fold', () => {
    // whatever answer the steps before hand in (a fold of the chart, a call, a re-raise), a fold stays a fold and
    // nothing here becomes a call; the same spot gets the same verdict for every answer that puts chips in
    for (const spec of SPOTS) {
      const { gs, hero } = buildSpot(spec);
      const fold = { action: 'fold', thinkTime: 5 } as never;
      expect(holdemAllInCallBothReference(fold, hero, gs, ON as never)).toBe(fold);
      const answers = (
        [
          { action: 'call', thinkTime: 5 },
          { action: 'raise', amount: 200_000, thinkTime: 5 },
          { action: 'all_in', thinkTime: 5 },
        ] as never[]
      ).map((d) => {
        const out = holdemAllInCallBothReference(d, hero, gs, ON as never);
        if (out !== d) expect(out.action).toBe('fold');
        return out.action === 'fold';
      });
      expect(new Set(answers).size).toBe(1);
    }
  });

  it('it is not blanket: aces are never folded', () => {
    for (const spot of [buttonSpot, closingSpot])
      expect(run(spot('AA'), ON).action).not.toBe('fold');
  });

  it('who is a person changes nothing', () => {
    for (const hand of ['AJo', '66', 'KQs', 'A9o']) {
      const a = buildSpot(buttonSpot(hand));
      const b = buildSpot(buttonSpot(hand));
      for (const p of b.gs.players) (p as { is_horse?: boolean }).is_horse = p.seat === 7;
      (b.gs as { humanUserIds?: string[] }).humanUserIds = b.gs.players
        .filter((p) => p.seat !== 7)
        .map((p) => p.user_id);
      const x = holdemAllInCallSpot(a.hero, a.gs, false) as AllInCallSpot;
      const y = holdemAllInCallSpot(b.hero, b.gs, false) as AllInCallSpot;
      expect(y).toEqual(x);
      expect(priceAllInCallForBoth(y)).toEqual(priceAllInCallForBoth(x));
    }
  });

  it('one answer whatever the seed, Math.random or the order of the field', () => {
    for (const hand of HANDS.slice(3, 14)) {
      const spec = buttonSpot(hand);
      const first = priceAllInCallForBoth(priced(spec));
      const rnd = Math.random;
      Math.random = () => 0.999;
      try {
        expect(priceAllInCallForBoth(priced(spec))).toEqual(first);
      } finally {
        Math.random = rnd;
      }
      for (let k = 0; k < 6; k++) {
        const s = structuredClone(spec);
        const t = s.tournament as { stacks: number[] };
        t.stacks = t.stacks
          .map((v, i) => [v, (i * 7919 + k * 104_729) % 101] as const)
          .sort((a, b) => a[1] - b[1])
          .map((x) => x[0]);
        expect(priceAllInCallForBoth(priced(s))).toEqual(first);
      }
    }
  }, 300_000);

  /** hand by hand, the fastest run of each side (the predecessor's law says why) */
  const costOf = (subject: (spec: SpotSpec) => unknown): number => {
    let on = 0;
    let off = 0;
    for (const hand of HANDS) {
      const spec = buttonSpot(hand);
      const cost = measureRelativeCost(
        () => subject(spec),
        () => run(spec, BASE),
        { warmupRounds: 5, rounds: 40, settle: SETTLE_NEAR_LIMIT }
      );
      expect(cost.settled, `${hand}: ${unsettledCostMessage(cost)}`).toBe(true);
      on += cost.subjectMs;
      off += cost.referenceMs;
    }
    return on / off;
  };
  it('costs at most 1.5x the option-off decision, and the measurement sees a decision made twice', () => {
    expect(costOf((spec) => run(spec, ON))).toBeLessThanOrEqual(1.5);
    expect(
      costOf((spec) => {
        run(spec, ON);
        run(spec, ON);
      })
    ).toBeGreaterThan(1.5);
  }, 300_000);
});
