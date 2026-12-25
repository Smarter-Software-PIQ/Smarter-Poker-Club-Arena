/**
 * LAW (PLO lead-24 worker firstin24, 2026-12-22; bars: lane firstin24/BARS-A.md and BARS-B.md, hashed before the code): a short
 * stack that is first in prices all three of fold, small open and shove, or declares why not.
 *
 * Root cause (docs/horse-root-causes.d/a-short-stack-first-in-never-priced-the-small-open.md): the push/fold chart knows two
 * actions, so "no shove" was a fold and a shove never met the 2.2 bb open; nothing said that the third action had been left out.
 *
 * ALL THREE  every first-in decision at 25 bb effective or less (seat, depth, cover, stage, hand) either carries three finite
 *            prices or a reason from the closed list; both options go through that one read.
 * PRICE      the engine's price equals the fit's own on 48 random spots; the outcome shares carry the priced mean.
 * SCOPE      off is off; on, only shove -> 2.2 bb raise (option A) and fold -> 2.2 bb raise (option B), with the per-hand
 *            receipt on exactly the changed decisions; never a shove added; nothing facing a raise, at a cash table, in a
 *            satellite, within 2% of the money.
 * NOISE      no change inside two standard errors of the prices.
 * PAIR       with shortfix24's shove-to-fold option on too, the answer is the best of the three prices: no shove is folded that
 *            option A would open, and a shove it folds is opened by option B where the open is worth it.
 * DETERMINISM one answer on every seed where off has one, in any order of the field, no global draw. COST at most 1.5x.
 */
