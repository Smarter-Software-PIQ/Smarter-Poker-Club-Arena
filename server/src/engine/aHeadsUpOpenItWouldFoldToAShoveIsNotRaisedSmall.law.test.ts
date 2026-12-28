/**
 * LAW: HEADS-UP, AN OPEN THE HORSE WOULD FOLD TO A SHOVE IS NOT RAISED SMALL WHERE THE ALL-IN IS VALUED AT LEAST AS
 * HIGH (option holdemTournamentHeadsUpOpenItWouldFoldToAShoveIsNotRaisedSmall, default OFF; PLO/NLH lane worker
 * huopen28, 2026-12-27;
 * docs/horse-root-causes.d/the-push-fold-line-asked-the-horses-own-stack-not-the-stack-in-play.md).
 *
 * The owner's complaint of 2026-12-27 (heads-up Sit & Go 63482f63): the Horse held the big stack, the other player 9
 * to 13 big blinds; the Horse raised to 2.1 big blinds first in and folded to the all-in ("STILL MIN CLICKED IT AND
 * FOLDED"). The push/fold line asked the Horse's own stack; the value step valued the all-in above the raise and kept
 * the raise inside its uncertainty band.
 *
 * What holds:
 *   1. at the node (the last two players, the Horse first in and covering, 15 big blinds or less in play, a small
 *      raise standing that its own cards fold to a shove over) the answer with the option on is the highest-valued
 *      of all-in, limp and fold by the decision's OWN value ledger wherever that ledger values the all-in at least
 *      as high as the raise, and the raise wherever it does not. RED: without the option every one of them is the
 *      raise (this arm fails on the code before the option);
 *   2. it only ever replaces a small raise: a fold, a limp or an all-in that stood without the option stands with it
 *      (a fold never becomes an all-in);
 *   3. a hand that calls the shove keeps its raise;
 *   4. it stands aside in a satellite, with a third player left, above 15 big blinds in play, at an All-In-Or-Fold
 *      table and where the Horse's own stack is the short one (the chart's node);
 *   5. off, absent and a truthy non-boolean are the same; nobody's identity is read; the answer repeats.
 */
import { describe, expect, it } from 'vitest';
import {
  HorseLogic,
  HU_OPEN_NOT_RAISED_SMALL_MAX_BB,
  type HorseGameStateV2,
} from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { seedFastRandom } from './HorseEval.js';
import {
  ALL_IN_EQUITY_ITERATIONS_HEADS_UP,
  holdemRangeEquity,
  holdemTopRange,
  rejamWidth,
} from './HorseHoldemTournamentAllInCall.js';
import {
  BASE_DECISION_TIME_MS,
  BASE_MODS,
  BASE_STYLE,
  buildSpot,
  cards,
} from './AHoldemTournamentAllInCallIsPriced.fixtures.js';
import type { SeatPlayer } from '../types.js';

const OPTION = 'holdemTournamentHeadsUpOpenItWouldFoldToAShoveIsNotRaisedSmall';
const BB = 100;
type Spot = { gs: HorseGameStateV2; player: SeatPlayer };
type Arm = true | false | 'absent' | 'yes' | 1;

const cardsOfClass = (cls: string): string =>
  cls.length === 2
    ? `${cls[0]}d${cls[1]}c`
    : cls[2] === 's'
      ? `${cls[0]}d${cls[1]}d`
      : `${cls[0]}d${cls[1]}c`;

/** Heads-up, the Horse (seat 1) on the button with nobody in yet, no ante (a heads-up Sit & Go has none). */
function spot(heroCards: string, heroBB: number, hisBB: number, extra: object = {}): Spot {
  const built = buildSpot({
    bb: BB,
    seats: [1, 2],
    dealer: 1,
    hero: 1,
    heroCards,
    stacks: { 1: heroBB * BB, 2: hisBB * BB },
    streets: { preflop: [] },
    playersLeft: 2,
    spotsPaid: 1,
    ...extra,
  });
  Object.assign(built.gs.tournament as unknown as Record<string, unknown>, {
    nearBubble: false,
    inMoney: false,
  });
  const out = structuredClone(built);
  const gs = out.gs as unknown as {
    ante?: number;
    bigBlindAnte?: boolean;
    pot: number;
    contestablePot?: number;
    pots?: Array<{ amount: number }>;
  };
  let dead = 0;
  for (const p of out.gs.players) {
    const d = p.deadInvested ?? 0;
    if (d > 0) {
      p.stack += d;
      p.totalInvested -= d;
      p.deadInvested = 0;
      dead += d;
    }
  }
  const mine = out.player.deadInvested ?? 0;
  if (mine > 0) {
    out.player.stack += mine;
    out.player.totalInvested -= mine;
    out.player.deadInvested = 0;
  }
  gs.pot -= dead;
  if (typeof gs.contestablePot === 'number') gs.contestablePot -= dead;
  if (gs.pots?.[0]) gs.pots[0].amount -= dead;
  gs.ante = 0;
  gs.bigBlindAnte = false;
  return out;
}

