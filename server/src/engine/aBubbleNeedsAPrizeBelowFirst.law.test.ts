/**
 * LAW: NO TOURNAMENT FORMAT REPORTS A BUBBLE ITS PAYOUT DOES NOT HAVE (option tournamentBubbleNeedsAPrizeBelowFirst,
 * default OFF; PLO lane worker spinsfix26, 2026-12-22; docs/horse-root-causes.d/
 * heads-up-for-one-prize-was-told-it-was-the-bubble.md).
 *
 * The tournament context's near-bubble line (not in the money and players left <= max(paid + 1, ceil(paid x 1.15)))
 * is true with ONE paid place and two players left. Every heads-up Horse decision of a one-prize Spin and of a heads-up
 * Sit & Go was told it sat on the bubble, and the Hold'em bubble overlay checked one pair on the turn and river 83% of
 * the time against 61% three-handed (n 230 / 212, stored decisions Nov 1 - Dec 22 2026).
 *
 * What holds:
 *   1. the one statement (TournamentBubbleFromPayout): the flag is refused only for a COMPLETE context with one paid
 *      place, two players left and a prize curve that pays first place alone; everywhere else it is the context's
 *      line, unchanged. A satellite with one ticket AND a left-over cash place keeps its flag: its paid line counts
 *      seats, so the award below first is read from the curve (found by ops29, 2026-12-28);
 *   2. it is the truth of the prize money: with one prize, and with two players left under any payout, the
 *      Malmuth-Harville prize equity is linear in chips (computed here, independently); where the statement keeps a
 *      bubble it is not;
 *   3. every format the engine can run: each Spin multiplier's real payout, heads-up Sit & Gos, and every paid /
 *      players-left pair of a Sit & Go or a multi-table event;
 *   4. the context states it from its own payout rows through that one function;
 *   5. the decision: with the option on, a heads-up decision of a one-prize event is the decision of the same state
 *      with the flag off, and never reaches a branch named for the bubble; a real bubble decides as before; with the
 *      option off or absent nothing changes. Each case fails on the old reading (the recorded mistake is its RED arm).
 */
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { SPIN_TIERS } from '../config/spinSpec.js';
import { spinPayoutStructure } from '../tournament/payoutStructure.js';
import { HorseLogic, type HorseGameStateV2 } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { measureRelativeCost } from '../testing/relativeCost.js';
import { seedFastRandom } from './HorseEval.js';
import { disarmBrainTelemetryForTest, drainFires, enableBrainTelemetry } from './BrainTelemetry.js';
import {
  BASE_DECISION_TIME_MS,
  BASE_MODS,
  BASE_STYLE,
  buildSpot,
} from './AHoldemTournamentAllInCallIsPriced.fixtures.js';
import { deriveContext } from '../services/TournamentBrainContext.js';
import {
  onlyFirstPlaceIsPaid,
  tournamentBubbleFromPayout,
  withBubbleFromPayout,
} from './TournamentBubbleFromPayout.js';
import type { SeatPlayer } from '../types.js';

const OPTION = 'tournamentBubbleNeedsAPrizeBelowFirst';
const SEEDS = [1, 2, 3, 4, 5, 6];

/** The context's near-bubble line, written out here (services/TournamentBrainContext). */
const contextLine = (paid: number, left: number): boolean => {
  const inMoney = paid > 0 && left > 0 && left <= paid;
  return paid > 0 && !inMoney && left <= Math.max(paid + 1, Math.ceil(paid * 1.15));
};

/** A prize curve with `paid` places that all pay something. */
const curveOf = (paid: number): number[] =>
  Array.from({ length: paid }, (_, i) => (200 * (paid - i)) / (paid * (paid + 1)));

