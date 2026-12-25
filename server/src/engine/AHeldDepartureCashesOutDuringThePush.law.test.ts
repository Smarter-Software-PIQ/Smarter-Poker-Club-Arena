/**
 * LAW: A HELD DEPARTURE'S MONEY GOES HOME DURING THE PUSH, NEVER IN THE GAP
 * (2026-12-17, lane "the first hands after a restart are not slow").
 *
 * Seven days of CashNextHandStart.breach lines: 305 of 311 breaches whose
 * leave_pending sweep ran over 1.5 s were departures held for the completion
 * presentation. Their cash-out (fn_cashout_seat_occupancy, mean 1.7 s in
 * pg_stat_statements) started only when the hold ended, inside the two second
 * next-hand budget. The horses' hourly shift change lands on the first
 * minutes after every maintenance break and engine cutover, so those were
 * the slow first hands after a restart.
 *
 * The pins:
 *  1. the early cash-out waits for this hand's settlement, then runs during
 *     the hold, and the next-hand sweep reports it without a second RPC;
 *  2. a refused, failed or thrown early attempt never blocks the deal: the
 *     sweep takes the seat through its ordinary door;
 *  3. a seat no longer held (or a tournament / Lightning table) is never
 *     cashed out early;
 *  4. both doors that hold a departure start it, and the chair still waits
 *     for the hold (no seat_left, no teardown from the early path).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

vi.mock('../services/errorReporter.js', () => ({ reportError: vi.fn() }));
vi.mock('../services/financialPush.js', () => ({ pushFinancialUpdate: vi.fn() }));
vi.mock('../services/waitlistSeatPush.js', () => ({ pushWaitlistSeatOpen: vi.fn() }));

import { supabase } from '../services/supabase/client.js';
import { processLeavePending, type PendingLeaveSeat } from '../services/supabase/seats.js';
import { ServerTableEngine } from './ServerTableEngine.js';

const TABLE = 'cccccccc-1111-4111-8111-111111111111';
const OCC = 'dddddddd-2222-4222-8222-222222222222';
const SEAT: PendingLeaveSeat = { user_id: 'u-horse', seat_number: 4, occupancy_id: OCC };

function receipt(seat: PendingLeaveSeat) {
  return {
    ok: true,
    stack: 120,
    credited: true,
    seat_number: seat.seat_number,
    occupancy_id: seat.occupancy_id,
    user_id: seat.user_id,
    table_id: TABLE,
    idempotency_key: `cashout:occupancy:${seat.occupancy_id}`,
    tournament_table: false,
  };
}

function noPendingRead() {
  return {
    select: () => ({ eq: () => ({ eq: () => ({ is: async () => ({ data: [], error: null }) }) }) }),
  } as unknown as ReturnType<typeof supabase.from>;
}

function cashoutRpc(answer: () => Promise<{ data: unknown; error: unknown }>) {
  const calls: string[] = [];
  vi.spyOn(supabase, 'rpc').mockImplementation(((fn: string) => {
    if (fn === 'fn_offer_open_seat')
      return Promise.resolve({ data: { offered: false }, error: null }) as any;
    if (fn === 'fn_cashout_seat_occupancy') {
      calls.push(fn);
      return answer() as any;
    }
    throw new Error(`unexpected rpc ${fn}`);
  }) as any);
  return calls;
}

function heldTable(overrides: Record<string, unknown> = {}) {
  const engine = Object.create(ServerTableEngine.prototype) as any;
  engine.tableId = TABLE;
  engine.tableInfo = { club_id: 'club', cluster_id: null };
  engine.clusterLightningEnabled = null;
  engine.lifecycleCanMutate = vi.fn(() => true);
  engine.isTournamentTable = vi.fn(() => false);
  engine.heldDepartures = new Map([[OCC, { userId: SEAT.user_id, seatNumber: SEAT.seat_number }]]);
  engine.confirmedHeldLeavePending = new Set([OCC]);
  engine.heldDepartureCashouts = new Map();
  engine.postHandTasksPromise = null;
  engine.seatedPlayers = [{ ...SEAT, leave_pending: true }];
  engine.hub = { emitEvent: vi.fn() };
  Object.assign(engine, overrides);
  return engine;
}

const flush = async () => {
  for (let i = 0; i < 12; i++) await Promise.resolve();
};

describe('a held departure cashes out during the push', () => {
  beforeEach(() => vi.restoreAllMocks());
  afterEach(() => vi.restoreAllMocks());

  it('waits for settlement, then cashes out during the hold; the sweep reports it with no second RPC', async () => {
    const calls = cashoutRpc(async () => ({ data: receipt(SEAT), error: null }));
    let finishSettlement!: () => void;
    const engine = heldTable({
      postHandTasksPromise: new Promise<void>((r) => (finishSettlement = r)),
    });
    engine.startHeldDepartureCashout(SEAT.user_id, OCC);
    await flush();
    expect(calls).toEqual([]); // settlement still persisting the final stack
    finishSettlement();
    engine.postHandTasksPromise = null;
    expect(await engine.heldDepartureCashouts.get(OCC)).toBe(true);
    expect(calls).toHaveLength(1);
    // The early path never takes the chair: no seat_left, roster untouched.
    expect(engine.hub.emitEvent).not.toHaveBeenCalled();
    expect(engine.seatedPlayers).toHaveLength(1);

    // The hold ends: the sweep sees the settled seat and does not ask again.
    vi.spyOn(supabase, 'from').mockReturnValue(noPendingRead());
    const departed: string[] = [];
    engine.isInCompletionPresentationHold = () => false;
    const known = engine.confirmedKnownLeavingSeats();
    expect(known[0].presettled).toBeDefined();
    const out = await processLeavePending(
      TABLE,
      'club',
      undefined,
      (uid) => departed.push(uid),
      undefined,
      undefined,
      undefined,
      undefined,
      known
    );
    expect(out).toEqual([{ userId: SEAT.user_id, occupancyId: OCC }]);
    expect(departed).toEqual([SEAT.user_id]);
    expect(calls).toHaveLength(1);
  });

  it.each([
    ['a stay-clock refusal', async () => ({ data: null, error: { message: 'LEAVE_LOCKED:9000' } })],
    ['a database failure', async () => ({ data: null, error: { message: 'boom', code: '57014' } })],
    [
      'a thrown transport error',
      async () => {
        throw new Error('socket hang up');
      },
    ],
  ])('%s never blocks the deal: the sweep takes the ordinary door', async (_name, answer) => {
    const calls = cashoutRpc(answer as () => Promise<{ data: unknown; error: unknown }>);
    const engine = heldTable();
    engine.startHeldDepartureCashout(SEAT.user_id, OCC);
    expect(await engine.heldDepartureCashouts.get(OCC)).toBe(false);
    expect(calls).toHaveLength(1);

    vi.restoreAllMocks();
    const second = cashoutRpc(async () => ({ data: receipt(SEAT), error: null }));
    vi.spyOn(supabase, 'from').mockReturnValue(noPendingRead());
    const out = await processLeavePending(
      TABLE,
      'club',
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      [{ ...SEAT, presettled: engine.heldDepartureCashouts.get(OCC) }]
    );
    expect(second).toHaveLength(1);
    expect(out).toEqual([{ userId: SEAT.user_id, occupancyId: OCC }]);
  });

  it('a rejected presettled promise is treated as unknown, never as departed', async () => {
    const calls = cashoutRpc(async () => ({ data: receipt(SEAT), error: null }));
    vi.spyOn(supabase, 'from').mockReturnValue(noPendingRead());
    const out = await processLeavePending(
      TABLE,
      'club',
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      [{ ...SEAT, presettled: Promise.reject(new Error('lost')) }]
    );
    expect(calls).toHaveLength(1);
    expect(out).toHaveLength(1);
  });

  it.each([
    ['a seat no longer held', { heldDepartures: new Map() }],
    ['an unconfirmed departure', { confirmedHeldLeavePending: new Set() }],
    ['a table that lost lifecycle authority', { lifecycleCanMutate: () => false }],
  ])('%s is never cashed out early', async (_name, overrides) => {
    const calls = cashoutRpc(async () => ({ data: receipt(SEAT), error: null }));
    const engine = heldTable(overrides);
    engine.startHeldDepartureCashout(SEAT.user_id, OCC);
    expect(await engine.heldDepartureCashouts.get(OCC)).toBe(false);
    expect(calls).toEqual([]);
  });

  it.each([
    ['a tournament table', { isTournamentTable: () => true }],
    [
      'a Lightning cluster table',
      { tableInfo: { club_id: 'club', cluster_id: 'g' }, clusterLightningEnabled: true },
    ],
    [
      'a cluster table whose Lightning switch is unread',
      { tableInfo: { club_id: 'club', cluster_id: 'g' } },
    ],
  ])('%s keeps its own door', async (_name, overrides) => {
    const calls = cashoutRpc(async () => ({ data: receipt(SEAT), error: null }));
    const engine = heldTable(overrides);
    engine.startHeldDepartureCashout(SEAT.user_id, OCC);
    await flush();
    expect(engine.heldDepartureCashouts.has(OCC)).toBe(false);
    expect(calls).toEqual([]);
  });

  it('both doors that hold a departure start its cash-out during the push', () => {
    const seating = readFileSync(resolve(__dirname, 'ServerTableEngineSeating.ts'), 'utf8');
    const settlement = readFileSync(resolve(__dirname, 'ServerTableEngineSettlement.ts'), 'utf8');
    const presentationBranch = seating.slice(
      seating.indexOf('this.inCompletionPresentation(userId) &&'),
      seating.indexOf('leaving while the hand they played is still being presented')
    );
    expect(presentationBranch).toContain(
      'this.startHeldDepartureCashout(userId, player.occupancy_id)'
    );
    const holdCallback = settlement.slice(
      settlement.indexOf('if (!this.holdsSeatForPresentation(userId)) return false;'),
      settlement.indexOf(
        '(_userId, occupancyId) => this.markCashoutOutcomeUnconfirmed(occupancyId)'
      )
    );
    expect(holdCallback).toContain('this.startHeldDepartureCashout(userId, occupancyId)');
    // The early door moves money only; the chair is released by the sweep.
    const method = seating.slice(
      seating.indexOf('protected startHeldDepartureCashout('),
      seating.indexOf('this.heldDepartureCashouts.set(occupancyId, settled);')
    );
    expect(method).toContain('while (this.postHandTasksPromise)');
    expect(method).not.toMatch(
      /releaseDepartedSeats|emitEvent|tearDownDepartedSeats|seatedPlayers\s*=/
    );
  });
});
