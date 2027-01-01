/**
 * LAW: HEADS-UP, THE SHORT BIG BLIND'S FOLD TO A SMALL OPEN BECOMES THE CALL WHERE THE CALL PAYS (option
 * holdemTournamentHeadsUpShortBigBlindCallsASmallOpenAtItsPrice, default OFF; PLO/NLH lane worker huopen3, 2026-12-28;
 * docs/horse-root-causes.d/the-short-heads-up-big-blind-had-no-call.md).
 *
 * The node of HorsePreflop that faces a raise under 15 big blinds heads-up is jam-or-fold: it has no call branch, so a
 * Horse offered nearly 3 to 1 folded 502 of 615 times and called once. What holds:
 *   1. THE FAULT AND ITS REPAIR over all 169 hands: without the option the short big blind calls (almost) nothing; with
 *      it, exactly the folds whose price pays are calls, by a calculation this file makes itself. RED before the option;
 *   2. ONLY A FOLD IS REPLACED, AND ONLY BY THE CALL: 0 all-ins or raises added, 0 removed;
 *   3. the weakest hands still fold without an ante, and it never calls more than the solved table leaves unfolded by
 *      more than a stated margin;
 *   4. scope: 20 big blinds in play, a satellite, three players left, three dealt in, All-In-Or-Fold, an open over 3 big
 *      blinds, an all-in, an untrusted context: exactly the option-off answer; with an option that owns the whole node on, it adds nothing;
 *   5. who the opener is changes nothing, his own record does: a tight record calls fewer hands than a wide one;
 *   6. THE ENGINE ACCEPTS WHAT IT DECIDES: every decision with the option on passes the live client's receipt check and
 *      the replay's independent route check (a refused receipt folds the seat on the liveness fallback);
 *   7. ITS POSITION IS THE ENGINE'S: the price gives the Horse the out-of-position share of the pot. The hand is dealt by
 *      HandController from every empty button: heads-up it hands the button to a dealt seat, and the big blind speaks
 *      first on the flop, by the engine's order and by the shared seat-order function;
 *   8. off, absent and a truthy non-boolean are the same; the answer repeats on every draw.
 */
// The production switch snapshot is read through productionDecideOpts, where no scanner sees it: a change to it runs this test.
// @reads-docs: docs/horse-option-switch-state.json
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { HandConfig, SeatPlayer } from '../types.js';
import { HandController } from './HandController.js';
import { HorseLogic } from './HorseLogic.js';
import { actsAfterOnLaterStreets } from './HorseSeatRoles.js';
import { HorseMind } from './HorseMind.js';
import { horsePhase6AttributionMismatch } from './HorsePhase6Attribution.js';
import { qualifyHorseDecisionIndependently } from './horseDecision/replay/independentQualification.js';
import { seedFastRandom } from './HorseEval.js';
import { withFrozenDecisionClock } from './testing/frozenDecisionClock.js';
import { drainFires, enableBrainTelemetry } from './BrainTelemetry.js';
import {
  HOLDEM_CLASSES,
  STRENGTH_ORDER,
  holdemClassComboCount,
} from './HorseHoldemTournamentAllInCall.js';
import { classVsClassEquity } from './HorseHoldemTournamentRaiseDefence.js';
import { solvedNode } from './HorseHoldemTournamentRaiseDefenceSolved.js';
import {
  HU_SHORT_BB_CALL_MARGIN_BB,
  HU_SHORT_BB_CALL_OPTION,
  priceHeadsUpShortBigBlindCall,
} from './HorseHoldemTournamentHeadsUpShortBigBlindCall.js';
import {
  BASE_DECISION_TIME_MS,
  BASE_MODS,
  BASE_STYLE,
  buildRaiseDefenceSpot,
  cards,
  productionDecideOpts,
  type RaiseDefenceSpotSpec,
} from './HorseHoldemTournamentRaiseDefence.spots.js';

const BB = 100;
const ON = { [HU_SHORT_BB_CALL_OPTION]: true };
const combo = (c: string): string =>
  c.length === 2 ? `${c[0]}c${c[1]}d` : c.endsWith('s') ? `${c[0]}c${c[1]}c` : `${c[0]}c${c[1]}d`;
const COMBOS = HOLDEM_CLASSES.map((c) => holdemClassComboCount(c));
let PROD: Record<string, unknown> = {};
beforeAll(async () => {
  PROD = await productionDecideOpts();
  enableBrainTelemetry();
});
afterEach(() => {
  vi.restoreAllMocks();
  HorseMind.reset();
});

