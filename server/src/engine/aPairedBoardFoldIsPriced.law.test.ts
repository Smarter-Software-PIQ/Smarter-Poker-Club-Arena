/**
 * LAW: THE PLO PAIRED-BOARD FOLD IS PRICED, AND NO FOLD OF TRIPS OR BETTER ON A PAIRED BOARD IS MADE BY IT WITHOUT A
 * RECEIPT OF ITS PRICE (PLO lead-24 worker pairedfold25, 2026-12-22, omahaPairedBoardFoldIsPriced, default OFF;
 * docs/horse-root-causes.d/paired-board-fold-was-never-priced.md).
 *
 * Owner 2026-10-25: no stack-off on a paired board without a full house. Owner 2026-11-15: that rule rewritten, no
 * blanket rules, folds and calls depend on the hand, the player and the pot size to value. The fold still read no
 * price. With the option on, at six real Horse nodes of Dec 19-21 (the deciding Horse's own cards only): a PLO4 cash
 * flop fold of trips, a PLO4 tournament turn fold of a straight and a PLO6 cash turn fold of trips for the last of a
 * stack become the priced call; a PLO4 cash turn fold of trips under its price stays a fold with the receipt of its
 * price; a PLO6 fold with chips behind and a fold of a raise stay folds with their receipts. Off is off; the verdict is
 * one function of the node; the PLO6 river, no-limit holdem and unpaired boards are outside; the table is well formed and
 * holds no PLO6 river cell; on costs under 2x off.
 */
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { HorseMind } from './HorseMind.js';
import {
  horseNodes,
  replayAt,
  replayProfiles,
  stateAt,
  type ComplaintFixture,
} from './HorseComplaintReplay.js';
import {
  PAIRED_FOLD_PRICE_MIN_BETTORS,
  PAIRED_FOLD_PRICE_MIN_N,
  PAIRED_FOLD_PRICE_VERSION,
  PAIRED_FOLD_PRICE_Z,
  pairedBoardFoldPrice,
  pairedFoldBeatenShare,
} from './HorseOmahaPairedBoardFoldPrice.js';
import { ploPairedBoardMustFold, pairedBoardCallablePrice } from './HorsePloPairedBoardFold.js';
import { scoreOmahaHiPartial } from './HorseEval.js';
import { RANKS, SUITS } from './PokerEngine.js';
import type { Card } from '../types.js';
import { measureRelativeCost } from '../testing/relativeCost.js';
import TABLES from './HorseOmahaPairedBoardFoldPriceTables.json';
import CALL_FX from './fixtures/horse-omaha-paired-fold-priced-call-9c022384.json';
import TRN_FX from './fixtures/horse-omaha-paired-fold-priced-trn-call-36e98223.json';
import PLO6_FX from './fixtures/horse-omaha-paired-fold-priced-plo6-call-fa2ca98e.json';
import FOLD_FX from './fixtures/horse-omaha-paired-fold-priced-fold-9ed18a7a.json';
import BEHIND_FX from './fixtures/horse-omaha-paired-fold-priced-plo6-behind-5bf47337.json';
import RAISE_FX from './fixtures/horse-omaha-paired-fold-priced-raise-83c2b9f1.json';

const BASE = {};
const ON = { omahaPairedBoardFoldIsPriced: true };
const SEEDS = [1, 2, 3, 4, 5, 6];
const PFX = 'omaha_paired_board_fold_priced_';
function spotOf(fx: unknown) {
  const f = structuredClone(fx) as ComplaintFixture;
  return stateAt(f, horseNodes(f).find((n) => n.ord === f.forbidden[0].ord)!);
}
const profileOf = (fx: unknown) =>
  replayProfiles((fx as ComplaintFixture).fmt === 'tour' ? 'tournament' : 'cash')[0];
