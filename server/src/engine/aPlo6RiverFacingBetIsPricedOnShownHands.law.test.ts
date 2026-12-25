/**
 * LAW: A PLO6 RIVER ANSWER TO A WAGER IS PRICED ON WHAT PLO6 BETTORS SHOW, OUTSIDE ITS OWN ERROR
 * (PLO lead-24 worker plo6river24, 2026-12-20, plo6RiverFacingBetIsPricedOnShownHands, default OFF;
 * docs/horse-root-causes.d/plo6-river-facing-bet-family.md).
 *
 * Owner orders: PLO6 audited and improved fully; a Horse decides from the price, the cards and measured data, never a
 * blanket rule; who a player is never selects a strategy. PLO6 Horses answered river wagers with V58/V59 and the
 * paired-board fold, which read neither the price nor the bettor. With the option on, at five real Horse-only PLO6 cash
 * river nodes (Dec 14-20, the Horse's own cards only): a heads-up fold becomes the priced call (27d8855e), a heads-up
 * call the priced fold (ff0fb7f0), a multiway fold the priced call (da219db8, independent field streams), a call of a
 * raise of the Horse's own bet the priced fold (cb742b7b), and a node inside the error band stands (8dedbb05). Every
 * change is outside 2 errors of the price; off is off; the verdict is one function of the node (no Math.random, the
 * same on every call); the turn, PLO5 and tournaments are outside; on costs under 3x off at the multiway node.
 */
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
  PLO6_SHOWN_RANGE_VERSION,
  PLO6_SHOWN_Z,
  plo6ShownAdmits,
  plo6ShownSpot,
  plo6ShownVerdict,
} from './HorsePlo6RiverShownRange.js';
import { measureRelativeCost } from '../testing/relativeCost.js';
import TABLES from './HorsePlo6RiverShownRangeTables.json';
import CALL_FX from './fixtures/horse-plo6-river-shown-call-27d8855e.json';
import FOLD_FX from './fixtures/horse-plo6-river-shown-fold-ff0fb7f0.json';
import MW_FX from './fixtures/horse-plo6-river-shown-multiway-call-da219db8.json';
import RAISED_FX from './fixtures/horse-plo6-river-shown-raised-fold-cb742b7b.json';
import BAND_FX from './fixtures/horse-plo6-river-shown-band-8dedbb05.json';

const BASE = {};
const ON = { plo6RiverFacingBetIsPricedOnShownHands: true };
const SEEDS = [1, 2, 3, 4, 5, 6];
function spotOf(fx: unknown) {
  const f = structuredClone(fx) as ComplaintFixture;
  return stateAt(f, horseNodes(f).find((n) => n.ord === f.forbidden[0].ord)!);
}
const CHANGES: [string, unknown, string, string][] = [
  ['27d8855e heads-up', CALL_FX, 'fold', 'call'],
  ['ff0fb7f0 heads-up', FOLD_FX, 'call', 'fold'],
  ['da219db8 multiway', MW_FX, 'fold', 'call'],
  ['cb742b7b raised', RAISED_FX, 'call', 'fold'],
];

