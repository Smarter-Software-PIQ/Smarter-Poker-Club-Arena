/**
 * LAW: A FREQUENT JAMMER IS PRICED ON HIS OWN JAM RATE (option holdemTournamentAFrequentJammerIsPricedOnHisOwnJamRate,
 * default OFF; PLO/NLH lane worker maniacjam28, 2026-12-27;
 * docs/horse-root-causes.d/a-player-who-moves-all-in-every-hand-was-priced-like-everyone-else.md).
 *
 * The owner's complaint of 2026-12-27: a person moved all in on every button and over every raise of a heads-up Sit &
 * Go, and the Horse kept raising small and folding. Nothing counted how often THAT player moves all in.
 *
 * What holds:
 *   1. the record (HorseOpponentJamRate, shared by every game): the increments of the complaint's own hand shapes;
 *      it reaches a decision through the real producer (HorseMind.observeHandComplete -> HorseMind.jamRecordOf);
 *   2. the read: nothing counted is no read; ONE counted raise is a read (no hand floor a short match cannot reach);
 *      three of three does not flip it to "any two cards"; a raise under half the depth does not count; every chance
 *      counts; only the side asked for is returned;
 *   3. the decision, each with its RED arm (no option; no record; a record of crumbs only): (a) the opener's fold to
 *      his re-jam and the big blind's fold to his open jam become calls and nothing else changes; (b) first in, a
 *      raise the Horse would fold to his re-jam becomes the jam or the fold, and a hand that calls the re-jam keeps
 *      its raise;
 *   4. off, absent and a truthy non-boolean are the same; a third player, an All-In-Or-Fold table and a deep stack
 *      decide exactly as before; nobody's identity is read; the same request gives the same answer.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { HorseLogic, type HorseGameStateV2 } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { seedFastRandom } from './HorseEval.js';
import { HOLDEM_CLASSES } from './HorseHoldemTournamentAllInCall.js';
import {
  BASE_DECISION_TIME_MS,
  BASE_MODS,
  BASE_STYLE,
  buildSpot,
  type Act,
} from './AHoldemTournamentAllInCallIsPriced.fixtures.js';
import {
  JAM_DEPTH_SHARE,
  JAM_RATE_PRIOR_CHANCES,
  emptyJamCounters,
  jamBandStart,
  jamCallRateRead,
  jamHandIncrements,
  jamRateRead,
  jamSizeBand,
  raiseRateRead,
  type JamHandAction,
  type OpponentJamCounters,
} from './HorseOpponentJamRate.js';
import {
  JAM_RATE_MAX_BB,
  OPPONENT_JAM_RATE_OPTION,
  jamRateOpenPrice,
} from './HorseHoldemTournamentOpponentJamRate.js';
import type { Card, SeatPlayer } from '../types.js';

const H = '00000000-0000-4000-8066-000000000001';
const V = '00000000-0000-4000-8066-000000000002';
const BB = 100;
const post = (userId: string, action: 'sb' | 'bb', amount: number): JamHandAction => ({
  userId,
  action,
  amount,
  stage: 'preflop',
  origin: 'forced',
});
const act = (userId: string, action: string, amount = 0): JamHandAction => ({
  userId,
  action,
  amount,
  stage: 'preflop',
  origin: 'player',
});
/** He is on the button and moves all in first in for `bbs` big blinds; the Horse folds. */
const openJamHand = (bbs: number): JamHandAction[] => [
  post(V, 'sb', BB / 2),
  post(H, 'bb', BB),
  act(V, 'all_in', bbs * BB),
  act(H, 'fold'),
];
/** The Horse opens to 2.2 bb on the button; he moves all in over it for `bbs`; the Horse folds. */
const reJamHand = (bbs: number): JamHandAction[] => [
  post(H, 'sb', BB / 2),
  post(V, 'bb', BB),
  act(H, 'raise', 220),
  act(V, 'all_in', bbs * BB),
  act(H, 'fold'),
];
/** The Horse opens; he re-raises to `bbs` without being all in; the Horse folds. */
const reRaiseHand = (bbs: number): JamHandAction[] => [
  post(H, 'sb', BB / 2),
  post(V, 'bb', BB),
  act(H, 'raise', 220),
  act(V, 'raise', bbs * BB),
  act(H, 'fold'),
];
/** The Horse opens; he folds. */
const foldToOpenHand = (): JamHandAction[] => [
  post(H, 'sb', BB / 2),
  post(V, 'bb', BB),
  act(H, 'raise', 220),
  act(V, 'fold'),
];
/** The Horse moves all in first in for `bbs`; he calls or folds. */
const facesJamHand = (bbs: number, calls: boolean): JamHandAction[] => [
  post(H, 'sb', BB / 2),
  post(V, 'bb', BB),
  act(H, 'all_in', bbs * BB),
  act(V, calls ? 'call' : 'fold', calls ? bbs * BB : 0),
];

