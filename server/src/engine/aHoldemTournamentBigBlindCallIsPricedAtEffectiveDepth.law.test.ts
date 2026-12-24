/**
 * LAW: THE BIG BLIND'S FOLD TO ONE SMALL OPEN IS PRICED AT THE EFFECTIVE DEPTH, AND ONLY A FOLD IS REPLACED
 * (holdemTournamentBigBlindCallIsPricedAtEffectiveDepth, default OFF; HorseHoldemTournamentBigBlindCall.ts, wired in
 * HorseHoldemTournamentRaiseDefenceWiring.bigBlindCallAnswer).
 *
 * Why (lane bbcall24, 2026-12-22): the preflop policy read the Horse's own stack where the question is what he can win or
 * lose against this raiser. At 12 bb or less of his own there was no call at all, so the same 11.5 bb effective pot was
 * called with 0% of hands on 11.5 bb of his own and with over 40% on 40 bb of his own. 14,979 folds a week held a hand worth
 * +0.918 +/- 0.116 bb called.
 *
 * Every whole decision goes through HorseLogic.decide with the production switch snapshot (as the older blind law does).
 */
// The production switch snapshot is read through productionDecideOpts, where no scanner sees it: a change to it runs this test.
// @reads-docs: docs/horse-option-switch-state.json
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { HorseLogic } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { seedFastRandom } from './HorseEval.js';
import { withFrozenDecisionClock } from './testing/frozenDecisionClock.js';
import { seedHorseBetSizeRandom } from './horsePublicBetSize.js';
import { seedHorseTimingRandom } from './horsePublicActionTime.js';
import { drainFires, enableBrainTelemetry } from './BrainTelemetry.js';
import { HOLDEM_CLASSES, holdemClassComboCount } from './HorseHoldemTournamentAllInCall.js';
import {
  BIG_BLIND_CALL_MARGIN_BB,
  BIG_BLIND_CALL_OPTION,
  bigBlindOpenerFold,
  bigBlindOpenerGroup,
  bigBlindRealisedShare,
  priceBigBlindCall,
  type BigBlindOpenerGroup,
} from './HorseHoldemTournamentBigBlindCall.js';
import {
  BIG_BLIND_CALL_OPENER_FOLD,
  BIG_BLIND_CALL_OPEN_RANGES,
  BIG_BLIND_CALL_SHARE,
} from './HorseHoldemTournamentBigBlindCall.data.js';
import {
  BASE_MODS,
  BASE_STYLE,
  buildRaiseDefenceSpot,
  cards,
  productionDecideOpts,
  type Act,
  type RaiseDefenceSpotSpec,
} from './HorseHoldemTournamentRaiseDefence.spots.js';
import { OPTION_SWITCH_RELEASE_DEFAULT_OFF } from './HorseOptionSwitch.js';
import {
  HAND_OPTION_RECEIPT_OPTIONS,
  HAND_OPTION_RULE_RECEIPTS,
} from './HorseHandOptionReceipts.js';
import { measureRelativeCost } from '../testing/relativeCost.js';

const ON = { [BIG_BLIND_CALL_OPTION]: true };
const ROBUST = { holdemTournamentBlindDefenceIsRobustlyPriced: true };
const BB = 100;
const NINE = [1, 2, 3, 4, 5, 6, 7, 8, 9];
const read = (f: string) => JSON.parse(readFileSync(new URL(f, import.meta.url), 'utf8'));
const combo = (c: string) =>
  c.length === 2 ? `${c[0]}c${c[1]}d` : c.endsWith('s') ? `${c[0]}c${c[1]}c` : `${c[0]}c${c[1]}d`;
const SOME = HOLDEM_CLASSES.filter((_, i) => i % 4 === 1);
let PROD: Record<string, unknown> = {};
beforeAll(async () => {
  PROD = await productionDecideOpts();
  enableBrainTelemetry();
});
afterEach(() => {
  HorseMind.reset();
  vi.restoreAllMocks();
});