function verdictOf(st: ReturnType<typeof stateAt>) {
  return pairedBoardFoldPrice({
    gameVariant: st.gs.gameVariant,
    tournament: st.pn.mode === 'tournament',
    stage: String(st.gs.stage),
    board: st.gs.communityCards ?? [],
    hero: st.hero,
    players: st.gs.players ?? [],
    currentBet: st.gs.currentBet,
    toCall: st.gs.toCall,
    pot: st.gs.pot,
    actionHistory: st.gs.actionHistory,
  });
}
function mustFold(st: ReturnType<typeof stateAt>) {
  return ploPairedBoardMustFold({
    gameVariant: st.gs.gameVariant,
    hiLo: false,
    multiBoard: false,
    board: st.gs.communityCards ?? [],
    hero: st.hero,
    players: st.gs.players ?? [],
    currentBet: st.gs.currentBet,
    toCall: st.gs.toCall,
    pot: st.gs.pot,
    v86MultiStreetUnblocked: true,
  });
}
const optionReceipts = (r: Record<string, number>) =>
  Object.keys(r)
    .filter((k) => k.startsWith(PFX))
    .sort();

/** The recorded node with chips taken from the pot until the Horse's last chips are offered at this price. */
function atPrice(fx: unknown, price: number): unknown {
  const f = structuredClone(fx) as ComplaintFixture;
  const st = stateAt(f, horseNodes(f).find((n) => n.ord === f.forbidden[0].ord)!);
  const c = pairedBoardCallablePrice({
    hero: st.hero,
    players: st.gs.players ?? [],
    toCall: Number(st.gs.toCall),
    pot: st.gs.pot,
  });
  const node = f.actions.find((a) => a.ord === f.forbidden[0].ord)!;
  (node.publicNode as { pot: number }).pot -= c.pot - (c.call / price - c.call);
  return f;
}
const CALLS: [string, unknown][] = [
  ['9c022384 PLO4 cash flop, trips', CALL_FX],
  ['36e98223 PLO4 tournament turn, a straight', TRN_FX],
  [
    'fa2ca98e PLO6 cash turn, trips for the last of a stack, the pot cut to a price of 0.16',
    atPrice(PLO6_FX, 0.16),
  ],
];
const FOLDS: [string, unknown, string, string][] = [
  ['9ed18a7a PLO4 cash turn, trips under the price', FOLD_FX, 'priced_fold', 'fold'],
  [
    '5bf47337 PLO6 cash turn, chips behind',
    BEHIND_FX,
    'plo6_chips_behind',
    'plo6_chips_behind_fold',
  ],
];