let handNo = 0;
/** The real producer: a completed hand learned by the mind under the heads-up hold'em scope. */
function learn(hands: readonly JamHandAction[][]): void {
  for (const actions of hands)
    HorseMind.observeHandComplete(`law-table:${++handNo}`, actions as never, BB, null, 'holdem:hu');
}
function recordOf(hands: readonly JamHandAction[][]): OpponentJamCounters | null {
  HorseMind.reset();
  learn(hands);
  HorseMind.setDecisionScope('holdem:hu', 'nlh', 'tournament');
  try {
    return HorseMind.jamRecordOf(V);
  } finally {
    HorseMind.setDecisionScope(null);
  }
}
const times = <T>(n: number, f: () => T): T[] => Array.from({ length: n }, f);

afterEach(() => HorseMind.reset());

describe('the record', () => {
  it('counts the first voluntary preflop action of each player, from public actions', () => {
    const jam = jamHandIncrements(openJamHand(20), BB);
    expect(jam.get(V)!.open).toBe(1);
    expect(jam.get(V)!.openRaises).toBe(1);
    expect(jam.get(V)!.openJams[jamSizeBand(20)]).toBe(1);
    expect(jam.get(V)!.openRaiseSizes[jamSizeBand(20)]).toBe(1);
    // the Horse faced an all-in and folded: a chance to call, not a call
    expect(jam.get(H)!.facedJam[jamSizeBand(20)]).toBe(1);
    expect(jam.get(H)!.jamCalls.reduce((a, b) => a + b, 0)).toBe(0);
    const re = jamHandIncrements(reJamHand(12), BB);
    expect(re.get(V)!.faced).toBe(1);
    expect(re.get(V)!.reRaises).toBe(1);
    expect(re.get(V)!.reJams[jamSizeBand(12)]).toBe(1);
    expect(re.get(V)!.open).toBe(0);
    // the opener's later fold is not his first action: one row a player a hand
    expect(re.get(H)!.open).toBe(1);
    expect(re.get(H)!.openRaises).toBe(1);
    expect(re.get(H)!.facedJam.reduce((a, b) => a + b, 0)).toBe(0);
    const rr = jamHandIncrements(reRaiseHand(7.3), BB).get(V)!;
    expect(rr.reRaises).toBe(1);
    expect(rr.reRaiseSizes[jamSizeBand(7.3)]).toBe(1);
    expect(rr.reJams.reduce((a, b) => a + b, 0)).toBe(0);
    expect(jamHandIncrements(foldToOpenHand(), BB).get(V)!).toMatchObject({
      faced: 1,
      reRaises: 0,
    });
    const called = jamHandIncrements(facesJamHand(10, true), BB).get(V)!;
    expect(called.facedJam[jamSizeBand(10)]).toBe(1);
    expect(called.jamCalls[jamSizeBand(10)]).toBe(1);
    // forced posts, other streets, a hand with no big blind: nothing
    expect(jamHandIncrements([post(V, 'sb', 50), post(H, 'bb', 100)], BB).size).toBe(0);
    expect(jamHandIncrements([{ ...act(V, 'all_in', 900), stage: 'flop' }], BB).size).toBe(0);
    expect(jamHandIncrements(openJamHand(20), 0).size).toBe(0);
    expect(jamHandIncrements(null, BB).size).toBe(0);
  });

  it('reaches a decision through the real producer, in the scope of the hand, and only there', () => {
    const r = recordOf([...times(3, () => openJamHand(20)), reJamHand(12), foldToOpenHand()])!;
    expect(r.open).toBe(3);
    expect(r.openJams[jamSizeBand(20)]).toBe(3);
    expect(r.faced).toBe(2);
    expect(r.reJams[jamSizeBand(12)]).toBe(1);
    // the same hand observed twice is one hand; a copy is returned
    HorseMind.reset();
    HorseMind.observeHandComplete(
      'law-table:same',
      openJamHand(20) as never,
      BB,
      null,
      'holdem:hu'
    );
    HorseMind.observeHandComplete(
      'law-table:same',
      openJamHand(20) as never,
      BB,
      null,
      'holdem:hu'
    );
    HorseMind.setDecisionScope('holdem:hu', 'nlh', 'tournament');
    const once = HorseMind.jamRecordOf(V)!;
    expect(once.open).toBe(1);
    once.open = 99;
    expect(HorseMind.jamRecordOf(V)!.open).toBe(1);
    // another table size is another record; no scope, no record; an unknown player, no record
    HorseMind.setDecisionScope('holdem:full', 'nlh', 'tournament');
    expect(HorseMind.jamRecordOf(V)).toBeNull();
    HorseMind.setDecisionScope(null);
    expect(HorseMind.jamRecordOf(V)).toBeNull();
    // a sandbox keeps its own record and gives the live one back
    const box = HorseMind.createSandbox();
    HorseMind.runInSandbox(box, () => {
      learn([reJamHand(12)]);
      HorseMind.setDecisionScope('holdem:hu', 'nlh', 'tournament');
      expect(HorseMind.jamRecordOf(V)!.open).toBe(0);
      expect(HorseMind.jamRecordOf(V)!.faced).toBe(1);
    });
    HorseMind.setDecisionScope('holdem:hu', 'nlh', 'tournament');
    expect(HorseMind.jamRecordOf(V)!.open).toBe(1);
    expect(HorseMind.jamRecordOf(V)!.faced).toBe(0);
    HorseMind.setDecisionScope(null);
  });
});

