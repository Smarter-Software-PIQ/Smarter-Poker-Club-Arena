/**
 * LAW: HEADS-UP, THE PUSH/FOLD LINE READS THE STACK IN PLAY (option
 * holdemTournamentHeadsUpPushFoldLineReadsTheStackInPlay, default OFF; PLO/NLH lane worker huopen28, 2026-12-27;
 * docs/horse-root-causes.d/the-push-fold-line-asked-the-horses-own-stack-not-the-stack-in-play.md).
 *
 * Heads-up no chip above the opponent's stack can be won or lost, so the depth of the game is the smaller stack. The
 * push/fold line asked the Horse's own stack: a Horse with 30 big blinds against 10 was answered as a 30 big blind
 * stack (a small raise) where the same Horse with 10 against 30 was answered by the chart (all-in or fold).
 *
 * What holds:
 *   1. with the option on, first in with two dealt in, WHO HOLDS THE SPARE CHIPS DOES NOT CHANGE THE ANSWER: the
 *      Horse that covers a 10 big blind opponent answers what the Horse that holds 10 big blinds against a bigger
 *      stack answers today. RED: without the option some of those answers differ (this arm fails before the option);
 *   2. it stands aside in a satellite, with a third player dealt in, at an All-In-Or-Fold table, above 15 big blinds
 *      in play, and where the Horse's own stack is already the short one; the big blind's answer to an all-in is
 *      untouched;
 *   3. THE ENGINE ACCEPTS WHAT THE OPTION DECIDES (2026-12-28): every decision on the moved line passes the live client's
 *      receipt checks and the replay's independent copy. Before the gates read the stack in play, 108 of 108 such
 *      decisions were refused as route_gate, and a refused decision folds the seat on the liveness fallback;
 *   4. off, absent and a truthy non-boolean are the same; nobody's identity is read; the answer repeats.
 */
import { describe, expect, it } from 'vitest';
import { HorseLogic, type HorseGameStateV2 } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { seedFastRandom } from './HorseEval.js';
import {
  BASE_DECISION_TIME_MS,
  BASE_MODS,
  BASE_STYLE,
  buildSpot,
  type Act,
} from './AHoldemTournamentAllInCallIsPriced.fixtures.js';
import {
  horsePhase6AttributionMismatch,
  necessaryReferenceRouteGates,
  strayOptionRoute,
} from './HorsePhase6Attribution.js';
import { handOptionReceiptsOf } from './HorseHandOptionReceipts.js';
import {
  decisionRuleReceiptsSoFar,
  enableBrainTelemetry,
  withDecisionFireScope,
} from './BrainTelemetry.js';
import { qualifyHorseDecisionIndependently } from './horseDecision/replay/independentQualification.js';
import { buildRaiseDefenceSpot } from './HorseHoldemTournamentRaiseDefence.spots.js';
import type { SeatPlayer } from '../types.js';

const OPTION = 'holdemTournamentHeadsUpPushFoldLineReadsTheStackInPlay';
const BB = 100;
type Spot = { gs: HorseGameStateV2; player: SeatPlayer };
type Arm = true | false | 'absent' | 'yes' | 1;

const cardsOfClass = (cls: string): string =>
  cls.length === 2
    ? `${cls[0]}d${cls[1]}c`
    : cls[2] === 's'
      ? `${cls[0]}d${cls[1]}d`
      : `${cls[0]}d${cls[1]}c`;

/**
 * Heads-up, the Horse is seat 1. `dealer` 1: the Horse on the button, first in. `dealer` 2: he is on the button and
 * `preflop` is his action. The base tournament has a big-blind ante of one big blind (dead), so the big blind's
 * whole stack in play is one big blind under the chips it started the hand with.
 */
function spot(
  heroCards: string,
  heroBB: number,
  hisBB: number,
  extra: object = {},
  dealer = 1,
  preflop: readonly Act[] = []
): Spot {
  const built = buildSpot({
    bb: BB,
    seats: [1, 2],
    dealer,
    hero: 1,
    heroCards,
    stacks: { 1: heroBB * BB, 2: hisBB * BB },
    streets: { preflop },
    playersLeft: 2,
    spotsPaid: 1,
    ...extra,
  });
  Object.assign(built.gs.tournament as unknown as Record<string, unknown>, {
    nearBubble: false,
    inMoney: false,
  });
  for (const a of (built.gs.actionHistory ?? []) as unknown as Array<Record<string, unknown>>)
    a.isFullRaise = a.action === 'raise' || a.action === 'all_in';
  return built;
}
function ask(s: Spot, arm: Arm): { action: string; amount: number | null } {
  HorseMind.reset();
  seedFastRandom(1);
  const d = HorseLogic.decide(
    structuredClone(s.player),
    structuredClone(s.gs),
    BASE_STYLE as never,
    BASE_MODS as never,
    {
      decisionTimeMs: BASE_DECISION_TIME_MS,
      holdemTournamentAllInCallIsPriced: true,
      horseCoreEvIsDeterministic: true,
      ...(arm === 'absent' ? {} : { [OPTION]: arm }),
    } as never
  );
  return { action: d.action, amount: typeof d.amount === 'number' ? d.amount : null };
}

