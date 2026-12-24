/**
 * A REFUSED HAND IS RELEASED BY THE REAL SAVE (alert 463541, 2026-12-24).
 *
 * At 07:05:01Z a satellite table was asked to break while it prepared its next
 * hand. The database refused that hand, as it should. The dealer never let it
 * go: retainOriginalBatch raises preparedOriginalRetentionUnconfirmed before
 * the save, a refusal left it raised, and dealHand reads a raised flag as a
 * write still in flight and skips the release. The table parked on a dead hand
 * and held its whole event for ten minutes, until the zombie reaper.
 *
 * The 2026-12-22 tests of this path replace retainOriginalBatch, which is where
 * the flag lives. These run the real one, with only the database's answer faked.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

const database = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('../services/supabase/client.js', () => ({
  supabase: {
    from: () => {
      throw new Error('Unexpected database write');
    },
    rpc: database.rpc,
  },
  maintenanceSupabase: {},
}));
vi.mock('../services/errorReporter.js', () => ({ reportError: vi.fn(), reportWarning: vi.fn() }));
vi.mock('../services/engineAlerts.js', () => ({
  raiseEngineAlert: vi.fn(async () => true),
  resolveEngineAlert: vi.fn(async () => true),
  firingFingerprints: vi.fn(() => []),
}));
import { F06HandPermit } from '../services/F06HandPermit.js';
import { ServerTableEngine } from './ServerTableEngine.js';
import { disposeEngines, fixture, ids, nextFixtureId } from './f06RestDealFixture.test-support.js';

afterEach(() => {
  disposeEngines();
  database.rpc.mockReset();
});

type Answer = { data: unknown; error: unknown };

/** The fixture's dealer with the real save restored, and a permit that answers `fused`. */
function dealer(fused: Answer | null) {
  const f = fixture({
    stoppedCustody: true,
    field: {
      tableId: ids.table_id,
      tournamentId: ids.tournament_id,
      firstHand: 100,
      seatCount: 3,
    },
  });
  const save = vi.fn((ServerTableEngine.prototype as any).retainOriginalBatch);
  f.engine.retainOriginalBatch = save;
  const permits: F06HandPermit[] = [];
  f.engine.f06PermitFactory = (handNumber: string) => {
    const permit = new F06HandPermit(
      {
        tournament_id: ids.tournament_id,
        lease_generation: ids.lease_generation,
        table_id: ids.table_id,
        lifecycle: ids.lifecycle,
        permit_id: nextFixtureId(),
        hand_number: handNumber,
        custody_id: ids.custody_id,
      },
      async (name: string, input: Record<string, unknown>) =>
        name === 'fn_f06_begin_and_retain_hand' && fused ? fused : f.rpc(name, input),
      () => true
    );
    if (fused) permit.enableFusedBeginAndRetain();
    permits.push(permit);
    return permit;
  };
  return { ...f, save, permits };
}

function expectBetweenHands(f: ReturnType<typeof dealer>) {
  expect(f.save).toHaveBeenCalledTimes(1);
  expect(f.started).not.toHaveBeenCalled();
  expect(f.killed).not.toHaveBeenCalled();
  expect(f.engine.f06PermitPhase()).toBe('none');
  expect(f.engine.isBetweenHands()).toBe(true);
  expect(f.engine.hasWeeklyPayoutMutationInFlight()).toBe(false);
  expect(f.engine.dealAbandonedAtRestEnd).toBe(true);
}

describe('a hand the database refuses leaves the table between hands', () => {
  it.each(['source_excluded', 'hand_permit_unresolved'])(
    'when the combined begin and save answers %s',
    async (reason) => {
      const f = dealer({
        data: { ok: false, stage: 'begin_hand', reason, begin: { ok: false, reason } },
        error: null,
      });
      await f.engine.dealHand(f.seats);
      expectBetweenHands(f);
      // Nothing was written, so there is nothing to cancel in the database.
      expect(f.retainedCancels()).toBe(0);
    }
  );

  it('when the combined begin and save rolls back with 55000', async () => {
    const f = dealer({ data: null, error: { code: '55000', message: 'ROSTER_CHANGED' } });
    await f.engine.dealHand(f.seats);
    expectBetweenHands(f);
  });

  it('when a separately begun hand is refused at its save, through the durable cancel', async () => {
    const f = dealer(null);
    database.rpc.mockReturnValue({
      abortSignal: async () => ({
        data: null,
        error: { code: '55000', message: 'HAND_CONTINUATION_ROSTER_CHANGED' },
      }),
    });
    await f.engine.dealHand(f.seats);
    expectBetweenHands(f);
    expect(f.retainedCancels()).toBe(1);
    expect(f.reserved()).toHaveLength(0);
  });
});

it('a table asked to break can park for a closeout after its refused hand', async () => {
  const f = dealer({
    data: { ok: false, stage: 'begin_hand', reason: 'source_excluded', begin: { ok: false } },
    error: null,
  });
  await f.engine.dealHand(f.seats);
  const parked = f.engine.parkForTerminalCloseout(1_000);
  void f.engine.awaitPauseGate();
  expect(await parked).toBe(true);
  f.engine.releaseTerminalCloseoutPause();
});

it('a save with no answer still counts as in flight and fences the table', async () => {
  const f = dealer({ data: null, error: { code: '42501', message: 'who may write' } });
  await f.engine.dealHand(f.seats);
  expect(f.killed.mock.calls[0][0]).toBe('hand_continuation_unproven');
  expect(f.engine.hasWeeklyPayoutMutationInFlight()).toBe(true);
  expect(f.engine.f06PermitPhase()).toBe('attempted');
});