describe('the read', () => {
  const W0 = 0.15;
  it('has no hand floor: nothing counted is no read, ONE counted raise is a read', () => {
    expect(jamRateRead(emptyJamCounters(), 'rejam', 12, W0)).toBeNull();
    expect(jamRateRead(recordOf([foldToOpenHand(), foldToOpenHand()]), 'rejam', 12, W0)).toBeNull();
    const one = jamRateRead(recordOf([reJamHand(12)]), 'rejam', 12, W0)!;
    expect(one.counted).toBe(1);
    expect(one.chances).toBe(1);
    expect(JAM_RATE_PRIOR_CHANCES).toBe(6);
    expect(one.rate).toBeCloseTo((1 + 6 * W0) / (1 + 6), 12);
    expect(one.rate).toBeGreaterThan(W0);
  });
  it('two or three raises do not flip it; more evidence moves it further; a chance without a raise pulls it back', () => {
    const three = jamRateRead(recordOf(times(3, () => reJamHand(12))), 'rejam', 12, W0)!;
    expect(three.rate).toBeCloseTo((3 + 6 * W0) / 9, 12);
    expect(three.rate).toBeLessThan(0.5);
    const nine = jamRateRead(recordOf(times(9, () => reJamHand(12))), 'rejam', 12, W0)!;
    expect(nine.rate).toBeGreaterThan(three.rate);
    expect(nine.rate).toBeLessThan(1);
    const mixed = jamRateRead(
      recordOf([...times(3, () => reJamHand(12)), ...times(6, foldToOpenHand)]),
      'rejam',
      12,
      W0
    )!;
    expect(mixed.chances).toBe(9);
    expect(mixed.rate).toBeLessThan(three.rate);
    // a player who does it LESS than assumed is no read on the default side, and is one on the other
    const rare = recordOf([reJamHand(12), ...times(30, foldToOpenHand)]);
    expect(jamRateRead(rare, 'rejam', 12, W0)).toBeNull();
    expect(jamRateRead(rare, 'rejam', 12, W0, { direction: 'below' })!.rate).toBeLessThan(W0);
    // a game's own prior strength is honoured
    expect(
      jamRateRead(recordOf([reJamHand(12)]), 'rejam', 12, W0, { priorChances: 28.5 })!.rate
    ).toBeCloseTo((1 + 28.5 * W0) / 29.5, 12);
  });
  it('a raise under half the depth does not count; a raise to half the stacks in play does, all in or not', () => {
    expect(JAM_DEPTH_SHARE).toBe(0.5);
    const crumbs = recordOf(times(6, () => reJamHand(4)));
    expect(jamRateRead(crumbs, 'rejam', 20, W0)).toBeNull();
    expect(jamRateRead(crumbs, 'rejam', 6, W0)).not.toBeNull();
    // the complaint's first re-raise: to 7.3 bb of 20, not all in; it counts at 12.5 bb, not at 20
    const big = recordOf([reRaiseHand(7.3)]);
    expect(jamBandStart(jamSizeBand(7.3))).toBeGreaterThanOrEqual(0.5 * 12.5);
    expect(jamRateRead(big, 'rejam', 12.5, W0)!.counted).toBe(1);
    expect(jamRateRead(big, 'rejam', 20, W0)).toBeNull();
    // the raise rate of any size reads it at any depth (the pot-limit games' read)
    expect(raiseRateRead(big, 'reraise', W0)!.rate).toBeCloseTo((1 + 6 * W0) / 7, 12);
    expect(raiseRateRead(recordOf([foldToOpenHand()]), 'reraise', W0)).toBeNull();
    expect(raiseRateRead(recordOf([openJamHand(20)]), 'open', 0.4)!.counted).toBe(1);
  });
  it('the call rate reads all-ins of this depth or more, and only a caller who folds more than assumed', () => {
    const folder = recordOf(times(6, () => facesJamHand(12, false)));
    const read = jamCallRateRead(folder, 12, 0.25)!;
    expect(read.chances).toBe(6);
    expect(read.counted).toBe(0);
    expect(read.rate).toBeCloseTo((6 * 0.25) / 12, 12);
    expect(jamCallRateRead(folder, 40, 0.25)).toBeNull();
    expect(jamCallRateRead(recordOf(times(6, () => facesJamHand(12, true))), 12, 0.25)).toBeNull();
    for (const bad of [0, 1, Number.NaN, -0.2]) {
      expect(jamRateRead(recordOf([reJamHand(12)]), 'rejam', 12, bad)).toBeNull();
      expect(jamCallRateRead(folder, 12, bad)).toBeNull();
    }
    expect(jamRateRead(null, 'open', 12, W0)).toBeNull();
    expect(jamRateRead(recordOf([reJamHand(12)]), 'rejam', 0, W0)).toBeNull();
  });
});