/**
 * What was played. The engine's wager rules write a covering stack's all-in as a raise to the stack in play (no chip
 * above the opponent's stack can go in), so a raise to the whole stack in play or more IS the all-in.
 */
function played(a: { action: string; amount: number | null }, inPlay: number): string {
  if (a.action === 'all_in') return 'all_in';
  if (a.action === 'raise' && a.amount !== null && a.amount >= inPlay - 1e-9) return 'all_in';
  return a.action;
}
const same = (
  a: { action: string; amount: number | null },
  b: { action: string; amount: number | null }
): boolean => a.action === b.action && a.amount === b.amount;

const CLASSES = [
  'K3s',
  'A3o',
  'Q4s',
  '98o',
  'T7o',
  'J5s',
  'Q6o',
  'K7o',
  '86s',
  'J8o',
  'T8s',
  'K2o',
  'AA',
  'AKs',
  '77',
  '72o',
  '83o',
  '94o',
  '32o',
  'T2o',
  '62o',
  '54s',
  'Q9s',
  'A9o',
];
/** [in play, the short Horse's own stack, the opponent's stack that leaves the same in play after his dead ante] */
const DEPTHS = [6, 8, 10, 12, 14];

describe('heads-up, the push/fold line reads the stack in play', () => {
  it('who holds the spare chips does not change the first-in answer; RED without the option', () => {
    let differWithout = 0;
    for (const d of DEPTHS)
      for (const cls of CLASSES) {
        // the Horse short: d big blinds of its own against 30 (the chart's node today)
        const short = ask(spot(cardsOfClass(cls), d, 30), 'absent');
        // the Horse covering: 30 of its own, the big blind d + 1 before its dead ante = d in play
        const covering = spot(cardsOfClass(cls), 30, d + 1);
        const on = ask(covering, true);
        const off = ask(covering, 'absent');
        const label = `${cls} ${d} bb in play`;
        if (short.action === 'all_in' || short.action === 'fold') {
          expect(played(on, d * BB), label).toBe(short.action);
        } else {
          // the chart did not answer the short Horse (no cell, or it declined): the option adds nothing either
          expect(on.action, label).toBe(off.action);
          expect(on.amount, label).toBe(off.amount);
        }
        if (!same(off, on)) differWithout++;
        for (const arm of [false, 'yes', 1] as const) {
          const a = ask(covering, arm);
          expect(a.action, label).toBe(off.action);
          expect(a.amount, label).toBe(off.amount);
        }
      }
    console.info(
      `[${OPTION}] answers the option changes ${differWithout} of ${DEPTHS.length * CLASSES.length}`
    );
    // not vacuous: the fault exists in this build
    expect(differWithout).toBeGreaterThanOrEqual(10);
  }, 900_000);

  it('the engine accepts every decision of the moved line: both route gates admit it; a deep stack in play is still refused', () => {
    let moved = 0;
    for (const d of DEPTHS)
      for (const cls of CLASSES) {
        // this builder also binds the tournament context's own record to the spot, which the live check reads first
        const s = buildRaiseDefenceSpot({
          bb: BB,
          seats: [1, 2],
          dealer: 1,
          hero: 1,
          heroCards: cardsOfClass(cls),
          stacks: { 1: 30 * BB, 2: (d + 1) * BB },
          preflop: [],
          ante: 'bba',
          playersLeft: 2,
          spotsPaid: 1,
        });
        HorseMind.reset();
        seedFastRandom(1);
        const opts = {
          decisionTimeMs: BASE_DECISION_TIME_MS,
          holdemTournamentAllInCallIsPriced: true,
          horseCoreEvIsDeterministic: true,
          telemetry: true,
          [OPTION]: true,
        } as never;
        const snapshot = {
          player: structuredClone(s.player),
          gameState: structuredClone(s.gs),
          opts,
        };
        enableBrainTelemetry();
        const { decision, receipts } = withDecisionFireScope(() => {
          const made = HorseLogic.decide(
            s.player,
            s.gs,
            BASE_STYLE as never,
            BASE_MODS as never,
            opts
          );
          return { decision: made, receipts: handOptionReceiptsOf(decisionRuleReceiptsSoFar()) };
        }).value;
        const label = `${cls} ${d} bb in play`;
        if (decision.tournamentPreflopAttribution?.route === 'chart_open_jam') moved++;
        expect(horsePhase6AttributionMismatch(decision, snapshot as never), label).toBe(null);
        const replayed = qualifyHorseDecisionIndependently({
          ...snapshot,
          attribution: decision.tournamentPreflopAttribution,
        } as never);
        expect(replayed.route.status, label).toBe('agreed');
        // the wider gate is watched: every such decision names the option, and one that does not is a stray route
        expect(strayOptionRoute(decision, snapshot as never, receipts), label).toBe(null);
        if (decision.tournamentPreflopAttribution?.route === 'chart_open_jam')
          expect(strayOptionRoute(decision, snapshot as never, undefined)?.option, label).toBe(
            OPTION
          );
      }
    expect(moved).toBeGreaterThanOrEqual(10);
    // the gate is widened to the stack in play and no further
    const deep = spot(cardsOfClass('K3s'), 30, 18);
    const third = buildSpot({
      bb: BB,
      seats: [1, 2, 3],
      dealer: 3,
      hero: 1,
      heroCards: 'Kd3d',
      stacks: { 1: 3000, 2: 1100, 3: 1100 },
      streets: { preflop: [[3, 'fold', 0]] },
      playersLeft: 3,
      spotsPaid: 1,
    });
    const satellite = spot(cardsOfClass('K3s'), 30, 11);
    Object.assign(satellite.gs.tournament as unknown as Record<string, unknown>, {
      satellite: true,
    });
    for (const s of [deep, third, satellite])
      expect(
        necessaryReferenceRouteGates('chart_open_jam', {
          player: s.player,
          gameState: s.gs,
          opts: { [OPTION]: true },
        } as never)
      ).toBe(false);
  }, 900_000);

  it('it stands aside: a satellite, a third player dealt in, All-In-Or-Fold, above the line, the Horse already short', () => {
    for (const cls of ['K3s', 'A3o', 'T7o', '72o']) {
      const satellite = spot(cardsOfClass(cls), 30, 11);
      Object.assign(satellite.gs.tournament as unknown as Record<string, unknown>, {
        satellite: true,
        satelliteSeats: 1,
      });
      const three = buildSpot({
        bb: BB,
        seats: [1, 2, 3],
        dealer: 3,
        hero: 1,
        heroCards: cardsOfClass(cls),
        stacks: { 1: 3000, 2: 1100, 3: 1100 },
        streets: { preflop: [[3, 'fold', 0]] },
        playersLeft: 3,
        spotsPaid: 1,
      });
      const others: Array<[string, Spot]> = [
        ['satellite', satellite],
        ['three dealt in', three],
        ['all-in-or-fold', spot(cardsOfClass(cls), 30, 11, { aof: true })],
        ['17 bb in play', spot(cardsOfClass(cls), 30, 18)],
        ['25 bb in play', spot(cardsOfClass(cls), 40, 26)],
        ['the Horse short', spot(cardsOfClass(cls), 10, 30)],
        ['level stacks', spot(cardsOfClass(cls), 12, 12)],
        // the big blind's answer to his all-in (CASE B) keeps its own depth
        ['big blind facing an all-in', spot(cardsOfClass(cls), 30, 10, {}, 2, [[2, 'all_in', 0]])],
      ];
      for (const [name, s] of others) {
        const off = ask(s, 'absent');
        const on = ask(s, true);
        expect(on.action, `${cls} ${name}`).toBe(off.action);
        expect(on.amount, `${cls} ${name}`).toBe(off.amount);
      }
    }
  }, 900_000);

  it('reads nobody: a Horse and a person in the other seat get the same change; the answer repeats', () => {
    for (const cls of ['K3s', 'A3o', 'T7o', '72o']) {
      const s = spot(cardsOfClass(cls), 30, 11);
      const person = structuredClone(s);
      for (const p of person.gs.players)
        if (p.seat === 2) (p as { is_horse?: boolean }).is_horse = false;
      const off = ask(s, 'absent');
      const on = ask(s, true);
      const offPerson = ask(person, 'absent');
      const onPerson = ask(person, true);
      expect(!same(onPerson, offPerson), cls).toBe(!same(on, off));
      if (!same(on, off)) expect(same(onPerson, on), cls).toBe(true);
      const again = ask(s, true);
      expect(again.action, cls).toBe(on.action);
      expect(again.amount, cls).toBe(on.amount);
    }
  }, 900_000);
});
