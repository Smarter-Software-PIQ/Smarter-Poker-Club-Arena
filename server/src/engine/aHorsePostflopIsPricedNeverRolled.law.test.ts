/**
 * LAW: horsePostflopIsPricedNeverRolled PRICES THE POSTFLOP DECISION, NEVER ROLLS IT (lead-20 nocoin20, 2026-12-13;
 * default OFF). Stage 2 of the owner's no-coin-flips ruling.
 *
 * 1. The value price (HorsePostflopIsPricedNeverRolled.ts): the bet is made exactly when
 *    F P + (1 - F)(eqCalled (P + 2A - C) - A) beats the check (eq P) or the call; where the measured people cell
 *    qualifies the equity when called is read from it (source measured_continuing_range), otherwise the recorded
 *    fallback (source fallback_half_equity); the verdict always names its source.
 * 2. The measured table: every written cell holds at least 4 people and 10 hands, each person counted once, and its
 *    window ends before the first grade day.
 * 3. The V38 tie rule (HorseEvEngine pricedTie): no draw is consumed; a gap beyond 2 SE is the higher EV, a gap inside
 *    it the action that risks the fewest chips.
 * 4. Through HorseLogic.decide: off, the option never fires; on, it turns none of the three older determinism options
 *    on, changes nothing preflop, and a node it priced gives one action kind on every seed of the strategy stream.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { Card, CardRank, CardSuit, SeatPlayer } from '../types.js';
import {
  disarmBrainTelemetryForTest,
  drainFires,
  enableBrainTelemetry,
  withDecisionFireScope,
} from './BrainTelemetry.js';
import { evaluateSpot, riverCallVerdict } from './HorseEvEngine.js';
import { seedFastRandom } from './HorseEval.js';
import { HorseLogic, type HorseGameStateV2 } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import {
  postflopActionRisk,
  postflopEquitySe,
  postflopPricedTrace,
  postflopSizeBucket,
  postflopValueCellOf,
  postflopValueVerdict,
} from './HorsePostflopIsPricedNeverRolled.js';
import { POSTFLOP_VALUE_CONTINUING_RANGES } from './HorsePostflopValueContinuingRanges.data.js';

const SUITS: Record<string, CardSuit> = { c: 'clubs', d: 'diamonds', h: 'hearts', s: 'spades' };
const cards = (text: string): Card[] => {
  const out: Card[] = [];
  for (let i = 0; i + 1 < text.length; i += 2)
    out.push({ rank: text[i] as CardRank, suit: SUITS[text[i + 1]] });
  return out;
};
const MODS = { tightness: 1, aggression: 1, bluffFreq: 1, sizingMultiplier: 1 };
const FIXED_TIME_MS = Date.UTC(2026, 11, 13, 12, 0, 0);

afterEach(() => {
  drainFires();
  disarmBrainTelemetryForTest();
  HorseMind.reset();
});

describe('LAW horsePostflopIsPricedNeverRolled: the value price', () => {
  const spot = (over: Partial<Parameters<typeof postflopValueVerdict>[0]> = {}) =>
    postflopValueVerdict({
      variant: 'nlh',
      street: 'river',
      line: 'agg',
      pot: 100,
      toCall: 0,
      add: 50,
      equity: 0.8,
      hole: cards('AsKs'),
      board: cards('Kd7c2s9h3d'),
      opponents: [{ counters: null }],
      ...over,
    });

  it('the size cell is the wager beyond the call over the pot it is made into', () => {
    expect(postflopSizeBucket(100, 0, 30)).toBe('<=33');
    expect(postflopSizeBucket(100, 0, 50)).toBe('34-55');
    expect(postflopSizeBucket(100, 0, 75)).toBe('56-80');
    expect(postflopSizeBucket(100, 0, 100)).toBe('81-100');
    expect(postflopSizeBucket(100, 0, 150)).toBe('>pot');
    expect(postflopSizeBucket(100, 50, 150)).toBe('56-80');
  });

  it('hold-em heads-up with a qualifying cell reads the measured continuing range and names it', () => {
    expect(postflopValueCellOf('nlh', 'river', 'cont:open:bet:call', '34-55')).not.toBeNull();
    const v = spot();
    expect(v.source).toBe('measured_continuing_range');
    expect(v.cell).toBe('nlh:river|cont:open:bet:call|34-55');
    expect(v.eqCalled).toBeGreaterThanOrEqual(0);
    expect(v.eqCalled).toBeLessThanOrEqual(1);
    const evBet = v.fold * 100 + (1 - v.fold) * (v.eqCalled * (100 + 2 * 50) - 50);
    expect(v.evBet).toBeCloseTo(evBet, 9);
    expect(v.evAlt).toBeCloseTo(0.8 * 100, 9);
    expect(v.bet).toBe(v.evBet > v.evAlt);
  });

  it('no qualifying cell (multiway, Omaha, an unmeasured size) is the recorded fallback, and says so', () => {
    const multi = spot({ opponents: [{ counters: null }, { counters: null }] });
    expect(multi.source).toBe('fallback_half_equity');
    expect(multi.cell).toBeNull();
    const plo = spot({ variant: 'plo4', hole: cards('AsKsQhJh') });
    expect(plo.source).toBe('fallback_half_equity');
    expect(postflopValueCellOf('nlh', 'river', 'cont:open:bet:call', '>pot')).toBeNull();
    const over = spot({ add: 160 });
    expect(over.source).toBe('fallback_half_equity');
    const F = over.fold;
    expect(over.eqCalled).toBeCloseTo(
      Math.max(0, Math.min(1, (0.8 - ((1 + 0.8) / 2) * F) / (1 - F))),
      9
    );
  });

  it('a hand that beats the continuing range bets; one that loses to it checks; the same spot gives the same answer', () => {
    const nuts = spot({ hole: cards('KhKc'), equity: 0.97 });
    expect(nuts.bet).toBe(true);
    // six high: it beats nothing that calls, and the fold alone does not pay for the bet
    const weak = spot({ hole: cards('6h5h'), equity: 0.08 });
    expect(weak.bet).toBe(false);
    expect(spot({ hole: cards('KhKc'), equity: 0.97 })).toEqual(nuts);
  });

  it('nothing to price (no opponent, no chips beyond the call) is never a bet', () => {
    expect(spot({ opponents: [] }).bet).toBe(false);
    expect(spot({ add: 0 }).bet).toBe(false);
    expect(spot({ toCall: 50, add: 50 }).bet).toBe(false);
  });

  it('facing a bet the alternative is the call against his betting range', () => {
    const v = spot({ toCall: 50, add: 200, pot: 150, hole: cards('KhKc'), equity: 0.95 });
    expect(Number.isFinite(v.evAlt)).toBe(true);
    expect(Number.isFinite(v.evBet)).toBe(true);
    expect(v.bet).toBe(v.evBet > v.evAlt);
  });

  it('the standard error and the risk order are what the tie rule reads', () => {
    expect(postflopEquitySe(0.5, 400)).toBeCloseTo(0.025, 9);
    expect(postflopEquitySe(0.5, 0)).toBe(0);
    expect(postflopActionRisk({ kind: 'check' }, 0)).toBe(0);
    expect(postflopActionRisk({ kind: 'fold' }, 30)).toBe(0);
    expect(postflopActionRisk({ kind: 'call' }, 30)).toBe(30);
    expect(postflopActionRisk({ kind: 'raise', amount: 90 }, 30)).toBe(120);
  });
});

describe('LAW horsePostflopIsPricedNeverRolled: the measured table', () => {
  it('every cell: at least 4 people and 10 hands, a share histogram, built strictly before the grade days', () => {
    const t = POSTFLOP_VALUE_CONTINUING_RANGES;
    expect(t.minPeople).toBeGreaterThanOrEqual(4);
    expect(t.minHands).toBeGreaterThanOrEqual(10);
    expect(t.maxShare).toBeLessThanOrEqual(0.3);
    expect(Date.parse(`${t.to.replace(' ', 'T')}Z`)).toBeLessThanOrEqual(
      Date.UTC(2026, 11, 8, 6, 0, 0)
    );
    const cells = Object.entries(
      t.cells as Record<string, { w: readonly number[]; people: number; n: number }>
    );
    expect(cells.length).toBeGreaterThan(0);
    for (const [k, c] of cells) {
      expect(c.people, k).toBeGreaterThanOrEqual(4);
      expect(c.n, k).toBeGreaterThanOrEqual(10);
      expect(c.w.length, k).toBe(10);
      expect(
        c.w.reduce((s, x) => s + x, 0),
        k
      ).toBeCloseTo(1, 2);
      expect(k.startsWith('nlh:'), k).toBe(true);
    }
  });
});

describe('LAW horsePostflopIsPricedNeverRolled: the V38 tie rule draws nothing', () => {
  const noDraw = () => {
    throw new Error('the priced tie must not draw');
  };
  const base = {
    pot: 100,
    toCall: 0,
    stack: 400,
    effectiveStack: 400,
    street: 'river' as const,
    inPosition: true,
    opponents: 1,
    realization: 1,
    rakeMarg: 0,
    minBet: 2,
    maxBet: 400,
    sizes: [0.5, 1],
  };

  it('evaluateSpot: one answer, no draw; with no standard error it is the best EV; a wide one is the least risk', () => {
    for (const equity of [0.2, 0.45, 0.55, 0.7, 0.9]) {
      const sharp = evaluateSpot({ ...base, equity, pricedTie: { equitySe: 0 }, rand: noDraw });
      expect(sharp.pricedTie).toBe('ev');
      expect(sharp.pick).toBe(sharp.best);
      const wide = evaluateSpot({ ...base, equity, pricedTie: { equitySe: 0.5 }, rand: noDraw });
      expect(wide.pricedTie === 'ev' || wide.pricedTie === 'lower_variance').toBe(true);
      const risk = (a: { kind: string; amount?: number }) => postflopActionRisk(a, 0);
      if (wide.pricedTie === 'lower_variance')
        expect(risk(wide.pick as never)).toBeLessThanOrEqual(risk(wide.best as never));
      expect(evaluateSpot({ ...base, equity, pricedTie: { equitySe: 0.5 }, rand: noDraw })).toEqual(
        wide
      );
    }
  });

  it('riverCallVerdict: beyond 2 SE the price decides; inside it the fold (the lower-variance answer); no draw', () => {
    const args = { pot: 100, toCall: 50, stack: 400, rakeMarg: 0, rand: noDraw };
    const required = riverCallVerdict({
      ...args,
      equity: 0.5,
      pricedTie: { equitySe: 0 },
    }).required;
    const far = riverCallVerdict({
      ...args,
      equity: required + 0.1,
      pricedTie: { equitySe: 0.01 },
    });
    expect(far).toMatchObject({ call: true, pricedTie: 'ev' });
    const below = riverCallVerdict({
      ...args,
      equity: required - 0.1,
      pricedTie: { equitySe: 0.01 },
    });
    expect(below).toMatchObject({ call: false, pricedTie: 'ev' });
    const close = riverCallVerdict({
      ...args,
      equity: required + 0.01,
      pricedTie: { equitySe: 0.02 },
    });
    expect(close).toMatchObject({ call: false, pricedTie: 'lower_variance' });
  });
});

function checkedTo(
  variant: 'nlh' | 'plo4',
  hole: string,
  board: string,
  stage: 'flop' | 'turn' | 'river',
  key: string
): { player: SeatPlayer; gs: HorseGameStateV2 } {
  const hero = {
    seat: 1,
    user_id: `pnr-law-${key}`,
    username: 'Hero',
    stack: 300,
    bet: 0,
    totalInvested: 6,
    is_folded: false,
    is_all_in: false,
    is_sitting_out: false,
    cards: cards(hole),
  } as SeatPlayer;
  const villain = {
    seat: 2,
    user_id: `pnr-law-v-${key}`,
    username: 'V',
    stack: 300,
    bet: 0,
    totalInvested: 6,
    is_folded: false,
    is_all_in: false,
    is_sitting_out: false,
    cards: [],
  } as SeatPlayer;
  return {
    player: hero,
    gs: {
      stage,
      pot: 13,
      currentBet: 0,
      toCall: 0,
      minRaise: 2,
      bigBlind: 2,
      smallBlind: 1,
      minRaiseTo: 2,
      maxRaiseTo: variant === 'nlh' ? 300 : 13,
      dealerSeat: 1,
      communityCards: cards(board),
      players: [hero, villain],
      actionHistory: [
        {
          stage: 'preflop',
          seat: 1,
          userId: hero.user_id,
          action: 'raise',
          amount: 6,
          timestamp: 1000,
        },
        {
          stage: 'preflop',
          seat: 2,
          userId: villain.user_id,
          action: 'call',
          amount: 6,
          timestamp: 2000,
        },
        { stage, seat: 2, userId: villain.user_id, action: 'check', amount: 0, timestamp: 3000 },
      ],
      gameVariant: variant,
      bettingStructure: variant === 'nlh' ? 'no_limit' : 'pot_limit',
      stateSchemaVersion: 1,
      legalActions: ['check', 'bet'],
      publicMemoryDomain: { version: 1, speed: 'table', ante: 'none' },
    } as HorseGameStateV2,
  };
}

function preflopSpot(variant: 'nlh' | 'plo4', hole: string, key: string) {
  const s = checkedTo(variant, hole, 'Kh8h2c', 'flop', key);
  const [hero, villain] = s.gs.players as SeatPlayer[];
  return {
    player: { ...hero, bet: 0, totalInvested: 0 } as SeatPlayer,
    gs: {
      ...s.gs,
      stage: 'preflop',
      pot: 3,
      currentBet: 2,
      toCall: 2,
      minRaiseTo: 4,
      maxRaiseTo: variant === 'nlh' ? 300 : 7,
      communityCards: [],
      players: [
        { ...hero, bet: 0, totalInvested: 0 },
        { ...villain, bet: 2, totalInvested: 2 },
      ],
      actionHistory: [],
      legalActions: ['fold', 'call', 'raise'],
    } as HorseGameStateV2,
  };
}

describe('LAW horsePostflopIsPricedNeverRolled: through HorseLogic.decide', () => {
  const OWN = 'horse_postflop_priced_never_rolled_';
  const OLDER = [
    'horse_core_ev_deterministic',
    'preflop_deterministic_',
    'horse_estimates_seeded_',
  ];
  const spots = [
    checkedTo('nlh', 'AsKs', 'Kh8h2c', 'flop', 'nlh-tptk'),
    checkedTo('nlh', 'KdQd', 'Kh8h2c7d', 'turn', 'nlh-turn-top'),
    checkedTo('nlh', 'AcKc', 'Kh8h2c7d3s', 'river', 'nlh-river-top'),
    checkedTo('nlh', 'Ah5h', 'Kh8h2c', 'flop', 'nlh-fd'),
    checkedTo('nlh', '8s8d', 'Kh8h2c7d', 'turn', 'nlh-set'),
    checkedTo('plo4', 'As9s8h7c', 'Ts6s2dKc', 'turn', 'plo4-turn'),
    checkedTo('plo4', 'QhJh9c8c', 'Th7h2s', 'flop', 'plo4-flop'),
  ];
  const run = (
    on: boolean,
    seed: number,
    s: { player: SeatPlayer; gs: HorseGameStateV2 }
  ): { kind: string; action: string; fired: string[]; trace: number } => {
    enableBrainTelemetry();
    seedFastRandom(seed);
    const r = withDecisionFireScope(() =>
      HorseLogic.decide(s.player, s.gs, 'grinder', MODS, {
        mind: false,
        telemetry: true,
        decisionTimeMs: FIXED_TIME_MS,
        horsePostflopIsPricedNeverRolled: on,
      })
    );
    return {
      kind: String(r.value.action),
      action: `${r.value.action}:${r.value.amount ?? 0}`,
      fired: [...r.fired],
      trace: on ? postflopPricedTrace().length : 0,
    };
  };

  it('off: the option never fires', () => {
    for (const s of spots)
      for (let k = 1; k <= 4; k++)
        expect(run(false, 104729 * k, s).fired.filter((f) => f.startsWith(OWN))).toEqual([]);
  });

  it('on: none of the three older determinism options is turned on', () => {
    for (const s of spots)
      for (let k = 1; k <= 4; k++) {
        const fired = run(true, 7919 * k, s).fired;
        expect(fired.filter((f) => OLDER.some((p) => f.startsWith(p)))).toEqual([]);
      }
  });

  it('on: a node a site of the option priced gives one action kind over 12 seeds, and the price is seen', () => {
    let priced = 0;
    for (const s of spots) {
      const kinds = new Set<string>();
      let seen = false;
      for (let k = 1; k <= 12; k++) {
        const r = run(true, 7919 * k, s);
        kinds.add(r.kind);
        if (
          r.fired.some(
            (f) =>
              f === `${OWN}value_bet` ||
              f === `${OWN}value_check` ||
              f === `${OWN}bluff_bet` ||
              f === `${OWN}bluff_check` ||
              f === `${OWN}v38_ev` ||
              f === `${OWN}v38_lower_variance`
          )
        )
          seen = true;
      }
      if (seen) {
        priced++;
        expect(kinds.size, `${s.player.user_id} ${[...kinds].join(' | ')}`).toBe(1);
      }
    }
    expect(priced).toBeGreaterThan(0);
  });

  it('preflop is untouched: on equals off on every seed, and the option records nothing', () => {
    for (const s of [
      preflopSpot('nlh', 'AsKs', 'pf-nlh-ak'),
      preflopSpot('nlh', '7d6d', 'pf-nlh-76'),
      preflopSpot('plo4', 'AsKsQhJh', 'pf-plo-akqj'),
      preflopSpot('plo4', '9s8s7h6h', 'pf-plo-9876'),
    ])
      for (let k = 1; k <= 8; k++) {
        const off = run(false, 15485863 * k, s);
        const on = run(true, 15485863 * k, s);
        expect(on.action).toBe(off.action);
        expect(on.fired.filter((f) => f.startsWith(OWN) && !f.endsWith('_decided'))).toEqual([]);
        expect(on.trace).toBe(0);
      }
  });
});
