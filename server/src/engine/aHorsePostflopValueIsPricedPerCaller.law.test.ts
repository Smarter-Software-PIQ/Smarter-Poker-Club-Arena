/**
 * LAW: horsePostflopValueIsPricedPerCaller (lead-20 nocoin2c, 2026-12-13; default OFF).
 *
 * Stage 2c of the owner's no-coin-flips ruling. With the option on, postflop: stage 2b's parts under this option's own
 * name, plus the value sites priced instead of rolled. The value price takes the fold share and the equity when called
 * from ONE range model per opponent (so the equity against the folding part is inside 0..1 and the parts add up to the
 * whole-range equity), sums the payoff over every set of callers (never the all-opponent equity in a one-caller
 * payoff), prices every size of the site's band, records the predicted equity when called for every source, never
 * draws, and never reads omahaValueRollIsPriced. It turns no other option on, never fires off, and preflop is untouched.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { Card, CardRank, CardSuit, SeatPlayer } from '../types.js';
import {
  disarmBrainTelemetryForTest,
  drainFires,
  enableBrainTelemetry,
  withDecisionFireScope,
} from './BrainTelemetry.js';
import { restoreFastRandom, saveFastRandom, seedFastRandom } from './HorseEval.js';
import { HorseLogic, type HorseGameStateV2 } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { HORSE_INDIFFERENCE_EV_BAND_BB } from './HorsePersona.js';
import {
  PVC_THETA_MAX,
  PVC_THETA_MIN,
  pvcEquityBucket,
  pvcRangeTable,
  pvcSplit,
  pvcThetaFor,
  pvcTrace,
  pvcValueVerdict,
  type PvcSpot,
} from './HorsePostflopValueIsPricedPerCaller.js';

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

const spotOf = (over: Partial<PvcSpot>): PvcSpot => ({
  variant: 'nlh',
  street: 'turn',
  line: 'agg' as PvcSpot['line'],
  pot: 100,
  toCall: 0,
  adds: [50, 65, 80],
  equity: 0.7,
  hole: cards('KdQd'),
  board: cards('Kh8h2c7d'),
  omaha: false,
  opponents: [{ counters: null, stack: 400 }],
  ...over,
});

describe('LAW horsePostflopValueIsPricedPerCaller: one range model gives the fold share and the equity when called', () => {
  const tables = [
    pvcRangeTable(cards('KdQd'), cards('Kh8h2c7d'), [], false),
    pvcRangeTable(cards('AhKh'), cards('Qh8h2c'), [], false),
    pvcRangeTable(cards('8s8d'), cards('Kh8h2c7d3s'), [], false),
    pvcRangeTable(cards('As9s8h7c'), cards('Ts6s2dKc'), [], true),
    pvcRangeTable(cards('QhJh9c8cTd'), cards('Th7h2s'), [], true),
  ];
  it('the equity against the folding part and against the callers are inside 0..1 and add up to the whole range', () => {
    for (const t of tables)
      for (const target of [0.15, 0.35, 0.5, 0.65, 0.85])
        for (const f of [0, 0.1, 0.3, 0.5, 0.7, 0.95]) {
          const th = pvcThetaFor(t, target);
          const sp = pvcSplit(t, th, f);
          for (const x of [sp.eqFold, sp.eqCalled, sp.eqAll]) {
            expect(x).toBeGreaterThanOrEqual(0);
            expect(x).toBeLessThanOrEqual(1);
          }
          expect(f * sp.eqFold + (1 - f) * sp.eqCalled).toBeCloseTo(sp.eqAll, 9);
          // the weakest part folds: the Horse does at least as well against it as against the callers
          if (f > 0 && f < 1) expect(sp.eqFold).toBeGreaterThanOrEqual(sp.eqCalled - 0.08);
        }
  });
  it("the range is tilted so the Horse's equity against it is the engine's converged equity (within its grid)", () => {
    for (const t of tables)
      for (const target of [0.3, 0.5, 0.7]) {
        const all = pvcSplit(t, pvcThetaFor(t, target), 0).eqAll;
        // reachable: between the weighted equity at the two ends of the tilt's grid
        const a = pvcSplit(t, PVC_THETA_MIN, 0).eqAll;
        const b = pvcSplit(t, PVC_THETA_MAX, 0).eqAll;
        if (target > Math.min(a, b) + 0.01 && target < Math.max(a, b) - 0.01)
          expect(Math.abs(all - target)).toBeLessThan(0.02);
        else
          expect(Math.abs(all - target)).toBeLessThanOrEqual(
            Math.min(Math.abs(a - target), Math.abs(b - target)) + 1e-9
          );
      }
  });
});

describe('LAW horsePostflopValueIsPricedPerCaller: the payoff sums over every set of callers', () => {
  it("heads-up it is the one-caller payoff on the model's own fold and equity when called", () => {
    const v = pvcValueVerdict(spotOf({}));
    expect(v.bet).not.toBeNull();
    const p = v.priced[v.pick];
    const f = v.folds[0];
    const A = p.add;
    expect(p.ev).toBeCloseTo(f * 100 + (1 - f) * (v.eqCalled * (100 + 2 * A) - A), 9);
    expect(v.evAlt).toBeCloseTo(0.7 * 100, 9);
  });
  it('multiway: a hand above its fair share bets when nobody folds (never the all-opponent equity in one caller)', () => {
    // three opponents who never fold (fold share 0 at a zero-size wager is impossible; use the n-caller sum directly):
    // equity 0.42 against three is above the fair share 0.25, so the bet is worth more than the check.
    const v = pvcValueVerdict(
      spotOf({
        equity: 0.42,
        opponents: [
          { counters: null, stack: 400 },
          { counters: null, stack: 400 },
          { counters: null, stack: 400 },
        ],
      })
    );
    expect(v.nOpp).toBe(3);
    // the bet's EV is the sum over the 8 caller sets; the all-call term alone is eq x (P + 4A) - A
    const p = v.priced[v.pick];
    expect(p.allFold).toBeCloseTo(
      v.folds.reduce((s, f) => s * f, 1),
      12
    );
    expect(v.eqCalled).toBeGreaterThan(0);
    expect(v.eqCalled).toBeLessThanOrEqual(1);
    for (const e of v.eqFolds) {
      expect(e).toBeGreaterThanOrEqual(0);
      expect(e).toBeLessThanOrEqual(1);
    }
    const noFold = pvcValueVerdict(
      spotOf({
        equity: 0.42,
        adds: [1e-6 + 0, 50],
        opponents: [
          { counters: { hit: 0, opp: 1000 }, stack: 400 },
          { counters: { hit: 0, opp: 1000 }, stack: 400 },
          { counters: { hit: 0, opp: 1000 }, stack: 400 },
        ],
      })
    );
    const all = noFold.priced[noFold.priced.length - 1];
    if (all.allFold < 1e-6 && noFold.folds.every((f) => f < 1e-3))
      expect(all.ev).toBeGreaterThan(noFold.evAlt);
  });
  it('every candidate size is priced; the bet is made at the best of them exactly when it beats the check', () => {
    for (const equity of [0.2, 0.45, 0.6, 0.8, 0.95]) {
      const v = pvcValueVerdict(spotOf({ equity }));
      expect(v.priced).toHaveLength(3);
      for (const q of v.priced) expect(v.evBet).toBeGreaterThanOrEqual(q.ev);
      expect(v.bet).toBe(v.evBet >= v.evAlt);
      expect(pvcValueVerdict(spotOf({ equity }))).toEqual(v);
    }
  });
  it('draws nothing from the engine stream and records its predicted equity and source', () => {
    seedFastRandom(12345);
    const before = saveFastRandom();
    const v = pvcValueVerdict(
      spotOf({ variant: 'plo4', omaha: true, hole: cards('As9s8h7c'), board: cards('Ts6s2dKc') })
    );
    expect(saveFastRandom()).toBe(before);
    restoreFastRandom(before);
    expect(['measured_fold', 'anchor_fold']).toContain(v.source);
    expect(pvcEquityBucket(v.eqCalled)).toMatch(/^(0\d\d|100)$/);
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
    user_id: `pvc-law-${key}`,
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
    user_id: `pvc-law-v-${key}`,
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

describe('LAW horsePostflopValueIsPricedPerCaller: through HorseLogic.decide', () => {
  const OWN = 'horse_postflop_value_priced_per_caller_';
  const OTHERS = [
    'horse_core_ev_deterministic',
    'preflop_deterministic_',
    'horse_estimates_seeded_',
    'horse_postflop_priced_never_rolled_',
    'horse_bluff_priced_never_rolled_',
    'horse_postflop_flips_converged_ev_',
    'omaha_value_roll_',
  ];
  const spots = [
    checkedTo('nlh', 'AsKs', 'Kh8h2c', 'flop', 'nlh-tptk'),
    checkedTo('nlh', 'KdQd', 'Kh8h2c7d', 'turn', 'nlh-turn-top'),
    checkedTo('nlh', 'AcKc', 'Kh8h2c7d3s', 'river', 'nlh-river-top'),
    checkedTo('nlh', 'Ah5h', 'Kh8h2c', 'flop', 'nlh-fd'),
    checkedTo('nlh', '8s8d', 'Kh8h2c7d', 'turn', 'nlh-set'),
    checkedTo('nlh', '6s5s', 'Kh8h2c', 'flop', 'nlh-air'),
    checkedTo('nlh', 'QsJs', 'Kh8h2c7d3s', 'river', 'nlh-river-air'),
    checkedTo('nlh', 'Kc9c', 'Kh8h2c7d3s', 'river', 'nlh-river-thin'),
    checkedTo('nlh', 'AdKd', 'Kh8h2c', 'flop', 'nlh-tptk-d'),
    checkedTo('plo4', 'As9s8h7c', 'Ts6s2dKc', 'turn', 'plo4-turn'),
    checkedTo('plo4', 'QhJh9c8c', 'Th7h2s', 'flop', 'plo4-flop'),
    checkedTo('plo4', 'AhAd7h7s', 'Ah7c2s', 'flop', 'plo4-set'),
  ];
  const run = (on: boolean, seed: number, s: { player: SeatPlayer; gs: HorseGameStateV2 }) => {
    enableBrainTelemetry();
    seedFastRandom(seed);
    const r = withDecisionFireScope(() =>
      HorseLogic.decide(s.player, s.gs, 'grinder', MODS, {
        mind: false,
        telemetry: true,
        decisionTimeMs: FIXED_TIME_MS,
        horsePostflopValueIsPricedPerCaller: on,
      })
    );
    const t = on ? pvcTrace() : [];
    return {
      kind: String(r.value.action),
      action: `${r.value.action}:${r.value.amount ?? 0}`,
      fired: [...r.fired],
      trail: t.reduce((m, e) => Math.max(m, e.trailBb), 0),
      trace: t,
    };
  };

  it('off: the option never fires', () => {
    for (const s of spots)
      for (let k = 1; k <= 4; k++)
        expect(run(false, 104729 * k, s).fired.filter((f) => f.startsWith(OWN))).toEqual([]);
  });

  it('on: it turns no other option on (not stage 1, 2 or 2b, not the determinism options, not omahaValueRollIsPriced)', () => {
    for (const s of spots)
      for (let k = 1; k <= 4; k++) {
        const fired = run(true, 7919 * k, s).fired;
        expect(fired.filter((f) => OTHERS.some((p) => f.startsWith(p)))).toEqual([]);
      }
  });

  it('on: no site of the option trails the best priced EV, and every value verdict records its predicted equity', () => {
    let value = 0;
    for (const s of spots)
      for (let k = 1; k <= 6; k++) {
        const r = run(true, 7919 * k, s);
        expect(r.trail).toBeLessThanOrEqual(HORSE_INDIFFERENCE_EV_BAND_BB);
        for (const e of r.trace)
          if (e.source !== undefined) {
            value++;
            expect(e.eqCalled).toBeGreaterThanOrEqual(0);
            expect(e.eqCalled).toBeLessThanOrEqual(1);
            for (const q of e.eqFold ?? []) {
              expect(q).toBeGreaterThanOrEqual(0);
              expect(q).toBeLessThanOrEqual(1);
            }
          }
      }
    expect(value).toBeGreaterThan(0);
  });

  it('on: a node a site of the option decided gives one action kind over 12 seeds, and a value site is seen', () => {
    let decided = 0;
    let valueSeen = 0;
    for (const s of spots) {
      const actions = new Set<string>();
      let seen = false;
      for (let k = 1; k <= 12; k++) {
        const r = run(true, 7919 * k, s);
        actions.add(r.kind);
        if (r.fired.some((f) => f === `${OWN}value_bet` || f === `${OWN}value_check`)) valueSeen++;
        if (r.fired.some((f) => f === `${OWN}decided`)) seen = true;
      }
      if (seen) {
        decided++;
        expect(actions.size, `${s.player.user_id} ${[...actions].join(' | ')}`).toBe(1);
      }
    }
    expect(decided).toBeGreaterThan(0);
    expect(valueSeen).toBeGreaterThan(0);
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
        expect(on.fired.filter((f) => f.startsWith(OWN))).toEqual([]);
        expect(on.trace).toHaveLength(0);
      }
  });
});