/** Two dealt: seat 1 the button and small blind (the opener), seat 2 the Horse in the big blind. */
function spot(
  cls: string,
  mine: number,
  his: number,
  open = 2.1,
  ante: 'none' | 'bba' = 'none',
  over: Partial<RaiseDefenceSpotSpec> = {}
): RaiseDefenceSpotSpec {
  return {
    bb: BB,
    seats: [1, 2],
    dealer: 1,
    hero: 2,
    heroCards: combo(cls),
    stacks: { 1: his * BB, 2: mine * BB },
    preflop: [[1, 'raise', open * BB]],
    ante,
    playersLeft: 2,
    spotsPaid: 1,
    format: 'sng',
    ...over,
  };
}
interface Answer {
  action: string;
  amount: number | null;
  fires: string[];
  /** null when the live check admits the receipt and the replay copy agrees on the route */
  refused: string | null;
}
function ask(
  spec: RaiseDefenceSpotSpec,
  extra: Record<string, unknown> = {},
  seed = 1,
  touch?: (gs: Record<string, unknown>) => void
): Answer {
  const { gs, player } = buildRaiseDefenceSpot(spec);
  touch?.(gs as unknown as Record<string, unknown>);
  HorseMind.reset();
  seedFastRandom(seed);
  drainFires();
  const opts = {
    ...PROD,
    ...extra,
    telemetry: true,
    observeMind: false,
    decisionTimeMs: BASE_DECISION_TIME_MS,
  } as never;
  const snapshot = { player: structuredClone(player), gameState: structuredClone(gs), opts };
  const d = withFrozenDecisionClock(() =>
    HorseLogic.decide(player, gs, BASE_STYLE as never, BASE_MODS as never, opts)
  );
  const replayed = qualifyHorseDecisionIndependently({
    ...snapshot,
    attribution: d.tournamentPreflopAttribution,
  } as never).route.status;
  return {
    action: d.action,
    amount: typeof d.amount === 'number' ? d.amount : null,
    fires: drainFires().map((f) => f.feature),
    refused:
      horsePhase6AttributionMismatch(d, snapshot as never) ??
      (replayed === 'agreed' ? null : `replay route ${replayed}`),
  };
}
const same = (a: Answer, b: Answer): boolean => a.action === b.action && a.amount === b.amount;