/** A satellite's context from its real award rows, by the engine's own derivation. */
function satelliteContext(playersLeft: number, seats: number, leftOver: number) {
  const pool = seats * 25 + leftOver;
  const nowMs = Date.UTC(2026, 11, 8, 20, 0, 0);
  const awards = Array.from({ length: seats }, (_, i) => ({
    position: i + 1,
    award_kind: 'seat_or_cash',
    ticket_value: 25,
    remainder_value: 0,
  }));
  if (leftOver > 0)
    awards.push({
      position: seats + 1,
      award_kind: 'cash',
      ticket_value: 0,
      remainder_value: leftOver,
    });
  return deriveContext(
    {
      format_contract: 'mtt-v2',
      effective_max_players: 200,
      tournament_type: 'MTT',
      status: 'RUNNING',
      game_type: 'NLH',
      variant: 'satellite',
      max_players: 100,
      table_size: 9,
      payout_structure: null,
      prize_pool: pool,
      prize_pool_finalized: true,
      bounty_pool: 0,
      is_pko: false,
      is_bounty: false,
      is_mystery_bounty: false,
      blind_structure: JSON.stringify([
        { level: 1, smallBlind: 50, bigBlind: 100, ante: 10, durationMinutes: 10 },
        { level: 2, smallBlind: 100, bigBlind: 200, ante: 20, durationMinutes: 10 },
      ]),
      current_level: 0,
      level_started_at: new Date(nowMs - 2 * 60_000).toISOString(),
      started_at: new Date(nowMs - 8 * 60_000).toISOString(),
      late_reg_mins: 0,
      late_reg_levels: 0,
      is_reentry: false,
      max_reentries: 0,
      is_rebuy: false,
      max_rebuys: 0,
      add_on_available: false,
      addon_period_triggered: false,
      on_break: false,
      accelerated_mtt: false,
      big_blind_ante: true,
      authorized_to_register: true,
      satellite_seats: 0,
      satellite_target_id: '05d8b904-2264-4627-9bb2-811111016e07',
    } as never,
    playersLeft,
    60,
    10_000 * playersLeft,
    Array.from({ length: playersLeft }, () => 10_000),
    [],
    [],
    0,
    {},
    nowMs,
    { mysteryInventory: 'known', satelliteEntitlements: 'known', entitlementRows: awards } as never
  );
}

/** Malmuth-Harville prize equity of seat 0, by enumeration (an independent calculation; small fields only). */
function prizeEquity(stacks: number[], payout: number[]): number {
  const go = (alive: number[], place: number, p: number, heroDone: boolean): number => {
    if (heroDone || place >= payout.length || alive.length === 0) return 0;
    const total = alive.reduce((a, i) => a + stacks[i], 0);
    let out = 0;
    for (const i of alive) {
      const q = (p * stacks[i]) / total;
      if (i === 0) out += q * payout[place];
      else
        out += go(
          alive.filter((j) => j !== i),
          place + 1,
          q,
          false
        );
    }
    return out;
  };
  return go(
    stacks.map((_, i) => i),
    0,
    1,
    false
  );
}
/** How far seat 0's prize equity is from a straight line in its chips (others share the rest evenly). */
function curvature(payout: number[], players: number): number {
  const total = 1000 * players;
  const at = (mine: number) =>
    prizeEquity(
      [mine, ...Array.from({ length: players - 1 }, () => (total - mine) / (players - 1))],
      payout
    );
  const lo = at(200);
  const hi = at(total - 200 * (players - 1));
  const midChips = (200 + total - 200 * (players - 1)) / 2;
  return Math.abs(at(midChips) - (lo + hi) / 2);
}

