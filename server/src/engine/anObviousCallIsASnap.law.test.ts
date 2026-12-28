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
import { isObviousCall } from './horseObviousCall.js';
import {
  HORSE_PUBLIC_FACING_FLOOR_MS,
  HORSE_PUBLIC_SHOVE_FLOOR_MS,
  HORSE_PUBLIC_THINK_TIMEBANK_SENTINEL,
  OBVIOUS_CALL_MAX_MS,
  OBVIOUS_CALL_MIN_MS,
  horsePublicActionTimeMs,
  horseTimingRandom,
  seedHorseTimingRandom,
} from './horsePublicActionTime.js';
import { ServerTableEngineTurns } from './ServerTableEngineTurns.js';
import type { Card, SeatPlayer } from '../types.js';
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
      const before = { ...publicSpot(s), obviousCall: false };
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

  it('a close call stays what it was: the same time to the millisecond, tanks included', () => {
    expect(FX.close.length).toBeGreaterThanOrEqual(15);
    let tanks = 0;
    for (const s of FX.close as Spot[]) {
      expect(publicSpot(s).obviousCall, name(s)).toBe(false);
      const v = times(s);
      seedHorseTimingRandom(28);
      const { obviousCall: _unused, ...before } = publicSpot(s);
      expect(v).toEqual(Array.from({ length: 200 }, () => horsePublicActionTimeMs(before)));
      if (Math.max(...v) >= 6000) tanks++;
    }
    expect(tanks).toBe(FX.close.length);
  });

  it('exactly the draws of today are taken, in every mode', () => {
    for (const s of FX.obvious) {
      const spot = publicSpot(s);
      for (const seed of [1, 7, 42, 99, 1234, 4321]) {
        const run = (obviousCall: boolean) => {
          seedHorseTimingRandom(seed);
          let draws = 0;
          for (let i = 0; i < 50; i++)
            horsePublicActionTimeMs({ ...spot, obviousCall }, () => {
              draws++;
              return horseTimingRandom();
            });
          return [draws, horseTimingRandom()];
        };
        expect(run(true), name(s)).toEqual(run(false));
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

describe('LAW: a fold never leaves at a snapped call’s speed', () => {
  const obvious = FX.obvious.find((s) => s.format === 'cash')!;
  const shove = FX.obvious.find(
    (s) => s.format === 'tournament' && publicSpot(s).facingTournamentShove
  )!;
  it('a finished call that a later rule folds is held to the fold floor, off any single number', () => {
    for (const [s, floor] of [
      [obvious, HORSE_PUBLIC_FACING_FLOOR_MS],
      [shove, HORSE_PUBLIC_SHOVE_FLOOR_MS],
    ] as const) {
      const out: number[] = [];
      for (let ms = OBVIOUS_CALL_MIN_MS; ms < floor; ms++)
        out.push(HorseLogic.foldNeverSnaps(state(s), s.hero, 'fold', ms));
      expect(Math.min(...out)).toBeGreaterThanOrEqual(floor);
      expect(new Set(out).size).toBeGreaterThan(out.length * 0.4);
      for (const ms of [floor, 4000, 9000, 91_000])
        expect(HorseLogic.foldNeverSnaps(state(s), s.hero, 'fold', ms)).toBe(ms);
      for (const action of ['call', 'all_in', 'raise', 'check'])
        expect(HorseLogic.foldNeverSnaps(state(s), s.hero, action, 800)).toBe(800);
    }
  });

  it('the second look: a snapped call that becomes a fold takes the fold’s time, a fold that becomes an obvious call the snap', () => {
    const due = (s: Spot, fastAction: string, deepAction: string, deepThinkMs: number) =>
      ServerTableEngineTurns.replacedAnswerDue({
        gameState: state(s),
        userId: s.hero,
        fastAction,
        deepAction,
        deepThinkMs,
        longestMs: 13_800,
        turnStartedAtMs: 1_000_000,
      });
    expect(due(obvious, 'call', 'fold', 3200)).toEqual({ atMs: 1_003_200, early: false });
    for (const odd of [0, NaN, 92_000, 14_500]) {
      const d = due(obvious, 'call', 'fold', odd)!;
      expect(d.atMs).toBeGreaterThanOrEqual(1_000_000 + HORSE_PUBLIC_FACING_FLOOR_MS);
      expect(d.atMs).toBeLessThan(1_000_000 + 13_800);
    }
    expect(due(shove, 'call', 'fold', 0)!.atMs).toBeGreaterThanOrEqual(1_002_000);
    expect(due(obvious, 'fold', 'call', 1100)).toEqual({ atMs: 1_001_100, early: true });
    // Every other replacement keeps today's timing.
    const close = (FX.close as Spot[])[0];
    expect(due(close, 'call', 'fold', 3200)).toBeNull();
    expect(due(close, 'fold', 'call', 3200)).toBeNull();
  });
});
