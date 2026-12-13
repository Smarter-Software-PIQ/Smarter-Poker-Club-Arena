/**
 * `POST /admin/kick-occupancy` ON PARKED LIGHTNING ANCHORS (2026-12-13).
 *
 * Drives REAL `handleAdminKickOccupancy` + REAL `ServerTableEngine.leaveTable({ forced: true, admin })`
 * + REAL `atomicCashout` + REAL `requestSeatDeparture` + REAL `processLeavePending` +
 * REAL `completeQueuedLeavesWhileHalted` on a halted Lightning anchor
 * (`dealing_halted_reason = 'lightning'`) whose target seat owes Hit-and-Run AND Big Win hands:
 *
 *   - Case A (between Lightning hands): `atomicCashout` (`fn_cashout_seat_occupancy`) is called
 *     with `p_leave_mode = 'forced'` (NEVER `LEAVE_LOCKED` / `needs_confirmation`), removes the
 *     seat immediately, and returns HTTP `200` with the `seat_cashout_receipts` proof.
 *   - Case B (mid-Lightning hand, `inLiveLightningHand = true`): returns HTTP `200` with
 *     `immediate: false, code: 'LIGHTNING_HAND_IN_PROGRESS'`, writes the durable forced
 *     departure request (`fn_request_admin_seat_departure` with `leave_mode = 'forced'`), does
 *     NOT prematurely cash out while the hand is live, and `completeQueuedLeavesWhileHalted()`
 *     cashes out cleanly (writing the `seat_cashout_receipts` row and removing the seat) once
 *     the Lightning hand finishes.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const FIXED_NOW = Date.UTC(2026, 11, 13, 9, 0, 0);
const CLUB = 'cccccccc-0000-4000-8000-000000000001';
const CLUSTER = '70000000-0000-4000-8000-000000000001';
const TABLE = 'dddddddd-0000-4000-8000-000000000001';
const ADMIN = 'aaaaaaaa-0000-4000-8000-000000000099';
const HUMAN = 'bbbbbbbb-0000-4000-8000-000000000001';
const HORSE = 'bbbbbbbb-0000-4000-8000-000000000002';
const OCC_HUMAN = 'eeeeeeee-0000-4000-8000-000000000001';
const OCC_HORSE = 'eeeeeeee-0000-4000-8000-000000000002';
const LIVE_HAND = 'ffffffff-0000-4000-8000-000000000001';
const HALT = '2026-12-13T08:50:00.000Z';

interface StoredReceipt {
  ok: true;
  stack: number;
  credited: boolean;
  seat_number: number;
  occupancy_id: string;
  user_id: string;
  table_id: string;
  tournament_table: false;
  idempotency_key: string;
}

const db = vi.hoisted(() => ({
  liveHand: new Map<string, string>(),
  departureRequests: new Map<
    string,
    {
      user_id: string;
      table_id: string;
      seat_number: number;
      occupancy_id: string;
      leave_mode: 'forced' | 'voluntary';
      actor_id?: string;
      club_id?: string;
      reason?: string;
    }
  >(),
  receipts: new Map<string, StoredReceipt>(),
  pendingSeats: [] as Array<{ user_id: string; seat_number: number; occupancy_id: string }>,
  cashoutCalls: [] as Array<Record<string, unknown>>,
  adminDepartureCalls: [] as Array<Record<string, unknown>>,
}));

vi.mock('../http/auth.js', () => ({ authenticateRequest: vi.fn() }));
vi.mock('../http/body.js', () => ({ readBody: vi.fn() }));
vi.mock('../services/errorReporter.js', () => ({
  reportError: vi.fn(),
  describeError: (e: unknown) => String(e),
}));
vi.mock('../services/financialPush.js', () => ({ pushFinancialUpdate: vi.fn() }));

vi.mock('../services/supabase/client.js', () => {
  const rpc = vi.fn(async (fn: string, args: Record<string, any>) => {
    if (fn === 'fn_get_admin_seat_cashout_receipt' || fn === 'fn_get_seat_cashout_receipt') {
      const existing = db.receipts.get(args.p_occupancy_id) ?? null;
      return { data: existing, error: null };
    }
    if (fn === 'fn_lightning_player_live_hand') {
      return { data: db.liveHand.get(args.p_player_id) ?? null, error: null };
    }
    if (fn === 'fn_request_admin_seat_departure') {
      db.adminDepartureCalls.push(args);
      const req = {
        user_id: args.p_user_id,
        table_id: args.p_table_id,
        seat_number: args.p_seat_number,
        occupancy_id: args.p_occupancy_id,
        leave_mode: 'forced' as const,
        actor_id: args.p_actor_id,
        club_id: args.p_club_id,
        reason: args.p_reason,
      };
      db.departureRequests.set(args.p_occupancy_id, req);
      if (!db.pendingSeats.some((s) => s.occupancy_id === args.p_occupancy_id)) {
        db.pendingSeats.push({
          user_id: args.p_user_id,
          seat_number: args.p_seat_number,
          occupancy_id: args.p_occupancy_id,
        });
      }
      return {
        data: {
          accepted: true,
          user_id: args.p_user_id,
          table_id: args.p_table_id,
          seat_number: args.p_seat_number,
          occupancy_id: args.p_occupancy_id,
          leave_mode: 'forced',
          tournament_table: false,
          admin_authorization: {
            occupancy_id: args.p_occupancy_id,
            actor_id: args.p_actor_id,
            club_id: args.p_club_id,
            reason: args.p_reason,
          },
        },
        error: null,
      };
    }
    if (fn === 'fn_cashout_seat_occupancy') {
      db.cashoutCalls.push(args);
      if (db.liveHand.has(args.p_user_id)) {
        return {
          data: null,
          error: {
            code: 'P0001',
            message: 'LIGHTNING_HAND_IN_PROGRESS: seat is in a live Lightning hand',
          },
        };
      }
      const req = db.departureRequests.get(args.p_occupancy_id);
      const effectiveMode = req?.leave_mode === 'forced' ? 'forced' : args.p_leave_mode;
      // Voluntary cashout with owed Hit-and-Run / Big Win hands MUST be rejected by DB;
      // forced cashout (direct or promoted from durable forced departure request) succeeds!
      if (effectiveMode !== 'forced') {
        return { data: null, error: { message: 'LEAVE_LOCKED:600000' } };
      }
      const receipt: StoredReceipt = {
        ok: true,
        stack: 250,
        credited: true,
        seat_number: args.p_seat_number,
        occupancy_id: args.p_occupancy_id,
        user_id: args.p_user_id,
        table_id: args.p_table_id,
        tournament_table: false,
        idempotency_key: `cashout:occupancy:${args.p_occupancy_id}`,
      };
      db.receipts.set(args.p_occupancy_id, receipt);
      db.pendingSeats = db.pendingSeats.filter((s) => s.occupancy_id !== args.p_occupancy_id);
      return { data: receipt, error: null };
    }
    if (fn === 'fn_offer_open_seat') {
      return { data: { ok: false, reason: 'nobody_waiting' }, error: null };
    }
    return { data: [], error: null };
  });

  const from = (table: string) => {
    const chain: any = {
      select: () => chain,
      update: () => chain,
      eq: () => chain,
      in: () => chain,
      is: () =>
        table === 'table_seats'
          ? Promise.resolve({ data: db.pendingSeats.map((p) => ({ ...p })), error: null })
          : Promise.resolve({ data: [], error: null }),
      maybeSingle: async () => {
        if (table === 'tables') {
          return {
            data: { club_id: CLUB, union_id: null, tournament_id: null, arena: null },
            error: null,
          };
        }
        if (table === 'club_members') {
          return { data: { role: 'admin' }, error: null };
        }
        return { data: null, error: null };
      },
      then: (ok: (v: unknown) => unknown) => ok({ data: null, error: null }),
    };
    return chain;
  };

  return {
    supabase: { rpc, from },
    maintenanceSupabase: { rpc, from },
  };
});

const { authenticateRequest } = await import('../http/auth.js');
const { readBody } = await import('../http/body.js');
const { handleAdminKickOccupancy } = await import('./admin.js');
const { mockReq, mockRes, parseJson } = await import('./_testHelpers.js');
const { ServerTableEngine } = await import('../engine/ServerTableEngine.js');
const { deadlineScheduler } = await import('../engine/DeadlineScheduler.js');
const { processLeavePending } = await import('../services/supabase/seats.js');

function buildParkedLightningAnchor(userId: string, occupancyId: string, isHorse: boolean) {
  const e = new ServerTableEngine(TABLE) as any;
  e.tableInfo = {
    id: TABLE,
    club_id: CLUB,
    small_blind: 0.5,
    big_blind: 1,
    game_variant: 'plo4',
    game_type: 'cash',
    tournament_id: null,
    cluster_id: CLUSTER,
    dealing_halted_reason: 'lightning',
    max_players: 6,
  };
  e.running = true;
  e.dealingHaltedAt = HALT;
  e.dealingHaltObservedFor = HALT;
  e.dealingHaltLock = true;
  e.dealingHaltReason = 'lightning';
  e.clusterLightningEnabled = true;
  e.handController = null;
  e.postHandTasksPromise = null;
  e.isCurrentEngine = () => true;
  e.lifecycleCanMutate = () => true;
  e.hub = { emitEvent: vi.fn(), publish: vi.fn() };
  e.broadcastCurrentState = vi.fn(async () => undefined);
  e.seatedPlayers = [
    {
      user_id: userId,
      username: isHorse ? 'horse_target' : 'human_target',
      seat_number: 3,
      occupancy_id: occupancyId,
      stack: 250,
      is_horse: isHorse,
      is_sitting_out: false,
      leave_pending: false,
    },
  ];
  // Seed BOTH Hit-and-Run AND Big Win (+250 BB) hands owed in the continuity mirror.
  e.chipContinuity.rows.set(userId, {
    user_id: userId,
    baseline: 100,
    stack: 250,
    stay_remaining_ms: 600_000,
    stay_running: true,
    stay_last_tick_at: new Date(FIXED_NOW).toISOString(),
    stay_clock_ms: 600_000,
    leave_locked: true,
    hands_required: 10,
    hands_played: 0,
    hands_remaining: 10,
    hit_run_doubles: 1,
    hit_run_completed: false,
    blind_off: false,
    big_win_required: 10,
    big_win_played: 0,
    hands_reason: 'both',
    big_win_bb_won: 260,
  });
  return e;
}

beforeEach(() => {
  vi.useFakeTimers({ now: FIXED_NOW });
  vi.clearAllMocks();
  db.liveHand.clear();
  db.departureRequests.clear();
  db.receipts.clear();
  db.pendingSeats = [];
  db.cashoutCalls = [];
  db.adminDepartureCalls = [];
  vi.mocked(authenticateRequest).mockResolvedValue({ userId: ADMIN });
});

afterEach(() => {
  deadlineScheduler.cancelAll(TABLE);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

for (const [label, userId, occupancyId, isHorse] of [
  ['human', HUMAN, OCC_HUMAN, false],
  ['horse', HORSE, OCC_HORSE, true],
] as const) {
  describe(`${label}: POST /admin/kick-occupancy on halted Lightning anchor owing Hit-and-Run + Big Win hands`, () => {
    it('Case A (between Lightning hands): cashes out forced immediately (never LEAVE_LOCKED) and returns 200 with receipt proof', async () => {
      const engine = buildParkedLightningAnchor(userId, occupancyId, isHorse);
      vi.mocked(readBody).mockResolvedValue(
        JSON.stringify({
          tableId: TABLE,
          userId,
          occupancyId,
          seatNumber: 3,
          reason: 'club floor moderation removal',
        })
      );

      const { res, captured } = mockRes();
      await handleAdminKickOccupancy(mockReq(), res, {
        gameServer: { getTableEngine: (id) => (id === TABLE ? engine : undefined) },
      });

      const body = parseJson(captured) as Record<string, unknown>;
      expect(captured.statusCode).toBe(200);
      expect(body).toMatchObject({
        success: true,
        immediate: true,
        kicked_by: ADMIN,
        target_user_id: userId,
        occupancyId,
        seatNumber: 3,
        cashout: {
          ok: true,
          stack: 250,
          credited: true,
          occupancy_id: occupancyId,
          user_id: userId,
          table_id: TABLE,
          seat_number: 3,
          idempotency_key: `cashout:occupancy:${occupancyId}`,
        },
      });
      expect(body.code).not.toBe('LEAVE_LOCKED');
      expect(body.needs_confirmation).toBeUndefined();

      // Audited forced departure written BEFORE forced cashout.
      expect(db.adminDepartureCalls).toHaveLength(1);
      expect(db.adminDepartureCalls[0]).toMatchObject({
        p_user_id: userId,
        p_table_id: TABLE,
        p_seat_number: 3,
        p_occupancy_id: occupancyId,
        p_actor_id: ADMIN,
        p_club_id: CLUB,
        p_reason: 'club floor moderation removal',
      });
      expect(db.cashoutCalls).toHaveLength(1);
      expect(db.cashoutCalls[0]).toMatchObject({
        p_user_id: userId,
        p_table_id: TABLE,
        p_seat_number: 3,
        p_occupancy_id: occupancyId,
        p_leave_mode: 'forced',
      });
      expect(engine.seatedPlayers).toHaveLength(0);
    });

    it('Case B (mid-Lightning hand): returns 200 LIGHTNING_HAND_IN_PROGRESS with durable forced request, then completeQueuedLeavesWhileHalted cashes out after hand ends', async () => {
      const engine = buildParkedLightningAnchor(userId, occupancyId, isHorse);
      db.liveHand.set(userId, LIVE_HAND);

      vi.mocked(readBody).mockResolvedValue(
        JSON.stringify({
          tableId: TABLE,
          userId,
          occupancyId,
          seatNumber: 3,
          reason: 'moderation removal mid-lightning-hand',
        })
      );

      const { res, captured } = mockRes();
      await handleAdminKickOccupancy(mockReq(), res, {
        gameServer: { getTableEngine: (id) => (id === TABLE ? engine : undefined) },
      });

      const body = parseJson(captured) as Record<string, unknown>;
      expect(captured.statusCode).toBe(200);
      expect(body).toMatchObject({
        success: true,
        immediate: false,
        code: 'LIGHTNING_HAND_IN_PROGRESS',
        cashout: null,
        kicked_by: ADMIN,
        target_user_id: userId,
        occupancyId,
        seatNumber: 3,
      });
      // Durable forced departure persisted; cashout NOT called yet while live hand runs.
      expect(db.departureRequests.get(occupancyId)).toMatchObject({
        user_id: userId,
        occupancy_id: occupancyId,
        leave_mode: 'forced',
        actor_id: ADMIN,
        club_id: CLUB,
      });
      expect(db.cashoutCalls).toHaveLength(0);
      expect(engine.seatedPlayers).toHaveLength(1);
      expect(engine.seatedPlayers[0].leave_pending).toBe(true);

      // While the Lightning hand is still live, a halted-loop sweep defers cleanly (still seated).
      engine.preparedLeavePending = processLeavePending(TABLE, CLUB);
      await engine.completeQueuedLeavesWhileHalted();
      expect(db.cashoutCalls).toHaveLength(1);
      expect(db.receipts.has(occupancyId)).toBe(false);
      expect(engine.seatedPlayers).toHaveLength(1);

      // Lightning hand finishes -> next completeQueuedLeavesWhileHalted cashes out cleanly
      // under the durable forced departure request and writes the receipt!
      db.liveHand.delete(userId);
      engine.preparedLeavePending = processLeavePending(TABLE, CLUB);
      await engine.completeQueuedLeavesWhileHalted();

      expect(db.cashoutCalls).toHaveLength(2);
      expect(db.receipts.get(occupancyId)).toMatchObject({
        ok: true,
        stack: 250,
        credited: true,
        occupancy_id: occupancyId,
        user_id: userId,
      });
      expect(engine.seatedPlayers).toHaveLength(0);
    });

    it('wakes a dormant cash table engine via ensureCashTableEngine before returning 404', async () => {
      const engine = buildParkedLightningAnchor(userId, occupancyId, isHorse);
      let loaded: typeof engine | undefined = undefined;
      const ensureCashTableEngine = vi.fn(async (id: string) => {
        if (id === TABLE) loaded = engine;
        return true;
      });
      vi.mocked(readBody).mockResolvedValue(
        JSON.stringify({
          tableId: TABLE,
          userId,
          occupancyId,
          seatNumber: 3,
          reason: 'wake dormant anchor for kick',
        })
      );

      const { res, captured } = mockRes();
      await handleAdminKickOccupancy(mockReq(), res, {
        gameServer: {
          getTableEngine: (id) => (id === TABLE ? loaded : undefined),
          ensureCashTableEngine,
        },
      });

      expect(ensureCashTableEngine).toHaveBeenCalledWith(TABLE);
      expect(captured.statusCode).toBe(200);
      expect((parseJson(captured) as Record<string, unknown>).success).toBe(true);
    });

    it('mid-Lightning-hand kick on a blinded-off player clears leaveHeldByClock & lightningBlindOffDbSyncPending so restoreBlindOffFromSessions never fights it', async () => {
      const engine = buildParkedLightningAnchor(userId, occupancyId, isHorse);
      engine.leaveHeldByClock.set(userId, occupancyId);
      engine.lightningBlindOffDbSyncPending.set(userId, occupancyId);
      engine.chipContinuity.rows.get(userId).blind_off = true;
      db.liveHand.set(userId, LIVE_HAND);

      vi.mocked(readBody).mockResolvedValue(
        JSON.stringify({
          tableId: TABLE,
          userId,
          occupancyId,
          seatNumber: 3,
          reason: 'kick blinded-off player mid-hand',
        })
      );

      const { res, captured } = mockRes();
      await handleAdminKickOccupancy(mockReq(), res, {
        gameServer: { getTableEngine: (id) => (id === TABLE ? engine : undefined) },
      });

      expect(captured.statusCode).toBe(200);
      expect(engine.seatedPlayers[0].leave_pending).toBe(true);
      expect(engine.leaveHeldByClock.has(userId)).toBe(false);
      expect(engine.lightningBlindOffDbSyncPending.has(userId)).toBe(false);

      // Running restoreBlindOffFromSessions while leave_pending=true MUST NOT re-add leaveHeldByClock!
      engine.restoreBlindOffFromSessions();
      expect(engine.leaveHeldByClock.has(userId)).toBe(false);
      expect(engine.lightningBlindOffDbSyncPending.has(userId)).toBe(false);
    });
  });
}