// The production switch snapshot is read through productionDecideOpts, where no scanner sees it: a change to it runs this test.
// @reads-docs: docs/horse-option-switch-state.json
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  HorseLogic,
  firstInShortStackOfLastDecision,
  firstInShortStackRead,
  type HorseGameStateV2,
} from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { fastRandom, seedFastRandom } from './HorseEval.js';
import { drainFires, enableBrainTelemetry } from './BrainTelemetry.js';
import { icmEstimatorCacheStats, withIcmBustPaysPlace } from './IcmModel.js';
import {
  FIRST_IN_WHY_NOT,
  firstInActionPrice,
  firstInClassIndex,
  firstInOpenBeatsFold,
  firstInOpenBeatsShove,
  type FirstInPrices,
} from './HorseHoldemFirstInShortStackPrice.js';
import {
  BOUNTY_FREEZEOUT,
  NO_BOUNTY,
  buildSpot,
  cardsOf,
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
import { productionDecideOpts } from './HorseHoldemTournamentRaiseDefence.spots.js';

const A = 'holdemTournamentShortOpenShoveIsPricedAgainstTheSmallOpen';
const B = 'holdemTournamentShortFirstInFoldIsPricedAgainstTheSmallOpen';
const JAM = 'holdemTournamentShortStackOpenJamIsPricedOnPrizeAndWaitingCost';
const CHANGED = {
  [A]: 'holdem_tournament_first_in_shove_became_the_open',
  [B]: 'holdem_tournament_first_in_fold_became_the_open',
} as Record<string, string>;
let BASE: Record<string, unknown> = {};
const read = (name: string) =>
  JSON.parse(readFileSync(new URL(name, import.meta.url), 'utf8')) as any; // eslint-disable-line @typescript-eslint/no-explicit-any
const FIXTURE = read('./ABountyOnlyEventKeepsTheReferenceAction.fixture.json');
const LADDER = repositoryPayoutLadder(200);

beforeAll(async () => {
  enableBrainTelemetry();
  BASE = { ...(await productionDecideOpts()), telemetry: true, observeMind: false };
});

type Stage = 'entry open' | 'far' | 'near' | 'paid';
/** Nine dealt, blinds 3,000/6,000 with a 6,000 ante, button seat 7: folded to `hero`; own chips `own`, everybody else `others`. */
function spotAt(
  hero: number,
  own: number,
  others: number,
  hand: string,
  stage: Stage,
  extra: Record<string, unknown> = {}
): SpotSpec {
  const stacks: Record<number, number> = {};
  for (let s = 1; s <= 9; s++) stacks[s] = Math.round((s === hero ? own : others + s / 50) * 6000);
  const remote = Array.from({ length: 91 }, (_, i) => 60_000 + 3_000 * (i % 20));
  const byUser: Record<string, number> = {};
  for (const [s, v] of Object.entries(stacks)) byUser[uid(Number(s))] = v;
  remote.forEach((v, i) => (byUser[`remote-${i}`] = v));
  const paid = stage === 'near' ? 98 : stage === 'paid' ? 120 : 30;
  return {
    stacks,
    hero,
    hand,
    foldedBefore: [1, 2, 3, 4, 5, 6, 7, 8].filter((s) => s < hero),
    tournament: {
      ...NO_BOUNTY,
      playersLeft: 100,
      spotsPaid: paid,
      entrants: 200,
      inMoney: stage === 'paid',
      finalTable: false,
      nearBubble: stage === 'near',
      payoutPct: stage === 'paid' ? repositoryPayoutLadder(800) : LADDER,
      stacks: [...Object.values(stacks), ...remote],
      stackByUser: byUser,
      contextStatus: 'complete',
      lateRegistrationOpen: stage === 'entry open',
      reentryOpen: false,
      rebuyOpen: false,
      ...extra,
    },
  };
}
const HANDS = [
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
const readOf = (spec: SpotSpec) => {
  const { gs, hero } = buildSpot(spec);
  return firstInShortStackRead(gs, hero);
};
function run(spec: SpotSpec, opts: Record<string, unknown>, seed = 1) {
  const { gs, hero } = buildSpot(spec);
  seedFastRandom(seed);
  HorseMind.reset();
  drainFires();
  const d = withIcmBustPaysPlace(true, () =>
    HorseLogic.decide(hero, gs, FIXTURE.style as never, FIXTURE.mods as never, opts as never)
  ) as { action: string; amount?: number };
  const fires = drainFires().map((f) => f.feature);
  return { action: d.action, amount: d.amount ?? null, fires, next: fastRandom() };
}
const isShove = (d: { action: string; amount: number | null }, effectiveChips: number) =>
  d.action === 'all_in' || (d.action === 'raise' && (d.amount ?? 0) >= 0.8 * effectiveChips);
/** Covering Horses on the button, small blind and cutoff (option A), and folds of every seat (option B). */
const SPOTS = (): SpotSpec[] => {
  const out: SpotSpec[] = [];
  for (const stage of ['entry open', 'far', 'paid'] as const)
    for (const hand of HANDS) {
      for (const hero of [6, 7, 8]) out.push(spotAt(hero, 17, 13.5, hand, stage));
      out.push(spotAt(7, 24, 17, hand, stage), spotAt(1, 18, 30, hand, stage));
      out.push(spotAt(4, 14, 30, hand, stage), spotAt(6, 19, 30, hand, stage));
    }
  return out;
};

describe('LAW: a short stack first in prices all three of fold, small open and shove, or declares why not', () => {
  it('ships dark: both options off, with a per-hand receipt and this cost law', () => {
    for (const o of [A, B]) {
      expect(OPTION_SWITCH_RELEASE_DEFAULT_OFF).toContain(o);
      expect(HAND_OPTION_RECEIPT_OPTIONS).toContain(o);
      expect((HAND_OPTION_RULE_RECEIPTS as Record<string, string>)[CHANGED[o]]).toBe(o);
      expect(OPTION_COST_LAWS[o]).toBe('engine/aShortStackFirstInPricesAllThree.law.test.ts');
    }
  });

  it('every first-in short-stack spot carries three finite prices or a declared reason', () => {
    const reasons = new Set<string>();
    let priced = 0;
    let spots = 0;
    for (const hero of [1, 3, 4, 5, 6, 7, 8])
      for (const own of [4, 9, 11, 14, 17, 21, 24.5, 60])
        for (const others of [6, 11, 14, 19, 24, 45])
          for (const stage of ['entry open', 'far', 'near', 'paid'] as const)
            for (const hand of ['AA', 'A7o', 'J8s', '72o']) {
              const r = readOf(spotAt(hero, own, others, hand, stage));
              if (Math.min(own, others + 0.2) > 25) {
                expect(r).toBeNull();
                continue;
              }
              spots++;
              expect(r).not.toBeNull();
              for (const why of [r!.notAgainstShove, r!.notAgainstFold])
                if (why !== null) {
                  expect(FIRST_IN_WHY_NOT).toContain(why);
                  reasons.add(why);
                }
              if (r!.notAgainstShove === null || r!.notAgainstFold === null) {
                priced++;
                const p = r!.prices!;
                for (const v of [p.fold, p.open, p.shove, p.openErrorBB, p.shoveErrorBB])
                  expect(Number.isFinite(v)).toBe(true);
                expect(p.bigBlind).toBeGreaterThan(0);
                expect(r!.raise!.action).toBe('raise');
              }
            }
    expect(spots).toBeGreaterThan(3000);
    expect(priced).toBeGreaterThan(500);
    for (const why of ['outside_the_priced_depths', 'near_the_money', 'never_played_here'])
      expect(reasons).toContain(why);
  });

  it('each event that cannot be priced says why', () => {
    const at = (extra: Record<string, unknown>, stage: Stage = 'far') =>
      readOf(spotAt(7, 17, 13.5, 'A7o', stage, extra))!.notAgainstShove;
    expect(at({})).toBeNull();
    expect(at({ satellite: true })).toBe('satellite');
    expect(at({ schemaVersion: 1, contextStatus: 'incomplete' })).toBe('no_trusted_context');
    expect(at({ payoutPct: [] })).toBe('no_payout_weight');
    expect(at({ stackByUser: {} })).toBe('no_stack_slot');
    expect(at({ ...BOUNTY_FREEZEOUT, bountyByUser: {} })).toBe('head_unknown');
    const state = (gs: Record<string, unknown>) =>
      readOf({ ...spotAt(7, 17, 13.5, 'A7o', 'far'), gs })!.notAgainstShove;
    expect(state({ allInOrFold: true })).toBe('all_in_or_fold');
    expect(state({ ante: 0, bigBlindAnte: false })).toBe('no_ante');
    expect(state({ legalActions: ['fold', 'all_in'] })).toBe('no_legal_raise');
  });

  it('no early seat is compared with a shove: none was ever played there at 12 to 15 bb, nor a covered late seat with an open', () => {
    for (const hand of HANDS) {
      for (const hero of [1, 3, 4, 5])
        expect(readOf(spotAt(hero, 14, 30, hand, 'far'))!.notAgainstShove).not.toBeNull();
      for (const hero of [6, 7, 8]) {
        const r = readOf(spotAt(hero, 13, 30, hand, 'far'))!;
        expect([r.notAgainstShove, r.notAgainstFold]).toEqual([
          'never_played_here',
          'never_played_here',
        ]);
      }
    }
  });

  it("the engine's price is the fit's price, on 48 random spots", () => {
    const spots = read('./aShortStackFirstInPricesAllThree.fixture.json').spots as Array<{
      hand: string;
      classIndex: number;
      effectiveBB: number;
      ownBB: number;
      behind: number;
      smallBlind: boolean;
      covers: boolean;
      open: { chipsBB: number; errorBB: number; chances: number[] };
      shove: { chipsBB: number; errorBB: number; chances: number[] };
    }>;
    expect(spots.length).toBe(48);
    for (const s of spots) {
      expect(firstInClassIndex(cardsOf(s.hand)), s.hand).toBe(s.classIndex);
      for (const action of ['open', 'shove'] as const) {
        const p = firstInActionPrice(action, {
          ...s,
          potBB: 2.5,
          postedBB: s.smallBlind ? 0.5 : 0,
        });
        expect(p.chipsBB).toBeCloseTo(s[action].chipsBB, 4);
        expect(p.errorBB).toBeCloseTo(s[action].errorBB, 4);
        p.outcomes.forEach((o, i) => expect(o.chance).toBeCloseTo(s[action].chances[i]!, 5));
        expect(p.outcomes.reduce((a, o) => a + o.chance * o.chipsBB, 0)).toBeCloseTo(p.chipsBB, 8);
      }
    }
  });

  it('a difference inside two standard errors decides nothing', () => {
    const p = (open: number, shove: number): FirstInPrices => ({
      fold: 0,
      open,
      shove,
      bigBlind: 1,
      openErrorBB: 0.3,
      shoveErrorBB: 0.4,
      openChipsBB: open,
      shoveChipsBB: shove,
    });
    expect(firstInOpenBeatsShove(p(1.0, 0.01))).toBe(false);
    expect(firstInOpenBeatsShove(p(1.02, 0.01))).toBe(true);
    expect(firstInOpenBeatsShove(p(-0.1, -2))).toBe(false);
    expect(firstInOpenBeatsFold(p(0.6, 0))).toBe(false);
    expect(firstInOpenBeatsFold(p(0.61, 0))).toBe(true);
  });

  it('off is off; on, each option makes only its own change, with its receipt, and the global stream is untouched', () => {
    const changed: Record<string, number> = { [A]: 0, [B]: 0 };
    for (const spec of SPOTS())
      for (const seed of [1, 7]) {
        const eff = Math.min(spec.stacks![spec.hero!]!, spec.stacks![9]!);
        const off = run(spec, BASE, seed);
        const f = run(spec, { ...BASE, [A]: false, [B]: false }, seed);
        expect([f.action, f.amount]).toEqual([off.action, off.amount]);
        expect(off.fires.some((x) => x.startsWith('holdem_tournament_first_in_'))).toBe(false);
        for (const o of [A, B]) {
          const on = run(spec, { ...BASE, [o]: true }, seed);
          expect(on.next).toBe(off.next);
          const moved = on.action !== off.action || on.amount !== off.amount;
          expect(on.fires.includes(CHANGED[o])).toBe(moved);
          if (!moved) continue;
          changed[o]++;
          expect(o === A ? isShove(off, eff) : off.action === 'fold').toBe(true);
          expect([on.action, on.amount]).toEqual(['raise', 13_200]);
        }
      }
    expect(changed[A]).toBeGreaterThan(5);
    expect(changed[B]).toBeGreaterThan(5);
  }, 600_000);

  it('nothing changes facing a raise or an all in, at a cash table, in a satellite, within 2% of the money', () => {
    const on = { ...BASE, [A]: true, [B]: true };
    for (const hand of HANDS) {
      const cash = { ...spotAt(7, 17, 13.5, hand, 'far'), tournament: null };
      cash.gs = { gameMode: 'cash', format: undefined };
      const jam: SpotSpec = { ...spotAt(9, 17, 13.5, hand, 'far'), jammer: 6 };
      Object.assign(jam, { foldedBefore: [1, 2, 3, 4, 5], foldedAfterJam: [7, 8] });
      for (const spec of [
        cash,
        jam,
        spotAt(7, 17, 13.5, hand, 'far', { satellite: true, satelliteSeats: 5 }),
        spotAt(7, 17, 13.5, hand, 'near'),
      ]) {
        const a = run(spec, BASE);
        const b = run(spec, on);
        expect([b.action, b.amount], hand).toEqual([a.action, a.amount]);
        expect(Object.values(CHANGED).some((k) => b.fires.includes(k))).toBe(false);
      }
    }
  }, 600_000);

  it('PAIR: with the shove-to-fold option on too the answer is the best of the three prices, in one order', () => {
    let opened = 0;
    for (const spec of SPOTS()) {
      const eff = Math.min(spec.stacks![spec.hero!]!, spec.stacks![9]!);
      const base = run(spec, BASE);
      const all = run(spec, { ...BASE, [A]: true, [B]: true, [JAM]: true });
      const last = firstInShortStackOfLastDecision();
      const p = last?.prices;
      if (isShove(base, eff) && last?.notAgainstShove === null && firstInOpenBeatsShove(p!)) {
        expect([all.action, all.amount]).toEqual(['raise', 13_200]);
        opened++;
      }
      // a fold that stands, whoever made it, is one whose open is not proven better
      if (all.action === 'fold' && last?.notAgainstFold === null)
        expect(firstInOpenBeatsFold(p!)).toBe(false);
      // no option of the three adds a shove
      if (isShove(all, eff)) expect(isShove(base, eff)).toBe(true);
    }
    expect(opened).toBeGreaterThan(5);
  }, 600_000);

  it('one answer on every seed where off has one, twice the same, in any order of the field, with no clock population', () => {
    const on = { ...BASE, [A]: true, [B]: true };
    const builds = icmEstimatorCacheStats().builds;
    for (const hand of HANDS) {
      const { gs, hero } = buildSpot(spotAt(7, 17, 13.5, hand, 'far'));
      const a = firstInShortStackRead(gs, hero)!;
      const g = structuredClone(gs) as HorseGameStateV2;
      g.tournament!.stacks = g.tournament!.stacks!.slice().reverse();
      const b = firstInShortStackRead(g, hero)!;
      expect(b.prices!.open - b.prices!.fold).toBeCloseTo(a.prices!.open - a.prices!.fold, 12);
      expect(b.prices!.shove).toBeCloseTo(a.prices!.shove, 12);
    }
    expect(icmEstimatorCacheStats().builds).toBe(builds);
    for (const spec of SPOTS().slice(0, 60)) {
      const seeds = [1, 7, 42, 99];
      if (new Set(seeds.map((s) => run(spec, BASE, s).action)).size > 1) continue;
      const answers = new Set(
        [...seeds, 1].map((s) => {
          const d = run(spec, on, s);
          return `${d.action}|${d.amount}`;
        })
      );
      const off = new Set(seeds.map((s) => run(spec, BASE, s).amount));
      expect(answers.size).toBeLessThanOrEqual(off.size);
    }
  }, 600_000);

  it('a knockout head and the prize ladder both move the comparison', () => {
    const heads = (cents: number) =>
      Object.fromEntries([1, 2, 3, 4, 5, 6, 7, 8, 9].map((s) => [uid(s), cents]));
    const gap = (extra: Record<string, unknown>, stage: Stage) => {
      const p = readOf(spotAt(7, 17, 13.5, 'A7o', stage, extra))!.prices!;
      return (p.open - p.shove) / p.bigBlind;
    };
    // a shove wins more stacks, so more heads: with bigger heads the open's lead shrinks
    const at = (cents: number) =>
      gap({ ...BOUNTY_FREEZEOUT, bountyByUser: heads(cents), finalPoolCentsPerChip: 0.02 }, 'far');
    expect(at(2_000)).toBeLessThan(at(1) - 0.05);
    const flat = LADDER.map(() => 100 / LADDER.length);
    expect(Math.abs(gap({ payoutPct: flat }, 'far') - gap({}, 'far'))).toBeGreaterThan(0.001);
  });

  /**
   * The quotient of the same decisions, options on (plus `more` real work) against off, measured until both minima have
   * settled (relativeCost.ts `settle`, 2026-12-24: one block of 15 rounds read a true 1.3 as 1.50 inside this file and
   * refused two switch preflights). Not settled at the cap is a failure, never a pass.
   */
  const settledCost = (name: string, more: () => void): number => {
    const specs = [...HANDS.map((h) => spotAt(7, 17, 13.5, h, 'far'))].concat(
      HANDS.map((h) => spotAt(4, 14, 30, h, 'far'))
    );
    const all = (opts: Record<string, unknown>) => () => {
      for (const spec of specs) run(spec, opts);
    };
    const on = all({ ...BASE, [A]: true, [B]: true });
    const cost = measureRelativeCost(
      () => {
        on();
        more();
      },
      all(BASE),
      { warmupRounds: 5, rounds: 15, settle: { tolerance: 0.02, maxBlocks: 20, maxMs: 240_000 } }
    );
    console.info(
      `[short stack first in, ${name}] on ${cost.subjectMs.toFixed(2)} ms, off ${cost.referenceMs.toFixed(2)} ms, ratio ${cost.ratio.toFixed(3)}, ${cost.blocks} blocks, settled ${cost.settled}`
    );
    expect(
      cost.settled,
      `not settled after ${cost.blocks} blocks (the cap): the minima were still falling, so ${cost.ratio.toFixed(3)} is a reading of the machine. Not a pass: run the file again alone.`
    ).toBe(true);
    return cost.ratio;
  };

  it('costs at most 1.5x the option-off decision measured relative to it (src/testing/relativeCost.ts)', () => {
    expect(settledCost('both options', () => {})).toBeLessThanOrEqual(1.5);
  }, 600_000);

  it('a real cost fails it: half of the option-off decisions made once more on the option side', () => {
    const again = HANDS.map((h) => spotAt(7, 17, 13.5, h, 'far'));
    const ratio = settledCost('half as much again', () => {
      for (const spec of again) run(spec, BASE);
    });
    expect(ratio).toBeGreaterThan(1.5);
  }, 600_000);
});
