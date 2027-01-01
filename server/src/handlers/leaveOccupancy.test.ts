import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('../http/auth.js', () => ({ authenticateRequest: vi.fn() }));
vi.mock('../http/body.js', () => ({ readBody: vi.fn() }));
vi.mock('../services/errorReporter.js', () => ({ reportError: vi.fn() }));
vi.mock('../services/supabase/seats.js', () => ({
  getSeatCashoutReceipt: vi.fn(),
  legacyLightningLeaveRequiresReload: vi.fn(),
  requestLightningRoomDeparture: vi.fn(),
  requestSeatDeparture: vi.fn(),
  tableBelongsToTournament: vi.fn(),
}));
vi.mock('../services/supabase/cashSessions.js', () => ({ evaluateCashSessions: vi.fn() }));
import { evaluateCashSessions } from '../services/supabase/cashSessions.js';
import { authenticateRequest } from '../http/auth.js';
import { readBody } from '../http/body.js';
import {
  getSeatCashoutReceipt,
  legacyLightningLeaveRequiresReload,
  requestLightningRoomDeparture,
  requestSeatDeparture,
  tableBelongsToTournament,
} from '../services/supabase/seats.js';
import { markRetainedHandHold, __resetRetainedHandHolds } from '../engine/retainedHandHolds.js';
import { handleLeaveOccupancy } from './leaveOccupancy.js';
import { mockReq, mockRes, parseJson } from './_testHelpers.js';
const tableId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const occupancyId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const input = { tableId, occupancyId, seatNumber: 2 };
const receipt = {
  ok: true as const,
  stack: 25,
  credited: true,
  seat_number: 2,
  occupancy_id: occupancyId,
  user_id: 'owner',
  table_id: tableId,
  tournament_table: false,
  idempotency_key: 'cashout:occupancy:' + occupancyId,
};
const leaveTable = vi.fn();
const getTableEngine = vi.fn();
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(authenticateRequest).mockResolvedValue({ userId: 'owner' });
  vi.mocked(readBody).mockResolvedValue(JSON.stringify(input));
  vi.mocked(getSeatCashoutReceipt).mockResolvedValue(null);
  leaveTable.mockResolvedValue({ success: true, immediate: false });
  getTableEngine.mockReturnValue({ leaveTable });
});
async function request(scoped = false) {
  const { res, captured } = mockRes();
  await handleLeaveOccupancy(mockReq(), res, { gameServer: { getTableEngine } }, scoped);
  return { status: captured.statusCode, body: parseJson(captured) };
}
describe('occupancy leave protocol', () => {
  it('requires authentication before looking up receipts or seats', async () => {
    vi.mocked(authenticateRequest).mockResolvedValue(null);
    expect((await request()).status).toBe(401);
    expect(getSeatCashoutReceipt).not.toHaveBeenCalled();
    expect(getTableEngine).not.toHaveBeenCalled();
  });
  it.each([
    null,
    [],
    {},
    { ...input, occupancyId: undefined },
    { ...input, seatNumber: 1.5 },
    { ...input, tableId: 'invalid' },
  ])('rejects invalid scope before dispatch %#', async (body) => {
    vi.mocked(readBody).mockResolvedValue(JSON.stringify(body));
    expect((await request()).status).toBe(400);
    expect(getSeatCashoutReceipt).not.toHaveBeenCalled();
    expect(leaveTable).not.toHaveBeenCalled();
  });
  it('returns the original receipt before consulting a replacement engine seat', async () => {
    vi.mocked(getSeatCashoutReceipt).mockResolvedValue(receipt);
    expect(await request()).toMatchObject({
      status: 200,
      body: { protocol: 'seat-occupancy-v1', occupancyId, cashout: receipt },
    });
    expect(getTableEngine).not.toHaveBeenCalled();
  });
  it('does not authorize browser cashout when no engine exists', async () => {
    getTableEngine.mockReturnValue(null);
    expect(await request()).toMatchObject({ status: 503, body: { success: false } });
    expect(leaveTable).not.toHaveBeenCalled();
  });
  it('passes authenticated ownership and captured identity, never caller-supplied authority', async () => {
    vi.mocked(readBody).mockResolvedValue(
      JSON.stringify({ ...input, userId: 'victim', forced: true })
    );
    expect(await request()).toMatchObject({
      status: 200,
      body: { immediate: false, cashout: null },
    });
    expect(leaveTable).toHaveBeenCalledWith('owner', { occupancyId, seatNumber: 2 });
    expect(getSeatCashoutReceipt).toHaveBeenCalledWith('owner', tableId, 2, occupancyId);
  });
  it('requires a durable receipt for an immediate cash departure', async () => {
    leaveTable.mockResolvedValue({ success: true, immediate: true });
    expect(await request()).toMatchObject({ status: 503, body: { success: false } });
  });
  it('returns the receipt after the engine commits', async () => {
    leaveTable.mockResolvedValue({ success: true, immediate: true });
    vi.mocked(getSeatCashoutReceipt).mockResolvedValueOnce(null).mockResolvedValueOnce(receipt);
    expect(await request()).toMatchObject({ status: 200, body: { cashout: receipt } });
  });
  it('does not invent a cash payout for a tournament sit-out', async () => {
    leaveTable.mockResolvedValue({ success: true, immediate: true, tournament: true });
    expect(await request()).toMatchObject({
      status: 200,
      body: { tournament: true, cashout: null },
    });
    expect(getSeatCashoutReceipt).toHaveBeenCalledTimes(1);
  });
  it('refuses to mutate when the receipt lookup is unavailable', async () => {
    vi.mocked(getSeatCashoutReceipt).mockRejectedValue(new Error('connection lost'));
    expect((await request()).status).toBe(503);
    expect(leaveTable).not.toHaveBeenCalled();
  });
  it('preserves a stale-occupancy refusal', async () => {
    leaveTable.mockResolvedValue({ success: false, immediate: false, code: 'STALE_OCCUPANCY' });
    expect(await request()).toMatchObject({
      status: 409,
      body: { success: false, code: 'STALE_OCCUPANCY' },
    });
  });
});

