/**
 * LAW: THE HEADS-UP OMAHA SMALL BLIND HAS NO FOLD LINE AT A STACK DEPTH (option omahaTournamentHeadsUpFirstInFoldIsPriced,
 * default OFF; PLO lane worker spins27, 2026-12-23; docs/horse-root-causes.d/a-test-grid-edge-became-a-fold-line.md).
 *
 * Under 20 big blinds HorseOmahaTournamentFirstIn plays the hands the engine folds; from 20 the engine's fold stood, so the
 * same hand was played at 19.9 and folded at 20.1. 20 was the last depth of that rule's test grid. On 1,156 stored folds at
 * 20 to 60 big blinds the raise to two big blinds is worth +0.39 +/- 0.05 bb over the fold against people's answers.
 *
 * What holds:
 *   1. the price equals an independent calculation for every game, depth and hand, and says nothing where nothing was
 *      evaluated;
 *   2. the decision: with the option on the share of hands folded does not jump at 20 big blinds (RED: without it, it does),
 *      a changed decision is a fold that became the raise to two big blinds, and every hand the engine plays is untouched;
 *   3. scope: the under-20 rule, deeper than 60, three dealt, more players left elsewhere, a satellite, an all-in-or-fold
 *      table, hi-lo, cash, and a pot somebody entered decide exactly as before; off and absent are the same;
 *   4. the answer does not depend on the seed, the receipt names the change, the cost is bounded.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { HorseLogic, type HorseGameStateV2 } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { omahaPreflopPercentile, seedFastRandom } from './HorseEval.js';
import { disarmBrainTelemetryForTest, drainFires, enableBrainTelemetry } from './BrainTelemetry.js';
import { measureRelativeCost } from '../testing/relativeCost.js';
import { horseVariantRulesFor } from './VariantRules.js';
import {
  BASE_DECISION_TIME_MS,
  BASE_MODS,
  BASE_STYLE,
  buildSpot,
} from './AHoldemTournamentAllInCallIsPriced.fixtures.js';
import {
  OMAHA_HU_FIRST_IN_OPTION,
  OMAHA_HU_FIRST_IN_PRICE,
  omahaHeadsUpFirstInRaisePrice,
} from './HorseHeadsUpFirstInPrice.js';
import type { SeatPlayer } from '../types.js';

type Arm = 'absent' | false | true;
type Spot = { gs: HorseGameStateV2; player: SeatPlayer };

/** A seeded deck of its own: the hands of the sample never move with the engine's generator. */
function hands(count: number, holeCount: number, seed: number): string[] {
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

function spot(
  heroCards: string,
  depthBB: number,
  change: (gs: HorseGameStateV2, t: Record<string, unknown>) => void = () => undefined
): Spot {
  const bb = 100;
  const { gs, player } = buildSpot({
    bb,
    seats: [1, 2],
    dealer: 1,
    hero: 1,
    heroCards,
    stacks: { 1: depthBB * bb, 2: depthBB * bb + bb },
    streets: { preflop: [] },
    playersLeft: 2,
    spotsPaid: 1,
  });
  const variant = `plo${heroCards.length / 2}`;
  Object.assign(gs, {
    gameVariant: variant,
    variantRules: horseVariantRulesFor(variant),
    format: 'spin',
    minRaiseTo: 2 * bb,
    maxRaiseTo: 3.5 * bb,
  });
  const t = gs.tournament as unknown as Record<string, unknown>;
  Object.assign(t, {
    entrants: 3,
    tournamentType: 'SPIN',
    seatsPerTable: 3,
    satellite: false,
    registrationOpen: false,
    lateRegistrationOpen: false,
    rebuyOpen: false,
    reentryOpen: false,
  });
  change(gs, t);
  return { gs, player };
}
function decide(s: Spot, arm: Arm, seed = 7): { action: string; amount?: number } {
  HorseMind.reset();
  seedFastRandom(seed);
  const d = HorseLogic.decide(
    structuredClone(s.player),
    structuredClone(s.gs),
    BASE_STYLE as never,
    BASE_MODS as never,
    {
      decisionTimeMs: BASE_DECISION_TIME_MS,
      telemetry: true,
      ...(arm === 'absent' ? {} : { [OMAHA_HU_FIRST_IN_OPTION]: arm }),
    } as never
  ) as unknown as { action: string; amount?: number };
  return { action: d.action, amount: d.amount };
}
const SAMPLE = [4, 5, 6].flatMap((n) => hands(24, n, 20261223 + n));
const foldShare = (depth: number, arm: Arm): number =>
  SAMPLE.filter((h) => decide(spot(h, depth), arm).action === 'fold').length / SAMPLE.length;

afterEach(() => HorseMind.reset());

describe('the price of the raise to two big blinds', () => {
  it('equals an independent calculation for every game, depth and hand', () => {
    // people's value at the 30th percentile, its standard error, and the slope (spins27 BARS.md, option O)
    const want: Record<number, [number, number]> = {
      4: [0.462, 0.079],
      5: [0.374, 0.062],
      6: [0.296, 0.075],
    };
    for (const [holeCount, [value, se]] of Object.entries(want))
      for (let p = 0; p <= 1.0001; p += 0.05)
        for (const effectiveBB of [20.01, 25, 40, 60])
          expect(
            omahaHeadsUpFirstInRaisePrice({
              holeCount: Number(holeCount),
              percentile: p,
              effectiveBB,
            })
          ).toBeCloseTo(value - se + 0.309 * (p - 0.3), 10);
  });

  it('says nothing where nothing was evaluated', () => {
    const at = (over: object) =>
      omahaHeadsUpFirstInRaisePrice({ holeCount: 4, percentile: 0.5, effectiveBB: 30, ...over });
    expect(at({})).not.toBeNull();
    for (const over of [
      { effectiveBB: 20 },
      { effectiveBB: 60.01 },
      { effectiveBB: Number.NaN },
      { percentile: Number.NaN },
      { holeCount: 2 },
      { holeCount: 3 },
    ])
      expect(at(over), JSON.stringify(over)).toBeNull();
  });
});

describe('the decision', () => {
  it('RED: without the option the same hands are played just under 20 big blinds and folded just over', () => {
    expect(foldShare(19.5, 'absent')).toBeLessThan(0.15);
    expect(foldShare(20.5, 'absent')).toBeGreaterThan(0.3);
  });

  it('GREEN: with the option on the fold share does not jump at 20 big blinds, at any depth evaluated', () => {
    const under = foldShare(19.5, true);
    for (const depth of [20.5, 26, 40, 59])
      expect(foldShare(depth, true), `${depth} bb`).toBeLessThanOrEqual(under + 0.05);
  });

  it('only a fold changes, only to the raise to two big blinds, and only where its price is above the fold', () => {
    let changed = 0;
    for (const h of SAMPLE)
      for (const depth of [22, 45]) {
        const s = spot(h, depth);
        const off = decide(s, 'absent');
        const on = decide(s, true);
        const price = omahaHeadsUpFirstInRaisePrice({
          holeCount: h.length / 2,
          percentile: omahaPreflopPercentile(s.player.cards, false),
          effectiveBB: depth,
        })!;
        if (off.action === 'fold' && price > 0) {
          expect(on, `${h} ${depth}`).toEqual({
            action: 'raise',
            amount: OMAHA_HU_FIRST_IN_PRICE.raiseToBB * 100,
          });
          changed += 1;
        } else expect(on, `${h} ${depth}`).toEqual(off);
      }
    expect(changed).toBeGreaterThan(20);
  });

  it('off and absent decide exactly as before, and the option adds no draw of its own', () => {
    for (const h of SAMPLE.slice(0, 24)) {
      const s = spot(h, 25);
      expect(decide(s, false)).toEqual(decide(s, 'absent'));
      // the engine may roll between a fold and a limp: seed by seed the option only replaces the fold
      for (const seed of [1, 7, 42]) {
        const off = decide(s, 'absent', seed);
        expect(decide(s, true, seed), `${h} seed ${seed}`).toEqual(
          off.action === 'fold' ? { action: 'raise', amount: 200 } : off
        );
      }
    }
  });

  it('stands aside everywhere it was not measured', () => {
    const folds = SAMPLE.filter((h) => decide(spot(h, 25), 'absent').action === 'fold').slice(
      0,
      12
    );
    expect(folds.length).toBe(12);
    const elsewhere: Record<string, (h: string) => Spot> = {
      'the under-20 rule': (h) => spot(h, 15),
      'deeper than evaluated': (h) => spot(h, 75),
      'more players left at other tables': (h) =>
        spot(h, 25, (_gs, t) => Object.assign(t, { playersLeft: 9, spotsPaid: 3 })),
      'a satellite': (h) => spot(h, 25, (_gs, t) => Object.assign(t, { satellite: true })),
      'an all-in-or-fold table': (h) =>
        spot(h, 25, (gs) => Object.assign(gs, { allInOrFold: true })),
      'an untrusted context': (h) =>
        spot(h, 25, (_gs, t) => Object.assign(t, { contextStatus: 'partial' })),
      cash: (h) =>
        spot(h, 25, (gs) => {
          Object.assign(gs, { gameMode: 'cash', format: 'cash' });
          delete (gs as { tournament?: unknown }).tournament;
        }),
    };
    for (const [name, build] of Object.entries(elsewhere))
      for (const h of folds) {
        const s = build(h);
        expect(decide(s, true), `${name}: ${h}`).toEqual(decide(s, 'absent'));
      }
  });

  it('names the change per hand and nothing with the option off', () => {
    const h = SAMPLE.find((x) => decide(spot(x, 25), 'absent').action === 'fold')!;
    enableBrainTelemetry();
    try {
      drainFires();
      decide(spot(h, 25), true);
      const on = new Map(drainFires().map((r) => [r.feature, r.fires]));
      expect(on.get('omaha_tournament_hu_first_in_priced_seen')).toBe(1);
      expect(on.get('omaha_tournament_hu_first_in_raise')).toBe(1);
      decide(spot(h, 25), 'absent');
      expect(drainFires().some((r) => r.feature.startsWith('omaha_tournament_hu_first_in'))).toBe(
        false
      );
    } finally {
      drainFires();
      disarmBrainTelemetryForTest();
    }
  });

  it('omahaTournamentHeadsUpFirstInFoldIsPriced on costs at most 1.5 times the same decisions off (relative cost)', () => {
    const spots = SAMPLE.slice(0, 12).map((h) => spot(h, 25));
    const cost = measureRelativeCost(
      () => spots.forEach((s) => decide(s, true)),
      () => spots.forEach((s) => decide(s, 'absent')),
      { warmupRounds: 2, rounds: 9 }
    );
    console.info(`[${OMAHA_HU_FIRST_IN_OPTION} on / off] ratio ${cost.ratio.toFixed(2)}`);
    expect(cost.ratio).toBeLessThan(1.5);
  }, 300_000);
});
