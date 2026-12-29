/**
 * LAW: A SATELLITE WITH A LEFT-OVER CASH PLACE REACHES THE PRIZE STEP (2026-12-28, PLO lead-28 bbcall3). Root cause:
 * docs/horse-root-causes.d/a-satellite-with-a-left-over-never-reached-the-prize-step.md
 *
 * A satellite's paid line is its last seat, and a left-over smaller than a ticket is paid to the next place (Dan
 * 2026-12-08). The context says both: `spotsPaid` is the seats, `payoutPct` holds the seats and the left-over. The prize
 * arbiter asks for as many payouts as places that pay and was handed the paid line, so every such satellite was refused
 * as invalid input. The context here is the one deriveContext makes, never typed by hand.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { deriveContext } from '../services/TournamentBrainContext.js';
import type { SeatPlayer } from '../types.js';
import { drainFires, enableBrainTelemetry } from './BrainTelemetry.js';
import { seedFastRandom } from './HorseEval.js';
import { HorseLogic, type HorseGameStateV2 } from './HorseLogic.js';
import type { TournamentUtilityInput } from './HorseTournamentUtility.js';
import { calculatePots } from './PokerEngine.js';

const asked = vi.hoisted(() => [] as unknown[]);
vi.mock('./HorseTournamentUtility.js', async (original) => {
  const real = await original<typeof import('./HorseTournamentUtility.js')>();
  return {
    ...real,
    evaluateTournamentUtilityDetailed: (
      ...a: Parameters<typeof real.evaluateTournamentUtilityDetailed>
    ) => {
      asked.push(a[0]);
      return real.evaluateTournamentUtilityDetailed(...a);
    },
  };
});

type Tournament = NonNullable<HorseGameStateV2['tournament']>;
const FIELD: Record<string, number> = { hero: 2_000, villain: 2_000, c: 2_000, d: 1_500, e: 1_500 };
const seat = (user_id: string, at: number, stack: number, bet: number): SeatPlayer =>
  ({
    user_id,
    username: user_id,
    seat: at,
    stack,
    bet,
    totalInvested: bet,
    cards: [],
    is_folded: false,
    is_all_in: false,
    is_sitting_out: false,
    is_horse: true,
  }) as unknown as SeatPlayer;

/** The context the loader makes for a satellite of `seats` tickets at 25 and `leftOver` chips, five players left. */
function context(seats: number, leftOver: number): Tournament {
  const stacks = Object.values(FIELD);
  const ctx = deriveContext(
    {
      format_contract: 'mtt-v2',
      effective_max_players: 200,
      tournament_type: 'MTT',
      variant: 'satellite',
      max_players: 100,
      table_size: 9,
      payout_structure: null,
      prize_pool: seats * 25 + leftOver,
      prize_pool_finalized: true,
      bounty_pool: 0,
      is_pko: false,
      is_bounty: false,
      satellite_seats: 0,
      satellite_target_id: '05d8b904-2264-4627-9bb2-811111016e07',
    } as never,
    stacks.length,
    60,
    stacks.reduce((a, b) => a + b, 0),
    stacks,
    [],
    [],
    0,
    {},
    Date.UTC(2026, 11, 28, 12),
    {
      mysteryInventory: 'known' as const,
      satelliteEntitlements: 'known' as const,
      entitlementRows: Array.from({ length: seats + (leftOver > 0 ? 1 : 0) }, (_, i) => ({
        position: i + 1,
        award_kind: i < seats ? 'seat_or_cash' : 'cash',
        ticket_value: i < seats ? 25 : 0,
        remainder_value: i < seats ? 0 : leftOver,
      })),
    }
  );
  return {
    ...(ctx as unknown as Tournament),
    contextStatus: 'complete',
    contextIssues: [],
    stackByUser: { hero: FIELD.hero!, villain: FIELD.villain! },
  };
}

function decide(tournament: Tournament) {
  asked.length = 0;
  const hero = {
    ...seat('hero', 1, 1_900, 100),
    cards: [
      { rank: 'A', suit: 'spades' },
      { rank: 'K', suit: 'spades' },
    ],
  } as unknown as SeatPlayer;
  const players = [{ ...hero, cards: [] }, seat('villain', 2, 1_800, 200)];
  const state = {
    stateSchemaVersion: 1,
    heroSeat: 1,
    currentPlayerSeat: 1,
    legalActions: ['fold', 'call', 'raise', 'all_in'],
    toCall: 100,
    minRaiseTo: 400,
    maxRaiseTo: 2_000,
    bettingStructure: 'no_limit',
    players,
    communityCards: [],
    pot: 300,
    contestablePot: 300,
    currentBet: 200,
    minRaise: 200,
    stage: 'preflop',
    gameVariant: 'nlh',
    gameMode: 'tournament',
    format: 'mtt',
    bigBlind: 100,
    ante: 0,
    dealerSeat: 1,
    actionHistory: [
      { seat: 2, userId: 'villain', action: 'raise', amount: 200, stage: 'preflop', timestamp: 1 },
    ],
    pots: calculatePots(players),
    tournament,
  } as unknown as HorseGameStateV2;
  seedFastRandom(20261228);
  drainFires();
  const decision = HorseLogic.decide(
    hero,
    state,
    'balanced',
    {},
    { telemetry: true, mind: false, v27GtoCharts: false }
  );
  const fired = drainFires().map((r) => r.feature);
  return {
    answered: decision.tournamentUtility !== undefined,
    refusal: fired.find((f) => f.startsWith('phase7_unavailable_'))?.slice(19) ?? null,
    sent: (asked as TournamentUtilityInput[]).map((i) => i.context)[0]!,
  };
}

describe('a satellite with a left-over cash place reaches the prize step', () => {
  beforeEach(() => enableBrainTelemetry());

  it('the step answers, on the places that pay, with the seats still the seats', () => {
    for (const leftOver of [0.25, 10.5, 24]) {
      const tournament = context(3, leftOver);
      expect([tournament.spotsPaid, tournament.payoutPct!.length]).toEqual([3, 4]);
      const r = decide(tournament);
      expect([leftOver, r.answered, r.refusal]).toEqual([leftOver, true, null]);
      expect([r.sent.spotsPaid, r.sent.satelliteSeats, r.sent.payoutPct.length]).toEqual([4, 3, 4]);
      expect(r.sent.payoutPct).toEqual(tournament.payoutPct);
    }
  });

  it('the bubble stays the last seat for every other reader', () => {
    const tournament = context(4, 10.5);
    decide(tournament);
    // five left, four seats: on the bubble, not in the money, though fifth place is paid the left-over
    expect(tournament).toMatchObject({ spotsPaid: 4, inMoney: false, nearBubble: true });
  });

  it('a satellite with no left-over is sent as before', () => {
    const r = decide(context(3, 0));
    expect([r.answered, r.sent.spotsPaid, r.sent.payoutPct.length]).toEqual([true, 3, 3]);
  });

  it('every other difference between the two counts is still refused', () => {
    const good = context(3, 10.5);
    const broken: Record<string, Partial<Tournament>> = {
      'two places past the seats': { spotsPaid: 2, satelliteSeats: 2 },
      'a paid line that is not the seats': { satelliteSeats: 2 },
      'one place short': { spotsPaid: 5, satelliteSeats: 5 },
      'not a satellite': { satellite: false, satelliteSeats: 0 },
    };
    for (const [what, change] of Object.entries(broken)) {
      const r = decide({ ...good, ...change });
      expect([what, r.answered, r.refusal]).toEqual([what, false, 'invalid_input']);
    }
  });
});