describe('the first-in price', () => {
  const SUIT: Record<string, Card['suit']> = {
    c: 'clubs',
    d: 'diamonds',
    h: 'hearts',
    s: 'spades',
  };
  const cards = (t: string): Card[] =>
    [t.slice(0, 2), t.slice(2, 4)].map((c) => ({ rank: c[0], suit: SUIT[c[1]!] }) as Card);
  const base = {
    hero: cards('9d8c'),
    pot: 150,
    posted: 50,
    raiseTo: 220,
    effective: 1500,
    dead: 0,
    bubbleFactor: 1,
    callRate: 0.25,
    callRateIsHis: false,
  };
  it('values the raise at its best case and changes it only where that case is beaten', () => {
    // he re-jams 10% of the time: the raise is kept
    const rare = jamRateOpenPrice({
      ...base,
      standing: 'raise',
      rejamRate: 0.1,
      callsTheRejam: false,
    });
    expect(rare.raiseBestEv).toBeCloseTo(0.9 * 150 - 0.1 * 170, 9);
    expect(rare.verdict).toBe('keep');
    // he re-jams 70%: the best case of the raise loses; it becomes the jam where the jam wins, else the fold
    const often = jamRateOpenPrice({
      ...base,
      standing: 'raise',
      rejamRate: 0.7,
      callsTheRejam: false,
    });
    expect(often.raiseBestEv).toBeCloseTo(0.3 * 150 - 0.7 * 170, 9);
    expect(often.raiseBestEv!).toBeLessThan(0);
    expect(often.verdict).toBe(often.jamEv! > 0 ? 'jam' : 'fold');
    const junk = jamRateOpenPrice({
      ...base,
      hero: cards('7d2c'),
      callRate: 0.9,
      standing: 'raise',
      rejamRate: 0.7,
      callsTheRejam: false,
    });
    expect(junk.jamEv!).toBeLessThan(0);
    expect(junk.verdict).toBe('fold');
    // a hand that calls his re-jam is not raising to fold: kept; no read of his re-jams: kept
    for (const kept of [
      { rejamRate: 0.7, callsTheRejam: true },
      { rejamRate: null, callsTheRejam: false },
    ])
      expect(jamRateOpenPrice({ ...base, standing: 'raise', ...kept }).verdict).toBe('keep');
    // prize pressure makes the jam worth less
    const pressed = jamRateOpenPrice({
      ...base,
      bubbleFactor: 1.6,
      standing: 'raise',
      rejamRate: 0.7,
      callsTheRejam: false,
    });
    expect(pressed.jamEv!).toBeLessThan(often.jamEv!);
  });
  it('turns a fold into the jam only on his own record of folding to all-ins', () => {
    const args = { ...base, standing: 'fold' as const, rejamRate: null, callsTheRejam: false };
    const his = jamRateOpenPrice({ ...args, callRate: 0.1, callRateIsHis: true });
    expect(his.jamEv!).toBeGreaterThan(0);
    expect(his.verdict).toBe('jam');
    expect(jamRateOpenPrice({ ...args, callRate: 0.1, callRateIsHis: false }).verdict).toBe('keep');
  });
});

