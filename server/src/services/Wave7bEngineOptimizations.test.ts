/**
 * Wave 7B Engine Optimizations — Behavioral Unit Tests (2026-12-16)
 *
 * Covers:
 *  - Item 3: `processLeavePending` parallel multi-seat cashouts, `knownLeavingSeats`
 *    overlap with `readLeavePendingSeats`, deduplication, `holdSeat` preservation,
 *    and safe draining on `readLeavePendingSeats` failure.
 *  - Item 5: expanded `NEXT_HAND_GAP_TRACKED_PHASES`, `poker_settlement_step_duration_ms`,
 *    seeded client RUM gauges/counter + `ingestClientHandGapRum` validation & rolling median,
 *    and `POST /heartbeat` optional `rum` ingestion (backward-compatible).
 *  - Item 7: `HorseFleetManager` rollback-storm pre-filters (4-table limit with tournament
 *    bookings, 30-min `BUYIN_BELOW_FLOOR` rejoin-floor cache, and per-seat / table-closing
 *    refusal backoff).
 */
import type { IncomingMessage, ServerResponse } from 'http';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const authMock = vi.hoisted(() => ({
  authenticateRequest: vi.fn(),
  readBody: vi.fn(),
  sendJSON: vi.fn(),
}));

vi.mock('../http/auth.js', () => ({
  authenticateRequest: (...args: unknown[]) => authMock.authenticateRequest(...args),
}));
vi.mock('../http/body.js', () => ({
  readBody: (...args: unknown[]) => authMock.readBody(...args),
}));
vi.mock('../http/respond.js', () => ({
  sendJSON: (...args: unknown[]) => authMock.sendJSON(...args),
}));
vi.mock('./financialPush.js', () => ({
  pushFinancialUpdate: vi.fn(),
}));
vi.mock('./waitlistSeatPush.js', () => ({
  pushWaitlistSeatOpen: vi.fn(),
}));

import { supabase } from './supabase/client.js';
import { processLeavePending, type PendingLeaveSeat } from './supabase/seats.js';
import {
  alwaysOnRegistry,
  CLIENT_HAND_GAP_BUCKETS,
  ingestClientHandGapRum,
  NEXT_HAND_GAP_TRACKED_PHASES,
  observeSettlementStepDuration,
  resetClientHandGapRumForTest,
  SETTLEMENT_STEP_HISTOGRAM_STEPS,
} from '../observability/engineInstruments.js';
import { handleHeartbeat } from '../handlers/heartbeat.js';
import { HorseFleetManager } from './HorseFleetManager.js';

const BASE_MS = Date.UTC(2026, 11, 16, 14, 0, 0);
const TABLE_ID = '11111111-1111-4111-8111-111111111111';
const CLUB_ID = '22222222-2222-4222-8222-222222222222';

function makeCashoutReceipt(seat: PendingLeaveSeat, tableId = TABLE_ID) {
  return {
    ok: true,
    stack: 150,
    credited: true,
    seat_number: seat.seat_number,
    occupancy_id: seat.occupancy_id,
    user_id: seat.user_id,
    table_id: tableId,
    idempotency_key: `cashout:occupancy:${seat.occupancy_id}`,
    tournament_table: false,
  };
}

function mockPendingSeatsChain(
  resultFactory: () => Promise<{
    data: PendingLeaveSeat[] | null;
    error: { message: string } | null;
  }>
) {
  return {
    select: () => ({
      eq: () => ({
        eq: () => ({
          is: () => resultFactory(),
        }),
      }),
    }),
  } as unknown as ReturnType<typeof supabase.from>;
}

