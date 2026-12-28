/**
 * A REFUSED FUSED HAND LEAVES NOTHING BEHIND (2026-12-24).
 *
 * Prime-Time Phase 7 holds a fused hand's seq-0 in memory and sends one
 * combined begin and save with seq-1, after the controller has started in
 * memory. When the database refuses that one save, the dealer must undo all of
 * what the in-memory start opened, or the table is not really between hands:
 *
 *   - the stack boundary opened just before the start stayed pending, so a
 *     break or a closeout could never park the table;
 *   - the dead hand's public state stayed retained, so a table that closed
 *     next could never release its hand memory;
 *   - dealHand's finally read the refusal as a hand it could not release and
 *     killed the table for restart.
 *
 * The two laws of 2026-12-24 (aRefusedPreparedHandIsReleased,
 * aRefusedHandIsReleasedByTheRealSave) state the behaviour; this file pins the
 * three pieces of state behind it, through the real save.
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

const refusals: Array<[string, Answer]> = [
  [
    'a begin refused before any row',
    {
      data: {
        ok: false,
        stage: 'begin_hand',
        reason: 'source_excluded',
        begin: { ok: false, reason: 'source_excluded' },
      },
      error: null,
    },
  ],
  [
    'a combined save rolled back with 55000',
    { data: null, error: { code: '55000', message: 'ROSTER_CHANGED' } },
  ],
];

describe('a fused hand refused at its one save leaves nothing behind', () => {
  it.each(refusals)('%s', async (_name, answer) => {
    const f = dealer(answer);
    await f.engine.dealHand(f.seats);
    // Holding seq-0 in memory is not a save: the one save is the seq-1 commit.
    expect(f.save).toHaveBeenCalledTimes(1);
    expect((f.save.mock.calls[0] as any[])[2].sequence).toBe(1);
    expect(f.killed).not.toHaveBeenCalled();
    expect(f.started).not.toHaveBeenCalled();
    expect(f.engine.terminalBoundaryPendingGenerations.size).toBe(0);
    expect(f.engine.terminalBoundaryPersistenceFailed).toBe(false);
    expect(f.engine.retainedPublicHandState).toBeNull();
    expect(f.engine.currentHandDealtStacks.size).toBe(0);
    expect(f.engine.deferredFusedSeq0).toBeNull();
    expect(f.engine.handController).toBeNull();
  });
});

describe('a refusal that does not mean "nothing was saved" is not dealt past', () => {
  const unresolved: Answer = {
    data: {
      ok: false,
      stage: 'begin_hand',
      reason: 'hand_permit_unresolved',
      begin: { ok: false, reason: 'hand_permit_unresolved' },
    },
    error: null,
  };

  it('fences the table when the hand is already there, and never deals a new one over it', async () => {
    // December 26: the first copy saved the hand and its answer was lost. The
    // second was refused, and the table dealt hands that never existed, for ever.
    const f = dealer({
      data: null,
      error: { code: '55000', message: 'HAND_CONTINUATION_SEQUENCE_CHANGED' },
    });
    await f.engine.dealHand(f.seats);
    expect(f.permits[0].wasFusedNoDbRowCommitted()).toBe(false);
    expect(f.killed).toHaveBeenCalledTimes(1);
    expect(f.killed.mock.calls[0][0]).toBe('hand_continuation_unproven');
  });

  it('deals again behind a hand still being settled, and fences behind one that never closes', async () => {
    const limit = ServerTableEngine.MAX_HANDS_BEHIND_AN_OPEN_ONE;
    const f = dealer(unresolved);
    for (let n = 1; n < limit; n++) {
      await f.engine.dealHand(f.seats);
      expect(f.killed).not.toHaveBeenCalled();
    }
    await f.engine.dealHand(f.seats);
    expect(f.killed).toHaveBeenCalledTimes(1);
  });

  it('counts refusals of one table in a row, and the third one fences it', async () => {
    const f = dealer({ data: null, error: { code: '55000', message: 'ROSTER_CHANGED' } });
    await f.engine.dealHand(f.seats);
    await f.engine.dealHand(f.seats);
    expect(f.killed).not.toHaveBeenCalled();
    await f.engine.dealHand(f.seats);
    expect(f.killed).toHaveBeenCalledTimes(1);
  });
});