describe('a table held by a refused hand has no engine, and its players may still leave', () => {
  beforeEach(() => {
    __resetRetainedHandHolds();
    getTableEngine.mockReturnValue(null);
    vi.mocked(requestSeatDeparture).mockResolvedValue(undefined);
    vi.mocked(evaluateCashSessions).mockResolvedValue([session()] as never);
  });
  const session = (over = {}) => ({
    user_id: 'owner',
    baseline: 100,
    stack: 100,
    hands_required: 0,
    hands_played: 0,
    hit_run_completed: false,
    ...over,
  });
  const winner = session({ stack: 180, hands_required: 10, hands_played: 3 });

  it('asks a player who still owes hands to confirm, and writes nothing', async () => {
    markRetainedHandHold(tableId);
    vi.mocked(evaluateCashSessions).mockResolvedValue([winner] as never);
    expect(await request()).toMatchObject({
      status: 200,
      body: {
        success: false,
        code: 'LEAVE_LOCKED',
        needs_confirmation: true,
        hands_remaining: 7,
        occupancyId,
      },
    });
    expect(requestSeatDeparture).not.toHaveBeenCalled();
  });

  it('once confirmed, says the seat stays and is blinded off', async () => {
    markRetainedHandHold(tableId);
    vi.mocked(evaluateCashSessions).mockResolvedValue([winner] as never);
    vi.mocked(readBody).mockResolvedValue(JSON.stringify({ ...input, confirmHandCount: true }));
    expect(await request()).toMatchObject({
      status: 200,
      body: { success: true, held: true, blindOff: true, hands_remaining: 7, cashout: null },
    });
    expect(requestSeatDeparture).toHaveBeenCalledWith(
      'owner',
      tableId,
      2,
      occupancyId,
      'voluntary'
    );
  });

  it('never says a player is free to go when the hand count could not be read', async () => {
    markRetainedHandHold(tableId);
    vi.mocked(evaluateCashSessions).mockResolvedValue(null);
    expect(await request()).toMatchObject({ status: 503, body: { success: false } });
    expect(requestSeatDeparture).not.toHaveBeenCalled();
  });

  it('records the leave on the exact stay and says it is queued', async () => {
    markRetainedHandHold(tableId);
    expect(await request()).toMatchObject({
      status: 200,
      body: { success: true, immediate: false, occupancyId, seatNumber: 2, cashout: null },
    });
    expect(requestSeatDeparture).toHaveBeenCalledWith(
      'owner',
      tableId,
      2,
      occupancyId,
      'voluntary'
    );
  });

  it('writes nothing for a table that is only starting', async () => {
    markRetainedHandHold('99999999-9999-4999-8999-999999999999');
    expect((await request()).status).toBe(503);
    expect(requestSeatDeparture).not.toHaveBeenCalled();
  });

  it('never claims a leave the database did not confirm', async () => {
    markRetainedHandHold(tableId);
    vi.mocked(requestSeatDeparture).mockRejectedValue(new Error('connection lost'));
    expect(await request()).toMatchObject({ status: 503, body: { success: false } });
    vi.mocked(requestSeatDeparture).mockRejectedValue(new Error('CASHOUT_STALE_OCCUPANCY'));
    expect(await request()).toMatchObject({
      status: 409,
      body: { success: false, code: 'STALE_OCCUPANCY' },
    });
  });

  it('uses the engine as soon as there is one', async () => {
    markRetainedHandHold(tableId);
    getTableEngine.mockReturnValue({ leaveTable });
    expect((await request()).status).toBe(200);
    expect(leaveTable).toHaveBeenCalledTimes(1);
    expect(requestSeatDeparture).not.toHaveBeenCalled();
  });
});