describe('LAW: a PLO6 river answer to a wager is priced on what PLO6 bettors show (plo6RiverFacingBetIsPricedOnShownHands)', () => {
  afterEach(() => HorseMind.reset());

  it.each(CHANGES)(
    'real node %s: the option-off answer is changed to the priced answer on every seed, with its receipt',
    (_name, fx, off, on) => {
      const p = replayProfiles('cash')[0];
      const st = spotOf(fx);
      const a = replayAt(st, p, SEEDS, BASE);
      const b = replayAt(st, p, SEEDS, ON);
      expect(a.kinds[off as 'fold']).toBe(SEEDS.length);
      expect(b.kinds[on as 'fold']).toBe(SEEDS.length);
      const key =
        on === 'fold' ? 'plo6_river_shown_priced_folded' : 'plo6_river_shown_priced_called';
      expect(b.receipts[key]).toBe(SEEDS.length);
      const v = plo6ShownVerdict(st.hero, st.gs)!;
      // no decision inside the error: the change is outside 2 errors of the price
      expect(Math.abs(v.equity - v.price)).toBeGreaterThanOrEqual(PLO6_SHOWN_Z * v.se);
      expect(v.key.startsWith('plo6|')).toBe(true);
      // the response validator admits exactly this transition, on the request alone
      const amount = on === 'call' ? Math.round(v.paid * 100) / 100 : null;
      expect(plo6ShownAdmits(st.hero, st.gs, off, on, amount)).toBe(true);
      expect(plo6ShownAdmits(st.hero, st.gs, on, off, amount)).toBe(false);
    },
    300_000
  );

  it('inside the error band the decision given stands', () => {
    const p = replayProfiles('cash')[0];
    const st = spotOf(BAND_FX);
    const v = plo6ShownVerdict(st.hero, st.gs)!;
    expect(v).not.toBeNull();
    expect(Math.abs(v.equity - v.price)).toBeLessThan(PLO6_SHOWN_Z * v.se);
    expect(v.callPriced).toBe(false);
    expect(v.foldPriced).toBe(false);
    expect(replayAt(st, p, SEEDS, ON).kinds).toEqual(replayAt(st, p, SEEDS, BASE).kinds);
    // a shorter stack moves the price inside the same cell to 2.5 errors under the equity: the call is priced
    const target = v.equity - 2.5 * v.se;
    if (target > 0.01) {
      const stack = (target * st.gs.pot) / (1 - target);
      const w = plo6ShownVerdict({ ...st.hero, stack } as never, st.gs)!;
      expect(w.key).toBe(v.key);
      expect(w.callPriced).toBe(true);
    }
  }, 300_000);

  it('off is off: absent and false decide identically at every fixture node', () => {
    const p = replayProfiles('cash')[0];
    for (const fx of [CALL_FX, FOLD_FX, MW_FX, RAISED_FX, BAND_FX]) {
      const st = spotOf(fx);
      const a = replayAt(st, p, [1, 7, 42], BASE);
      const b = replayAt(st, p, [1, 7, 42], { plo6RiverFacingBetIsPricedOnShownHands: false });
      expect(JSON.stringify(b.decisions)).toBe(JSON.stringify(a.decisions));
      expect(Object.keys(a.receipts).filter((k) => k.startsWith('plo6_river_shown'))).toEqual([]);
    }
  }, 300_000);

  it('one function of the node: the same verdict on every call and with Math.random replaced (multiway included)', () => {
    for (const fx of [CALL_FX, MW_FX]) {
      const st = spotOf(fx);
      const first = JSON.stringify(plo6ShownVerdict(st.hero, st.gs));
      const real = Math.random;
      let x = 0.123;
      Math.random = () => (x = (x * 9301 + 49297) % 1);
      try {
        expect(JSON.stringify(plo6ShownVerdict(st.hero, st.gs))).toBe(first);
      } finally {
        Math.random = real;
      }
      expect(
        JSON.stringify(plo6ShownVerdict(structuredClone(st.hero), structuredClone(st.gs)))
      ).toBe(first);
    }
  });

  it('scope: the turn, PLO5 and a tournament are outside', () => {
    const st = spotOf(CALL_FX);
    expect(plo6ShownSpot(st.hero, st.gs)).not.toBeNull();
    expect(plo6ShownSpot(st.hero, { ...st.gs, stage: 'turn' } as never)).toBeNull();
    expect(plo6ShownSpot(st.hero, { ...st.gs, gameVariant: 'plo5' } as never)).toBeNull();
    expect(plo6ShownSpot(st.hero, { ...st.gs, gameMode: 'tournament' } as never)).toBeNull();
    expect(PLO6_SHOWN_RANGE_VERSION).toBe((TABLES as { version: string }).version);
  });

  it('on costs less than 3x off at the multiway node (measureRelativeCost)', () => {
    const st = spotOf(MW_FX);
    const p = replayProfiles('cash')[0];
    const cost = measureRelativeCost(
      () => replayAt(st, p, [1, 2], ON),
      () => replayAt(st, p, [1, 2], BASE)
    );
    console.info(`[plo6 river shown hands] ratio ${cost.ratio.toFixed(2)} (limit 3)`);
    expect(cost.ratio).toBeLessThan(3);
  }, 300_000);
});