interface Spot {
  own: number;
  raiser: number;
  opener?: number;
  open?: number;
  hero?: 8 | 9;
  caller?: number;
  allIn?: boolean;
}
/** Nine dealt, button 7, small blind 8, big blind 9; one open, everyone else folds up to the Horse. */
function spot(s: Spot, c: string): RaiseDefenceSpotSpec {
  const op = s.opener ?? 7;
  const hero = s.hero ?? 9;
  const pre: Act[] = [];
  for (const seat of NINE) {
    if (seat === hero) break;
    if (seat === op)
      pre.push(s.allIn ? [seat, 'all_in', 0] : [seat, 'raise', (s.open ?? 2.2) * BB]);
    else if (seat === s.caller) pre.push([seat, 'call', (s.open ?? 2.2) * BB]);
    else pre.push([seat, 'fold', 0]);
  }
  const stacks = Object.fromEntries(NINE.map((x) => [x, 30 * BB]));
  stacks[hero] = s.own * BB;
  stacks[op] = s.raiser * BB;
  return {
    bb: BB,
    seats: NINE,
    dealer: 7,
    hero,
    heroCards: combo(c),
    stacks,
    preflop: pre,
    ante: 'bba',
    playersLeft: 60,
    spotsPaid: 6,
  };
}
type Tour = Record<string, unknown>;
function decide(
  spec: RaiseDefenceSpotSpec,
  extra: Record<string, unknown>,
  seed = 1,
  tour: Tour = {}
) {
  const { gs, player } = buildRaiseDefenceSpot(spec);
  Object.assign(gs.tournament as never, tour);
  HorseMind.reset();
  seedFastRandom(seed);
  seedHorseBetSizeRandom(seed ^ 0x5bd1e995);
  seedHorseTimingRandom(seed ^ 0x9e3779b9);
  drainFires();
  const d = withFrozenDecisionClock(() =>
    HorseLogic.decide(
      player,
      gs,
      BASE_STYLE as never,
      BASE_MODS as never,
      {
        ...PROD,
        ...extra,
        telemetry: true,
        observeMind: false,
        decisionTimeMs: 1795000000000,
      } as never
    )
  );
  const fires = drainFires()
    .map((f) => f.feature)
    .filter((f) => f.startsWith('holdem_tournament_big_blind_call'));
  return { action: String(d.action), amount: d.amount ?? null, fires };
}
/** The share of all hands answered with one of `acts`. */
const share = (s: Spot, extra: Record<string, unknown>, acts = ['call']) => {
  let n = 0;
  for (const c of HOLDEM_CLASSES)
    if (acts.includes(decide(spot(s, c), extra).action)) n += holdemClassComboCount(c);
  return n / 1326;
};