describe('a tournament table that has not started lets its players leave (2026-12-31)', () => {
  const unstarted = { leaveTable, engineLeaseScope: 'tournament', tableInfo: null };
  beforeEach(() => {
    __resetRetainedHandHolds();
    vi.mocked(requestSeatDeparture).mockResolvedValue(undefined);
    vi.mocked(tableBelongsToTournament).mockResolvedValue(true);
  });

  it.each([
    ['no engine at all', null],
    ['an engine that has not read its table yet', unstarted],
  ])('with %s, records the leave and never touches chips', async (_what, engine) => {
    getTableEngine.mockReturnValue(engine);
    expect(await request()).toMatchObject({
      status: 200,
      body: {
        success: true,
        immediate: true,
        tournament: true,
        cashout: null,
        occupancyId,
        seatNumber: 2,
      },
    });
    expect(requestSeatDeparture).toHaveBeenCalledWith(
      'owner',
      tableId,
      2,
      occupancyId,
      'voluntary'
    );
    expect(leaveTable).not.toHaveBeenCalled();
  });

  it('a cash table that is only starting is still asked to try again', async () => {
    getTableEngine.mockReturnValue(null);
    vi.mocked(tableBelongsToTournament).mockResolvedValue(false);
    expect((await request()).status).toBe(503);
    expect(requestSeatDeparture).not.toHaveBeenCalled();
  });

  it('claims nothing the database did not confirm, or could not say', async () => {
    getTableEngine.mockReturnValue(null);
    vi.mocked(requestSeatDeparture).mockRejectedValue(new Error('CASHOUT_STALE_OCCUPANCY'));
    expect(await request()).toMatchObject({ status: 409, body: { code: 'STALE_OCCUPANCY' } });
    vi.mocked(requestSeatDeparture).mockRejectedValue(new Error('connection lost'));
    expect((await request()).status).toBe(503);
    vi.mocked(tableBelongsToTournament).mockRejectedValue(new Error('unreadable'));
    expect((await request()).status).toBe(503);
  });

  it('a started table is still left through its engine', async () => {
    getTableEngine.mockReturnValue({ leaveTable, engineLeaseScope: 'tournament', tableInfo: {} });
    expect((await request()).status).toBe(200);
    expect(leaveTable).toHaveBeenCalledTimes(1);
    expect(requestSeatDeparture).not.toHaveBeenCalled();
  });
});