describe('the one statement of a bubble', () => {
  it('refuses the flag only for a complete context, one prize of any kind and two players left', () => {
    let refused = 0;
    for (let paid = 1; paid <= 60; paid++)
      for (let left = 1; left <= 120; left++) {
        const line = contextLine(paid, left);
        const said = tournamentBubbleFromPayout({
          nearBubble: line,
          contextStatus: 'complete',
          payoutPct: curveOf(paid),
          spotsPaid: paid,
          playersLeft: left,
        });
        const want = line && !(paid === 1 && left === 2);
        expect(said, `${paid} paid, ${left} left`).toBe(want);
        if (line && !said) refused += 1;
      }
    // the context line's false bubble is exactly one prize with two left
    expect(refused).toBe(1);
    expect(contextLine(1, 2)).toBe(true);
  });

  it('winner takes all: refused, and a zero below first is no award', () => {
    const winner = {
      nearBubble: true,
      contextStatus: 'complete',
      spotsPaid: 1,
      playersLeft: 2,
    };
    expect(tournamentBubbleFromPayout({ ...winner, payoutPct: [100] })).toBe(false);
    expect(tournamentBubbleFromPayout({ ...winner, payoutPct: [100, 0, 0] })).toBe(false);
    // RED arm of the narrowing: the paid line alone says one place, the curve pays second
    expect(tournamentBubbleFromPayout({ ...winner, payoutPct: [95, 5] })).toBe(true);
    expect(tournamentBubbleFromPayout({ ...winner, payoutPct: [99.99, 0.01] })).toBe(true);
  });

  it('one ticket: refused without a left-over place, kept with one (real award rows)', () => {
    const alone = satelliteContext(2, 1, 0);
    expect(alone.contextStatus, String(alone.contextIssues)).toBe('complete');
    expect([alone.spotsPaid, alone.playersLeft, alone.nearBubble]).toEqual([1, 2, true]);
    expect(onlyFirstPlaceIsPaid(alone.payoutPct)).toBe(true);
    expect(tournamentBubbleFromPayout(alone)).toBe(false);

    const leftOver = satelliteContext(2, 1, 5);
    expect(leftOver.contextStatus, String(leftOver.contextIssues)).toBe('complete');
    // the paid line cannot tell the two events apart: it counts seats
    expect([leftOver.spotsPaid, leftOver.playersLeft, leftOver.nearBubble]).toEqual([1, 2, true]);
    expect(leftOver.payoutPct.filter((p) => p > 0)).toHaveLength(2);
    expect(onlyFirstPlaceIsPaid(leftOver.payoutPct)).toBe(false);
    expect(tournamentBubbleFromPayout(leftOver)).toBe(true);
    const gs = { tournament: leftOver };
    expect(withBubbleFromPayout(gs)).toBe(gs);
  });

  it('two or more places paid: the flag is never refused', () => {
    for (let paid = 2; paid <= 9; paid++)
      for (let left = 2; left <= 20; left++)
        expect(
          tournamentBubbleFromPayout({
            nearBubble: true,
            contextStatus: 'complete',
            payoutPct: curveOf(paid),
            spotsPaid: paid,
            playersLeft: left,
          })
        ).toBe(true);
  });

  it('invents nothing where the context is incomplete, and never turns a false flag true', () => {
    const one = {
      nearBubble: true,
      contextStatus: 'complete',
      payoutPct: [100],
      spotsPaid: 1,
      playersLeft: 2,
    };
    expect(tournamentBubbleFromPayout(one)).toBe(false);
    for (const lacking of [
      { contextStatus: 'incomplete' },
      { contextStatus: 'unavailable' },
      { contextStatus: undefined },
      { contextStatus: null },
      { payoutPct: undefined },
      { payoutPct: null },
      { payoutPct: [] },
      { payoutPct: [0] },
      { payoutPct: [Number.NaN] },
      { payoutPct: [100, Number.NaN] },
      { payoutPct: [100, -1] },
      { spotsPaid: 0 },
      { spotsPaid: undefined },
      { playersLeft: null },
      { playersLeft: 3 },
    ])
      expect(tournamentBubbleFromPayout({ ...one, ...lacking }), JSON.stringify(lacking)).toBe(
        true
      );
    for (const paid of [undefined, 1, 2, 9])
      for (const left of [undefined, 2, 3, 10])
        expect(
          tournamentBubbleFromPayout({
            ...one,
            nearBubble: false,
            spotsPaid: paid,
            playersLeft: left,
          })
        ).toBe(false);
  });

  it('is the truth of the prize money (Malmuth-Harville, computed here)', () => {
    // one prize: equity is the share of the chips, whatever the field
    for (const players of [2, 3, 4, 6]) expect(curvature([100], players)).toBeLessThan(1e-9);
    // two players left: linear under any payout
    for (const payout of [[100], [80, 20], [65, 35], [50, 50]])
      expect(curvature(payout, 2)).toBeLessThan(1e-9);
    // a place below first and three or more left: surviving is worth more than the chips
    for (const payout of [
      [80, 20],
      [65, 35],
      [50, 30, 20],
      [80, 12, 8],
    ])
      for (const players of [3, 4, 6]) expect(curvature(payout, players)).toBeGreaterThan(1e-3);
  });
});