interface Answer {
  action: string;
  amount: number | null;
  /** id -> value of the decision's own ledger (jam, call, fold, and the baseline raise) */
  jam: number | null;
  limp: number | null;
  fold: number | null;
  raise: number | null;
  best: string | null;
}
function ask(s: Spot, arm: Arm): Answer {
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
  const ledger = d.tournamentUtility;
  const value = (id: string): number | null =>
    ledger?.candidates.find((c) => c.id === id)?.combinedUtility ?? null;
  const baseline =
    ledger && ledger.baselineAction === 'raise'
      ? (ledger.candidates.find((c) => c.action === 'raise' && c.amount === ledger.baselineAmount)
          ?.combinedUtility ?? null)
      : null;
  const three = (ledger?.candidates ?? [])
    .filter((c) => c.id === 'jam' || c.id === 'call' || c.id === 'fold')
    .slice()
    .sort((a, b) =>
      Math.abs(b.combinedUtility - a.combinedUtility) > 1e-10
        ? b.combinedUtility - a.combinedUtility
        : b.chipEv - a.chipEv
    );
  return {
    action: d.action,
    amount: typeof d.amount === 'number' ? d.amount : null,
    jam: value('jam'),
    limp: value('call'),
    fold: value('fold'),
    raise: baseline,
    best: three[0] ? (three[0].id === 'jam' ? 'all_in' : three[0].id) : null,
  };
}
/**
 * What was played. The engine's wager rules write a covering stack's all-in as a raise to the stack in play (no chip
 * above the opponent's stack can go in), so a raise to the whole stack in play or more IS the all-in.
 */
function played(a: Answer, inPlay: number): string {
  if (a.action === 'all_in') return 'all_in';
  if (a.action === 'raise' && a.amount !== null && a.amount >= inPlay - 1e-9) return 'all_in';
  return a.action;
}
/** The Horse's cards fold to a shove of `inPlay` chips over its raise to `raiseTo` at the base all-in price. */
function foldsToAShove(heroCards: string, raiseTo: number, inPlay: number): boolean {
  const cs = cards(heroCards);
  const eq = holdemRangeEquity(
    cs,
    [],
    [holdemTopRange(rejamWidth(inPlay / BB))],
    0x4855_4f50,
    ALL_IN_EQUITY_ITERATIONS_HEADS_UP
  );
  if (eq === null) return false;
  const call = inPlay - raiseTo;
  return eq * (raiseTo + inPlay) - (1 - eq) * call <= 0;
}

const WEAK = ['K3s', 'A3o', 'Q4s', '98o', 'T7o', 'J5s', 'Q6o', 'K7o', '86s', 'J8o', 'T8s', 'K2o'];
const DEPTHS: Array<[number, number]> = [
  [30, 7],
  [31, 9],
  [28, 11],
  [27, 12.5],
  [25, 14],
];