describe("the big blind's fold to one small open is priced at the effective depth", () => {
  it('THE DEFECT: with the option off the same effective pot is called or not by the size of his own stack', () => {
    expect(share({ own: 11.5, raiser: 40 }, {})).toBe(0);
    expect(share({ own: 40, raiser: 11.5 }, {})).toBeGreaterThan(0.3);
  }, 120_000);
  it('with it on, a stack of his own the size of the effective one calls too', () => {
    const going = ['call', 'all_in', 'raise'];
    expect(share({ own: 11.5, raiser: 40 }, {}, going)).toBeLessThan(0.2);
    expect(share({ own: 11.5, raiser: 40 }, ON, going)).toBeGreaterThan(0.5);
    expect(share({ own: 14, raiser: 14, opener: 3 }, ON)).toBeGreaterThan(0.2);
  }, 120_000);

  it('equals an independent calculation to 1e-9 bb (lane bbcall24/indep.py)', () => {
    const rows = read('./HorseHoldemTournamentBigBlindCall.indep.json') as Array<
      Record<string, number | null> & { c: string; group: BigBlindOpenerGroup; action: string }
    >;
    expect(rows.length).toBeGreaterThan(1000);
    const seen = new Set<string>();
    for (const r of rows) {
      const n = (k: string) => r[k] as number;
      let asked = 0;
      const v = priceBigBlindCall({
        cards: cards(combo(r.c)) as never,
        group: r.group,
        potBB: n('pot'),
        callBB: n('open') - 1,
        heroBB: n('own'),
        raiserBB: n('other'),
        heroBetBB: 1,
        openBB: n('open'),
        canShove: true,
        bubbleFactor: () => {
          asked++;
          return n('f');
        },
      })!;
      expect(v.action, JSON.stringify(r)).toBe(r.action);
      seen.add(v.action);
      if (asked === 0) {
        // the prize model is asked only after a chip price clears the margin
        expect(v.action).toBe('fold');
        if (n('f') > 1) continue;
      }
      expect(Math.abs(v.call - n('call'))).toBeLessThan(1e-9);
      expect(Math.abs(v.lowerCall - n('lower'))).toBeLessThan(1e-9);
      if (r.allIn === null) expect(v.allIn).toBeNull();
      else expect(Math.abs(v.allIn! - n('allIn'))).toBeLessThan(1e-9);
    }
    expect([...seen].sort()).toEqual(['all_in', 'call', 'fold']);
  });

  it('ONLY A FOLD IS REPLACED, by the call or (12 bb effective or less) the all in; the same answer on every seed', () => {
    let called = 0;
    let jammed = 0;
    let kept = 0;
    for (const s of [
      { own: 7, raiser: 30 },
      { own: 11, raiser: 30, opener: 3 },
      { own: 15, raiser: 30, opener: 6 },
      { own: 20, raiser: 20 },
      { own: 24, raiser: 40, opener: 5, open: 2 },
      { own: 40, raiser: 10 },
    ])
      for (const c of SOME)
        for (const seed of [1, 7]) {
          const off = decide(spot(s, c), {}, seed);
          const on = decide(spot(s, c), ON, seed);
          expect(off.fires).toEqual([]);
          if (off.action !== 'fold') {
            expect([on.action, on.amount]).toEqual([off.action, off.amount]);
            expect(on.fires).toEqual([]);
            kept++;
          } else if (on.action === 'call') {
            expect(on.amount).toBeCloseTo(((s as Spot).open ?? 2.2) * BB - BB, 6);
            expect(on.fires).toContain('holdem_tournament_big_blind_call_call');
            called++;
          } else if (on.action === 'all_in') {
            expect(Math.min(s.own, s.raiser)).toBeLessThanOrEqual(12);
            jammed++;
          } else expect(on.action).toBe('fold');
        }
    expect(called).toBeGreaterThan(50);
    expect(jammed).toBeGreaterThan(5);
    expect(kept).toBeGreaterThan(50);
  }, 240_000);

  it('the answer is a function of the state: Math.random cannot move it, and false is absent', () => {
    for (const c of ['K7s', 'QJo', 'A5o', '72o', '66']) {
      const s = spot({ own: 11, raiser: 30 }, c);
      const a = decide(s, ON);
      vi.spyOn(Math, 'random').mockReturnValue(0.999);
      const b = decide(s, ON, 42);
      vi.restoreAllMocks();
      expect([b.action, b.amount]).toEqual([a.action, a.amount]);
      const off = decide(s, {});
      const f = decide(s, { [BIG_BLIND_CALL_OPTION]: false });
      expect([f.action, f.amount]).toEqual([off.action, off.amount]);
    }
  }, 60_000);

  it('every other node is untouched', () => {
    const base: Spot = { own: 11, raiser: 30 };
    const cases: Array<[string, Spot, Tour]> = [
      ['the small blind', { ...base, hero: 8 }, {}],
      ['an open above 2.5 bb', { ...base, open: 2.7 }, {}],
      ['a caller in between', { ...base, opener: 5, caller: 6 }, {}],
      ['an open that is all in', { own: 20, raiser: 9, allIn: true }, {}],
      ['a call that is all in', { own: 2.1, raiser: 30, open: 2.2 }, {}],
      ['deeper than 25 bb', { own: 28, raiser: 28 }, {}],
      ['a satellite', base, { satellite: true }],
      ['an unfinished tournament context', base, { contextStatus: 'partial' }],
    ];
    for (const [name, s, t] of cases)
      for (const c of SOME) {
        const off = decide(spot(s, c), {}, 1, t);
        const on = decide(spot(s, c), ON, 1, t);
        expect([on.action, on.amount, on.fires], `${name} ${c}`).toEqual([
          off.action,
          off.amount,
          [],
        ]);
      }
    // near the bubble it stands down and says so
    for (const c of SOME) {
      const off = decide(spot(base, c), {}, 1, { nearBubble: true });
      const on = decide(spot(base, c), ON, 1, { nearBubble: true });
      expect([on.action, on.amount]).toEqual([off.action, off.amount]);
      if (off.action === 'fold')
        expect(on.fires).toEqual(['holdem_tournament_big_blind_call_bubble_stand_down_seen']);
    }
  }, 240_000);

  it('ORDER with the older blind defence: this option owns the folds of its node, the older one the rest', () => {
    let own = 0;
    for (const s of [
      { own: 11, raiser: 30 },
      { own: 18, raiser: 30, opener: 3 },
    ])
      for (const c of SOME) {
        const off = decide(spot(s, c), {});
        const mine = decide(spot(s, c), ON);
        const older = decide(spot(s, c), ROBUST);
        const both = decide(spot(s, c), { ...ON, ...ROBUST });
        const want = off.action === 'fold' ? mine : older;
        expect([both.action, both.amount], c).toEqual([want.action, want.amount]);
        if (off.action === 'fold') own++;
      }
    expect(own).toBeGreaterThan(30);
    // outside its node (the small blind) the older option answers as if this one were off
    for (const c of SOME) {
      const s = spot({ own: 11, raiser: 30, hero: 8 }, c);
      const both = decide(s, { ...ON, ...ROBUST });
      const older = decide(s, ROBUST);
      expect([both.action, both.amount]).toEqual([older.action, older.amount]);
    }
  }, 240_000);

  it('the weakest hands stay folded at every seat and depth; a dearer bubble never adds a call', () => {
    const price = (c: string, g: BigBlindOpenerGroup, d: number, f: number) =>
      priceBigBlindCall({
        cards: cards(combo(c)) as never,
        group: g,
        potBB: g === 'sb' ? 4.2 : 4.7,
        callBB: 1.2,
        heroBB: d,
        raiserBB: d,
        heroBetBB: 1,
        openBB: 2.2,
        canShove: true,
        bubbleFactor: () => f,
      })!;
    for (const g of ['ep', 'hj', 'co', 'btn', 'sb'] as const)
      for (const d of [6, 9, 11, 14, 17, 21, 25]) {
        for (const c of ['72o', '82o', '83o', '92o', '73o', '62o', '52o', '42o', '32o'])
          expect(price(c, g, d, 1).action, `${c} ${g} ${d}`).toBe('fold');
        for (const c of SOME) {
          const a = price(c, g, d, 1);
          const b = price(c, g, d, 1.5);
          if (a.action === 'fold') expect(b.action).toBe('fold');
          if (a.action === 'all_in')
            expect(a.allIn!).toBeGreaterThan(a.call + BIG_BLIND_CALL_MARGIN_BB);
          if (a.action !== 'fold') expect(a.lowerCall).toBeGreaterThan(BIG_BLIND_CALL_MARGIN_BB);
        }
      }
  });

  it('the raiser is seated from the blinds really posted: a dead small blind moves nobody', () => {
    const live = [1, 2, 3, 4, 5, 6, 7, 8, 9]; // button 7, small blind 8, big blind 9
    const at = (s: number) => bigBlindOpenerGroup(s, live, 8);
    expect([8, 7, 6, 5, 4, 1].map(at)).toEqual(['sb', 'btn', 'co', 'hj', 'ep', 'ep']);
    const dead = [1, 2, 3, 4, 5, 6, 7, 9]; // nobody posted the small blind
    expect([7, 6, 5, 4].map((s) => bigBlindOpenerGroup(s, dead, null))).toEqual([
      'btn',
      'co',
      'hj',
      'ep',
    ]);
  });

  it('SELF-CALIBRATION: every own cell is its fit sample within 2 SE + 0.003, each player once, none above 30%', () => {
    const cal = read('./HorseHoldemTournamentBigBlindCall.calib.json');
    for (const [k, v] of Object.entries<{ raw: number; se: number; players: number; top: number }>(
      cal.folds
    )) {
      expect(Math.abs(BIG_BLIND_CALL_OPENER_FOLD[k] - v.raw), k).toBeLessThanOrEqual(1e-9);
      expect(v.players).toBeGreaterThanOrEqual(10);
      expect(v.top).toBeLessThanOrEqual(0.3);
    }
    expect(Object.keys(cal.folds).sort()).toEqual(Object.keys(BIG_BLIND_CALL_OPENER_FOLD).sort());
    for (const [k, v] of Object.entries<{ players: number; top: number }>(cal.ranges)) {
      const sum = BIG_BLIND_CALL_OPEN_RANGES[k].reduce((a, b) => a + b, 0);
      expect(Math.abs(sum - 1), k).toBeLessThan(1e-3);
      expect(v.players).toBeGreaterThanOrEqual(10);
      expect(v.top).toBeLessThanOrEqual(0.3);
    }
    const part: Record<string, number> = {
      'blindOpener:False': BIG_BLIND_CALL_SHARE.blindOpener[0],
      'blindOpener:True': BIG_BLIND_CALL_SHARE.blindOpener[1],
      'short:False': BIG_BLIND_CALL_SHARE.short[0],
      'short:True': BIG_BLIND_CALL_SHARE.short[1],
      ...Object.fromEntries(
        Object.entries(BIG_BLIND_CALL_SHARE.shape).map(([k, v]) => [`shape:${k}`, v])
      ),
    };
    expect(Object.keys(part).sort()).toEqual(Object.keys(cal.share).sort());
    for (const [k, v] of Object.entries<{ raw: number; se: number }>(cal.share))
      expect(Math.abs(part[k] - v.raw), k).toBeLessThanOrEqual(2 * v.se + 0.003);
    // the opener folds more the later he opened and the more he must add
    for (const a of [7, 12])
      expect(bigBlindOpenerFold('btn', a).fold).toBeGreaterThan(bigBlindOpenerFold('ep', a).fold);
    expect(bigBlindRealisedShare('KJo', 'btn', 20)).toBeGreaterThan(
      bigBlindRealisedShare('A2o', 'btn', 20)
    );
  });

  it('is registered dark, with a per-hand receipt for each change', () => {
    expect(OPTION_SWITCH_RELEASE_DEFAULT_OFF).toContain(BIG_BLIND_CALL_OPTION);
    expect(HAND_OPTION_RECEIPT_OPTIONS).toContain(BIG_BLIND_CALL_OPTION);
    for (const k of ['call', 'all_in'])
      expect(
        (HAND_OPTION_RULE_RECEIPTS as Record<string, string>)[
          `holdem_tournament_big_blind_call_${k}`
        ]
      ).toBe(BIG_BLIND_CALL_OPTION);
  });

  it('costs at most 1.5x the decision, and its own step at most 0.1 ms at the 99th percentile', () => {
    const specs = SOME.slice(0, 24).map((c, i) =>
      spot({ own: i % 2 ? 11 : 18, raiser: 30, opener: 3 + (i % 5) }, c)
    );
    const run = (x: Record<string, unknown>) => () => {
      for (const s of specs) decide(s, x);
    };
    const cost = measureRelativeCost(run(ON), run({}), { warmupRounds: 3, rounds: 9 });
    expect(cost.ratio).toBeLessThanOrEqual(1.5);
    const own: number[] = [];
    for (let i = 0; i < 2200; i++) {
      const c = HOLDEM_CLASSES[i % 169];
      const hand = cards(combo(c)) as never;
      const t = performance.now();
      priceBigBlindCall({
        cards: hand,
        group: (['ep', 'hj', 'co', 'btn', 'sb'] as const)[i % 5],
        potBB: 4.7,
        callBB: 1.2,
        heroBB: 6 + (i % 19),
        raiserBB: 30,
        heroBetBB: 1,
        openBB: 2.2,
        canShove: true,
        bubbleFactor: () => 1.1,
      });
      if (i >= 200) own.push(performance.now() - t);
    }
    own.sort((a, b) => a - b);
    expect(own[Math.floor(own.length * 0.99)]).toBeLessThanOrEqual(0.1);
  }, 240_000);
});