describe('Wave 7B Item 3: processLeavePending parallel cashouts & knownLeavingSeats overlap', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('dispatches multi-seat atomicCashout calls concurrently instead of serially', async () => {
    const seats: PendingLeaveSeat[] = [
      { user_id: 'u1', seat_number: 1, occupancy_id: 'aaaa1111-1111-4111-8111-111111111111' },
      { user_id: 'u2', seat_number: 2, occupancy_id: 'aaaa2222-2222-4222-8222-222222222222' },
      { user_id: 'u3', seat_number: 3, occupancy_id: 'aaaa3333-3333-4333-8333-333333333333' },
    ];
    vi.spyOn(supabase, 'from').mockReturnValue(
      mockPendingSeatsChain(async () => ({ data: seats, error: null }))
    );

    const cashoutResolvers = new Map<string, () => void>();
    const cashoutCalls: string[] = [];
    vi.spyOn(supabase, 'rpc').mockImplementation(((fn: string, args: Record<string, unknown>) => {
      if (fn === 'fn_offer_open_seat') {
        return Promise.resolve({ data: { offered: false }, error: null }) as any;
      }
      if (fn === 'fn_cashout_seat_occupancy') {
        const uid = String(args.p_user_id);
        cashoutCalls.push(uid);
        const seat = seats.find((s) => s.user_id === uid)!;
        return new Promise((resolve) => {
          cashoutResolvers.set(uid, () => resolve({ data: makeCashoutReceipt(seat), error: null }));
        }) as any;
      }
      throw new Error(`unexpected rpc ${fn}`);
    }) as any);

    const departed: string[] = [];
    const run = processLeavePending(TABLE_ID, CLUB_ID, undefined, (uid) => departed.push(uid));
    for (let i = 0; i < 10; i++) await Promise.resolve();

    // All three disjoint user cashouts must be in flight simultaneously.
    expect(cashoutCalls.sort()).toEqual(['u1', 'u2', 'u3']);

    // Resolve out-of-order and confirm all 3 depart cleanly.
    cashoutResolvers.get('u3')!();
    cashoutResolvers.get('u1')!();
    cashoutResolvers.get('u2')!();
    const res = await run;

    expect(res.map((r) => r.userId).sort()).toEqual(['u1', 'u2', 'u3']);
    expect(departed.sort()).toEqual(['u1', 'u2', 'u3']);
  });

  it('launches knownLeavingSeats in parallel with readLeavePendingSeats, deduplicates, and honors holdSeat', async () => {
    const knownSeat: PendingLeaveSeat = {
      user_id: 'u-known',
      seat_number: 1,
      occupancy_id: 'bbbb1111-1111-4111-8111-111111111111',
    };
    const heldSeat: PendingLeaveSeat = {
      user_id: 'u-held',
      seat_number: 2,
      occupancy_id: 'bbbb2222-2222-4222-8222-222222222222',
    };
    const extraSeat: PendingLeaveSeat = {
      user_id: 'u-extra',
      seat_number: 3,
      occupancy_id: 'bbbb3333-3333-4333-8333-333333333333',
    };
    const allSeats = [knownSeat, heldSeat, extraSeat];

    let resolveRead!: (v: { data: PendingLeaveSeat[]; error: null }) => void;
    vi.spyOn(supabase, 'from').mockReturnValue(
      mockPendingSeatsChain(
        () =>
          new Promise((resolve) => {
            resolveRead = resolve;
          })
      )
    );

    const cashoutCalls: string[] = [];
    const cashoutResolvers = new Map<string, () => void>();
    vi.spyOn(supabase, 'rpc').mockImplementation(((fn: string, args: Record<string, unknown>) => {
      if (fn === 'fn_offer_open_seat') {
        return Promise.resolve({ data: { offered: false }, error: null }) as any;
      }
      if (fn === 'fn_cashout_seat_occupancy') {
        const uid = String(args.p_user_id);
        cashoutCalls.push(uid);
        const seat = allSeats.find((s) => s.user_id === uid)!;
        return new Promise((resolve) => {
          cashoutResolvers.set(uid, () => resolve({ data: makeCashoutReceipt(seat), error: null }));
        }) as any;
      }
      throw new Error(`unexpected rpc ${fn}`);
    }) as any);

    const run = processLeavePending(
      TABLE_ID,
      CLUB_ID,
      undefined,
      undefined,
      undefined,
      undefined,
      (userId) => userId === 'u-held',
      undefined,
      [knownSeat, heldSeat]
    );
    for (let i = 0; i < 6; i++) await Promise.resolve();

    // Even BEFORE readLeavePendingSeats resolves, knownSeat is already in flight
    // while heldSeat is strictly NOT dispatched.
    expect(cashoutCalls).toEqual(['u-known']);

    // Now readLeavePendingSeats returns all three seats (including knownSeat again).
    resolveRead({ data: allSeats, error: null });
    for (let i = 0; i < 6; i++) await Promise.resolve();

    // knownSeat must NOT be dispatched a second time; extraSeat starts; heldSeat stays held.
    expect(cashoutCalls).toEqual(['u-known', 'u-extra']);

    cashoutResolvers.get('u-known')!();
    cashoutResolvers.get('u-extra')!();
    const cashedOut = await run;

    expect(cashedOut.map((c) => c.userId).sort()).toEqual(['u-extra', 'u-known']);
  });

  it('awaits in-flight knownLeavingSeats cashout before rethrowing a readLeavePendingSeats failure', async () => {
    const knownSeat: PendingLeaveSeat = {
      user_id: 'u-known',
      seat_number: 4,
      occupancy_id: 'cccc4444-4444-4444-8444-444444444444',
    };
    let resolveCashout!: () => void;
    let cashoutSettled = false;

    vi.spyOn(supabase, 'from').mockReturnValue(
      mockPendingSeatsChain(async () => ({
        data: null,
        error: { message: 'db read failed', code: '42501' } as any,
      }))
    );
    vi.spyOn(supabase, 'rpc').mockImplementation(((fn: string) => {
      if (fn === 'fn_offer_open_seat') {
        return Promise.resolve({ data: { offered: false }, error: null }) as any;
      }
      if (fn === 'fn_cashout_seat_occupancy') {
        return new Promise((resolve) => {
          resolveCashout = () => {
            cashoutSettled = true;
            resolve({ data: makeCashoutReceipt(knownSeat), error: null });
          };
        }) as any;
      }
      throw new Error(`unexpected rpc ${fn}`);
    }) as any);

    const departed: string[] = [];
    const run = processLeavePending(
      TABLE_ID,
      CLUB_ID,
      undefined,
      (uid) => departed.push(uid),
      undefined,
      undefined,
      undefined,
      undefined,
      [knownSeat]
    );
    let rejected = false;
    const handled = run.catch((err) => {
      rejected = true;
      return err as Error;
    });
    for (let i = 0; i < 10; i++) await Promise.resolve();

    // Must not reject until the already-launched cashout settles.
    expect(rejected).toBe(false);
    resolveCashout();
    const err = await handled;
    expect(cashoutSettled).toBe(true);
    expect(departed).toEqual(['u-known']);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toContain('db read failed');
  });
});

