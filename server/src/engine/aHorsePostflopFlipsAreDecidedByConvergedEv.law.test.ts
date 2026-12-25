/**
 * LAW: horsePostflopFlipsAreDecidedByConvergedEv (lead-20 nocoin2b, 2026-12-13; default OFF).
 *
 * Stage 2b of the owner's no-coin-flips ruling. With the option on, postflop: the V38 indifference draw is replaced by
 * the highest converged EV (no draw, no tie rule, no passive default: the pick trails the best EV by 0, inside the
 * engine's own 0.12 bb indifference limit), the rolled bluff sites are priced as horseBluffIsPricedNeverRolled prices
 * them, and a rolled bluff size is the position of the engine's own size band that price values highest (the midpoint
 * on a tie). It turns no other option on, it never fires off, and preflop is untouched.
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
import { HORSE_INDIFFERENCE_EV_BAND_BB } from './HorsePersona.js';
import {
  CONVERGED_EV_EQUITY_MULTIPLE,
  convergedEvSizePosition,
  convergedEvTrace,
} from './HorsePostflopFlipsAreDecidedByConvergedEv.js';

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

describe('LAW horsePostflopFlipsAreDecidedByConvergedEv: the V38 pick is the highest EV and draws nothing', () => {
  const noDraw = () => {
    throw new Error('the converged-EV pick must not draw');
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

  it('evaluateSpot: the pick IS the best candidate at every equity, facing a bet or not; no draw; one answer', () => {
    for (const toCall of [0, 40])
      for (const equity of [0.05, 0.2, 0.33, 0.45, 0.5, 0.55, 0.7, 0.9]) {
        const v = evaluateSpot({ ...base, toCall, equity, convergedEvPick: true, rand: noDraw });
        expect(v.convergedEv).toBeDefined();
        expect(v.pick).toBe(v.best);
        for (const a of v.candidates) expect(v.pick.ev).toBeGreaterThanOrEqual(a.ev);
        expect(v.best.ev - v.pick.ev).toBeLessThanOrEqual(HORSE_INDIFFERENCE_EV_BAND_BB);
        expect(
          evaluateSpot({ ...base, toCall, equity, convergedEvPick: true, rand: noDraw })
        ).toEqual(v);
      }
  });

  it('evaluateSpot: never a passive default: where a wager is the best EV, the wager is picked', () => {
    const v = evaluateSpot({ ...base, equity: 0.9, convergedEvPick: true, rand: noDraw });
    expect(v.best.kind).toBe('bet');
    expect(v.pick.kind).toBe('bet');
  });

  it('evaluateSpot: absent, the engine is unchanged (the field alone adds the verdict mark)', () => {
    const v = evaluateSpot({ ...base, equity: 0.9, rand: () => 0.5 });
    expect(v.convergedEv).toBeUndefined();
  });

  it('riverCallVerdict: the call exactly when its EV is not below the fold; no draw, also inside the old mix band', () => {
    const args = { pot: 100, toCall: 50, stack: 400, rakeMarg: 0, rand: noDraw };
    const required = riverCallVerdict({ ...args, equity: 0.5, convergedEvPick: true }).required;
    for (const d of [-0.1, -0.014, -0.001, 0.001, 0.014, 0.1]) {
      const v = riverCallVerdict({ ...args, equity: required + d, convergedEvPick: true });
      expect(v.call).toBe(v.evCall >= 0);
      expect(v.call).toBe(d > 0);
      expect(v.convergedEv?.flip).toBe(Math.abs(d) <= 0.015);
    }
  });
});

describe('LAW horsePostflopFlipsAreDecidedByConvergedEv: a rolled bluff size is the best-priced position of the band', () => {
  it('the midpoint unless an end is worth more; the higher end when it is; an unpriceable end is skipped', () => {
    expect(convergedEvSizePosition(() => 1, 1e-9)).toBe(0.5);
    expect(convergedEvSizePosition((u) => u, 1e-9)).toBe(1);
    expect(convergedEvSizePosition((u) => -u, 1e-9)).toBe(0);
    expect(convergedEvSizePosition((u) => (u === 1 ? null : -u), 1e-9)).toBe(0);
    expect(convergedEvSizePosition(() => null, 1e-9)).toBe(0.5);
    expect(convergedEvSizePosition((u) => (u === 0.5 ? 1 : 1 + 1e-12), 1e-9)).toBe(0.5);
    expect(CONVERGED_EV_EQUITY_MULTIPLE).toBe(3);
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
    user_id: `cev-law-${key}`,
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
    user_id: `cev-law-v-${key}`,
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

describe('LAW horsePostflopFlipsAreDecidedByConvergedEv: through HorseLogic.decide', () => {
  const OWN = 'horse_postflop_flips_converged_ev_';
  const OTHERS = [
    'horse_core_ev_deterministic',
    'preflop_deterministic_',
    'horse_estimates_seeded_',
    'horse_postflop_priced_never_rolled_',
    'horse_bluff_priced_never_rolled_',
  ];
  const spots = [
    checkedTo('nlh', 'AsKs', 'Kh8h2c', 'flop', 'nlh-tptk'),
    checkedTo('nlh', 'KdQd', 'Kh8h2c7d', 'turn', 'nlh-turn-top'),
    checkedTo('nlh', 'AcKc', 'Kh8h2c7d3s', 'river', 'nlh-river-top'),
    checkedTo('nlh', 'Ah5h', 'Kh8h2c', 'flop', 'nlh-fd'),
    checkedTo('nlh', '8s8d', 'Kh8h2c7d', 'turn', 'nlh-set'),
    checkedTo('nlh', '6s5s', 'Kh8h2c', 'flop', 'nlh-air'),
    checkedTo('nlh', 'QsJs', 'Kh8h2c7d3s', 'river', 'nlh-river-air'),
    checkedTo('plo4', 'As9s8h7c', 'Ts6s2dKc', 'turn', 'plo4-turn'),
    checkedTo('plo4', 'QhJh9c8c', 'Th7h2s', 'flop', 'plo4-flop'),
  ];
  const run = (
    on: boolean,
    seed: number,
    s: { player: SeatPlayer; gs: HorseGameStateV2 }
  ): { kind: string; action: string; fired: string[]; trail: number; trace: number } => {
    enableBrainTelemetry();
    seedFastRandom(seed);
    const r = withDecisionFireScope(() =>
      HorseLogic.decide(s.player, s.gs, 'grinder', MODS, {
        mind: false,
        telemetry: true,
        decisionTimeMs: FIXED_TIME_MS,
        horsePostflopFlipsAreDecidedByConvergedEv: on,
      })
    );
    const t = on ? convergedEvTrace() : [];
    return {
      kind: String(r.value.action),
      action: `${r.value.action}:${r.value.amount ?? 0}`,
      fired: [...r.fired],
      trail: t.reduce((m, e) => Math.max(m, e.trailBb), 0),
      trace: t.length,
    };
  };

  it('off: the option never fires', () => {
    for (const s of spots)
      for (let k = 1; k <= 4; k++)
        expect(run(false, 104729 * k, s).fired.filter((f) => f.startsWith(OWN))).toEqual([]);
  });

  it('on: it turns no other option on (not the three determinism options, not stage 1, not stage 2)', () => {
    for (const s of spots)
      for (let k = 1; k <= 4; k++) {
        const fired = run(true, 7919 * k, s).fired;
        expect(fired.filter((f) => OTHERS.some((p) => f.startsWith(p)))).toEqual([]);
      }
  });

  it('on: no site of the option ever trails the best converged EV (limit 0.12 bb)', () => {
    for (const s of spots)
      for (let k = 1; k <= 6; k++)
        expect(run(true, 7919 * k, s).trail).toBeLessThanOrEqual(HORSE_INDIFFERENCE_EV_BAND_BB);
  });

  it('on: a node a site of the option decided gives one action kind over 12 seeds, and the site is seen', () => {
    let decided = 0;
    for (const s of spots) {
      const actions = new Set<string>();
      let seen = false;
      for (let k = 1; k <= 12; k++) {
        const r = run(true, 7919 * k, s);
        actions.add(r.kind);
        if (
          r.fired.some(
            (f) => f === `${OWN}bluff_bet` || f === `${OWN}bluff_check` || f === `${OWN}v38_pick`
          )
        )
          seen = true;
      }
      if (seen) {
        decided++;
        expect(actions.size, `${s.player.user_id} ${[...actions].join(' | ')}`).toBe(1);
      }
    }
    expect(decided).toBeGreaterThan(0);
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
        expect(on.trace).toBe(0);
      }
  });
});