describe('every format the engine can run', () => {
  it('each Spin multiplier: a bubble only three-handed and only where second place is paid', () => {
    expect(SPIN_TIERS.length).toBeGreaterThan(3);
    let real = 0;
    for (const tier of SPIN_TIERS) {
      const places = spinPayoutStructure(tier.multiplier)!;
      const paid = places.length;
      for (const left of [3, 2]) {
        const payout = places.map((p) => p.percentage);
        const said = tournamentBubbleFromPayout({
          nearBubble: contextLine(paid, left),
          contextStatus: 'complete',
          payoutPct: payout,
          spotsPaid: paid,
          playersLeft: left,
        });
        if (said) {
          real += 1;
          expect(left).toBe(3);
          expect(paid).toBe(2);
          expect(curvature(payout, left)).toBeGreaterThan(1e-3);
        } else if (!(left <= paid)) {
          // not in the money and no bubble said: the prize must be linear in chips
          expect(curvature(payout, left), `x${tier.multiplier} ${left} left`).toBeLessThan(1e-9);
        }
      }
    }
    expect(real).toBeGreaterThan(0);
  });

  it('a heads-up Sit & Go, and every Sit & Go or multi-table state: a bubble said is a bubble the payout has', () => {
    expect(
      tournamentBubbleFromPayout({
        nearBubble: contextLine(1, 2),
        contextStatus: 'complete',
        payoutPct: [100],
        spotsPaid: 1,
        playersLeft: 2,
      })
    ).toBe(false);
    for (let paid = 1; paid <= 4; paid++)
      for (let left = 2; left <= 6; left++) {
        const payout = [[100], [65, 35], [50, 30, 20], [40, 30, 20, 10]][paid - 1];
        if (
          !tournamentBubbleFromPayout({
            nearBubble: contextLine(paid, left),
            contextStatus: 'complete',
            payoutPct: payout,
            spotsPaid: paid,
            playersLeft: left,
          })
        )
          continue;
        expect(curvature(payout, left), `${paid} paid ${left} left`).toBeGreaterThan(1e-3);
      }
  });

  it('the fact is read from the fields the context already carries, and the context file adds nothing for it', () => {
    // TournamentBrainContext.ts is graded code of a switched-on option (the knockout head): this option must not
    // change it. The decision's frame reads only fields the context always stated.
    const src = readFileSync(
      new URL('../services/TournamentBrainContext.ts', import.meta.url),
      'utf8'
    );
    expect(src).not.toContain('bubbleFromPayout');
    expect(src).not.toContain('TournamentBubbleFromPayout');
    for (const field of [
      'nearBubble,',
      'spotsPaid,',
      'playersLeft,',
      'contextStatus',
      'payoutPct,',
    ])
      expect(src).toContain(field);
    const context = {
      nearBubble: true,
      contextStatus: 'complete',
      payoutPct: [100],
      spotsPaid: 1,
      playersLeft: 2,
      inMoney: false,
    };
    const read = withBubbleFromPayout({ tournament: context });
    expect(read.tournament).toEqual({ ...context, nearBubble: false });
    const real = { tournament: { nearBubble: true, spotsPaid: 2, playersLeft: 3 } };
    expect(withBubbleFromPayout(real)).toBe(real);
  });
});

// ------------------------------------------------------------------------------------------------ the decision
type Arm = 'absent' | false | true;
/** Heads-up after a raised pot and a checked flop: the Horse (big blind, covered, 22 bb) acts first on the turn. */
function turnSpot(
  heroCards: string,
  board: string,
  paid: number,
  left: number,
  nearBubble: boolean
): { gs: HorseGameStateV2; player: SeatPlayer } {
  const { gs, player } = buildSpot({
    bb: 100,
    seats: [1, 2],
    dealer: 1,
    hero: 2,
    heroCards,
    stacks: { 1: 4000, 2: 2200 },
    board,
    streets: {
      preflop: [
        [1, 'raise', 220],
        [2, 'call', 0],
      ],
      flop: [
        [2, 'check', 0],
        [1, 'check', 0],
      ],
      turn: [],
    },
    playersLeft: left,
    spotsPaid: paid,
  });
  (gs as unknown as { format: string }).format = 'spin';
  const t = gs.tournament as unknown as Record<string, unknown>;
  Object.assign(t, {
    entrants: 3,
    tournamentType: 'SPIN',
    seatsPerTable: 3,
    registrationOpen: false,
    lateRegistrationOpen: false,
    rebuyOpen: false,
    reentryOpen: false,
    rebuyAllowed: false,
    reentryAllowed: false,
    nearBubble,
  });
  return { gs, player };
}
function answers(
  spot: { gs: HorseGameStateV2; player: SeatPlayer },
  arm: Arm
): { actions: string[]; branches: string[] } {
  const actions = new Set<string>();
  const branches = new Set<string>();
  for (const seed of SEEDS) {
    HorseMind.reset();
    seedFastRandom(seed);
    const d = HorseLogic.decide(
      structuredClone(spot.player),
      structuredClone(spot.gs),
      BASE_STYLE as never,
      BASE_MODS as never,
      {
        decisionTimeMs: BASE_DECISION_TIME_MS,
        telemetry: true,
        ...(arm === 'absent' ? {} : { [OPTION]: arm }),
      } as never
    ) as unknown as { action: string; amount?: number; branch?: string };
    actions.add(`${d.action}${d.amount ? ` ${d.amount}` : ''}`);
    if (typeof d.branch === 'string') branches.add(d.branch);
  }
  return { actions: [...actions].sort(), branches: [...branches].sort() };
}
const ONE_PAIR_WET_TURNS: ReadonlyArray<readonly [string, string]> = [
  ['AdTc', 'Th9h7s2c'],
  ['JdTc', 'Jh9h8s3c'],
  ['9d8c', '9h7h6s2c'],
  ['Kd9c', 'Kh8h7s6c'],
];