describe('heads-up, an open the Horse would fold to a shove is not raised small where the all-in is valued at least as high', () => {
  it('at the node the small raise gives way by the decision own values; RED without the option', () => {
    let replaced = 0;
    let keptOnValue = 0;
    for (const [mine, his] of DEPTHS)
      for (const cls of WEAK) {
        const s = spot(cardsOfClass(cls), mine, his);
        const off = ask(s, 'absent');
        const on = ask(s, true);
        const label = `${cls} ${mine} v ${his}`;
        if (off.action !== 'raise') {
          // 2. only a small raise is ever replaced
          expect(on.action, label).toBe(off.action);
          expect(on.amount, label).toBe(off.amount);
          continue;
        }
        const node =
          off.amount !== null &&
          off.jam !== null &&
          off.raise !== null &&
          foldsToAShove(cardsOfClass(cls), off.amount, his * BB);
        if (node && off.jam! >= off.raise!) {
          expect(played(on, his * BB), label).toBe(off.best);
          expect(played(on, his * BB), label).not.toBe('raise');
          replaced++;
        } else {
          expect(on.action, label).toBe('raise');
          expect(on.amount, label).toBe(off.amount);
          if (node) keptOnValue++;
        }
        for (const arm of [false, 'yes', 1] as const) {
          const a = ask(s, arm);
          expect(a.action, label).toBe(off.action);
          expect(a.amount, label).toBe(off.amount);
        }
      }
    console.info(`[${OPTION}] replaced ${replaced}, kept on value ${keptOnValue}`);
    // not vacuous: the fault exists in this build (small raises at the node) and the option removes some
    expect(replaced).toBeGreaterThanOrEqual(3);
  }, 600_000);

  it('a fold never becomes an all-in: every answer that is not a small raise without the option is the same with it', () => {
    let seen = 0;
    for (const [mine, his] of DEPTHS)
      for (const cls of ['72o', '83o', '94o', '32o', 'T2o', '62o']) {
        const s = spot(cardsOfClass(cls), mine, his);
        const off = ask(s, 'absent');
        if (off.action === 'raise') continue;
        seen++;
        const on = ask(s, true);
        expect(on.action, `${cls} ${mine} v ${his}`).toBe(off.action);
        expect(on.amount, `${cls} ${mine} v ${his}`).toBe(off.amount);
      }
    expect(seen).toBeGreaterThanOrEqual(1);
  }, 600_000);

  it('a hand that calls the shove keeps its raise', () => {
    for (const cls of ['AA', 'KK', 'AKs', 'QQ']) {
      const s = spot(cardsOfClass(cls), 30, 10);
      const off = ask(s, 'absent');
      const on = ask(s, true);
      expect(on.action, cls).toBe(off.action);
      expect(on.amount, cls).toBe(off.amount);
    }
  }, 600_000);

  it('it stands aside: a satellite, a third player left, above the line, All-In-Or-Fold, the Horse the short stack', () => {
    expect(HU_OPEN_NOT_RAISED_SMALL_MAX_BB).toBe(15);
    for (const cls of ['K3s', 'A3o', 'Q4s', 'T7o']) {
      const satellite = spot(cardsOfClass(cls), 30, 10);
      Object.assign(satellite.gs.tournament as unknown as Record<string, unknown>, {
        satellite: true,
        satelliteSeats: 1,
      });
      const threeLeft = spot(cardsOfClass(cls), 30, 10);
      Object.assign(threeLeft.gs.tournament as unknown as Record<string, unknown>, {
        playersLeft: 3,
      });
      const others: Array<[string, Spot]> = [
        ['satellite', satellite],
        ['three left', threeLeft],
        ['16 bb in play', spot(cardsOfClass(cls), 30, 16)],
        ['20 bb in play', spot(cardsOfClass(cls), 30, 20)],
        ['all-in-or-fold', spot(cardsOfClass(cls), 30, 10, { aof: true })],
        ['the Horse short', spot(cardsOfClass(cls), 10, 30)],
      ];
      for (const [name, s] of others) {
        const off = ask(s, 'absent');
        const on = ask(s, true);
        expect(on.action, `${cls} ${name}`).toBe(off.action);
        expect(on.amount, `${cls} ${name}`).toBe(off.amount);
      }
    }
  }, 600_000);

  it('reads nobody: a Horse and a person in the other seat are answered the same; the answer repeats', () => {
    for (const cls of ['K3s', 'A3o', 'T7o']) {
      const s = spot(cardsOfClass(cls), 30, 10);
      const person = structuredClone(s);
      for (const p of person.gs.players)
        if (p.seat === 2) {
          (p as { is_horse?: boolean }).is_horse = false;
        }
      (person.gs as unknown as { humanUserIds: string[] }).humanUserIds = [
        person.gs.players.find((p) => p.seat === 2)!.user_id,
      ];
      const off = ask(s, 'absent');
      const on = ask(s, true);
      const offPerson = ask(person, 'absent');
      const onPerson = ask(person, true);
      // the option's own effect is the same whoever sits there (the engine's other reads are not this law's)
      expect(onPerson.action !== offPerson.action, cls).toBe(on.action !== off.action);
      if (on.action !== off.action && offPerson.action === off.action)
        expect(onPerson.action, cls).toBe(on.action);
      const again = ask(s, true);
      expect(again.action, cls).toBe(on.action);
      expect(again.amount, cls).toBe(on.amount);
    }
  }, 600_000);
});