describe('Wave 7B Item 5: nextHandGap phases, settlement step histogram, and client RUM', () => {
  beforeEach(() => {
    resetClientHandGapRumForTest();
    authMock.authenticateRequest.mockReset();
    authMock.readBody.mockReset();
    authMock.sendJSON.mockReset();
  });

  afterEach(() => {
    resetClientHandGapRumForTest();
  });

  it('tracks all Wave 7B and Phase 4 dealing loop phases within the bounded <=30 cardinality cap', () => {
    expect(NEXT_HAND_GAP_TRACKED_PHASES.size).toBeLessThanOrEqual(30);
    for (const phase of [
      'apply_arrival_sitout_intents',
      'rebuy_pause',
      'mystery_bounty_hold',
      'spin_reveal_hold',
      'recover_busted_horses',
      'post_hand_hold',
      'idle_not_enough_players',
      'seat_move_planned_under_rest',
      'deal_allocate',
      'deal_manifest',
      'deal_time_bank_reads',
      'deal_retain_original',
      'deal_retain_start',
    ]) {
      expect(NEXT_HAND_GAP_TRACKED_PHASES.has(phase)).toBe(true);
    }
  });

  it('observes bounded settlement steps and folds unknown step names into step="other"', () => {
    expect(SETTLEMENT_STEP_HISTOGRAM_STEPS).toContain('horse_top_ups');
    expect(SETTLEMENT_STEP_HISTOGRAM_STEPS).toContain('leave_pending');
    expect(SETTLEMENT_STEP_HISTOGRAM_STEPS).toContain('other');

    observeSettlementStepDuration('cash', 'horse_top_ups', 180);
    observeSettlementStepDuration('tournament', 'unknown_unbounded_step', 420);
    observeSettlementStepDuration('cash', 'horse_top_ups', -5);
    observeSettlementStepDuration('cash', 'horse_top_ups', Number.NaN);

    const text = alwaysOnRegistry.renderPrometheus();
    expect(text).toContain(
      'poker_settlement_step_duration_ms_count{mode="cash",step="horse_top_ups"}'
    );
    expect(text).toContain(
      'poker_settlement_step_duration_ms_count{mode="tournament",step="other"}'
    );
    expect(text).not.toContain('unknown_unbounded_step');
  });

  it('seeds client hand-gap RUM gauges to -1 and reports counter to 0, validates payloads, and computes rolling median', () => {
    const initial = alwaysOnRegistry.renderPrometheus();
    for (const bucket of CLIENT_HAND_GAP_BUCKETS) {
      expect(initial).toContain(`poker_client_hand_gap_p50_ms{bucket="${bucket}"} -1`);
      expect(initial).toContain(`poker_client_hand_gap_p95_ms{bucket="${bucket}"} -1`);
      expect(initial).toContain(`poker_client_hand_gap_p99_ms{bucket="${bucket}"} -1`);
      expect(initial).toContain(`poker_client_hand_gap_reports_total{bucket="${bucket}"}`);
    }

    // Invalid payloads are safely ignored without mutating gauges.
    expect(ingestClientHandGapRum(null, BASE_MS)).toBe(0);
    expect(
      ingestClientHandGapRum({ v: 2, b: { cm: { n: 5, p50: 100, p95: 200, p99: 300 } } }, BASE_MS)
    ).toBe(0);
    expect(
      ingestClientHandGapRum({ v: 1, b: { cm: { n: 0, p50: 100, p95: 200, p99: 300 } } }, BASE_MS)
    ).toBe(0);
    expect(
      ingestClientHandGapRum({ v: 1, b: { cm: { n: 5, p50: 500, p95: 200, p99: 300 } } }, BASE_MS)
    ).toBe(0);
    expect(
      ingestClientHandGapRum({ v: 1, b: { cm: { n: 5, p50: 100, p95: 200, p99: 99999 } } }, BASE_MS)
    ).toBe(0);
    expect(
      ingestClientHandGapRum({ v: 1, b: { cm: { n: 5, p50: 100.5, p95: 200, p99: 300 } } }, BASE_MS)
    ).toBe(0);
    expect(alwaysOnRegistry.renderPrometheus()).toContain(
      'poker_client_hand_gap_p95_ms{bucket="cm"} -1'
    );

    // Valid samples update the rolling median cleanly.
    expect(
      ingestClientHandGapRum(
        {
          v: 1,
          b: {
            cm: { n: 8, p50: 300, p95: 900, p99: 1400 },
            td: { n: 4, p50: 450, p95: 1100, p99: 1600 },
          },
        },
        BASE_MS
      )
    ).toBe(2);
    expect(
      ingestClientHandGapRum(
        { v: 1, b: { cm: { n: 6, p50: 200, p95: 600, p99: 1000 } } },
        BASE_MS + 10_000
      )
    ).toBe(1);
    expect(
      ingestClientHandGapRum(
        { v: 1, b: { cm: { n: 10, p50: 500, p95: 1500, p99: 2100 } } },
        BASE_MS + 20_000
      )
    ).toBe(1);

    const after = alwaysOnRegistry.renderPrometheus();
    // Median of [200, 300, 500] = 300; [600, 900, 1500] = 900; [1000, 1400, 2100] = 1400
    expect(after).toContain('poker_client_hand_gap_p50_ms{bucket="cm"} 300');
    expect(after).toContain('poker_client_hand_gap_p95_ms{bucket="cm"} 900');
    expect(after).toContain('poker_client_hand_gap_p99_ms{bucket="cm"} 1400');
    expect(after).toContain('poker_client_hand_gap_p95_ms{bucket="td"} 1100');
  });

  it('handleHeartbeat ingests optional rum payload while staying compatible with legacy bodies', async () => {
    authMock.authenticateRequest.mockResolvedValue({ userId: 'user-1' });
    const heartbeat = vi.fn(() => ({ ok: true }));
    const deps = {
      gameServer: {
        getTableEngine: vi.fn(() => ({ heartbeat })),
      },
    };
    const req = {} as IncomingMessage;
    const res = {} as ServerResponse;

    // Legacy payload without rum
    authMock.readBody.mockResolvedValueOnce(JSON.stringify({ tableId: TABLE_ID }));
    await handleHeartbeat(req, res, deps);
    expect(heartbeat).toHaveBeenCalledWith('user-1', {
      turnRendered: false,
      rebuyPromptOpen: false,
    });
    expect(authMock.sendJSON).toHaveBeenLastCalledWith(res, 200, { ok: true });
    expect(alwaysOnRegistry.renderPrometheus()).toContain(
      'poker_client_hand_gap_p95_ms{bucket="cd"} -1'
    );

    // Payload with valid rum
    authMock.readBody.mockResolvedValueOnce(
      JSON.stringify({
        tableId: TABLE_ID,
        turnRendered: true,
        rum: { v: 1, b: { cd: { n: 12, p50: 250, p95: 780, p99: 1120 } } },
      })
    );
    await handleHeartbeat(req, res, deps);
    expect(authMock.sendJSON).toHaveBeenLastCalledWith(res, 200, { ok: true });
    expect(alwaysOnRegistry.renderPrometheus()).toContain(
      'poker_client_hand_gap_p95_ms{bucket="cd"} 780'
    );
  });
});