describe('heads-up, the short big blind calls a small open at its price', () => {
  it('over all 169 hands: only folds become calls, and exactly those whose price pays; RED without the option', () => {
    for (const [inPlay, ante] of [
      [10, 'none'],
      [13, 'none'],
      [13, 'bba'],
      [18, 'none'],
    ] as const) {
      const share = { off: 0, on: 0, foldOff: 0, foldOn: 0, solvedFold: 0 };
      const solved = solvedNode(
        { kind: 'hu', depthBB: inPlay, openBB: 2.1, anteBB: ante === 'bba' ? 1 : 0 },
        'd_vs_open'
      )!;
      HOLDEM_CLASSES.forEach((cls, i) => {
        // the big-blind ante is paid from the Horse's chips: it starts one big blind deeper to play the same stack
        const s = spot(cls, inPlay + (ante === 'bba' ? 1 : 0), 40, 2.1, ante);
        const off = ask(s);
        const on = ask(s, ON);
        const label = `${cls} ${inPlay} bb in play, ${ante}`;
        const w = COMBOS[i] / 1326;
        expect(on.refused, label).toBe(null);
        if (off.action === 'call') share.off += w;
        if (on.action === 'call') share.on += w;
        if (off.action === 'fold') share.foldOff += w;
        if (on.action === 'fold') share.foldOn += w;
        share.solvedFold += w * solved.p[solved.actions.indexOf('fold')][i];
        if (off.action !== 'fold') {
          expect(same(on, off), label).toBe(true);
          return;
        }
        const price = priceHeadsUpShortBigBlindCall({
          cards: cards(combo(cls)),
          potBB: 3.1 + (ante === 'bba' ? 1 : 0),
          callBB: 1.1,
          openBB: 2.1,
          inPlayBB: inPlay,
          record: null,
        })!;
        expect(['fold', 'call'], label).toContain(on.action);
        expect(on.action, label).toBe(price.action);
        if (on.action === 'call') {
          expect(on.fires).toContain('holdem_tournament_hu_short_bb_call_call');
          expect(on.amount, label).toBeCloseTo(1.1 * BB, 6);
        }
      });
      console.info(
        `[${HU_SHORT_BB_CALL_OPTION}] ${inPlay} bb, ante ${ante}: call ${(100 * share.off).toFixed(1)}% -> ${(100 * share.on).toFixed(1)}%, fold ${(100 * share.foldOff).toFixed(1)}% -> ${(100 * share.foldOn).toFixed(1)}% (solved fold ${(100 * share.solvedFold).toFixed(1)}%)`
      );
      // the fault is in this build at 15 big blinds or less, and the option answers it
      if (inPlay <= 15) expect(share.off).toBeLessThan(0.03);
      expect(share.on - share.off).toBeGreaterThan(0.03);
      // not the predecessor's fault either: it never folds less than the solved table by more than 5 points
      expect(share.foldOn).toBeGreaterThan(share.solvedFold - 0.05);
    }
  }, 900_000);

  it('holds with the opponent memory switched off as well as on', () => {
    for (const cls of ['K7o', 'Q9o', 'J9o', 'T8s', '65s', 'A2o', '72o', '32o', 'AA', 'K9s']) {
      const s = spot(cls, 12, 40);
      const off = ask(s, { mind: false });
      const on = ask(s, { ...ON, mind: false });
      expect(on.refused, cls).toBe(null);
      if (off.action !== 'fold') expect(same(on, off), cls).toBe(true);
      else expect(on.action, cls).toBe(ask(s, ON).action);
    }
  }, 300_000);

  it('the price is the arithmetic it says it is, on an independent calculation of the equity', () => {
    // K7o at 12 big blinds against the population's open: the range is the strongest W of hands, by combos.
    const cls = 'K7o';
    const v = priceHeadsUpShortBigBlindCall({
      cards: cards(combo(cls)),
      potBB: 3.1,
      callBB: 1.1,
      openBB: 2.1,
      inPlayBB: 12,
      record: null,
    })!;
    expect(v.width).toBeCloseTo(0.44, 6);
    const h = HOLDEM_CLASSES.indexOf(cls);
    let left = v.width * 1326;
    let num = 0;
    let den = 0;
    for (const o of STRENGTH_ORDER) {
      const n = Math.min(COMBOS[o], left);
      if (!(n > 0)) break;
      num += n * classVsClassEquity(h, o);
      den += n;
      left -= n;
    }
    // without the removal of the Horse's own two cards: within 2 points of the table's answer
    expect(Math.abs(v.equity - num / den)).toBeLessThan(0.02);
    expect(v.won).toBeLessThanOrEqual(0.7 * v.equity + 1e-12);
    expect(v.call).toBeCloseTo(v.won * 3.1 - (1 - v.won) * 1.1, 12);
    expect(v.action).toBe(v.call > HU_SHORT_BB_CALL_MARGIN_BB ? 'call' : 'fold');
  });

  it('the weakest hands still fold without an ante; a bigger open is called with fewer hands', () => {
    for (const cls of ['32o', '72o', '83o', '94o', 'T2o'])
      expect(ask(spot(cls, 12, 40), ON).action, cls).toBe('fold');
    const calls = (open: number): number =>
      HOLDEM_CLASSES.reduce((n, cls, i) => {
        const v = priceHeadsUpShortBigBlindCall({
          cards: cards(combo(cls)),
          potBB: open + 1,
          callBB: open - 1,
          openBB: open,
          inPlayBB: 12,
          record: null,
        })!;
        return n + (v.action === 'call' ? COMBOS[i] : 0);
      }, 0);
    expect(calls(2)).toBeGreaterThan(calls(2.5));
    expect(calls(2.5)).toBeGreaterThan(calls(3));
  }, 300_000);

  it('it stands aside outside its node', () => {
    const tour = (over: Record<string, unknown>) => (gs: Record<string, unknown>) =>
      Object.assign(gs.tournament as Record<string, unknown>, over);
    for (const cls of ['K7o', 'Q9o', 'T8s', 'J9o', '65s', 'A2o']) {
      const cases: Array<[string, RaiseDefenceSpotSpec, ((gs: Record<string, unknown>) => void)?]> =
        [
          ['20 bb in play', spot(cls, 20, 40)],
          ['25 bb in play', spot(cls, 25, 40)],
          ['a satellite', spot(cls, 12, 40), tour({ satellite: true, satelliteSeats: 1 })],
          ['an untrusted context', spot(cls, 12, 40), tour({ contextStatus: 'partial' })],
          [
            'an untrusted context without a schema',
            spot(cls, 12, 40),
            tour({ schemaVersion: undefined, contextStatus: 'incomplete' }),
          ],
          [
            'a stored stage that was not captured',
            spot(cls, 12, 40),
            tour({ schemaVersion: undefined, contextStatus: undefined, status: 'unavailable' }),
          ],
          ['three players left', spot(cls, 12, 40, 2.1, 'none', { playersLeft: 3, spotsPaid: 1 })],
          ['an open to 3.5 bb', spot(cls, 12, 40, 3.5)],
          ['his all-in', spot(cls, 12, 40, 2.1, 'none', { preflop: [[1, 'all_in', 0]] })],
          [
            'three dealt in',
            spot(cls, 12, 40, 2.1, 'none', {
              seats: [1, 2, 3],
              dealer: 3,
              stacks: { 1: 4000, 2: 1200, 3: 4000 },
              preflop: [
                [3, 'fold', 0],
                [1, 'raise', 210],
              ],
              playersLeft: 3,
            }),
          ],
          [
            'All-In-Or-Fold',
            spot(cls, 12, 40),
            (gs) => {
              gs.allInOrFold = true;
              gs.legalActions = ['fold', 'all_in'];
            },
          ],
        ];
      for (const [name, s, touch] of cases) {
        const off = ask(s, {}, 1, touch);
        const on = ask(s, ON, 1, touch);
        expect(same(on, off), `${cls} ${name}`).toBe(true);
        expect(on.fires, `${cls} ${name}`).not.toContain('holdem_tournament_hu_short_bb_call_call');
      }
      // one owner per decision: an option that prices the whole node answers as it does alone
      for (const owner of [
        'holdemTournamentHeadsUpBigBlindDefenceIsPriced',
        'holdemTournamentShortHandedBlindsArePriced',
        'holdemTournamentShortHandedBlindsReadTheOpener',
        'holdemTournamentShortStackAndBountyIsPriced',
        'holdemTournamentCommittedRaiseIsPriced',
      ])
        expect(
          same(
            ask(spot(cls, 12, 40), { ...ON, [owner]: true }),
            ask(spot(cls, 12, 40), { [owner]: true })
          ),
          `${cls} ${owner}`
        ).toBe(true);
    }
  }, 900_000);

  it('two dealt in is a test of its own: with three to nine dealt in the same fold stands, whatever the tournament says', () => {
    let calledWithTwo = 0;
    let foldsKept = 0;
    for (const cls of ['K7o', 'Q9o', 'T8s', 'J9o', '65s', 'A2o']) {
      const two = [ask(spot(cls, 12, 40)), ask(spot(cls, 12, 40), ON)];
      if (two[0].action === 'fold' && two[1].action === 'call') calledWithTwo++;
      for (const dealt of [3, 4, 6, 9])
        for (const opener of [1, dealt])
          for (const ante of ['none', 'bba'] as const) {
            const seats = Array.from({ length: dealt }, (_, i) => i + 1);
            const folded = [...seats.slice(2), 1].filter((x) => x !== opener);
            const s = spot(cls, 12, 40, 2.1, ante, {
              seats,
              dealer: dealt,
              stacks: Object.fromEntries(seats.map((x) => [x, x === 2 ? 1200 : 4000])),
              preflop:
                opener === 1
                  ? [...folded.map((x) => [x, 'fold', 0] as const), [1, 'raise', 210] as const]
                  : [
                      ...folded.filter((x) => x !== 1).map((x) => [x, 'fold', 0] as const),
                      [opener, 'raise', 210] as const,
                      [1, 'fold', 0] as const,
                    ],
              playersLeft: dealt,
            } as Partial<RaiseDefenceSpotSpec>);
            // the second reading says two players are left, so that only the count of hands dealt can refuse it
            for (const left of [dealt, 2]) {
              const touch = (gs: Record<string, unknown>): void => {
                (gs.tournament as Record<string, unknown>).playersLeft = left;
              };
              const name = `${cls}, ${dealt} dealt, seat ${opener} opens, ante ${ante}, ${left} left`;
              const off = ask(s, {}, 1, touch);
              const on = ask(s, ON, 1, touch);
              expect(same(on, off), name).toBe(true);
              expect(on.fires.join(' '), name).not.toContain('hu_short_bb_call');
              if (off.action === 'fold' && left === 2) foldsKept++;
            }
          }
    }
    // the spots are real ones: heads-up the option calls with these hands, and folds were there to be kept
    expect(calledWithTwo).toBeGreaterThanOrEqual(3);
    expect(foldsKept).toBeGreaterThanOrEqual(20);
  }, 900_000);

  it('his own record moves the answer, who he is does not', () => {
    const count = (record: { rfi: number; rfiOpp: number } | null): number =>
      HOLDEM_CLASSES.reduce((n, cls, i) => {
        const v = priceHeadsUpShortBigBlindCall({
          cards: cards(combo(cls)),
          potBB: 3.1,
          callBB: 1.1,
          openBB: 2.1,
          inPlayBB: 12,
          record,
        })!;
        return n + (v.action === 'call' ? COMBOS[i] : 0);
      }, 0);
    const none = count(null);
    expect(count({ rfi: 8, rfiOpp: 100 })).toBeLessThan(none);
    expect(count({ rfi: 80, rfiOpp: 100 })).toBeGreaterThan(none);
    // a handful of chances is not a record
    expect(count({ rfi: 9, rfiOpp: 9 })).toBe(none);
    // the record is the one the engine asks for, through the wiring
    const s = spot('J9o', 12, 40);
    const wide = (): void => {
      vi.spyOn(HorseMind, 'openRecordOf').mockReturnValue({
        rfi: 80,
        rfiOpp: 100,
        foldTo3Bet: 0,
        foldTo3BetOpp: 0,
      });
    };
    const tight = (): void => {
      vi.spyOn(HorseMind, 'openRecordOf').mockReturnValue({
        rfi: 5,
        rfiOpp: 100,
        foldTo3Bet: 0,
        foldTo3BetOpp: 0,
      });
    };
    wide();
    expect(ask(s, ON).action).toBe('call');
    vi.restoreAllMocks();
    tight();
    expect(ask(s, ON).action).toBe('fold');
    vi.restoreAllMocks();
    for (const cls of ['K7o', 'J9o', '65s', '72o']) {
      const horse = ask(spot(cls, 12, 40), ON);
      const person = ask(spot(cls, 12, 40), ON, 1, (gs) => {
        for (const p of gs.players as Array<{ seat: number; is_horse?: boolean }>)
          if (p.seat === 1) p.is_horse = false;
      });
      expect(same(person, horse), cls).toBe(true);
    }
  }, 300_000);

  it('two dealt and the button left on an empty chair: the big blind is out of position, as the price says', () => {
    let empty = 0;
    for (let a = 1; a <= 9; a++)
      for (let b = a + 1; b <= 9; b++)
        for (let button = 1; button <= 9; button++) {
          const seats = [a, b];
          const label = `seats ${seats}, button ${button}`;
          const hand = new HandController(
            {
              tableId: 't1',
              handNumber: 2,
              gameVariant: 'nlh',
              smallBlind: 50,
              bigBlind: 100,
              ante: 0,
              rakeConfig: { percent: 0, cap: 0, noFlopNoDrop: true },
            } as unknown as HandConfig,
            seats.map(
              (seat) =>
                ({
                  seat,
                  user_id: `u${seat}`,
                  username: `P${seat}`,
                  stack: 1_200,
                  bet: 0,
                  totalInvested: 0,
                  cards: [],
                  is_folded: false,
                  is_all_in: false,
                  is_sitting_out: false,
                }) as unknown as SeatPlayer
            ),
            button
          );
          hand.start();
          const { dealerSeat } = hand.getState();
          expect(seats, label).toContain(dealerSeat);
          if (!seats.includes(button)) empty++;
          const bigBlind = seats.find((x) => x !== dealerSeat)!;
          const posted = hand.getState().players.find((p) => p.seat === bigBlind)!.bet;
          expect(posted, label).toBe(100);
          expect(hand.performAction(dealerSeat, 'call'), label).toBe(true);
          expect(hand.performAction(bigBlind, 'check'), label).toBe(true);
          const flop = hand.getState();
          expect(flop.stage, label).toBe('flop');
          expect(flop.currentPlayerSeat, label).toBe(bigBlind);
          const read = { dealerSeat: flop.dealerSeat, dealtSeatIds: seats, players: flop.players };
          expect(actsAfterOnLaterStreets(read, bigBlind, dealerSeat), label).toBe(false);
          expect(actsAfterOnLaterStreets(read, dealerSeat, bigBlind), label).toBe(true);
        }
    expect(empty).toBe(36 * 7);
  }, 60_000);

  it('off, absent and a truthy non-boolean are the same; the call repeats on every draw', () => {
    for (const cls of ['K7o', 'Q9o', 'J9o', '65s', '72o', 'AA']) {
      const s = spot(cls, 12, 40);
      const absent = ask(s);
      for (const v of [false, 'yes', 1])
        expect(same(ask(s, { [HU_SHORT_BB_CALL_OPTION]: v }), absent), `${cls} ${v}`).toBe(true);
      const first = ask(s, ON);
      if (first.action === 'call')
        for (const seed of [7, 42]) expect(same(ask(s, ON, seed), first), cls).toBe(true);
    }
  }, 300_000);
});
