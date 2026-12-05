/**
 * LAW: A PLO5 TWO-BOARD BOMB-POT WAGER IS PRICED AGAINST ITS CONTENDERS, NEVER ROLLED (PLO-OWNER lead-14 worker
 * BOMBPOT 2026-12-03, omahaBombPotFacingBetIsPriced, default OFF, read `=== true`).
 *
 * The owner's hand (#61913728, a timed PLO5 bomb pot on two boards): the seat-4 Horse folded the nut flush draw on
 * board one with a wrap and a flush draw on board two to a pot bet (62% heads-up, 51% three-way against a 33% price),
 * because the V38 verdict took its equity against every live opponent, the three still to act included, and priced it
 * against a heads-up pot; and the river raise was a V36 coin flip after a "lock" read against the whole dealt range.
 *
 * The laws, on the real recorded nodes of that hand (public state and the deciding Horses' own cards only; the fast
 * look and the second look): on, the seat-4 flop fold is priced into a continue and the river answer is never a fold
 * nor a V36/V86 roll; every change carries the option's receipts and the per-hand receipt; off or false nothing
 * changes and the receipts never fire; outside the scope (PLO4, one board, no bomb pot) on equals off; the price is
 * deterministic given the sampler's stream and leaves that stream where it found it.
 *
 * v2 (BOMBPOT2 2026-12-04): the price is the node's own (seeded from the node, cached per node: the same whatever the
 * stream); the bettor is read from people's measured bomb-pot betting (street, size, raise); a raise needs the
 * equity against the raising range; the sampler without its extras is the read it always was.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { HorseMind } from './HorseMind.js';
import {
  replayAt,
  replayProfiles,
  stateAt,
  type ComplaintFixture,
} from './HorseComplaintReplay.js';
import {
  BOMB_POT_PEOPLE_BET,
  BOMB_POT_PEOPLE_RAISE,
  bombPotBettorRead,
  bombPotFacingBetPrice,
  bombPotPricedInScope,
  bombPotPricedKind,
  clearBombPotPriceCache,
} from './HorseOmahaBombPotFacingBetPriced.js';
import {
  fastRandom,
  omahaStrongDrawShape,
  seedFastRandom,
  simulateCorrelatedMultiBoardEquity,
  strongDrawShapeForGate,
  variantInfo,
} from './HorseEval.js';
import type { Card } from '../types.js';
import FIXTURE from './anOmahaBombPotFacingBetIsPriced.fixture.json';

const FX = FIXTURE as unknown as ComplaintFixture;
const OPTION = 'omahaBombPotFacingBetIsPriced';
const SEEDS = [1, 7, 42, 99, 2026];
const LOOKS = { fast: {}, second: { deepEquity: 6 } } as const;
const node = (ord: number) => FX.actions.find((a) => a.ord === ord)!;
const prof = () => replayProfiles('cash').find((p) => p.live)!;
const run = (ord: number, opts: Record<string, unknown>, st = stateAt(FX, node(ord))) =>
  replayAt(st, prof(), SEEDS, opts);
const optionReceipts = (r: { receipts: Record<string, number> }) =>
  Object.keys(r.receipts).filter((k) => k.startsWith('omaha_bomb_pot_priced_'));

describe('LAW: a PLO5 two-board bomb-pot wager is priced against its contenders, never rolled', () => {
  afterEach(() => HorseMind.reset());

  it('the fixture is the owner hand: a PLO5 bomb pot on two boards, the nodes face a wager', () => {
    expect(FX.handId).toBe('11f6c841-eda2-441b-a0ff-d56515bc77c5');
    for (const ord of [12, 20]) {
      const st = stateAt(FX, node(ord));
      expect(st.pn.bombPot).toBe(true);
      expect(st.pn.boards?.length).toBe(2);
      expect(st.pn.toCall).toBeGreaterThan(0);
      expect(bombPotPricedInScope(st.hero, st.gs as never, true, false)).toBe(true);
    }
  });

  for (const [look, extra] of Object.entries(LOOKS))
    it(`on (${look} look): the seat-4 flop fold is priced into a continue; the river is never a fold`, () => {
      const off = run(12, { ...extra });
      const on = run(12, { ...extra, [OPTION]: true });
      // The ruled action OFF is a fold (main 755a7b67 moved one stream of five off the fold; the law is about ON).
      expect(off.kinds.fold ?? 0).toBeGreaterThan(0);
      expect(on.kinds.fold ?? 0).toBe(0);
      expect(optionReceipts(on).length).toBeGreaterThan(0);
      const river = run(20, { ...extra, [OPTION]: true });
      expect(river.kinds.fold ?? 0).toBe(0);
      expect(optionReceipts(river).length).toBeGreaterThan(0);
    }, 120_000);

  it('on: in scope the V36 freeroll raise and the V86 hash raise never roll', () => {
    for (const ord of [12, 20]) {
      const on = run(ord, { [OPTION]: true });
      expect(on.receipts.v36_freeroll_raise ?? 0).toBe(0);
      expect(on.receipts.v36_freeroll_call ?? 0).toBe(0);
      expect(on.receipts.v86_multiboard_or_plo8 ?? 0).toBe(0);
    }
  }, 120_000);

  it('off or false: nothing changes and the receipts never fire', () => {
    for (const ord of [12, 20]) {
      const a = run(ord, {});
      const b = run(ord, { [OPTION]: false });
      expect(b.kinds).toEqual(a.kinds);
      expect(b.sizesBb).toEqual(a.sizesBb);
      expect(optionReceipts(a)).toEqual([]);
      expect(optionReceipts(b)).toEqual([]);
    }
  }, 120_000);

  it('outside the scope (PLO4, one board, no bomb pot) on equals off', () => {
    const base = stateAt(FX, node(12));
    const variants = [
      { ...base, gs: { ...base.gs, gameVariant: 'plo4' } },
      { ...base, gs: { ...base.gs, communityCards2: undefined } },
      { ...base, gs: { ...base.gs, bombPot: false } },
    ];
    for (const st of variants) {
      expect(bombPotPricedInScope(st.hero, st.gs as never, true, false)).toBe(false);
      const a = run(12, {}, st as never);
      const b = run(12, { [OPTION]: true }, st as never);
      expect(b.kinds).toEqual(a.kinds);
      expect(optionReceipts(b)).toEqual([]);
    }
  }, 120_000);

  it("v2: the price is the node's own - the same whatever the stream, cold or cached", () => {
    const st = stateAt(FX, node(12));
    const inp = {
      enabled: true,
      tournament: false,
      inPosition: false,
      deduction: 0,
      telemetry: false,
    };
    clearBombPotPriceCache();
    seedFastRandom(5);
    const a = bombPotFacingBetPrice(st.hero, st.gs as never, inp);
    clearBombPotPriceCache();
    seedFastRandom(77_001);
    const b = bombPotFacingBetPrice(st.hero, st.gs as never, inp);
    const c = bombPotFacingBetPrice(st.hero, st.gs as never, inp);
    expect(b).toEqual(a);
    expect(c).toEqual(a);
  });

  it("v2: the bettor is read from people's measured bomb-pot betting (street, size, raise)", () => {
    const flop = stateAt(FX, node(12));
    expect(bombPotBettorRead(flop.hero.seat, flop.gs as never, 'flop')).toMatchObject({
      seat: 2,
      raised: false,
      top: BOMB_POT_PEOPLE_BET.flop.big.k / BOMB_POT_PEOPLE_BET.flop.big.n,
    });
    const river = stateAt(FX, node(20));
    expect(bombPotBettorRead(river.hero.seat, river.gs as never, 'river')).toMatchObject({
      seat: 6,
      raised: false,
      top: BOMB_POT_PEOPLE_BET.river.big.k / BOMB_POT_PEOPLE_BET.river.big.n,
    });
    const p = bombPotFacingBetPrice(flop.hero, flop.gs as never, {
      enabled: true,
      tournament: false,
      inPosition: false,
      deduction: 0,
      telemetry: false,
    })!;
    expect(p.bettorTop).toBeCloseTo(21 / 61, 9);
    expect(BOMB_POT_PEOPLE_RAISE.k / BOMB_POT_PEOPLE_RAISE.n).toBeLessThan(p.bettorTop);
  });

  it('v3: a raise is priced on the CONTINUING range (EV(raise) over EV(call) by more than its error), never on the raising range alone', () => {
    const base = {
      evCall: 50,
      se: 5,
      eqContenders: 0.9,
      seContenders: 0.02,
      eqVsRaiseRange: 0.2 as number | null,
      seVsRaiseRange: 0.05,
      bettorTop: 0.34,
      bettorRaised: false,
      samples: 400,
      contenders: 1,
      stillToAct: 0,
      toCall: 10,
      pot: 30,
      raise: null as null | {
        to: number;
        f: number;
        seF: number;
        eqCall: number;
        eqReraise: number;
        reraiseShare: number;
        evRaise: number;
        seDiff: number;
      },
      betShare: 0.34,
      bluffShare: 0.4,
      ownRecord: false,
    };
    const rz = {
      to: 70,
      f: 0.3,
      seF: 0.1,
      eqCall: 0.8,
      eqReraise: 0.3,
      reraiseShare: 0.1,
      evRaise: 80,
      seDiff: 10,
    };
    // no raise read: never a raise (a ruled raise becomes the priced call)
    expect(bombPotPricedKind(base, 'raise')).toBe('call');
    // the v2 comparator (equity against the RE-RAISING range, here 0.2) no longer decides: the continuing price does
    expect(bombPotPricedKind({ ...base, raise: rz }, 'call')).toBe('raise');
    expect(bombPotPricedKind({ ...base, raise: { ...rz, evRaise: 59 } }, 'raise')).toBe('call');
    // S1: never a raise behind the contenders
    expect(bombPotPricedKind({ ...base, eqContenders: 0.49, raise: rz }, 'raise')).toBe('call');
    expect(bombPotPricedKind({ ...base, evCall: -6, raise: rz }, 'raise')).toBe('fold');
    expect(bombPotPricedKind({ ...base, evCall: 3 }, 'fold')).toBe('fold');
  });

  it("v2: the gate's draw test is omahaStrongDrawShape, and the sampler without extras is the read it was", () => {
    const R = '23456789TJQKA';
    const S = ['hearts', 'diamonds', 'clubs', 'spades'];
    const deck: Card[] = [];
    for (const r of R) for (const su of S) deck.push({ rank: r, suit: su } as Card);
    seedFastRandom(11);
    for (let t = 0; t < 3000; t++) {
      for (let i = 0; i < 10; i++) {
        const j = i + Math.floor(fastRandom() * (deck.length - i));
        [deck[i], deck[j]] = [deck[j], deck[i]];
      }
      const hole = deck.slice(0, 5);
      const board = deck.slice(5, 5 + 3 + (t % 3));
      expect(strongDrawShapeForGate(hole, board)).toBe(omahaStrongDrawShape(hole, board));
    }
    const st = stateAt(FX, node(12));
    const boards = [st.gs.communityCards, st.gs.communityCards2 ?? []] as Card[][];
    const vi = variantInfo('plo5');
    seedFastRandom(3);
    const plain = simulateCorrelatedMultiBoardEquity(st.hero.cards, boards, 4, vi, 200);
    const after = fastRandom();
    seedFastRandom(3);
    const empty = simulateCorrelatedMultiBoardEquity(
      st.hero.cards,
      boards,
      4,
      vi,
      200,
      undefined,
      [],
      undefined,
      {}
    );
    expect(empty).toEqual(plain);
    expect(fastRandom()).toBe(after);
    seedFastRandom(3);
    const pre = simulateCorrelatedMultiBoardEquity(
      st.hero.cards,
      boards,
      4,
      vi,
      200,
      undefined,
      [],
      undefined,
      {
        prefix: true,
      }
    );
    expect(pre.meanEquity).toBe(plain.meanEquity);
    expect(pre.prefixEquity![4]).toBeCloseTo(plain.meanEquity, 12);
    expect(pre.prefixEquity![0]).toBe(1);
  });

  it('the price is deterministic given the stream and leaves the stream where it found it', () => {
    const st = stateAt(FX, node(12));
    const inp = {
      enabled: true,
      tournament: false,
      inPosition: true,
      deduction: 0.05,
      telemetry: false,
    };
    seedFastRandom(5);
    const a = bombPotFacingBetPrice(st.hero, st.gs as never, inp);
    const next = fastRandom();
    seedFastRandom(5);
    const b = bombPotFacingBetPrice(st.hero, st.gs as never, inp);
    expect(b).toEqual(a);
    expect(fastRandom()).toBe(next);
    seedFastRandom(5);
    expect(fastRandom()).toBe(next);
    expect(a!.contenders).toBe(1);
    expect(a!.stillToAct).toBe(3);
    expect(a!.evCall).toBeGreaterThan(a!.se);
  });
});
