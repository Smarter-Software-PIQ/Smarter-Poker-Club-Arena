/**
 * LAW: AN OBVIOUS CALL IS A SNAP, AND ONLY ITS TIME CHANGES (owner order 2026-12-28 11:26 AM Central).
 *
 * "YOU NEED TO CHANGE WHAT EVER IS BLOCKING A HORSE FROM SNAP CALLING. TOO OFTEN ITS A CLEAR CALL BECAUSE OF HOW
 * MANY CHIPS ARE LEFT BEHIND TO CALL. ALOT OF TIMES ITS A LONG TANK, IN OBVIOUS CALL SPOTS, THAT NEEDS TO BE FIXED."
 *
 * The spots are recorded production spots of Dec 27 and 28 2026: calls that cost a sliver of the pot, or the last
 * chips, and took 8 seconds or longer; and close calls, which stay as they are.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { HorseLogic, type HorseGameStateV2 } from './HorseLogic.js';
import { saveFastRandom, seedFastRandom } from './HorseEval.js';
import { harnessStreamSeed } from './harnessStreamSeed.js';
import { HorseMind } from './HorseMind.js';
import { isLastChipsDecision, isObviousCall } from './horseObviousCall.js';
import {
  HORSE_PUBLIC_FACING_FLOOR_MS,
  HORSE_PUBLIC_SHOVE_FLOOR_MS,
  HORSE_PUBLIC_THINK_TIMEBANK_SENTINEL,
  LAST_CHIPS_MAX_MS,
  OBVIOUS_CALL_MAX_MS,
  OBVIOUS_CALL_MIN_MS,
  horsePublicActionTimeMs,
  horseTimingRandom,
  seedHorseTimingRandom,
} from './horsePublicActionTime.js';
import { HandController } from './HandController.js';
import { ServerTableEngineTurns } from './ServerTableEngineTurns.js';
import { decideLightningHorse, lightningHorseThinkTimeMs } from '../lightning/LightningHorse.js';
import type { Card, GameState, HorseDecision, SeatPlayer } from '../types.js';
import FX from './anObviousCallIsASnap.fixture.json';

const SUIT: Record<string, string> = { s: 'spades', h: 'hearts', d: 'diamonds', c: 'clubs' };
const card = (t: string) => ({ rank: t.slice(0, -1), suit: SUIT[t.slice(-1)] }) as Card;
type Spot = (typeof FX.obvious)[number];

function state(s: Spot): HorseGameStateV2 {
  return {
    players: s.players.map((p) => ({
      ...p,
      username: p.user_id,
      cards: [],
      is_sitting_out: false,
    })),
    communityCards: (s.board as string[]).map(card),
    pot: s.pot,
    currentBet: s.currentBet,
    minRaise: s.bigBlind,
    stage: s.stage,
    gameVariant: s.game,
    bigBlind: s.bigBlind,
    dealerSeat: s.players[0].seat,
    gameMode: s.format === 'tournament' ? 'tournament' : 'cash',
    actionHistory: [],
  } as unknown as HorseGameStateV2;
}
const SWITCHES = { useTiming: true, useGravity: true, hollywoodRaise: true, holdemHollywood: true };
const publicSpot = (s: Spot, action = s.action, deadline?: number) =>
  HorseLogic.publicTimingSpot(
    state(s),
    s.hero,
    action,
    undefined,
    [1400, 4200],
    SWITCHES,
    deadline
  );
const times = (s: Spot, n = 200, action = s.action) => {
  seedHorseTimingRandom(28);
  const spot = publicSpot(s, action);
  return Array.from({ length: n }, () => horsePublicActionTimeMs(spot));
};
const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;
const name = (s: Spot) => `${s.hand} ${s.game} ${s.format} ${s.stage}`;

describe('LAW: an obvious call is a snap', () => {
  it('the recorded calls that took 8 seconds or longer: 0.7 to 1.8 seconds now, never a tank or a time bank', () => {
    expect(FX.obvious.length).toBeGreaterThanOrEqual(40);
    for (const s of FX.obvious) {
      expect(s.recordedMs, name(s)).toBeGreaterThanOrEqual(8000);
      const v = times(s);
      expect(Math.min(...v), name(s)).toBeGreaterThanOrEqual(OBVIOUS_CALL_MIN_MS);
      expect(Math.max(...v), name(s)).toBeLessThanOrEqual(OBVIOUS_CALL_MAX_MS);
    }
  });

  it('RED ARM: the pacing before the rule tanks on the same spots', () => {
    let slow = 0;
    let bank = 0;
    let n = 0;
    for (const s of FX.obvious) {
      seedHorseTimingRandom(28);
      const before = { ...publicSpot(s), obviousCall: false, lastChips: false };
      for (let i = 0; i < 200; i++) {
        const t = horsePublicActionTimeMs(before);
        n++;
        if (t >= HORSE_PUBLIC_THINK_TIMEBANK_SENTINEL) bank++;
        if (t >= 4000) slow++;
      }
    }
    expect(slow / n).toBeGreaterThan(0.25);
    expect(bank).toBeGreaterThan(0);
  });

  it('is spread out, different by seat, and piles up on no number', () => {
    const all: number[] = [];
    const means: number[] = [];
    for (const s of FX.obvious) {
      const v = times(s, 400);
      all.push(...v);
      means.push(v.reduce((a, b) => a + b, 0) / v.length);
      const counts = new Map<number, number>();
      for (const x of v) counts.set(x, (counts.get(x) ?? 0) + 1);
      expect(Math.max(...counts.values()) / v.length, name(s)).toBeLessThan(0.03);
    }
    const counts = new Map<number, number>();
    for (const x of all) counts.set(x, (counts.get(x) ?? 0) + 1);
    expect(Math.max(...counts.values()) / all.length).toBeLessThan(0.01);
    expect(counts.get(OBVIOUS_CALL_MIN_MS) ?? 0).toBeLessThan(all.length * 0.001);
    expect(Math.max(...means) / Math.min(...means)).toBeGreaterThan(1.15);
  });

  it('a close call with chips behind stays what it was: the same time to the millisecond, tanks included', () => {
    let tanks = 0;
    let n = 0;
    for (const s of FX.close as Spot[]) {
      expect(publicSpot(s).obviousCall, name(s)).toBe(false);
      if (publicSpot(s).lastChips) continue;
      n++;
      const v = times(s);
      seedHorseTimingRandom(28);
      const { obviousCall: _a, lastChips: _b, ...before } = publicSpot(s);
      expect(v).toEqual(Array.from({ length: 200 }, () => horsePublicActionTimeMs(before)));
      if (Math.max(...v) >= 6000) tanks++;
    }
    expect(n).toBeGreaterThanOrEqual(12);
    expect(tanks).toBe(n);
  });

  it('the last chips at 15% to a third: one beat for every action, never a tank, never under a fold floor', () => {
    expect(FX.lastChips.length).toBeGreaterThanOrEqual(30);
    const quantile = (xs: number[], p: number) => {
      const sorted = [...xs].sort((a, b) => a - b);
      return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];
    };
    const pooled: Record<'call' | 'fold' | 'all_in', number[]> = { call: [], fold: [], all_in: [] };
    for (const s of FX.lastChips as Spot[]) {
      expect(publicSpot(s).lastChips, name(s)).toBe(true);
      expect(publicSpot(s).obviousCall, name(s)).toBe(false);
      const floor = s.format === 'tournament' ? 2000 : 1250;
      const v = times(s, 300, 'call');
      pooled.call.push(...v);
      // The same band, middle and quantiles whatever the seat does: the time cannot tell a call from a fold.
      for (const action of ['fold', 'all_in'] as const) {
        const other = times(s, 300, action);
        pooled[action].push(...other);
        expect(Math.min(...other), name(s)).toBeGreaterThanOrEqual(floor);
        expect(Math.max(...other), name(s)).toBeLessThanOrEqual(LAST_CHIPS_MAX_MS);
        expect(Math.abs(mean(other) / mean(v) - 1), `${name(s)} ${action}`).toBeLessThan(0.05);
        for (const q of [0.25, 0.5, 0.75, 0.9])
          expect(
            Math.abs(quantile(other, q) / quantile(v, q) - 1),
            `${name(s)} ${action} p${q * 100}`
          ).toBeLessThan(0.08);
      }
      expect(Math.min(...v), name(s)).toBeGreaterThanOrEqual(floor);
      expect(Math.max(...v), name(s)).toBeLessThanOrEqual(LAST_CHIPS_MAX_MS);
      expect(new Set(v).size, name(s)).toBeGreaterThan(120);
      // RED ARM: the pacing without the rule tanks on the same spot.
      seedHorseTimingRandom(28);
      const before = { ...publicSpot(s), lastChips: false };
      const old = Array.from({ length: 300 }, () => horsePublicActionTimeMs(before));
      expect(Math.max(...old), name(s)).toBeGreaterThan(8000);
    }
    // Pooled across all last-chips spots: identical distribution across call, fold and all_in (no timing tell).
    for (const action of ['fold', 'all_in'] as const) {
      expect(
        Math.abs(mean(pooled[action]) / mean(pooled.call) - 1),
        `pooled ${action} mean`
      ).toBeLessThan(0.02);
      for (const q of [0.25, 0.5, 0.75, 0.9])
        expect(
          Math.abs(quantile(pooled[action], q) / quantile(pooled.call, q) - 1),
          `pooled ${action} p${q * 100}`
        ).toBeLessThan(0.02);
    }
  });

  it('the last chips: where the line stands', () => {
    const at = (stack: number, bet: number, pot: number) =>
      isLastChipsDecision(
        {
          stage: 'river',
          pot,
          currentBet: bet,
          players: [
            { user_id: 'h', stack, bet: 0, is_folded: false },
            { user_id: 'v', stack: 500, bet, is_folded: false },
          ],
        },
        'h'
      );
    expect(at(20, 20, 100)).toBe(true); // 16.7%, last chips
    expect(at(49, 49, 100)).toBe(true); // 32.9%, last chips
    expect(at(50, 50, 100)).toBe(false); // one third: a real price
    expect(at(33, 20, 110)).toBe(true); // 13 behind a pot of 130
    expect(at(34, 20, 110)).toBe(false); // 14 behind
    expect(at(20, 0, 100)).toBe(false); // nothing to call
  });

  it('exactly the draws of today are taken, in every mode', () => {
    for (const s of FX.obvious) {
      const spot = publicSpot(s);
      for (const seed of [1, 7, 42, 99, 1234, 4321]) {
        const run = (rule: 'obviousCall' | 'lastChips' | null) => {
          seedHorseTimingRandom(seed);
          let draws = 0;
          for (let i = 0; i < 50; i++)
            horsePublicActionTimeMs(
              { ...spot, obviousCall: rule === 'obviousCall', lastChips: rule === 'lastChips' },
              () => {
                draws++;
                return horseTimingRandom();
              }
            );
          return [draws, horseTimingRandom()];
        };
        expect(run('obviousCall'), name(s)).toEqual(run(null));
        expect(run('lastChips'), name(s)).toEqual(run(null));
      }
    }
  });

  it('only a call: a fold, a raise, a check or an all-in that raises in the same spot is not touched', () => {
    let raises = 0;
    for (const s of FX.obvious) {
      const gs = state(s);
      for (const action of ['fold', 'raise', 'bet', 'check'])
        expect(isObviousCall(gs, s.hero, action), `${name(s)} ${action}`).toBe(false);
      const hero = s.players.find((p) => p.user_id === s.hero)!;
      const toCall = s.currentBet - hero.bet;
      // Written as a call or as an all-in that only calls: one answer.
      expect(isObviousCall(gs, s.hero, 'call'), name(s)).toBe(true);
      expect(isObviousCall(gs, s.hero, 'all_in'), name(s)).toBe(hero.stack <= toCall + 0.005);
      if (hero.stack > toCall + 0.005) raises++;
      const fold = times(s, 200, 'fold');
      expect(Math.min(...fold), name(s)).toBeGreaterThanOrEqual(HORSE_PUBLIC_FACING_FLOOR_MS);
    }
    expect(raises).toBeGreaterThan(5);
    expect(raises).toBeLessThan(FX.obvious.length);
  });

  it('the lines: the true price and the chips left behind', () => {
    const spot = (stack: number, bet: number, pot: number, stage = 'river') =>
      isObviousCall(
        {
          stage,
          pot,
          currentBet: bet,
          players: [
            { user_id: 'h', stack, bet: 0, is_folded: false },
            { user_id: 'v', stack: 500, bet, is_folded: false },
          ],
        },
        'h',
        'call'
      );
    // 2 chips left into 100 facing 40: the price is what can be paid and won.
    expect(spot(2, 40, 140)).toBe(true);
    expect(spot(1000, 5, 105)).toBe(true); // 4.5%, deep
    expect(spot(1000, 15, 115)).toBe(false); // 11.5%, deep: a real decision
    expect(spot(40, 15, 115)).toBe(true); // 11.5%, little behind
    expect(spot(20, 20, 120)).toBe(true); // 14.3%, last chips
    expect(spot(20, 20, 100)).toBe(false); // 16.7%, last chips, after the flop
    expect(spot(20, 20, 100, 'preflop')).toBe(true); // the same before the flop
    expect(spot(33, 33, 100, 'preflop')).toBe(false); // 24.8%, last chips: priced, not obvious
    expect(spot(50, 50, 150)).toBe(false); // a pot-odds decision
    for (const bad of [NaN, Infinity, -1]) expect(spot(bad, bad, bad)).toBe(false);
  });

  it('reads public chip counts only: no card, estimate, rule name or random stream', () => {
    const src = readFileSync(join(__dirname, 'horseObviousCall.ts'), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
    expect(src).not.toMatch(
      /equity|[cC]ards|strength|difficulty|fastRandom|Math\.random|Date|policy|receipt|opts/
    );
    expect([...src.matchAll(/from '([^']+)'/g)].map((m) => m[1]).sort()).toEqual([
      './HorsePloPairedBoardFold.js',
      './HorseTokenCallPrice.js',
    ]);
  });

  it('the turn clock still bounds it, and the timing ablation is left alone', () => {
    const s = FX.obvious[0];
    seedHorseTimingRandom(5);
    const late = publicSpot(s, s.action, 2300);
    for (let i = 0; i < 200; i++) expect(horsePublicActionTimeMs(late)).toBeLessThanOrEqual(800);
    const flat = { ...publicSpot(s), useTiming: false };
    for (let i = 0; i < 50; i++)
      expect(horsePublicActionTimeMs(flat)).toBeGreaterThanOrEqual(flat.thinkRange[0]);
  });
});

describe('LAW: the whole decision', () => {
  const last = (heroStack: number) => {
    const seat = (n: number, stack: number, bet: number, hole: string[] = []) =>
      ({
        seat: n,
        user_id: `s${n}`,
        username: `s${n}`,
        stack,
        bet,
        totalInvested: bet,
        cards: hole.map(card),
        is_folded: false,
        is_all_in: stack === 0,
        is_sitting_out: false,
        is_horse: true,
      }) as SeatPlayer;
    const hero = seat(3, heroStack, 2, ['Ks', 'Kd']);
    const gs = {
      players: [seat(1, 0, 80), seat(2, 0, 80), { ...hero, cards: [] }, seat(4, 0, 80)],
      communityCards: [],
      pot: 242,
      currentBet: 80,
      minRaise: 78,
      stage: 'preflop',
      gameVariant: 'nlh',
      bigBlind: 2,
      dealerSeat: 1,
      gameMode: 'cash',
      format: 'cash',
      legalActions: ['fold', 'call', 'all_in'],
      toCall: Math.min(78, heroStack),
      actionHistory: [],
    } as unknown as HorseGameStateV2;
    return { hero, gs };
  };
  it('the last chips go in as a snap, with the public pacing on and off', () => {
    for (const on of [true, false])
      for (let seed = 1; seed <= 60; seed++) {
        const { hero, gs } = last(0.3);
        HorseMind.reset();
        seedFastRandom(harnessStreamSeed('anObviousCallIsASnap-last-chips', seed));
        seedHorseTimingRandom(seed);
        const d = HorseLogic.decide(hero, gs, 'balanced', {}, {
          mind: false,
          horseActionTimeIsPublicOnly: on,
        } as never);
        expect(['call', 'all_in']).toContain(d.action);
        expect(d.thinkTime).toBeGreaterThanOrEqual(OBVIOUS_CALL_MIN_MS);
        expect(d.thinkTime).toBeLessThanOrEqual(OBVIOUS_CALL_MAX_MS);
        expect(Number.isFinite(saveFastRandom())).toBe(true);
      }
  });
});

describe('LAW: nothing but an obvious call leaves at a snap’s speed', () => {
  const obvious = FX.obvious.find((s) => {
    const hero = s.players.find((p) => p.user_id === s.hero)!;
    return s.format === 'cash' && hero.stack > s.currentBet - hero.bet + 1;
  })!;
  const shove = FX.obvious.find(
    (s) => s.format === 'tournament' && publicSpot(s).facingTournamentShove
  )!;
  const release = (s: Spot, d: object, ms: number) =>
    HorseLogic.releaseTimeMs(state(s), s.hero, { thinkTime: ms, ...d } as HorseDecision, ms);

  it('a fold, a raise and an all-in that raises are held to their floor, off any single number', () => {
    for (const [s, floor, actions] of [
      [obvious, HORSE_PUBLIC_FACING_FLOOR_MS, ['fold', 'raise', 'all_in']],
      [shove, HORSE_PUBLIC_SHOVE_FLOOR_MS, ['fold', 'raise']],
    ] as const)
      for (const action of actions) {
        const out: number[] = [];
        for (let ms = OBVIOUS_CALL_MIN_MS; ms < floor; ms++) out.push(release(s, { action }, ms));
        expect(Math.min(...out), action).toBeGreaterThanOrEqual(floor);
        expect(new Set(out).size, action).toBeGreaterThan(out.length * 0.4);
        for (const ms of [floor, 4000, 9000, 91_000]) expect(release(s, { action }, ms)).toBe(ms);
        expect(release(s, { action: 'call' }, 800)).toBe(800);
      }
  });

  it('a call that a withdrawn pack could still turn into a fold or a raise waits for the floor of a fold', () => {
    const packs = [
      'tournamentPostflop',
      'tournamentCatastropheGuard',
      'plo4Policy',
      'omahaVariantPolicy',
      'remainingVariantPolicy',
      'jointPolicy',
    ];
    for (const key of packs) {
      for (const baselineAction of ['fold', 'raise', 'all_in'])
        for (const [s, floor] of [
          [obvious, HORSE_PUBLIC_FACING_FLOOR_MS],
          [shove, HORSE_PUBLIC_SHOVE_FLOOR_MS],
        ] as const)
          expect(
            release(s, { action: 'call', [key]: { applied: true, baselineAction } }, 800),
            `${key} ${baselineAction}`
          ).toBeGreaterThanOrEqual(floor);
      expect(
        release(obvious, { action: 'call', [key]: { applied: true, baselineAction: 'call' } }, 800)
      ).toBe(800);
      expect(
        release(obvious, { action: 'call', [key]: { applied: false, baselineAction: 'fold' } }, 800)
      ).toBe(800);
    }
    for (const d of [
      { correctivePolicy: { applied: true, baseline: { action: 'fold' } } },
      { featureAuthority: { version: 'x' } },
    ])
      expect(release(obvious, { action: 'call', ...d }, 800)).toBeGreaterThanOrEqual(
        HORSE_PUBLIC_FACING_FLOOR_MS
      );
  });

  it('every ledger the two hosts can withdraw at the last moment is known to the hold', () => {
    const withdrawal = readFileSync(join(__dirname, 'horseSnapWithdrawal.ts'), 'utf8');
    const host = ['ServerTableEngineTurns.ts', 'HorseQualifiedAcceptance.ts']
      .map((f) => readFileSync(join(__dirname, f), 'utf8'))
      .join('\n');
    // Each `xLedger = decision.<field>` whose baseline a host can restore.
    const fields = new Set<string>();
    for (const m of host.matchAll(/const (\w+Ledger) = decision\.(\w+);/g))
      if (new RegExp(`action: ${m[1]}\\.baselineAction`).test(host)) fields.add(m[2]);
    expect([...fields].sort()).toEqual([
      'jointPolicy',
      'omahaVariantPolicy',
      'plo4Policy',
      'remainingVariantPolicy',
      'tournamentPostflop',
    ]);
    for (const f of [
      ...fields,
      'tournamentCatastropheGuard',
      'correctivePolicy',
      'featureAuthority',
    ])
      expect(withdrawal, f).toContain(`d.${f}`);
  });

  it('horseSnapWithdrawal.ts is pure: reads only withdrawal receipts, never private hand/equity/RNG, and never mutates action or amount', () => {
    const src = readFileSync(join(__dirname, 'horseSnapWithdrawal.ts'), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
    expect(src).not.toMatch(
      /equity|[cC]ards|strength|difficulty|fastRandom|Math\.random|Date|thinkTime/
    );
    expect(src).not.toMatch(/\.(?:action|amount)\s*=/);
    expect([...src.matchAll(/from '([^']+)'/g)].map((m) => m[1]).sort()).toEqual(['../types.js']);
  });

  it('the second look: the new answer takes its own time where the snap does not fit it', () => {
    const due = (s: Spot, fastAction: string, deepAction: string, deepThinkMs: number) =>
      ServerTableEngineTurns.replacedAnswerDue({
        gameState: state(s),
        userId: s.hero,
        fastAction,
        deep: { action: deepAction, thinkTime: deepThinkMs } as HorseDecision,
        longestMs: 13_800,
        turnStartedAtMs: 1_000_000,
      });
    for (const action of ['fold', 'all_in']) {
      expect(due(obvious, 'call', action, 3200)).toEqual({ atMs: 1_003_200, early: false });
      for (const odd of [0, NaN, 92_000, 14_500]) {
        const d = due(obvious, 'call', action, odd)!;
        expect(d.atMs).toBeGreaterThanOrEqual(1_000_000 + HORSE_PUBLIC_FACING_FLOOR_MS);
        expect(d.atMs).toBeLessThan(1_000_000 + 13_800);
      }
    }
    expect(due(shove, 'call', 'fold', 0)!.atMs).toBeGreaterThanOrEqual(1_002_000);
    expect(due(obvious, 'fold', 'call', 1100)).toEqual({ atMs: 1_001_100, early: true });
    expect(due(obvious, 'call', 'call', 1100)).toBeNull();
    // Every other replacement keeps today's timing.
    const close = (FX.close as Spot[])[0];
    expect(due(close, 'call', 'fold', 3200)).toBeNull();
    expect(due(close, 'fold', 'call', 3200)).toBeNull();
  });
});

describe('LAW: LightningHorse releaseTimeMs snap-call parity', () => {
  const STAGES = ['posting_blinds', 'dealing', 'preflop', 'flop', 'turn', 'river'] as const;
  const HOLE_NLH = ['As', 'Kd'].map(card);
  const HOLE_PLO4 = ['As', 'Kd', 'Qh', 'Jc'].map(card);

  function lightningController(s: Spot) {
    const hole = s.game.startsWith('plo') ? HOLE_PLO4 : HOLE_NLH;
    const players: SeatPlayer[] = s.players.map((p) => ({
      seat: p.seat,
      user_id: p.user_id,
      username: p.user_id,
      stack: p.stack,
      bet: p.bet,
      totalInvested: p.bet,
      cards: p.is_folded ? [] : hole.map((c) => ({ ...c })),
      is_folded: p.is_folded,
      is_all_in: p.stack <= 0.005 && !p.is_folded,
      is_sitting_out: false,
    }));
    const hero = players.find((p) => p.user_id === s.hero)!;
    const hc = new HandController(
      {
        tableId: 'lightning-snap-parity',
        handNumber: 1001,
        gameVariant: s.game as never,
        smallBlind: s.bigBlind / 2,
        bigBlind: s.bigBlind,
        rakeConfig: { percent: 0, cap: 0, noFlopNoDrop: true },
      },
      players,
      Math.max(6, ...players.map((p) => p.seat))
    );
    const internal = hc as unknown as {
      state: GameState;
      handFSM: { transition(stage: string): void };
    };
    Object.assign(internal.state, {
      players,
      communityCards: (s.board as string[]).map(card),
      stage: s.stage,
      currentBet: s.currentBet,
      pot: s.pot,
      minRaise: Math.max(s.bigBlind, s.currentBet),
      lastRaise: Math.max(s.bigBlind, s.currentBet),
      dealerSeat: players[0].seat,
      currentPlayerSeat: hero.seat,
    });
    const targetIdx = STAGES.indexOf(s.stage as (typeof STAGES)[number]);
    for (let i = 0; i <= (targetIdx >= 0 ? targetIdx : STAGES.length - 1); i++)
      internal.handFSM.transition(STAGES[i]);
    return { hc, hero };
  }

  function lightningTurn(s: Spot) {
    const { hc, hero } = lightningController(s);
    return {
      hc,
      userId: hero.user_id,
      seat: hero.seat,
      horseProfile: null,
      variant: s.game,
      bigBlind: s.bigBlind,
      smallBlind: s.bigBlind / 2,
      ante: 0,
      bigBlindAnte: false,
      allInOrFold: false,
      actionTimeSeconds: 15,
      actions: [],
      generation: 1,
      fence: `lightning-snap-${s.hand}`,
      turnStartMs: Date.UTC(2026, 11, 28, 18, 0, 0),
      now: Date.UTC(2026, 11, 28, 18, 0, 0),
    } as never;
  }

  const cashObviousDeep = FX.obvious.find((s) => {
    const hero = s.players.find((p) => p.user_id === s.hero)!;
    return s.format === 'cash' && hero.stack > s.currentBet - hero.bet + 1;
  })!;
  const cashObviousAllIn = FX.obvious.find((s) => {
    const hero = s.players.find((p) => p.user_id === s.hero)!;
    return s.format === 'cash' && hero.stack <= s.currentBet - hero.bet + 0.005;
  })!;
  const cashLastChips = (FX.lastChips as Spot[]).find((s) => s.format === 'cash')!;

  async function runLightningRelease(s: Spot, decision: Partial<HorseDecision>) {
    const answer = await decideLightningHorse(
      lightningTurn(s),
      new AbortController().signal,
      () =>
        ({
          decideFast: async (snapshot: { gameState: HorseGameStateV2; player: SeatPlayer }) => ({
            decision: {
              action: 'call',
              thinkTime: 800,
              ...decision,
            } as HorseDecision,
            snapshot,
          }),
        }) as never
    );
    const mapped = lightningHorseThinkTimeMs({
      requested: answer.thinkTime,
      actionTimeMs: 15_000,
      workerFallback: answer.workerFallback,
      bankUsable: true,
      random: () => 0.5,
    });
    return { released: answer.thinkTime, mapped };
  }

  it('obvious call snaps in Lightning (call and calling all_in), while fold/raise/raising-all_in keep the facing floor', async () => {
    // Obvious call with chips behind: call snaps via publicTimingSpot -> releaseTimeMs -> lightningHorseThinkTimeMs.
    seedHorseTimingRandom(28);
    const snapSamples: number[] = [];
    const turn = lightningTurn(cashObviousDeep);
    for (let i = 0; i < 40; i++) {
      const answer = await decideLightningHorse(
        turn,
        new AbortController().signal,
        () =>
          ({
            decideFast: async (snapshot: { gameState: HorseGameStateV2; player: SeatPlayer }) => {
              const spot = HorseLogic.publicTimingSpot(
                snapshot.gameState,
                snapshot.player.user_id,
                'call',
                undefined,
                [1400, 4200],
                SWITCHES
              );
              expect(spot.obviousCall).toBe(true);
              return {
                decision: {
                  action: 'call',
                  thinkTime: horsePublicActionTimeMs(spot),
                } as HorseDecision,
              };
            },
          }) as never
      );
      const mapped = lightningHorseThinkTimeMs({
        requested: answer.thinkTime,
        actionTimeMs: 15_000,
        workerFallback: false,
        bankUsable: true,
        random: () => 0.5,
      });
      snapSamples.push(mapped);
    }
    expect(Math.min(...snapSamples)).toBeGreaterThanOrEqual(OBVIOUS_CALL_MIN_MS);
    expect(Math.max(...snapSamples)).toBeLessThanOrEqual(OBVIOUS_CALL_MAX_MS);

    // Calling all_in (hero stack <= toCall): also an obvious call snap.
    const allInCall = await runLightningRelease(cashObviousAllIn, {
      action: 'all_in',
      thinkTime: 850,
    });
    expect(allInCall.released).toBe(850);
    expect(allInCall.mapped).toBe(850);

    // Fold, raise, and raising all_in with snap thinkTime on the same Lightning spot are held to the facing floor.
    for (const action of ['fold', 'raise', 'all_in'] as const) {
      const out = await runLightningRelease(cashObviousDeep, { action, thinkTime: 800 });
      expect(out.released, `released ${action}`).toBeGreaterThanOrEqual(
        HORSE_PUBLIC_FACING_FLOOR_MS
      );
      expect(out.mapped, `mapped ${action}`).toBeGreaterThanOrEqual(HORSE_PUBLIC_FACING_FLOOR_MS);
    }
  });

  it('last-chips timing symmetry in Lightning: call, fold and all_in share one distribution with no timing tell', async () => {
    const quantile = (xs: number[], p: number) => {
      const sorted = [...xs].sort((a, b) => a - b);
      return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];
    };
    const turn = lightningTurn(cashLastChips);
    const byAction: Record<'call' | 'fold' | 'all_in', number[]> = {
      call: [],
      fold: [],
      all_in: [],
    };
    for (const action of ['call', 'fold', 'all_in'] as const) {
      seedHorseTimingRandom(28);
      for (let i = 0; i < 120; i++) {
        const answer = await decideLightningHorse(
          turn,
          new AbortController().signal,
          () =>
            ({
              decideFast: async (snapshot: { gameState: HorseGameStateV2; player: SeatPlayer }) => {
                const spot = HorseLogic.publicTimingSpot(
                  snapshot.gameState,
                  snapshot.player.user_id,
                  action,
                  undefined,
                  [1400, 4200],
                  SWITCHES
                );
                expect(spot.lastChips).toBe(true);
                expect(spot.obviousCall).toBe(false);
                return {
                  decision: {
                    action,
                    thinkTime: horsePublicActionTimeMs(spot),
                  } as HorseDecision,
                };
              },
            }) as never
        );
        const mapped = lightningHorseThinkTimeMs({
          requested: answer.thinkTime,
          actionTimeMs: 15_000,
          workerFallback: false,
          bankUsable: true,
          random: () => 0.5,
        });
        byAction[action].push(mapped);
      }
      expect(Math.min(...byAction[action]), action).toBeGreaterThanOrEqual(
        HORSE_PUBLIC_FACING_FLOOR_MS
      );
      expect(Math.max(...byAction[action]), action).toBeLessThanOrEqual(LAST_CHIPS_MAX_MS);
    }
    for (const action of ['fold', 'all_in'] as const) {
      expect(
        Math.abs(mean(byAction[action]) / mean(byAction.call) - 1),
        `${action} mean`
      ).toBeLessThan(0.05);
      for (const q of [0.25, 0.5, 0.75, 0.9])
        expect(
          Math.abs(quantile(byAction[action], q) / quantile(byAction.call, q) - 1),
          `${action} p${q * 100}`
        ).toBeLessThan(0.08);
    }
  });

  it('aCallMayStillBeWithdrawn guard in Lightning: a withdrawable obvious call waits for the facing floor', async () => {
    const packs = [
      'tournamentPostflop',
      'tournamentCatastropheGuard',
      'plo4Policy',
      'omahaVariantPolicy',
      'remainingVariantPolicy',
      'jointPolicy',
    ] as const;
    for (const key of packs) {
      for (const baselineAction of ['fold', 'raise', 'all_in']) {
        const held = await runLightningRelease(cashObviousDeep, {
          action: 'call',
          thinkTime: 800,
          [key]: { applied: true, baselineAction },
        } as Partial<HorseDecision>);
        expect(held.released, `${key}:${baselineAction} released`).toBeGreaterThanOrEqual(
          HORSE_PUBLIC_FACING_FLOOR_MS
        );
        expect(held.mapped, `${key}:${baselineAction} mapped`).toBeGreaterThanOrEqual(
          HORSE_PUBLIC_FACING_FLOOR_MS
        );
      }
      const safeCall = await runLightningRelease(cashObviousDeep, {
        action: 'call',
        thinkTime: 800,
        [key]: { applied: true, baselineAction: 'call' },
      } as Partial<HorseDecision>);
      expect(safeCall.released, `${key}:call released`).toBe(800);
      expect(safeCall.mapped, `${key}:call mapped`).toBe(800);

      const unapplied = await runLightningRelease(cashObviousDeep, {
        action: 'call',
        thinkTime: 800,
        [key]: { applied: false, baselineAction: 'fold' },
      } as Partial<HorseDecision>);
      expect(unapplied.released, `${key}:unapplied released`).toBe(800);
      expect(unapplied.mapped, `${key}:unapplied mapped`).toBe(800);
    }
    for (const extra of [
      { correctivePolicy: { applied: true, baseline: { action: 'fold' } } },
      { featureAuthority: { version: 'x' } },
    ]) {
      const held = await runLightningRelease(cashObviousDeep, {
        action: 'call',
        thinkTime: 800,
        ...extra,
      } as Partial<HorseDecision>);
      expect(held.released).toBeGreaterThanOrEqual(HORSE_PUBLIC_FACING_FLOOR_MS);
      expect(held.mapped).toBeGreaterThanOrEqual(HORSE_PUBLIC_FACING_FLOOR_MS);
    }
  });

  it('LightningHorse.ts wires HorseLogic.releaseTimeMs directly on decideLightningHorse thinkTime', () => {
    const src = readFileSync(join(__dirname, '..', 'lightning', 'LightningHorse.ts'), 'utf8');
    expect(src).toMatch(/thinkTime:\s*HorseLogic\.releaseTimeMs\(/);
  });
});