describe('a leave from a Lightning room (pool_session_id) is the anchor seat’s', () => {
  const room = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
  const anchorTable = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
  const anchor = { anchorTableId: anchorTable, seatNumber: 4, occupancyId };
  const lightningAnchorFor = vi.fn();
  async function roomRequest(body: Record<string, unknown>) {
    vi.mocked(readBody).mockResolvedValue(JSON.stringify(body));
    getTableEngine.mockImplementation((id: string) => (id === anchorTable ? { leaveTable } : null));
    const { res, captured } = mockRes();
    await handleLeaveOccupancy(mockReq(), res, {
      gameServer: { getTableEngine, lightningAnchorFor },
    });
    return { status: captured.statusCode, body: parseJson(captured) };
  }

  it('resolves to the anchor table and its seat identity instead of answering 503', async () => {
    lightningAnchorFor.mockResolvedValue(anchor);
    const out = await roomRequest({ tableId: room });
    expect(out.status).toBe(200);
    expect(lightningAnchorFor).toHaveBeenCalledWith(room, 'owner');
    expect(leaveTable).toHaveBeenCalledWith('owner', { occupancyId, seatNumber: 4 });
    expect(getSeatCashoutReceipt).toHaveBeenCalledWith('owner', anchorTable, 4, occupancyId);
  });

  it('a seat identity that disagrees with the anchor is stale, and nothing leaves', async () => {
    lightningAnchorFor.mockResolvedValue(anchor);
    const out = await roomRequest({ tableId: room, occupancyId, seatNumber: 7 });
    expect(out.status).toBe(409);
    expect(out.body).toMatchObject({ code: 'STALE_OCCUPANCY' });
    expect(leaveTable).not.toHaveBeenCalled();
  });

  it('a room that is not the caller’s resolves to nothing and is refused as before', async () => {
    lightningAnchorFor.mockResolvedValue(null);
    expect((await roomRequest({ tableId: room })).status).toBe(400);
    expect(leaveTable).not.toHaveBeenCalled();
  });
});

describe('Lightning room-bound cashout', () => {
  const poolSessionId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
  const adoptLightningBlindOff = vi.fn();
  beforeEach(() => {
    vi.mocked(readBody).mockResolvedValue(JSON.stringify({ ...input, poolSessionId }));
    getTableEngine.mockReturnValue({ leaveTable, adoptLightningBlindOff });
  });
  it('refuses an old room on the mutation owner before invoking physical leave', async () => {
    vi.mocked(requestLightningRoomDeparture).mockResolvedValue({
      ok: false,
      reason: 'STALE_OCCUPANCY',
    });
    expect(await request(true)).toMatchObject({
      status: 409,
      body: { poolSessionId, code: 'STALE_OCCUPANCY' },
    });
    expect(getSeatCashoutReceipt).toHaveBeenCalledWith(
      'owner',
      tableId,
      2,
      occupancyId,
      poolSessionId
    );
    expect(leaveTable).not.toHaveBeenCalled();
  });
  it('requires confirmation for owed hands, then adopts the committed blind-off', async () => {
    vi.mocked(requestLightningRoomDeparture)
      .mockResolvedValueOnce({ ok: false, reason: 'LEAVE_LOCKED', hands_remaining: 4 })
      .mockResolvedValueOnce({ ok: true, blind_off: true, hands_remaining: 4 });
    expect(await request(true)).toMatchObject({
      body: { needs_confirmation: true, hands_remaining: 4 },
    });
    expect(adoptLightningBlindOff).not.toHaveBeenCalled();
    vi.mocked(readBody).mockResolvedValue(
      JSON.stringify({ ...input, poolSessionId, confirmHandCount: true })
    );
    expect(await request(true)).toMatchObject({
      body: { held: true, blindOff: true, hands_remaining: 4 },
    });
    expect(adoptLightningBlindOff).toHaveBeenCalledWith('owner', occupancyId);
    expect(leaveTable).not.toHaveBeenCalled();
  });
  it('requires an original room on the scoped endpoint and a durable accepted decision to dispatch', async () => {
    vi.mocked(readBody).mockResolvedValueOnce(JSON.stringify(input));
    expect((await request(true)).status).toBe(400);
    vi.mocked(requestLightningRoomDeparture).mockResolvedValue({ ok: true, blind_off: false });
    expect((await request(true)).body).toMatchObject({ success: true, poolSessionId });
    expect(requestLightningRoomDeparture).toHaveBeenCalledOnce();
    expect(requestLightningRoomDeparture).toHaveBeenCalledWith(
      poolSessionId,
      'owner',
      tableId,
      2,
      occupancyId,
      false
    );
    expect(leaveTable).toHaveBeenCalledOnce();
  });
  it('asks a cached generic tab targeting a Lightning anchor to refresh', async () => {
    vi.mocked(legacyLightningLeaveRequiresReload).mockResolvedValue(true);
    expect(await request()).toMatchObject({ status: 409, body: { reloadRequired: true } });
    expect(leaveTable).not.toHaveBeenCalled();
    vi.mocked(readBody).mockResolvedValue(JSON.stringify({ ...input, origin: 'physical-table' }));
    expect((await request()).body).toMatchObject({ success: true });
  });
});
