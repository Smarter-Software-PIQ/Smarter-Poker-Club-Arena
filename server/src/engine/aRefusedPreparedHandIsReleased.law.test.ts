/**
 * A HAND THE DATABASE REFUSED TO SAVE IS RELEASED, NOT HELD (2026-12-24).
 *
 * Alert 463456: table fc378950 (40 Chip Bounty Freezeout) dealt nothing from
 * 03:22:05Z until the ten-minute pause reaper rebuilt it at 03:32:13Z. A table
 * break asked for its park at 03:22:09.421 and its next hand's fused begin was
 * sent 31 ms later, so the begin was refused `source_excluded`. The refusal is
 * an answer: no permit row, no saved hand. But `retainOriginalBatch` had marked
 * the save unconfirmed and nothing took the mark back, so dealHand's finally
 * read a mutation still in flight and skipped the release. The table kept a
 * hand it could neither start nor drop, was never between hands again, and the
 * break could never claim it.
 *
 * ThePermitIsReservedUnderTheRest.test.ts covers the same refusal but replaces
 * `retainOriginalBatch`, the one method that sets the mark. These cases run the
 * real one.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('../services/supabase/client.js', () => ({
  supabase: {
    from: () => {
      throw new Error('Unexpected database write');
    },
    rpc: db.rpc,
  },
  maintenanceSupabase: {},
}));
vi.mock('../services/errorReporter.js', () => ({ reportError: vi.fn(), reportWarning: vi.fn() }));
vi.mock('../services/engineAlerts.js', () => ({
  raiseEngineAlert: vi.fn(async () => true),
  resolveEngineAlert: vi.fn(async () => true),
  firingFingerprints: vi.fn(() => []),
}));
import { disposeEngines, fixture, ids } from './f06RestDealFixture.test-support.js';

afterEach(() => {
  disposeEngines();
  db.rpc.mockReset();
});

/** The shared fixture with the engine's own save method and a real lease. */
function withTheRealSave(opts: Parameters<typeof fixture>[0] = {}) {
  const f = fixture({
    ...opts,
    field: {
      tableId: ids.table_id,
      tournamentId: ids.tournament_id,
      firstHand: 100,
      seatCount: 3,
    },
  });
  delete f.engine.retainOriginalBatch;
  f.engine.getEngineLeaseAuthority = () => ({
    scope: 'tournament',
    verified: true,
    tournamentId: ids.tournament_id,
    generation: ids.lease_generation,
  });
  return f;
}

/** Permits that begin and save in one call, as production's do. */
function fuse(f: ReturnType<typeof fixture>, reason: string) {
  const build = f.engine.f06PermitFactory;
  f.engine.f06PermitFactory = (hand: string) => build(hand).enableFusedBeginAndRetain();
  const others = f.rpc.getMockImplementation()!;
  f.rpc.mockImplementation(async (name: string, input: Record<string, unknown>) =>
    name === 'fn_f06_begin_and_retain_hand'
      ? {
          data: { ok: false, stage: 'begin_hand', reason, begin: { ok: false, reason } },
          error: null,
        }
      : others(name, input)
  );
}

/** The separate save call's answer, for a permit that began on its own. */
function refuseTheSave(code: string, message: string) {
  db.rpc.mockReturnValue({ abortSignal: async () => ({ data: null, error: { code, message } }) });
}

function expectBetweenHands(f: ReturnType<typeof fixture>) {
  expect(f.started).not.toHaveBeenCalled();
  expect(f.killed).not.toHaveBeenCalled();
  expect(f.engine.f06PermitPhase()).toBe('none');
  expect(f.engine.retainedPreparedOriginalController).toBeNull();
  expect(f.engine.isBetweenHands()).toBe(true);
  expect(f.engine.hasWeeklyPayoutMutationInFlight()).toBe(false);
  expect(f.engine.dealAbandonedAtRestEnd).toBe(true);
}

describe('LAW - a hand the database refused to save is released', () => {
  it('a begin refused because the table is breaking lets the break claim the table', async () => {
    const f = withTheRealSave();
    fuse(f, 'source_excluded');
    await f.engine.dealHand(f.seats);
    expect(f.db.size).toBe(0);
    expectBetweenHands(f);

    // The loop goes round to its pause gate; the break's park now succeeds.
    const parked = f.engine.parkForTournamentMove('break-1', 2_000, true);
    const gate = f.engine.awaitPauseGate();
    expect(await parked).toBe(true);
    f.engine.releaseTournamentMovePause('break-1');
    await gate;
  });

  it('a save refused for a changed roster releases the reserved permit once', async () => {
    const f = withTheRealSave();
    refuseTheSave('55000', 'HAND_CONTINUATION_ROSTER_CHANGED');
    await f.engine.dealHand(f.seats);
    expect(db.rpc.mock.calls.map(([name]) => name)).toEqual(['fn_f06_retain_hand_continuation']);
    expect(f.retainedCancels()).toBe(1);
    expect(f.reserved()).toHaveLength(0);
    expectBetweenHands(f);
  });

  it('a save nobody answered is still unconfirmed, and still fences the table', async () => {
    const f = withTheRealSave();
    refuseTheSave('42501', 'refused');
    await f.engine.dealHand(f.seats);
    expect(f.killed.mock.calls[0][0]).toBe('hand_continuation_unproven');
    expect(f.engine.hasWeeklyPayoutMutationInFlight()).toBe(true);
    expect(f.retainedCancels()).toBe(0);
  });

  it('a refused hand the engine could not release fences the table instead of holding it', async () => {
    const f = withTheRealSave();
    fuse(f, 'source_excluded');
    // Another write of this table is still out when the refusal lands.
    f.engine.timeBankAccountingPending.add(new Promise(() => {}));
    await f.engine.dealHand(f.seats);
    expect(f.killed).toHaveBeenCalledWith('retained_original_start_unproven');
  });
});
