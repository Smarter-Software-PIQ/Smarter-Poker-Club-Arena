/**
 * LAW (Dan 2026-12-13):
 * 1. At least 20% of all running non-Lightning cash games must stay non-full
 *    (open seats, zero horse waitlist). `fleetBoost` never pushes a non-full
 *    table to `max_players`, `HorseFleetManager` enforces `selectNonFullCashGames`
 *    + `nonFullSeatCap`, and `HorseSessionRotator` gracefully releases 1 horse
 *    at the hand boundary whenever fewer than 20% of running cash games have
 *    an open seat.
 * 2. Two horses must NEVER snap-join a human's cash table simultaneously across
 *    ANY seating path (`performLoneHumanRescue`, `claimOfferedSeats`, `seedTables`).
 * 3. A horse joining a human's cash table must visibly "sit down" as Buying In
 *    (`SeatArrivalDisplay` `hold`) and pause 4–9 seconds before `atomic_table_buyin`
 *    commits and transitions to `seated` (or `release` on refusal/shutdown).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const { mockSupabaseFrom, mockSupabaseRpc } = vi.hoisted(() => ({
  mockSupabaseFrom: vi.fn(),
  mockSupabaseRpc: vi.fn(),
}));

vi.mock('./supabase/client.js', () => {
  const client = {
    from: (...args: unknown[]) => mockSupabaseFrom(...args),
    rpc: (...args: unknown[]) => mockSupabaseRpc(...args),
  };
  return {
    supabase: client,
    seedingSupabase: client,
    maintenanceSupabase: client,
  };
});

import {
  CASH_NON_FULL_MIN_FRACTION,
  nonFullSeatCap,
  requiredNonFullCashGames,
  selectNonFullCashGames,
  type RunningCashGameForQuota,
} from './CashGameNonFullQuota.js';
import {
  HORSE_SIT_DOWN_BUYIN_JITTER_MS,
  HORSE_SIT_DOWN_BUYIN_MIN_MS,
  MAX_HORSES_PER_HUMAN_TABLE_PER_CYCLE,
  horseSitDownBuyInDelayMs,
} from './HorseLoneTable.js';
import { HorseFleetManager } from './HorseFleetManager.js';
import { EMPTY_REJOIN_CONSTRAINTS } from './HorseRejoinConstraints.js';
import { onDuty } from './HorseWorkSchedule.js';
import { chicagoNow } from './StableHandController.js';
import { chicagoCounterDay } from './StableHandTags.js';

function pickOnDutyHorseIds(nowMs: number, count: number): string[] {
  const weekday = chicagoNow().weekday;
  const today = chicagoCounterDay(nowMs);
  const picked: string[] = [];
  for (let i = 1; i < 500 && picked.length < count; i++) {
    const id = `44444444-4444-4444-8444-${String(i).padStart(12, '0')}`;
    if (onDuty(id, undefined, nowMs, weekday, today)) {
      picked.push(id);
    }
  }
  expect(picked).toHaveLength(count);
  return picked;
}

const REPO_ROOT = resolve(__dirname, '../../..');
const read = (rel: string) => readFileSync(resolve(REPO_ROOT, rel), 'utf8');

const T0 = Date.parse('2026-12-13T18:00:00.000Z');

describe('LAW: 20% of running cash games stay non-full', () => {
  it('requires at least 20% (minimum 1) non-full games across every floor size >= 2', () => {
    expect(CASH_NON_FULL_MIN_FRACTION).toBeGreaterThanOrEqual(0.2);
    expect(requiredNonFullCashGames(0)).toBe(0);
    expect(requiredNonFullCashGames(1)).toBe(0);
    for (let n = 2; n <= 30; n++) {
      const req = requiredNonFullCashGames(n);
      expect(req).toBeGreaterThanOrEqual(1);
      expect(req / n).toBeGreaterThanOrEqual(0.2);
    }
  });

  it('designates and flags deficit releases when 100% of running cash games are full', () => {
    const games: RunningCashGameForQuota[] = Array.from({ length: 10 }, (_, i) => ({
      gameKey: `game-${i}`,
      tables: [{ tableId: `table-${i}`, maxPlayers: 6, seated: 6, humans: 0 }],
    }));
    const plan = selectNonFullCashGames(games, T0);
    expect(plan.eligibleRunningGames).toBe(10);
    expect(plan.requiredNonFull).toBe(2);
    expect(plan.currentlyNonFull).toBe(0);
    expect(plan.designatedGameKeys.size).toBe(2);
    expect(plan.releaseGameKeys.size).toBe(2);
    for (const key of plan.releaseGameKeys) {
      expect(plan.designatedGameKeys.has(key)).toBe(true);
    }
  });

  it('preserves already non-full games with zero needless releases once >= 20% are open', () => {
    const games: RunningCashGameForQuota[] = Array.from({ length: 5 }, (_, i) => ({
      gameKey: `game-${i}`,
      tables: [
        {
          tableId: `table-${i}`,
          maxPlayers: 9,
          seated: i === 2 ? 7 : 9,
          humans: 0,
        },
      ],
    }));
    const plan = selectNonFullCashGames(games, T0);
    expect(plan.requiredNonFull).toBe(1);
    expect(plan.currentlyNonFull).toBe(1);
    expect(plan.designatedGameKeys.has('game-2')).toBe(true);
    expect(plan.releaseGameKeys.size).toBe(0);
  });

  it('nonFullSeatCap always leaves at least one open seat on every table with maxPlayers >= 3', () => {
    for (let max = 3; max <= 10; max++) {
      for (let i = 0; i < 20; i++) {
        const cap = nonFullSeatCap(max, `t-${max}-${i}`, T0);
        expect(cap).toBeGreaterThanOrEqual(2);
        expect(cap).toBeLessThan(max);
      }
    }
    expect(nonFullSeatCap(2, 'hu-1', T0)).toBe(2);
  });

  it('wires the 20% non-full quota and non-full fleetBoost cap into HorseFleetManager and HorseSessionRotator', () => {
    const fleet = read('server/src/services/HorseFleetManager.ts');
    const rotator = read('server/src/services/HorseSessionRotator.ts');
    expect(fleet).toContain('selectNonFullCashGames(');
    expect(fleet).toContain('nonFullSeatCap(');
    expect(fleet).toContain(
      "fill === 'full' ? table.max_players : Math.max(2, table.max_players - 1)"
    );
    expect(fleet).toContain('!nonFullQuota.designatedGameKeys.has(ask.gameId)');
    expect(rotator).toContain('selectNonFullCashGames(');
    expect(rotator).toContain('nonFullQuota.releaseGameKeys.has(tableGameKey)');
  });
});

describe('LAW: horses never snap-join two at once and sit down to buy in for several seconds', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    mockSupabaseFrom.mockReset();
    mockSupabaseRpc.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('pins per-cycle human table cap to 1 and realistic buy-in delay to [4s, 9s)', () => {
    expect(MAX_HORSES_PER_HUMAN_TABLE_PER_CYCLE).toBe(1);
    expect(HORSE_SIT_DOWN_BUYIN_MIN_MS).toBeGreaterThanOrEqual(4_000);
    expect(HORSE_SIT_DOWN_BUYIN_JITTER_MS).toBeGreaterThan(0);

    const seen = new Set<number>();
    for (let i = 0; i < 40; i++) {
      const d = horseSitDownBuyInDelayMs(`table-${i}`, `horse-${i}`, T0);
      expect(d).toBeGreaterThanOrEqual(HORSE_SIT_DOWN_BUYIN_MIN_MS);
      expect(d).toBeLessThan(HORSE_SIT_DOWN_BUYIN_MIN_MS + HORSE_SIT_DOWN_BUYIN_JITTER_MS);
      seen.add(d);
    }
    expect(seen.size).toBeGreaterThan(10);
  });

  it('GameServer wires seatArrivalOf into HorseFleetManager so horses visibly sit down as Buying In', () => {
    const gs = read('server/src/GameServer.ts');
    expect(gs).toContain(
      'seatArrivalOf: (tableId, userId, request) =>\n      this.getTableEngine(tableId)?.noteSeatArrival(userId, request) ?? null'
    );
  });

  it('claimOfferedSeats never snap-joins 2 horses onto a human table and stages Buying In -> 4-9s -> buy-in -> seated', async () => {
    const arrivalCalls: Array<{
      tableId: string;
      userId: string;
      state: 'hold' | 'release' | 'seated';
      seatNumber?: number;
    }> = [];
    const waitlistUpdates: Array<{ id: string; status: string }> = [];

    const tableId = '11111111-1111-4111-8111-111111111111';
    const clubId = '22222222-2222-4222-8222-222222222222';
    const humanId = '33333333-3333-4333-8333-333333333333';
    const [horse1, horse2] = pickOnDutyHorseIds(T0, 2);

    const offers = [
      {
        id: 'offer-1',
        table_id: tableId,
        user_id: horse1,
        notified_at: new Date(T0 - 5_000).toISOString(),
        hold_expires_at: new Date(T0 + 55_000).toISOString(),
      },
      {
        id: 'offer-2',
        table_id: tableId,
        user_id: horse2,
        notified_at: new Date(T0 - 5_000).toISOString(),
        hold_expires_at: new Date(T0 + 55_000).toISOString(),
      },
    ];

    mockSupabaseFrom.mockImplementation((tableName: string) => {
      if (tableName === 'table_waitlist') {
        const query: Record<string, unknown> = {
          select: () => query,
          eq: () => query,
          order: () => query,
          limit: () => query,
          gt: () => query,
          update: (patch: { status: string }) => ({
            eq: (_col: string, id: string) => {
              waitlistUpdates.push({ id, status: patch.status });
              return Promise.resolve({ error: null });
            },
          }),
          then: (resolveFn: (v: unknown) => void) =>
            Promise.resolve({ data: offers, error: null }).then(resolveFn),
        };
        return query;
      }
      if (tableName === 'cash_games') {
        const query: Record<string, unknown> = {
          select: () => query,
          eq: () => query,
          order: () => query,
          limit: () => query,
          gt: () => query,
          then: (resolveFn: (v: unknown) => void) =>
            Promise.resolve({ data: [], error: null }).then(resolveFn),
        };
        return query;
      }
      return {
        select: () => ({
          eq: () => Promise.resolve({ data: [], error: null }),
        }),
      };
    });

    mockSupabaseRpc.mockImplementation((fn: string) => {
      if (fn === 'fn_plo_lightning_post_human_demand') {
        return Promise.resolve({ data: null, error: null });
      }
      if (fn === 'atomic_table_buyin') {
        return Promise.resolve({ data: { ok: true }, error: null });
      }
      return Promise.resolve({ data: null, error: null });
    });

    const fleet = new HorseFleetManager({
      seatArrivalOf: async (tid, uid, req) => {
        arrivalCalls.push({ tableId: tid, userId: uid, ...req });
        return { ok: true, expires_at_ms: Date.now() + 60_000 };
      },
    });
    vi.spyOn(
      fleet as unknown as { sitsWithAutoTopUp: () => Promise<boolean> },
      'sitsWithAutoTopUp'
    ).mockResolvedValue(false);

    const table = {
      id: tableId,
      name: 'NLH 1/2 Classic',
      club_id: clubId,
      union_id: null,
      cluster_id: null,
      game_variant: 'nlh',
      small_blind: 1,
      big_blind: 2,
      min_buy_in: 100,
      max_buy_in: 400,
      max_players: 9,
      lifecycle: 'live',
      role: 'main',
      main_index: 1,
      tournament_id: null,
    };

    const allActiveSeats = [
      {
        user_id: humanId,
        table_id: tableId,
        seat_number: 1,
        // Human sat down 90 seconds ago (well past 40-75s first-horse delay)
        joined_at: new Date(T0 - 90_000).toISOString(),
      },
    ];
    const bankrolls = new Map<string, number>([
      [`${clubId}:${horse1}`, 500_000],
      [`${clubId}:${horse2}`, 500_000],
    ]);
    const membership = {
      eligibleClubsFor: () => [clubId],
      seatClubInScope: new Map<string, Map<string, string>>(),
      tableScope: () => clubId,
      known: true,
      memberships: new Map<string, Set<string>>([
        [horse1, new Set([clubId])],
        [horse2, new Set([clubId])],
      ]),
    };

    const claimFn = (
      fleet as unknown as {
        claimOfferedSeats: (...args: unknown[]) => Promise<number>;
      }
    ).claimOfferedSeats.bind(fleet);

    const claimed = await claimFn(
      [table],
      allActiveSeats,
      bankrolls,
      true,
      new Set([horse1, horse2]),
      membership,
      new Set<string>(),
      10,
      EMPTY_REJOIN_CONSTRAINTS,
      new Set<string>()
    );

    // CRITICAL: Only ONE horse may claim — NEVER snap-join both horses!
    expect(claimed).toBe(1);

    // Immediately at t=0: Horse #1 visibly sits down ("hold" / Buying In),
    // and NO atomic_table_buyin has committed yet!
    expect(arrivalCalls).toHaveLength(1);
    expect(arrivalCalls[0]).toMatchObject({ tableId, userId: horse1, state: 'hold' });
    const buyInCallsBefore = mockSupabaseRpc.mock.calls.filter(
      (c) => c[0] === 'atomic_table_buyin'
    );
    expect(buyInCallsBefore).toHaveLength(0);
    expect(waitlistUpdates).toHaveLength(0);

    // Still buying in at 3.9 seconds — chips have NOT committed yet.
    await vi.advanceTimersByTimeAsync(3_900);
    expect(mockSupabaseRpc.mock.calls.filter((c) => c[0] === 'atomic_table_buyin')).toHaveLength(0);

    // After the 4-9s buy-in pause elapses: buy-in commits, chair transitions
    // from "Buying In" to "seated", and waitlist row marks seated.
    await vi.advanceTimersByTimeAsync(6_000);
    const buyInCallsAfter = mockSupabaseRpc.mock.calls.filter((c) => c[0] === 'atomic_table_buyin');
    expect(buyInCallsAfter).toHaveLength(1);
    expect(arrivalCalls).toHaveLength(2);
    expect(arrivalCalls[1]).toEqual({ tableId, userId: horse1, state: 'seated' });
    expect(waitlistUpdates).toEqual([{ id: 'offer-1', status: 'seated' }]);
  });

  it('releases the Buying In hold cleanly if atomic_table_buyin refuses after the 4-9s pause', async () => {
    const arrivalCalls: Array<{
      tableId: string;
      userId: string;
      state: 'hold' | 'release' | 'seated';
      seatNumber?: number;
    }> = [];
    const waitlistUpdates: Array<{ id: string; status: string }> = [];
    const wokenTables: string[] = [];

    const tableId = '11111111-1111-4111-8111-111111111122';
    const clubId = '22222222-2222-4222-8222-222222222222';
    const humanId = '33333333-3333-4333-8333-333333333333';
    const [horse1] = pickOnDutyHorseIds(T0, 1);

    const offers = [
      {
        id: 'offer-refuse',
        table_id: tableId,
        user_id: horse1,
        notified_at: new Date(T0 - 5_000).toISOString(),
        hold_expires_at: new Date(T0 + 55_000).toISOString(),
      },
    ];

    mockSupabaseFrom.mockImplementation((tableName: string) => {
      if (tableName === 'table_waitlist') {
        const query: Record<string, unknown> = {
          select: () => query,
          eq: () => query,
          order: () => query,
          limit: () => query,
          gt: () => query,
          update: (patch: { status: string }) => ({
            eq: (_col: string, id: string) => {
              waitlistUpdates.push({ id, status: patch.status });
              return Promise.resolve({ error: null });
            },
          }),
          then: (resolveFn: (v: unknown) => void) =>
            Promise.resolve({ data: offers, error: null }).then(resolveFn),
        };
        return query;
      }
      return {
        select: () => ({
          eq: () => ({
            order: () => ({
              limit: () => Promise.resolve({ data: [], error: null }),
            }),
          }),
        }),
      };
    });

    mockSupabaseRpc.mockImplementation((fn: string) => {
      if (fn === 'atomic_table_buyin') {
        return Promise.resolve({ data: null, error: { message: 'SEAT_RESERVED' } });
      }
      return Promise.resolve({ data: null, error: null });
    });

    const fleet = new HorseFleetManager({
      seatArrivalOf: async (tid, uid, req) => {
        arrivalCalls.push({ tableId: tid, userId: uid, ...req });
        return { ok: true, expires_at_ms: Date.now() + 60_000 };
      },
      wakeCashTable: (tid) => {
        wokenTables.push(tid);
      },
    });
    vi.spyOn(
      fleet as unknown as { sitsWithAutoTopUp: () => Promise<boolean> },
      'sitsWithAutoTopUp'
    ).mockResolvedValue(false);

    const table = {
      id: tableId,
      name: 'NLH 1/2 Classic',
      club_id: clubId,
      union_id: null,
      cluster_id: null,
      game_variant: 'nlh',
      small_blind: 1,
      big_blind: 2,
      min_buy_in: 100,
      max_buy_in: 400,
      max_players: 9,
      lifecycle: 'live',
      role: 'main',
      main_index: 1,
      tournament_id: null,
    };

    const claimFn = (
      fleet as unknown as {
        claimOfferedSeats: (...args: unknown[]) => Promise<number>;
      }
    ).claimOfferedSeats.bind(fleet);

    const claimed = await claimFn(
      [table],
      [
        {
          user_id: humanId,
          table_id: tableId,
          seat_number: 1,
          joined_at: new Date(T0 - 90_000).toISOString(),
        },
      ],
      new Map([[`${clubId}:${horse1}`, 500_000]]),
      true,
      new Set([horse1]),
      {
        eligibleClubsFor: () => [clubId],
        seatClubInScope: new Map<string, Map<string, string>>(),
        tableScope: () => clubId,
        known: true,
        memberships: new Map([[horse1, new Set([clubId])]]),
      },
      new Set<string>(),
      10,
      EMPTY_REJOIN_CONSTRAINTS,
      new Set<string>()
    );

    expect(claimed).toBe(1);
    expect(arrivalCalls).toHaveLength(1);
    expect(arrivalCalls[0]).toMatchObject({ tableId, userId: horse1, state: 'hold' });

    await vi.advanceTimersByTimeAsync(10_000);
    expect(arrivalCalls).toHaveLength(2);
    expect(arrivalCalls[1]).toEqual({ tableId, userId: horse1, state: 'release' });
    expect(waitlistUpdates).toHaveLength(0);
    expect(wokenTables).toHaveLength(0);
  });

  it('performLoneHumanRescue caps to 1 horse per cycle even when auto_start_players=3 and delays wake until buy-in finishes', async () => {
    const arrivalCalls: Array<{
      tableId: string;
      userId: string;
      state: 'hold' | 'release' | 'seated';
      seatNumber?: number;
    }> = [];
    const wokenTables: string[] = [];

    const tableId = '11111111-1111-4111-8111-111111111133';
    const clubId = '22222222-2222-4222-8222-222222222222';
    const humanId = '33333333-3333-4333-8333-333333333333';
    const [horse1, horse2] = pickOnDutyHorseIds(T0, 2);

    const tableRow = {
      id: tableId,
      name: 'NLH 1/2 Classic',
      club_id: clubId,
      union_id: null,
      cluster_id: null,
      game_variant: 'nlh',
      small_blind: 1,
      big_blind: 2,
      min_buy_in: 100,
      max_buy_in: 400,
      max_players: 9,
      auto_start_players: 3,
      lifecycle: 'live',
      status: 'waiting',
      is_deleted: false,
      tournament_id: null,
    };

    mockSupabaseFrom.mockImplementation((tableName: string) => {
      if (tableName === 'tables') {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: () => Promise.resolve({ data: tableRow, error: null }),
            }),
          }),
        };
      }
      if (tableName === 'table_seats') {
        return {
          select: () => ({
            eq: () => ({
              is: () =>
                Promise.resolve({
                  data: [
                    {
                      user_id: humanId,
                      seat_number: 1,
                      is_sitting_out: false,
                      joined_at: new Date(T0 - 90_000).toISOString(),
                    },
                  ],
                  error: null,
                }),
            }),
          }),
        };
      }
      return {
        select: () => ({
          eq: () => Promise.resolve({ data: [], error: null }),
        }),
      };
    });

    mockSupabaseRpc.mockImplementation((fn: string) => {
      if (fn === 'atomic_table_buyin') {
        return Promise.resolve({ data: { ok: true }, error: null });
      }
      return Promise.resolve({ data: null, error: null });
    });

    const fleet = new HorseFleetManager({
      seatArrivalOf: async (tid, uid, req) => {
        arrivalCalls.push({ tableId: tid, userId: uid, ...req });
        return { ok: true, expires_at_ms: Date.now() + 60_000 };
      },
      wakeCashTable: (tid) => {
        wokenTables.push(tid);
      },
    });
    vi.spyOn(
      fleet as unknown as { sitsWithAutoTopUp: () => Promise<boolean> },
      'sitsWithAutoTopUp'
    ).mockResolvedValue(false);

    const internal = fleet as unknown as {
      isRunning: boolean;
      lifecycleGeneration: number;
      loneHumanRescueContext: Record<string, unknown>;
      performLoneHumanRescue: (tableId: string, generation: number) => Promise<number>;
    };
    internal.isRunning = true;
    internal.lifecycleGeneration = 1;
    internal.loneHumanRescueContext = {
      horseIds: [horse1, horse2],
      horseIdSet: new Set([horse1, horse2]),
      membership: {
        eligibleClubsFor: () => [clubId],
        seatClubInScope: new Map<string, Map<string, string>>(),
        tableScope: () => clubId,
        known: true,
        memberships: new Map([
          [horse1, new Set([clubId])],
          [horse2, new Set([clubId])],
        ]),
      },
      bankrolls: new Map([
        [`${clubId}:${horse1}`, 500_000],
        [`${clubId}:${horse2}`, 500_000],
      ]),
      bankrollsLoaded: true,
      rejoin: EMPTY_REJOIN_CONSTRAINTS,
      disabledGameIds: new Set<string>(),
      diamondTableIds: new Set<string>(),
    };

    const seated = await internal.performLoneHumanRescue(tableId, 1);
    expect(seated).toBe(1);
    expect(arrivalCalls).toHaveLength(1);
    expect(arrivalCalls[0]).toMatchObject({ tableId, userId: horse1, state: 'hold' });
    // Table must NOT wake / start dealing while horse is still Buying In!
    expect(wokenTables).toHaveLength(0);
    expect(mockSupabaseRpc.mock.calls.filter((c) => c[0] === 'atomic_table_buyin')).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(10_000);
    expect(mockSupabaseRpc.mock.calls.filter((c) => c[0] === 'atomic_table_buyin')).toHaveLength(1);
    expect(arrivalCalls).toHaveLength(2);
    expect(arrivalCalls[1]).toEqual({ tableId, userId: horse1, state: 'seated' });
    expect(wokenTables).toEqual([tableId]);
  });
});