describe('LAW: the PLO paired-board fold is priced (omahaPairedBoardFoldIsPriced)', () => {
  afterEach(() => HorseMind.reset());

  it.each(CALLS)(
    'real node %s: the fold stands aside for the priced call on every seed, with its receipt',
    (_name, fx) => {
      const st = spotOf(fx);
      const p = profileOf(fx);
      expect(mustFold(st)).toBe(true);
      const a = replayAt(st, p, SEEDS, BASE);
      const b = replayAt(st, p, SEEDS, ON);
      expect(a.kinds.fold).toBe(SEEDS.length);
      expect((b.kinds.call ?? 0) + (b.kinds.jam ?? 0)).toBe(SEEDS.length);
      expect(b.receipts[`${PFX}stood_aside`]).toBe(SEEDS.length);
      expect(optionReceipts(a.receipts)).toEqual([]);
      const v = verdictOf(st)!;
      expect(v.standAside).toBe(true);
      expect(v.n).toBeGreaterThanOrEqual(PAIRED_FOLD_PRICE_MIN_N);
      expect(v.bettors).toBeGreaterThanOrEqual(PAIRED_FOLD_PRICE_MIN_BETTORS);
      // priced: the cell's equity clears the price by its 2 errors and the charge for chips behind
      expect(v.equity - PAIRED_FOLD_PRICE_Z * v.se - v.charge).toBeGreaterThanOrEqual(v.price);
      expect(v.final ? v.charge : 1).toBeGreaterThanOrEqual(v.final ? 0 : 0.0001);
      expect(v.key!.includes(st.gs.gameVariant === 'plo6' ? '|plo6|' : '|plo45|')).toBe(true);
    },
    300_000
  );

  // 2026-12-28: as recorded (its last chips at a price under 0.15) the paired-board rule itself leaves this call to the
  // brain, so this option has nothing left to decide there: on or off, the call stands.
  it('real node fa2ca98e PLO6 cash turn as recorded: the fold does not run, with the option on or off', () => {
    const st = spotOf(PLO6_FX);
    const p = profileOf(PLO6_FX);
    expect(mustFold(st)).toBe(false);
    const a = replayAt(st, p, SEEDS, BASE);
    const b = replayAt(st, p, SEEDS, ON);
    expect((a.kinds.call ?? 0) + (a.kinds.jam ?? 0)).toBe(SEEDS.length);
    expect(b.decisions).toEqual(a.decisions);
    expect(optionReceipts(b.receipts)).toEqual([]);
  }, 300_000);

  it.each(FOLDS)(
    'real node %s: the fold runs, and it carries the receipt of its price',
    (_name, fx, reason, receipt) => {
      const st = spotOf(fx);
      const p = profileOf(fx);
      expect(mustFold(st)).toBe(true);
      const a = replayAt(st, p, SEEDS, BASE);
      const b = replayAt(st, p, SEEDS, ON);
      expect(b.kinds).toEqual(a.kinds);
      expect(b.kinds.fold).toBe(SEEDS.length);
      expect(b.receipts[`${PFX}${receipt}`]).toBe(SEEDS.length);
      const v = verdictOf(st)!;
      expect(v.reason).toBe(reason);
      expect(v.standAside).toBe(false);
      expect(v.key).not.toBeNull();
    },
    300_000
  );

  it('no fold of trips or better is made by the paired-board fold without a receipt naming its price', () => {
    for (const fx of [FOLD_FX, BEHIND_FX, RAISE_FX]) {
      const st = spotOf(fx);
      const b = replayAt(st, profileOf(fx), SEEDS, ON);
      expect(b.kinds.fold).toBe(SEEDS.length);
      // exactly one option receipt per decision, and it is a fold receipt
      const got = optionReceipts(b.receipts);
      expect(got.length).toBe(1);
      expect(got[0]).toMatch(/_(fold|raise_folded)$/);
      expect(b.receipts[got[0]]).toBe(SEEDS.length);
    }
    // the source: every exit of the option's block either returns the decision it was given (stood aside, with the
    // changed receipt) or fires one of its fold receipts before the fold below it runs
    const src = readFileSync(new URL('./HorseLogic.ts', import.meta.url), 'utf8');
    const start = src.indexOf('if (opts.omahaPairedBoardFoldIsPriced === true) {');
    const end = src.indexOf(
      '// plo6RiverFacingBetIsPricedOnShownHands (default off): PLO6 cash river, where the call',
      start
    );
    expect(start).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(start);
    const block = src.slice(start, end);
    for (const key of [
      'stood_aside',
      'no_cell_stood_aside',
      'vetoed_after_standing_aside',
      'raise_folded',
      'fold',
      'plo6_chips_behind_fold',
      'thin_cell_fold',
    ])
      expect(block.includes(`'${PFX}${key}'`), key).toBe(true);
    expect(
      block.includes(
        "noteDecisionRuleReceipt(\n            'omaha_paired_board_fold_priced_changed'"
      )
    ).toBe(true);
    // it is the first thing the fold does once it applies: nothing folds before the price is read
    const fn = src.indexOf('function pairedBoardFold(');
    expect(src.slice(fn, start).includes('if (!mustFold) return decision;')).toBe(true);
    expect(src.slice(fn, start).includes("action: 'fold'")).toBe(false);
  }, 300_000);

  it('a raise never stands aside: the fold runs on it exactly as with the option off', () => {
    const st = spotOf(RAISE_FX);
    const p = profileOf(RAISE_FX);
    const a = replayAt(st, p, SEEDS, BASE);
    const b = replayAt(st, p, SEEDS, ON);
    expect(b.kinds).toEqual(a.kinds);
    expect(b.receipts[`${PFX}raise_folded`]).toBe(SEEDS.length);
    expect(b.receipts[`${PFX}stood_aside`]).toBeUndefined();
  }, 300_000);

  it('off is off: absent and false decide identically at every fixture node, with no option receipt', () => {
    for (const fx of [CALL_FX, TRN_FX, PLO6_FX, FOLD_FX, BEHIND_FX, RAISE_FX]) {
      const st = spotOf(fx);
      const p = profileOf(fx);
      const a = replayAt(st, p, [1, 7, 42], BASE);
      const b = replayAt(st, p, [1, 7, 42], { omahaPairedBoardFoldIsPriced: false });
      expect(JSON.stringify(b.decisions)).toBe(JSON.stringify(a.decisions));
      expect(optionReceipts(a.receipts)).toEqual([]);
      expect(optionReceipts(b.receipts)).toEqual([]);
    }
  }, 300_000);

  it('one function of the node: the same verdict on every call, with Math.random replaced and on a cloned state', () => {
    for (const fx of [CALL_FX, PLO6_FX, FOLD_FX]) {
      const st = spotOf(fx);
      const first = JSON.stringify(verdictOf(st));
      const real = Math.random;
      let x = 0.123;
      Math.random = () => (x = (x * 9301 + 49297) % 1);
      try {
        expect(JSON.stringify(verdictOf(st))).toBe(first);
      } finally {
        Math.random = real;
      }
      expect(JSON.stringify(verdictOf(structuredClone(st)))).toBe(first);
    }
  });

  it('scope: a bomb pot, the PLO6 river, no-limit holdem, another hole count, preflop and an unpaired board are outside', () => {
    const st = spotOf(PLO6_FX);
    expect(verdictOf(st)).not.toBeNull();
    const input = {
      gameVariant: st.gs.gameVariant,
      tournament: false,
      stage: String(st.gs.stage),
      board: st.gs.communityCards ?? [],
      hero: st.hero,
      players: st.gs.players ?? [],
      currentBet: st.gs.currentBet,
      toCall: st.gs.toCall,
      pot: st.gs.pot,
    };
    expect(pairedBoardFoldPrice({ ...input, bombPot: false })).not.toBeNull();
    expect(pairedBoardFoldPrice({ ...input, bombPot: true })).toBeNull();
    // the engine passes it: in a bomb pot the option decides nothing and leaves no receipt
    const bomb = { ...st, gs: { ...st.gs, bombPot: true } } as typeof st;
    const p = profileOf(PLO6_FX);
    expect(optionReceipts(replayAt(bomb, p, [1, 2], ON).receipts)).toEqual([]);
    expect(pairedBoardFoldPrice({ ...input, stage: 'river' })).toBeNull();
    expect(pairedBoardFoldPrice({ ...input, gameVariant: 'nlh' })).toBeNull();
    expect(pairedBoardFoldPrice({ ...input, gameVariant: 'plo5' })).toBeNull();
    expect(pairedBoardFoldPrice({ ...input, stage: 'preflop' })).toBeNull();
    const c = (rank: string, suit: string) => ({ rank, suit }) as never;
    const unpaired = [c('2', 'clubs'), c('7', 'diamonds'), c('9', 'hearts'), c('K', 'spades')];
    const hole = [
      c('A', 'clubs'),
      c('A', 'diamonds'),
      c('Q', 'hearts'),
      c('J', 'spades'),
      c('5', 'clubs'),
      c('4', 'diamonds'),
    ];
    expect(
      pairedBoardFoldPrice({ ...input, board: unpaired, hero: { ...st.hero, cards: hole } })
    ).toBeNull();
    // blockers count: holding two of the board's pair rank leaves no quads and fewer full houses to beat the hand
    const paired = [c('9', 'clubs'), c('9', 'diamonds'), c('K', 'hearts')];
    const withBlockers = pairedFoldBeatenShare(
      [c('9', 'hearts'), c('A', 'spades'), c('Q', 'clubs'), c('2', 'diamonds')],
      paired
    )!;
    const without = pairedFoldBeatenShare(
      [c('A', 'spades'), c('A', 'hearts'), c('Q', 'clubs'), c('2', 'diamonds')],
      paired
    )!;
    expect(withBlockers).toBeLessThan(without);
    expect(withBlockers).toBeGreaterThan(0);
  });

  it('the beaten share is the exact count: the same as scoring every unseen holding, on 60 dealt paired boards', () => {
    const deck = RANKS.flatMap((rank) => SUITS.map((suit) => ({ rank, suit }) as Card));
    let x = 20261222;
    const next = () => (x = (Math.imul(x, 1103515245) + 12345) >>> 0) / 4294967296;
    let done = 0;
    while (done < 60) {
      const d = [...deck];
      for (let i = d.length - 1; i > 0; i--) {
        const j = Math.floor(next() * (i + 1));
        [d[i], d[j]] = [d[j], d[i]];
      }
      const board = d.slice(0, 3 + (done % 3));
      if (new Set(board.map((c) => c.rank)).size === board.length) continue;
      const hole = d.slice(10, 14 + (Math.floor(done / 3) % 3));
      const rest = d.filter((c) => !board.includes(c) && !hole.includes(c));
      const mine = scoreOmahaHiPartial(hole, board);
      let beaters = 0;
      let total = 0;
      for (let i = 0; i < rest.length; i++)
        for (let j = i + 1; j < rest.length; j++) {
          total++;
          if (scoreOmahaHiPartial([rest[i], rest[j]], board) > mine) beaters++;
        }
      expect(pairedFoldBeatenShare(hole, board)).toBe(beaters / total);
      done++;
    }
  });

  it('the table: every cell is well formed, PLO6 is on its own rows and holds no river cell, the charge is PLO4/5 only', () => {
    const t = TABLES as unknown as {
      version: string;
      cells: Record<string, [number, number, number, number]>;
      charge: Record<string, { n: number; charge: number }>;
      minN: number;
      minBettors: number;
      z: number;
    };
    expect(PAIRED_FOLD_PRICE_VERSION).toBe(t.version);
    expect(t.minN).toBe(PAIRED_FOLD_PRICE_MIN_N);
    expect(t.minBettors).toBe(PAIRED_FOLD_PRICE_MIN_BETTORS);
    expect(t.z).toBe(PAIRED_FOLD_PRICE_Z);
    const keys = Object.keys(t.cells);
    expect(keys.length).toBeGreaterThan(100);
    for (const k of keys) {
      const [n, eq, se, bettors] = t.cells[k];
      expect(/^L[0-3]\|(plo45|plo6)\|/.test(k), k).toBe(true);
      expect(n).toBeGreaterThanOrEqual(5);
      expect(eq).toBeGreaterThanOrEqual(0);
      expect(eq).toBeLessThanOrEqual(1);
      expect(se).toBeGreaterThan(0);
      expect(bettors).toBeGreaterThanOrEqual(1);
      expect(bettors).toBeLessThanOrEqual(n);
      if (/^L[0-2]\|plo6\|/.test(k))
        expect(/\|r\|[br]\|/.test(k), `${k}: a PLO6 river cell`).toBe(false);
    }
    expect(Object.keys(t.charge).sort()).toEqual(['plo45|cash', 'plo45|trn']);
    for (const c of Object.values(t.charge)) {
      expect(c.n).toBeGreaterThanOrEqual(30);
      expect(c.charge).toBeGreaterThanOrEqual(0);
    }
  });

  it('on costs less than 2x off at a priced node (measureRelativeCost)', () => {
    const st = spotOf(CALL_FX);
    const p = profileOf(CALL_FX);
    const cost = measureRelativeCost(
      () => replayAt(st, p, [1, 2], ON),
      () => replayAt(st, p, [1, 2], BASE)
    );
    console.info(`[paired-board fold priced] ratio ${cost.ratio.toFixed(2)} (limit 2)`);
    expect(cost.ratio).toBeLessThan(2);
  }, 300_000);
});