// ------------------------------------------------------------------------------------------------ the decision
type Arm = 'absent' | false | true | 'yes' | 1;
interface Spot {
  gs: HorseGameStateV2;
  player: SeatPlayer;
}
function fullRaises(gs: { actionHistory?: unknown }): void {
  for (const a of (gs.actionHistory ?? []) as Array<Record<string, unknown>>)
    a.isFullRaise = a.action === 'raise' || a.action === 'all_in';
}
const cardsOfClass = (cls: string): string =>
  cls.length === 2
    ? `${cls[0]}d${cls[1]}c`
    : cls.endsWith('s')
      ? `${cls[0]}d${cls[1]}d`
      : `${cls[0]}d${cls[1]}c`;
/**
 * Heads-up, 100 chip big blind, both stacks `bbs` big blinds. The Horse is seat 1, he is seat 2 (the ids of the
 * record above). `line`: 'rejam' the Horse opens to 220 on the button and he moves all in; 'openjam' he is on the
 * button and moves all in first in; 'firstin' the Horse is on the button with nobody in yet.
 */
function spot(
  heroCards: string,
  bbs: number,
  line: 'rejam' | 'openjam' | 'firstin',
  extra: object = {}
): Spot {
  const preflop: readonly Act[] =
    line === 'rejam'
      ? [
          [1, 'raise', 220],
          [2, 'all_in', 0],
        ]
      : line === 'openjam'
        ? [[2, 'all_in', 0]]
        : [];
  const { gs, player } = buildSpot({
    bb: BB,
    seats: [1, 2],
    dealer: line === 'openjam' ? 2 : 1,
    hero: 1,
    heroCards,
    stacks: { 1: bbs * BB, 2: bbs * BB },
    streets: { preflop },
    playersLeft: 2,
    spotsPaid: 1,
    ...extra,
  });
  Object.assign(gs.tournament as unknown as Record<string, unknown>, {
    nearBubble: false,
    inMoney: false,
  });
  fullRaises(gs);
  expect(player.user_id).toBe(H);
  expect(gs.players.find((p) => p.seat === 2)!.user_id).toBe(V);
  return { gs, player };
}
/** The same spot with no ante: the heads-up Sit & Go of the complaint has none. */
function noAnte(s: Spot): Spot {
  const out = structuredClone(s);
  const gs = out.gs as unknown as { ante?: number; bigBlindAnte?: boolean; pot: number };
  for (const p of [...out.gs.players, out.player]) {
    const dead = p.deadInvested ?? 0;
    if (dead > 0) {
      p.stack += dead;
      p.totalInvested -= dead;
      p.deadInvested = 0;
      if (p !== out.player) gs.pot -= dead;
    }
  }
  gs.ante = 0;
  gs.bigBlindAnte = false;
  return out;
}
function ask(s: Spot, arm: Arm, memory: readonly JamHandAction[][] | null, seed = 7): string {
  HorseMind.reset();
  if (memory) learn(memory);
  seedFastRandom(seed);
  const d = HorseLogic.decide(
    structuredClone(s.player),
    structuredClone(s.gs),
    BASE_STYLE as never,
    BASE_MODS as never,
    {
      decisionTimeMs: BASE_DECISION_TIME_MS,
      telemetry: true,
      holdemTournamentAllInCallIsPriced: true,
      holdemManiacSampleGate: true,
      ...(arm === 'absent' ? {} : { [OPPONENT_JAM_RATE_OPTION]: arm }),
    } as never
  ) as unknown as { action: string };
  return d.action;
}
const calls = (a: string) => a === 'call' || a === 'all_in';
/** The complaint's opponent: every button an all-in, every raise answered by an all-in, at `bbs`. */
const maniac = (bbs: number, n = 6): JamHandAction[][] => [
  ...times(n, () => openJamHand(bbs)),
  ...times(n, () => reJamHand(bbs)),
];
const CLASSES = ['A3o', 'K8o', 'Q9s', 'J9s', 'A7o', '44', 'K5s', 'T9o', '98o', 'Q4s', '72o', '83o'];