afterEach(() => HorseMind.reset());

describe('the decision reads the bubble the payout has', () => {
  it('RED: told a bubble heads-up for one prize, the overlay checks one pair it bets without the flag', () => {
    for (const [cards, board] of ONE_PAIR_WET_TURNS) {
      const told = answers(turnSpot(cards, board, 1, 2, true), 'absent');
      const truth = answers(turnSpot(cards, board, 1, 2, false), 'absent');
      expect(told.actions, `${cards} ${board}`).toEqual(['check']);
      expect(
        truth.actions.some((a) => a.startsWith('bet')),
        `${cards} ${board}`
      ).toBe(true);
    }
  });

  it('GREEN: with the option on the same decision is the decision without the flag, never a bubble branch', () => {
    for (const [cards, board] of ONE_PAIR_WET_TURNS) {
      const on = answers(turnSpot(cards, board, 1, 2, true), true);
      const truth = answers(turnSpot(cards, board, 1, 2, false), 'absent');
      expect(on.actions, `${cards} ${board}`).toEqual(truth.actions);
      for (const b of on.branches) expect(b).not.toMatch(/bubble/);
    }
  });

  it('off and absent decide exactly as before', () => {
    for (const [cards, board] of ONE_PAIR_WET_TURNS) {
      const spot = turnSpot(cards, board, 1, 2, true);
      expect(answers(spot, false)).toEqual(answers(spot, 'absent'));
    }
  });

  it('a real bubble is kept: second place paid and three left decides the same on and off', () => {
    for (const [cards, board] of ONE_PAIR_WET_TURNS) {
      const spot = turnSpot(cards, board, 2, 3, true);
      expect(withBubbleFromPayout(spot.gs)).toBe(spot.gs);
      expect(answers(spot, true)).toEqual(answers(spot, 'absent'));
    }
  });

  it('one ticket with a left-over place, or a context that is not complete: on decides exactly as off', () => {
    for (const [cards, board] of ONE_PAIR_WET_TURNS)
      for (const change of [
        { payoutPct: [95, 5] },
        { contextStatus: 'incomplete', contextIssues: ['level_timing_missing'] },
      ]) {
        const spot = turnSpot(cards, board, 1, 2, true);
        Object.assign(spot.gs.tournament as object, change);
        expect(withBubbleFromPayout(spot.gs)).toBe(spot.gs);
        expect(answers(spot, true), `${cards} ${JSON.stringify(change)}`).toEqual(
          answers(spot, 'absent')
        );
      }
  });

  it('the frame rewrites only the flag, once, and names its answer', () => {
    const spot = turnSpot('AdTc', 'Th9h7s2c', 1, 2, true);
    const read = withBubbleFromPayout(spot.gs);
    expect(read).not.toBe(spot.gs);
    expect(read.tournament?.nearBubble).toBe(false);
    expect({ ...read.tournament, nearBubble: true }).toEqual(spot.gs.tournament);
    expect(withBubbleFromPayout(read)).toBe(read);
    enableBrainTelemetry();
    try {
      drainFires();
      answers(spot, true);
      const fired = new Map(drainFires().map((r) => [r.feature, r.fires]));
      expect(fired.get('tournament_bubble_from_payout_seen')).toBe(SEEDS.length);
      expect(fired.get('tournament_bubble_from_payout_decided')).toBe(SEEDS.length);
      answers(spot, 'absent');
      const off = new Map(drainFires().map((r) => [r.feature, r.fires]));
      expect(off.has('tournament_bubble_from_payout_seen')).toBe(false);
    } finally {
      drainFires();
      disarmBrainTelemetryForTest();
    }
  });

  it('tournamentBubbleNeedsAPrizeBelowFirst on costs at most 1.5 times the same decisions off (relative cost)', () => {
    // the frame adds one object copy; the decision it frames is the engine's ordinary one without the flag
    const spots = ONE_PAIR_WET_TURNS.map(([cards, board]) => turnSpot(cards, board, 1, 2, true));
    const cost = measureRelativeCost(
      () => spots.forEach((s) => answers(s, true)),
      () => spots.forEach((s) => answers(s, 'absent')),
      { warmupRounds: 2, rounds: 9 }
    );
    console.info(`[tournamentBubbleNeedsAPrizeBelowFirst on / off] ratio ${cost.ratio.toFixed(2)}`);
    expect(cost.ratio).toBeLessThan(1.5);
  }, 300_000);
});
