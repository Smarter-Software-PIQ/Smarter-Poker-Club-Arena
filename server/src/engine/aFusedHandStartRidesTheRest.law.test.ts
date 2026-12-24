/**
 * LAW: A FUSED HAND'S ONE SAVE RIDES THE REST (2026-12-24).
 *
 * Prime-Time Phase 7 fused begin_hand + seq-0 + seq-1 into one database call
 * and stopped the deal from ending its rest early for it, so the call left
 * only after the rest. Every tournament hand then paid a round trip on the
 * felt: production p50 went from 1 ms (60dd4f51) to 96 ms (f332194e), with one
 * hand in ten past the 250 ms budget. noUnintendedDelayBetweenHands could not
 * see it, because its permit was never fused. This is the same measurement
 * with the real save and a fused permit.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../services/supabase/client.js', () => ({
  supabase: {
    from: () => {
      throw new Error('Unexpected database write');
    },
    rpc: () => {
      throw new Error('Unexpected database RPC');
    },
  },
  maintenanceSupabase: {},
}));
vi.mock('../services/errorReporter.js', () => ({ reportError: vi.fn(), reportWarning: vi.fn() }));
vi.mock('../services/engineAlerts.js', () => ({
  raiseEngineAlert: vi.fn(async () => true),
  resolveEngineAlert: vi.fn(async () => true),
  firingFingerprints: vi.fn(() => []),
}));
import { HAND_COMPLETION as H } from '../config/handCompletionSpec.js';
import { F06HandPermit } from '../services/F06HandPermit.js';
import { ServerTableEngine } from './ServerTableEngine.js';
import { disposeEngines, fixture, ids, nextFixtureId } from './f06RestDealFixture.test-support.js';

// A simulated clock: the measurement is the engine's own waits, not the machine's speed.
beforeEach(() => {
  vi.useFakeTimers({ now: Date.UTC(2026, 11, 24, 23, 0, 0) });
});
afterEach(() => {
  disposeEngines();
  vi.useRealTimers();
});
/** Advance the simulated clock one millisecond at a time until the condition holds. */
async function until(what: string, done: () => boolean): Promise<void> {
  for (let ms = 0; !done() && ms < 10_000; ms++) await vi.advanceTimersByTimeAsync(1);
  if (!done()) throw new Error(`${what} did not happen within ten simulated seconds`);
}
async function finish<T>(work: Promise<T>): Promise<T> {
  let done = false;
  const settled = work.finally(() => {
    done = true;
  });
  settled.catch(() => undefined);
  await until('the end of the deal', () => done);
  return settled;
}

const REST = H.NEXT_HAND_REST_MS;
const RTT = 150;
const IN_PROCESS_MS = 80;

/** The fixture's dealer with the real save and a permit in fused mode. */
function fusedDealer(refuse = false) {
  const f = fixture({
    stoppedCustody: true,
    rpcLatencyMs: RTT,
    field: { tableId: ids.table_id, tournamentId: ids.tournament_id, firstHand: 100, seatCount: 3 },
  });
  f.engine.retainOriginalBatch = (ServerTableEngine.prototype as any).retainOriginalBatch;
  const calls: Array<{ name: string; sentAt: number }> = [];
  f.engine.f06PermitFactory = (handNumber: string) => {
    const permitId = nextFixtureId();
    return new F06HandPermit(
      {
        tournament_id: ids.tournament_id,
        lease_generation: ids.lease_generation,
        table_id: ids.table_id,
        lifecycle: ids.lifecycle,
        permit_id: permitId,
        hand_number: handNumber,
        custody_id: ids.custody_id,
      },
      async (name: string, input: Record<string, unknown>) => {
        calls.push({ name, sentAt: Date.now() });
        await new Promise((resolve) => setTimeout(resolve, RTT));
        if (refuse) return { data: null, error: { code: '55000', message: 'ROSTER_CHANGED' } };
        const receipt = (sequence: string, sha256: unknown) => ({
          ok: true,
          table_id: ids.table_id,
          hand_number: handNumber,
          sequence,
          sha256,
          writer_generation: ids.lease_generation,
        });
        return {
          data: {
            ok: true,
            begin: {
              ok: true,
              tournament_id: ids.tournament_id,
              generation: ids.lease_generation,
              custody_id: ids.custody_id,
              permit_id: permitId,
              table_id: ids.table_id,
              lifecycle: ids.lifecycle,
              hand_number: handNumber,
              state: 'reserved',
            },
            seq0: receipt('0', input.p_seq0_sha256),
            seq1: receipt('1', input.p_seq1_sha256),
          },
          error: null,
        };
      },
      () => true
    ).enableFusedBeginAndRetain();
  };
  return { ...f, calls };
}

describe('a fused tournament deal pays nothing after the rest', () => {
  it('the one combined begin and save is answered before the rest ends', async () => {
    const f = fusedDealer();
    const armedAt = Date.now();
    f.engine.armNextHandRest(REST);
    await finish(f.engine.awaitNextHandRestLead());
    // Not the fixture's dealsTheNextHand: its waitFor polls on the real clock.
    const deal = f.engine.dealHand(f.seats);
    await until('the hand start', () => f.started.mock.calls.length === 1);
    f.engine.activeHandWaitRelease?.release('fixture_done');
    await finish(deal);
    expect(f.calls.map((call) => call.name)).toEqual(['fn_f06_begin_and_retain_hand']);
    expect(f.calls[0].sentAt + RTT).toBeLessThanOrEqual(armedAt + REST);
    const gap = f.startedAt[0] - armedAt;
    expect(gap).toBeGreaterThanOrEqual(REST);
    expect(gap).toBeLessThanOrEqual(REST + IN_PROCESS_MS);
  }, 10_000);

  it('a save refused under the rest starts nothing and keeps the rest for the redeal', async () => {
    const f = fusedDealer(true);
    f.engine.armNextHandRest(REST);
    const deadline = f.engine.nextHandNotBeforeMs;
    await finish(f.engine.awaitNextHandRestLead());
    await finish(f.engine.dealHand(f.seats));
    expect(Date.now()).toBeLessThan(deadline);
    expect(f.started).not.toHaveBeenCalled();
    expect(f.killed).not.toHaveBeenCalled();
    expect(f.engine.nextHandNotBeforeMs).toBe(deadline);
    expect(f.engine.handController).toBeNull();
    expect(f.engine.terminalBoundaryPendingGenerations.size).toBe(0);
  }, 10_000);
});
