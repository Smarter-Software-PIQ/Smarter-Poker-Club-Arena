/**
 * LAW: A HEADS-UP OPEN SHOVE IS PRICED AGAINST THE CALLER THAT WAS MEASURED (option
 * holdemTournamentHeadsUpOpenShoveIsPricedOnItsMeasuredCallRate, default OFF; PLO lane worker spins27, 2026-12-23;
 * docs/horse-root-causes.d/a-test-grid-edge-became-a-fold-line.md, second entry).
 *
 * The shove chart answers the equilibrium caller. People call a first-in shove heads-up in Spins at 10 to 15 big blinds
 * 45% +/- 4% of the time (99 answers, 14 people): 59 of 256 stored shoves are below the fold against that caller, and the
 * same hands opened to 2.1 big blinds are worth 0.74 +/- 0.15 bb more against people's answers.
 *
 * What holds:
 *   1. the price equals an independent enumeration of the caller's 1,326 hands; a cell has 30 or more answers;
 *   2. the decision: a shove below the fold becomes the small open (RED: without the option it is shoved), every other
 *      shove and every other action is untouched, and no shove is ever added;
 *   3. scope: a format or depth without a measured rate, three dealt, more players left, a satellite, an all-in-or-fold
 *      table decide exactly as before; off and absent are the same;
 *   4. the receipt names the change, the cost is bounded.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { HorseLogic, type HorseGameStateV2 } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { seedFastRandom } from './HorseEval.js';
import { disarmBrainTelemetryForTest, drainFires, enableBrainTelemetry } from './BrainTelemetry.js';
import { measureRelativeCost } from '../testing/relativeCost.js';
import { HOLDEM_CLASSES, holdemClassOf, holdemTopRange } from './HorseHoldemTournamentAllInCall.js';
import { classVsClassEquity } from './HorseHoldemTournamentRaiseDefence.js';
import {
  BASE_DECISION_TIME_MS,
  BASE_MODS,
  BASE_STYLE,
  buildSpot,
  cards,
} from './AHoldemTournamentAllInCallIsPriced.fixtures.js';
import {
  HOLDEM_HU_OPEN_SHOVE_CALL_CELLS,
  HOLDEM_HU_OPEN_SHOVE_OPTION,
  HOLDEM_HU_SMALL_OPEN_BB,
  holdemHeadsUpOpenShoveCallCell,
  holdemHeadsUpOpenShovePrice,
} from './HorseHeadsUpFirstInPrice.js';
import type { SeatPlayer } from '../types.js';

type Arm = 'absent' | false | true;
type Spot = { gs: HorseGameStateV2; player: SeatPlayer };
const BB = 100;

/** A Spin has no ante: the fixture's dead big-blind ante is given back. */
function spot(
  heroCards: string,
  depthBB: number,
  change: (gs: HorseGameStateV2, t: Record<string, unknown>) => void = () => undefined
): Spot {
  const { gs, player } = buildSpot({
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
  const t = gs.tournament as unknown as Record<string, unknown>;
  Object.assign(t, {
    entrants: 3,
    tournamentType: 'SPIN',
    seatsPerTable: 3,
    satellite: false,
    currentAnte: 0,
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
      ...(arm === 'absent' ? {} : { [HOLDEM_HU_OPEN_SHOVE_OPTION]: arm }),
    } as never
  ) as unknown as { action: string; amount?: number };
  return { action: d.action, amount: d.amount };
}
/** One hand of every class. */
const EVERY_CLASS = HOLDEM_CLASSES.map((c) =>
  c.length === 2 ? `${c[0]}c${c[1]}d` : c[2] === 's' ? `${c[0]}c${c[1]}c` : `${c[0]}c${c[1]}d`
);
const priceOf = (heroCards: string, depthBB: number, format = 'spin') =>
  holdemHeadsUpOpenShovePrice({
    cards: cards(heroCards),
    format,
    bigBlind: BB,
    effectiveChips: depthBB * BB,
    heroBet: BB / 2,
    villainBet: BB,
    pot: 1.5 * BB,
  });

afterEach(() => HorseMind.reset());

describe('the price of the shove', () => {
  it('equals an independent enumeration of the hands he calls with', () => {
    const deck = [...'23456789TJQKA'].flatMap((r) => [...'cdhs'].map((q) => r + q));
    const range = holdemTopRange(0.45 - 0.04);
    for (const hero of ['AcAd', 'KcQd', 'Tc8d', '9c8d', 'Jc5c', '5c3c', '7c2d']) {
      const dead = [hero.slice(0, 2), hero.slice(2)];
      const mine = HOLDEM_CLASSES.indexOf(holdemClassOf(cards(hero)[0], cards(hero)[1])!);
      let won = 0;
      let weight = 0;
      for (let i = 0; i < 52; i++)
        for (let j = i + 1; j < 52; j++) {
          if (dead.includes(deck[i]) || dead.includes(deck[j])) continue;
          const [a, b] = cards(deck[i] + deck[j]);
          const v = HOLDEM_CLASSES.indexOf(holdemClassOf(a, b)!);
          won += range[v] * classVsClassEquity(mine, v);
          weight += range[v];
        }
      const equity = won / weight;
      for (const depth of [10, 12.5, 14.9]) {
        const got = priceOf(hero, depth)!;
        const want = 0.59 * 1.5 + 0.41 * (equity * 2 * depth - (depth - 0.5));
        expect(got.callRate).toBeCloseTo(0.41, 12);
        expect(got.price / BB, `${hero} ${depth}`).toBeCloseTo(want, 6);
      }
    }
  });

  it('a cell has 30 or more answers from 5 or more people, and an unmeasured spot has no price', () => {
    for (const c of HOLDEM_HU_OPEN_SHOVE_CALL_CELLS) {
      expect(c.n).toBeGreaterThanOrEqual(30);
      expect(c.people).toBeGreaterThanOrEqual(5);
      expect(holdemHeadsUpOpenShoveCallCell(c.format, c.fromBB)).toBe(c);
      expect(holdemHeadsUpOpenShoveCallCell(c.format, c.toBB)).not.toBe(c);
    }
    for (const [format, depth] of [
      ['spin', 9.9],
      ['spin', 15],
      ['hu_sng', 5.9],
      ['hu_sng', 15],
      ['mtt', 12],
      [undefined, 12],
    ] as const)
      expect(holdemHeadsUpOpenShoveCallCell(format, depth), `${format} ${depth}`).toBeNull();
  });
});

describe('the decision', () => {
  it('a shove below the fold becomes the small open; everything else is untouched; no shove is added', () => {
    let changed = 0;
    let kept = 0;
    for (const h of EVERY_CLASS)
      for (const depth of [11, 14]) {
        const s = spot(h, depth);
        const off = decide(s, 'absent');
        const on = decide(s, true);
        // RED is this branch: without the option the same hand is shoved below the fold
        if (off.action === 'all_in' && priceOf(h, depth)!.price < 0) {
          expect(on, `${h} ${depth}`).toEqual({
            action: 'raise',
            amount: HOLDEM_HU_SMALL_OPEN_BB * BB,
          });
          changed += 1;
        } else {
          expect(on, `${h} ${depth}`).toEqual(off);
          if (off.action === 'all_in') kept += 1;
        }
      }
    expect(changed).toBeGreaterThan(3);
    expect(kept).toBeGreaterThan(changed);
  });

  it('off and absent decide exactly as before, and it stands aside where nothing was measured', () => {
    const shoved = EVERY_CLASS.filter(
      (h) => decide(spot(h, 12), 'absent').action === 'all_in' && priceOf(h, 12)!.price < 0
    ).slice(0, 6);
    expect(shoved.length).toBeGreaterThan(2);
    const elsewhere: Record<string, (h: string) => Spot> = {
      'an unmeasured depth': (h) => spot(h, 8),
      'an unmeasured format': (h) => spot(h, 12, (gs) => Object.assign(gs, { format: 'mtt' })),
      'more players left at other tables': (h) =>
        spot(h, 12, (_gs, t) => Object.assign(t, { playersLeft: 9, spotsPaid: 3 })),
      'a satellite': (h) => spot(h, 12, (_gs, t) => Object.assign(t, { satellite: true })),
      'an all-in-or-fold table': (h) =>
        spot(h, 12, (gs) => Object.assign(gs, { allInOrFold: true })),
    };
    for (const h of shoved) {
      expect(decide(spot(h, 12), false)).toEqual(decide(spot(h, 12), 'absent'));
      for (const [name, build] of Object.entries(elsewhere))
        expect(decide(build(h), true), `${name}: ${h}`).toEqual(decide(build(h), 'absent'));
    }
  });

  it('names the change per hand and nothing with the option off', () => {
    const h = EVERY_CLASS.find(
      (x) => decide(spot(x, 12), 'absent').action === 'all_in' && priceOf(x, 12)!.price < 0
    )!;
    enableBrainTelemetry();
    try {
      drainFires();
      decide(spot(h, 12), true);
      const on = new Map(drainFires().map((r) => [r.feature, r.fires]));
      expect(on.get('holdem_tournament_hu_open_shove_priced_seen')).toBe(1);
      expect(on.get('holdem_tournament_hu_open_shove_small_open')).toBe(1);
      decide(spot(h, 12), 'absent');
      expect(
        drainFires().some((r) => r.feature.startsWith('holdem_tournament_hu_open_shove'))
      ).toBe(false);
    } finally {
      drainFires();
      disarmBrainTelemetryForTest();
    }
  });

  it('holdemTournamentHeadsUpOpenShoveIsPricedOnItsMeasuredCallRate on costs at most 1.5 times the same decisions off (relative cost)', () => {
    const spots = EVERY_CLASS.filter((_, i) => i % 9 === 0).map((h) => spot(h, 12));
    const cost = measureRelativeCost(
      () => spots.forEach((s) => decide(s, true)),
      () => spots.forEach((s) => decide(s, 'absent')),
      { warmupRounds: 2, rounds: 9 }
    );
    console.info(`[${HOLDEM_HU_OPEN_SHOVE_OPTION} on / off] ratio ${cost.ratio.toFixed(2)}`);
    expect(cost.ratio).toBeLessThan(1.5);
  }, 300_000);
});