describe('Wave 7B Item 7: HorseFleetManager rollback-storm pre-filters', () => {
  it('enforces the 4-table concurrent game limit across cash tables AND tournament bookings', () => {
    const fleet = new HorseFleetManager();
    const horseTables = new Map<string, Set<string>>([
      ['horse-a', new Set(['t1', 't2', 't3'])],
      ['horse-b', new Set(['t1', 't2'])],
      ['horse-c', new Set(['t1', 't2', 't3', 't4'])],
    ]);
    const bookingLoad = new Map<string, number>([
      ['horse-a', 1], // 3 cash + 1 tournament = 4 -> at limit
      ['horse-b', 1], // 2 cash + 1 tournament = 3 -> still has room
    ]);

    expect(fleet.isHorseAtConcurrentGameLimit('horse-a', horseTables, bookingLoad)).toBe(true);
    expect(fleet.isHorseAtConcurrentGameLimit('horse-b', horseTables, bookingLoad)).toBe(false);
    expect(fleet.isHorseAtConcurrentGameLimit('horse-c', horseTables, bookingLoad)).toBe(true);
    expect(fleet.isHorseAtConcurrentGameLimit('horse-new', horseTables, bookingLoad)).toBe(false);
  });

  it('caches BUYIN_BELOW_FLOOR rejoin floors for 30 min and prefers the higher effective floor', () => {
    const fleet = new HorseFleetManager();
    const table = {
      id: TABLE_ID,
      cluster_id: 'cluster-1',
      small_blind: 1,
      big_blind: 2,
    };
    const key = fleet.rejoinFloorCacheKey('horse-1', CLUB_ID, table);
    expect(fleet.getCachedRejoinFloor(key, BASE_MS)).toBeUndefined();

    fleet.recordRecentRejoinFloor(key, 340, BASE_MS);
    expect(fleet.getCachedRejoinFloor(key, BASE_MS + 60_000)).toBe(340);
    // Higher floor wins over lower DB floor or lower cached floor
    expect(fleet.effectiveRejoinFloorFor('horse-1', CLUB_ID, table, 200, BASE_MS + 60_000)).toBe(
      340
    );
    expect(fleet.effectiveRejoinFloorFor('horse-1', CLUB_ID, table, 500, BASE_MS + 60_000)).toBe(
      500
    );
    fleet.recordRecentRejoinFloor(key, 250, BASE_MS + 60_000);
    expect(fleet.getCachedRejoinFloor(key, BASE_MS + 60_001)).toBe(340);

    // Expires cleanly after 30 minutes
    expect(
      fleet.getCachedRejoinFloor(
        key,
        BASE_MS + 60_000 + HorseFleetManager.RECENT_REJOIN_FLOOR_TTL_MS
      )
    ).toBeUndefined();
  });

  it('applies bounded per-(horseId, tableId) and table-wide closing refusal backoff with TTL expiry', () => {
    const fleet = new HorseFleetManager();

    // Non-backoff refusal (e.g. seat_taken) does not back off the horse
    fleet.recordSeatRefusalBackoff('horse-1', TABLE_ID, 'seat_taken', BASE_MS);
    expect(fleet.isSeatRefusalBackedOff('horse-1', TABLE_ID, BASE_MS + 100)).toBe(false);

    // no_chips backs off only (horse-1, TABLE_ID), not another horse or another table
    fleet.recordSeatRefusalBackoff('horse-1', TABLE_ID, 'no_chips', BASE_MS);
    expect(fleet.isSeatRefusalBackedOff('horse-1', TABLE_ID, BASE_MS + 1_000)).toBe(true);
    expect(fleet.isSeatRefusalBackedOff('horse-2', TABLE_ID, BASE_MS + 1_000)).toBe(false);
    expect(fleet.isSeatRefusalBackedOff('horse-1', 'other-table', BASE_MS + 1_000)).toBe(false);
    expect(
      fleet.isSeatRefusalBackedOff(
        'horse-1',
        TABLE_ID,
        BASE_MS + HorseFleetManager.SEAT_REFUSAL_BACKOFF_MS
      )
    ).toBe(false);

    // seat_reserved backs off per-(horse, table)
    fleet.recordSeatRefusalBackoff('horse-2', TABLE_ID, 'seat_reserved', BASE_MS);
    expect(fleet.isSeatRefusalBackedOff('horse-2', TABLE_ID, BASE_MS + 1_000)).toBe(true);

    // table_closing backs off ALL horses for that closing table until TABLE_CLOSING_BACKOFF_MS
    const closingTable = '99999999-9999-4999-8999-999999999999';
    fleet.recordSeatRefusalBackoff('horse-3', closingTable, 'table_closing', BASE_MS);
    expect(fleet.isSeatRefusalBackedOff('horse-3', closingTable, BASE_MS + 1_000)).toBe(true);
    expect(fleet.isSeatRefusalBackedOff('horse-99', closingTable, BASE_MS + 1_000)).toBe(true);
    expect(
      fleet.isSeatRefusalBackedOff(
        'horse-99',
        closingTable,
        BASE_MS + HorseFleetManager.TABLE_CLOSING_BACKOFF_MS
      )
    ).toBe(false);
  });
});
