/**
 * LAW: THE PLO PAIRED-BOARD FOLD PRICES THE CALL THE HORSE CAN MAKE (PLO lead-26 worker hupair31, 2026-12-25,
 * omahaPairedBoardFoldPricesTheCallTheHorseCanMake, default OFF;
 * docs/horse-root-causes.d/the-paired-board-fold-priced-a-call-the-horse-could-not-make.md).
 *
 * Owner: a cheap all-in call is priced, never folded by a blanket rule. The paired-board fold leaves a call priced
 * under 15% to the brain, but it read that price on the WHOLE bet faced: a Horse with its last big blinds, offered
 * 7 to 1 or better for them, read as facing an expensive call and folded (cheapfold21, Dec 17-23: 36 such folds,
 * calling worth +120.7 bb). With the option on, at three real Horse-only tournament nodes of Dec 20-23 (the deciding
 * Horse's own cards only: PLO4 flop, PLO5 flop, PLO6 turn) the fold stands aside and the brain's call stands, with its
 * receipt. Where the bet faced is within the Horse's stack the price is the same number and nothing changes; off is
 * off; the price is pure arithmetic on public chip counts; it never makes a fold; on costs under 2x off.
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
import { pairedBoardCallablePrice, ploPairedBoardMustFold } from './HorsePloPairedBoardFold.js';
import { measureRelativeCost } from '../testing/relativeCost.js';
import PLO4_FX from './fixtures/horse-omaha-paired-fold-callable-price-plo4-flop-ce42a466.json';
import PLO5_FX from './fixtures/horse-omaha-paired-fold-callable-price-plo5-flop-61b57fd1.json';
import PLO6_FX from './fixtures/horse-omaha-paired-fold-callable-price-plo6-turn-fb91d73b.json';
import IN_STACK_FOLD_FX from './fixtures/horse-omaha-paired-fold-priced-fold-9ed18a7a.json';
import IN_STACK_CALL_FX from './fixtures/horse-omaha-paired-fold-priced-call-9c022384.json';

const OPTION = 'omahaPairedBoardFoldPricesTheCallTheHorseCanMake';
const BASE = {};
const ON = { [OPTION]: true };
const SEEDS = [1, 2, 3, 4, 5, 6];
const PFX = 'omaha_paired_board_fold_callable_price_';
const LINE = 0.15;

function spotOf(fx: unknown) {
  const f = structuredClone(fx) as ComplaintFixture;
  return stateAt(f, horseNodes(f).find((n) => n.ord === f.forbidden[0].ord)!);
}
const profileOf = (fx: unknown) =>
  replayProfiles((fx as ComplaintFixture).fmt === 'tour' ? 'tournament' : 'cash')[0];
function inputOf(st: ReturnType<typeof stateAt>) {
  return {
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
  };
}
const toCallOf = (st: ReturnType<typeof stateAt>) => Number(st.gs.toCall);
const rawPrice = (st: ReturnType<typeof stateAt>) => toCallOf(st) / (st.gs.pot + toCallOf(st));
const callable = (st: ReturnType<typeof stateAt>) =>
  pairedBoardCallablePrice({
    hero: st.hero,
    players: st.gs.players ?? [],
    toCall: toCallOf(st),
    pot: st.gs.pot,
  });
const optionReceipts = (r: Record<string, number>) =>
  Object.keys(r)
    .filter((k) => k.startsWith(PFX))
    .sort();

const SHORT: [string, unknown][] = [
  ['ce42a466 PLO4 tournament flop, the last 2.5 big blinds', PLO4_FX],
  ['61b57fd1 PLO5 tournament flop, the last half big blind', PLO5_FX],
  ['fb91d73b PLO6 tournament turn, the last half big blind', PLO6_FX],
];
const IN_STACK: [string, unknown][] = [
  ['9ed18a7a PLO4 cash turn', IN_STACK_FOLD_FX],
  ['9c022384 PLO4 cash flop', IN_STACK_CALL_FX],
];

describe(`LAW: the PLO paired-board fold prices the call the Horse can make (${OPTION})`, () => {
  afterEach(() => HorseMind.reset());

  it.each(SHORT)(
    'real node %s: the bet faced is over the stack, the whole-bet price is over the line and the callable price under it',
    (_name, fx) => {
      const st = spotOf(fx);
      expect(toCallOf(st)).toBeGreaterThan(st.hero.stack);
      expect(rawPrice(st)).toBeGreaterThanOrEqual(LINE);
      const c = callable(st);
      expect(c.call).toBe(st.hero.stack);
      expect(c.price).toBeLessThan(LINE);
      expect(c.price).toBeGreaterThan(0);
      expect(ploPairedBoardMustFold(inputOf(st))).toBe(true);
      expect(ploPairedBoardMustFold({ ...inputOf(st), priceTheCallTheHorseCanMake: true })).toBe(
        false
      );
    }
  );

  it.each(SHORT)(
    'real node %s: off folds on every seed; on, the fold stands aside and the call stands, with its receipt',
    (_name, fx) => {
      const st = spotOf(fx);
      const p = profileOf(fx);
      const a = replayAt(st, p, SEEDS, BASE);
      const b = replayAt(st, p, SEEDS, ON);
      expect(a.kinds.fold).toBe(SEEDS.length);
      expect(optionReceipts(a.receipts)).toEqual([]);
      expect(b.kinds.fold ?? 0).toBe(0);
      expect((b.kinds.call ?? 0) + (b.kinds.jam ?? 0)).toBe(SEEDS.length);
      expect(b.receipts[`${PFX}stood_aside`]).toBe(SEEDS.length);
      // the fold it replaces is the paired-board fold, not another rule
      expect(a.receipts.plo_paired_board_fold).toBe(SEEDS.length);
      expect(b.receipts.plo_paired_board_fold).toBeUndefined();
    },
    300_000
  );

  it.each(IN_STACK)(
    'real node %s: a bet within the stack is the same price, the same fold test and the same decision, with no receipt',
    (_name, fx) => {
      const st = spotOf(fx);
      const p = profileOf(fx);
      expect(toCallOf(st)).toBeLessThanOrEqual(st.hero.stack);
      expect(callable(st).price).toBe(rawPrice(st));
      expect(ploPairedBoardMustFold({ ...inputOf(st), priceTheCallTheHorseCanMake: true })).toBe(
        ploPairedBoardMustFold(inputOf(st))
      );
      const a = replayAt(st, p, [1, 7, 42], BASE);
      const b = replayAt(st, p, [1, 7, 42], ON);
      expect(JSON.stringify(b.decisions)).toBe(JSON.stringify(a.decisions));
      expect(optionReceipts(b.receipts)).toEqual([]);
    },
    300_000
  );

  it('at or over the line on the callable price the fold runs exactly as before (the same node with a smaller pot)', () => {
    const st = spotOf(PLO4_FX);
    const p = profileOf(PLO4_FX);
    // the pot that call can win shrunk until the Horse's last chips are priced at 20%: still a fold, no receipt
    const c = callable(st);
    const unmatched = st.gs.pot - c.pot;
    const small = { ...st, gs: { ...st.gs, pot: c.call * 4 + unmatched } } as typeof st;
    expect(callable(small).price).toBeCloseTo(0.2, 6);
    expect(ploPairedBoardMustFold({ ...inputOf(small), priceTheCallTheHorseCanMake: true })).toBe(
      true
    );
    const a = replayAt(small, p, [1, 7, 42], BASE);
    const b = replayAt(small, p, [1, 7, 42], ON);
    expect(a.kinds.fold).toBe(3);
    expect(JSON.stringify(b.decisions)).toBe(JSON.stringify(a.decisions));
    expect(optionReceipts(b.receipts)).toEqual([]);
  }, 300_000);

  it('off is off: absent, false and truthy non-booleans decide identically at every node, with no option receipt', () => {
    for (const fx of [PLO4_FX, PLO5_FX, PLO6_FX, IN_STACK_FOLD_FX]) {
      const st = spotOf(fx);
      const p = profileOf(fx);
      const a = replayAt(st, p, [1, 7, 42], BASE);
      expect(optionReceipts(a.receipts)).toEqual([]);
      for (const v of [false, 'true', 1, {}]) {
        const b = replayAt(st, p, [1, 7, 42], { [OPTION]: v });
        expect(JSON.stringify(b.decisions)).toBe(JSON.stringify(a.decisions));
        expect(optionReceipts(b.receipts)).toEqual([]);
      }
    }
  }, 300_000);

  it('the price is arithmetic on public chips: capped at the stack, the unmatched part of every other bet left out, never above the whole-bet price', () => {
    const hero = { stack: 2, bet: 0, user_id: 'h', is_folded: false };
    // one bettor all in for 15 into a pot of 6: the Horse can put in 2 and win 6 + 2
    const one = pairedBoardCallablePrice({
      hero,
      players: [hero, { user_id: 'a', is_folded: false, bet: 15 }],
      toCall: 15,
      pot: 21,
    });
    expect(one).toEqual({ call: 2, pot: 8, price: 0.2 });
    // a second caller of the 15 is matched for 2 as well: 6 + 2 + 2
    const two = pairedBoardCallablePrice({
      hero,
      players: [
        hero,
        { user_id: 'a', is_folded: false, bet: 15 },
        { user_id: 'b', is_folded: false, bet: 15 },
      ],
      toCall: 15,
      pot: 36,
    });
    expect(two.call).toBe(2);
    expect(two.pot).toBe(10);
    // within the stack: exactly toCall / (pot + toCall)
    const deep = { stack: 100, bet: 3, user_id: 'h', is_folded: false };
    const within = pairedBoardCallablePrice({
      hero: deep,
      players: [deep, { user_id: 'a', is_folded: false, bet: 15 }],
      toCall: 12,
      pot: 30,
    });
    expect(within).toEqual({ call: 12, pot: 30, price: 12 / 42 });
    // a seeded sweep: never above the whole-bet price when the pot holds the bet faced; equal within the stack
    let x = 20261225;
    const next = () => (x = (Math.imul(x, 1103515245) + 12345) >>> 0) / 4294967296;
    for (let i = 0; i < 2000; i++) {
      const stack = 0.1 + next() * 40;
      const bet = 0.1 + next() * 60;
      const dead = next() * 50;
      const h = { stack, bet: 0, user_id: 'h', is_folded: false };
      const r = pairedBoardCallablePrice({
        hero: h,
        players: [h, { user_id: 'a', is_folded: false, bet }],
        toCall: bet,
        pot: dead + bet,
      });
      const whole = bet / (dead + 2 * bet);
      expect(r.price).toBeLessThanOrEqual(whole + 1e-12);
      if (bet <= stack) expect(r.price).toBeCloseTo(whole, 12);
      expect(r.call).toBeLessThanOrEqual(stack);
    }
    // junk in, a finite number out
    const junk = pairedBoardCallablePrice({
      hero: { stack: Number.NaN, bet: Number.NaN, user_id: 'h' },
      players: [],
      toCall: Number.NaN,
      pot: Number.NaN,
    });
    expect(Number.isFinite(junk.price)).toBe(true);
  });

  it('one function of the node: the same price with Math.random replaced and on a cloned state', () => {
    for (const fx of [PLO4_FX, PLO5_FX, PLO6_FX]) {
      const st = spotOf(fx);
      const first = JSON.stringify(callable(st));
      const real = Math.random;
      let x = 0.123;
      Math.random = () => (x = (x * 9301 + 49297) % 1);
      try {
        expect(JSON.stringify(callable(st))).toBe(first);
      } finally {
        Math.random = real;
      }
      expect(JSON.stringify(callable(structuredClone(st)))).toBe(first);
    }
  });

  it('the source: the option only ever returns the decision it was given, reads no identity, and sits before the fold', () => {
    const src = readFileSync(new URL('./HorseLogic.ts', import.meta.url), 'utf8');
    const start = src.indexOf('function pairedFoldStandsAsideOnTheCallablePrice(');
    const end = src.indexOf('\n}\n', start);
    expect(start).toBeGreaterThan(0);
    const helper = src.slice(start, end);
    expect(helper.includes(`if (opts.${OPTION} !== true) return false;`)).toBe(true);
    expect(helper.includes(`'${PFX}stood_aside'`)).toBe(true);
    expect(helper.includes(`'${PFX}changed'`)).toBe(true);
    for (const word of ['is_horse', 'isHorse', 'isHuman', 'is_human', 'user_id', 'Math.random'])
      expect(helper.includes(word), word).toBe(false);
    // the fold function asks it once, after the fold applies and before anything else decides, and returns the
    // decision it was given: it cannot turn a call into a fold
    const fn = src.indexOf('function pairedBoardFold(');
    const body = src.slice(fn, src.indexOf('\nfunction ', fn + 10));
    const ask = body.indexOf(
      'if (pairedFoldStandsAsideOnTheCallablePrice(decision, pairedInput, opts)) return decision;'
    );
    expect(ask).toBeGreaterThan(body.indexOf('if (!mustFold) return decision;'));
    expect(ask).toBeLessThan(body.indexOf('opts.omahaPairedBoardFoldIsPriced === true'));
    expect(ask).toBeLessThan(body.indexOf('pairedBoardFoldYieldsToShortAllIn(player, gs)'));
    const price = readFileSync(new URL('./HorsePloPairedBoardFold.ts', import.meta.url), 'utf8');
    const pf = price.slice(
      price.indexOf('export function pairedBoardCallablePrice('),
      price.indexOf('export function boardIsPaired')
    );
    for (const word of ['is_horse', 'isHorse', 'isHuman', 'cards', 'Math.random'])
      expect(pf.includes(word), word).toBe(false);
  });

  it('on costs less than 2x off at a changed node (measureRelativeCost)', () => {
    const st = spotOf(PLO4_FX);
    const p = profileOf(PLO4_FX);
    const cost = measureRelativeCost(
      () => replayAt(st, p, [1, 2], ON),
      () => replayAt(st, p, [1, 2], BASE)
    );
    console.info(`[paired-board fold callable price] ratio ${cost.ratio.toFixed(2)} (limit 2)`);
    expect(cost.ratio).toBeLessThan(2);
  }, 300_000);
});