describe('the decision', () => {
  it('names the option', () => {
    expect(OPPONENT_JAM_RATE_OPTION).toBe('holdemTournamentAFrequentJammerIsPricedOnHisOwnJamRate');
    expect(JAM_RATE_MAX_BB).toBe(25);
  });

  for (const line of ['rejam', 'openjam'] as const)
    it(`(a) ${line}: RED without the option, the record or a jam that counts; GREEN calls are added and nothing else changes`, () => {
      let added = 0;
      for (const cls of CLASSES) {
        const s = spot(cardsOfClass(cls), 13, line);
        const before = ask(s, 'absent', maniac(13));
        const after = ask(s, true, maniac(13));
        // only ever a fold into a call
        if (after !== before) {
          expect(before, cls).toBe('fold');
          expect(calls(after), cls).toBe(true);
          added++;
          // RED: no record; a record of 3 bb crumbs only; a player who never did it
          expect(ask(s, true, null), cls).toBe('fold');
          expect(ask(s, true, maniac(3)), cls).toBe('fold');
          expect(ask(s, true, times(12, foldToOpenHand)), cls).toBe('fold');
        }
        // off, false and a truthy non-boolean are the absent option
        for (const arm of [false, 'yes', 1] as const)
          expect(ask(s, arm, maniac(13)), cls).toBe(before);
      }
      expect(added, line).toBeGreaterThan(0);
      // junk still folds to him: the price is asked, not a rule
      expect(ask(spot('7d2c', 13, line), true, maniac(13))).toBe('fold');
      expect(ask(spot('8d3c', 13, line), true, maniac(13))).toBe('fold');
    });

  it('(b) first in: a raise the Horse would fold to his re-jam becomes the fold or the jam; RED without the option or the record', () => {
    // six re-jams of six raises: (6 + 6 x 0.123) / 12 = 0.56 of his answers to a raise are all-ins
    const sixOfSix = times(6, () => reJamHand(16));
    let changed = 0;
    for (const cls of ['T7o', '98o', 'J5s', 'Q4o', '86s', '54s', 'A3o', 'K8o', 'AA', 'KK', 'AKs']) {
      const s = noAnte(spot(cardsOfClass(cls), 16, 'firstin'));
      const before = ask(s, 'absent', sixOfSix);
      const after = ask(s, true, sixOfSix);
      if (after !== before) {
        expect(before, cls).toBe('raise');
        expect(['all_in', 'fold'], cls).toContain(after);
        changed++;
        // RED: no record; 4 bb crumbs only; two of two (two or three raises do not flip it)
        expect(ask(s, true, null), cls).toBe(before);
        expect(
          ask(
            s,
            true,
            times(6, () => reJamHand(4))
          ),
          cls
        ).toBe(before);
        expect(
          ask(
            s,
            true,
            times(2, () => reJamHand(16))
          ),
          cls
        ).toBe(before);
      }
      for (const arm of [false, 'yes', 1] as const) expect(ask(s, arm, sixOfSix), cls).toBe(before);
    }
    expect(changed).toBeGreaterThanOrEqual(4);
    // hands that call his re-jam keep their raise: they are not raising to fold
    for (const cls of ['AA', 'KK', 'AKs']) {
      const s = noAnte(spot(cardsOfClass(cls), 16, 'firstin'));
      expect(ask(s, true, sixOfSix), cls).toBe(ask(s, 'absent', sixOfSix));
      expect(ask(s, true, sixOfSix), cls).toBe('raise');
    }
  });

  it('another node decides exactly as before: a third player, All-In-Or-Fold, a deep stack', () => {
    for (const cls of ['A3o', 'K8o', 'Q9s']) {
      const three = buildSpot({
        bb: BB,
        seats: [1, 2, 3],
        dealer: 1,
        hero: 1,
        heroCards: cardsOfClass(cls),
        stacks: { 1: 1300, 2: 1300, 3: 1300 },
        streets: {
          preflop: [
            [1, 'raise', 220],
            [2, 'all_in', 0],
            [3, 'call', 0],
          ],
        },
        playersLeft: 3,
        spotsPaid: 1,
      });
      fullRaises(three.gs);
      const others: Spot[] = [
        three,
        spot(cardsOfClass(cls), 13, 'rejam', { aof: true }),
        spot(cardsOfClass(cls), 60, 'rejam'),
      ];
      for (const s of others)
        expect(ask(s, true, maniac(13)), cls).toBe(ask(s, 'absent', maniac(13)));
    }
  });

  it('reads nobody: a Horse and a person with the same public record are answered the same; the answer repeats', () => {
    for (const cls of ['A3o', 'K8o', 'T9o']) {
      const s = spot(cardsOfClass(cls), 13, 'rejam');
      const person = structuredClone(s);
      for (const p of person.gs.players)
        if (p.user_id === V) (p as { is_horse?: boolean }).is_horse = false;
      const a = ask(s, true, maniac(13));
      expect(ask(person, true, maniac(13)), cls).toBe(a);
      expect(ask(s, true, maniac(13)), cls).toBe(a);
    }
    expect(HOLDEM_CLASSES.length).toBe(169);
  });
});
