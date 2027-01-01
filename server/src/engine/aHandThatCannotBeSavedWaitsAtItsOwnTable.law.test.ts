import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as schedule from '../maintenance/maintenanceSchedule.js';
import { ServerTableEngine } from './ServerTableEngine.js';
import { TournamentManagerBase } from '../tournament/TournamentManagerBase.js';
import {
  HAND_CONTINUATION_RETRY_DELAYS_MS,
  retainHandContinuation,
} from '../services/supabase/handContinuation.js';
import { dbReplyTotals, resetDbReplyTotalsForTests } from '../services/supabase/dbReplyMetrics.js';

/*
 * ONE HAND THAT CANNOT BE SAVED WAITS AT ITS OWN TABLE (2027-01-01).
 *
 * A save nobody answered ended its engine after four attempts, and the hand
 * could then only be taken up by another generation of the whole event: one
 * locked row stopped every table for two minutes. The same save is asked again
 * instead, by the engine that still owns the hand.
 */
const ids = {
  tournament_id: 'aaaaaaaa-0000-4000-8000-000000000001',
  table_id: 'aaaaaaaa-0000-4000-8000-000000000002',
  lease_generation: 'aaaaaaaa-0000-4000-8000-000000000003',
  hand_number: '42',
  permit_id: 'aaaaaaaa-0000-4000-8000-000000000004',
} as any;
const batch = { version: 1, sequence: 1, controller: '{}', events: [], engine: {} } as any;
const START = Date.UTC(2027, 0, 1, 18, 0, 0);
const MINUTE = 60_000;
let now = START;

vi.mock('../maintenance/maintenanceSchedule.js', async (read) => {
  const real = await read<typeof schedule>();
  return { ...real, nextMaintenanceAnnouncement: vi.fn(real.nextMaintenanceAnnouncement) };
});

beforeEach(() => {
  now = START;
  vi.spyOn(Date, 'now').mockImplementation(() => now);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  resetDbReplyTotalsForTests();
});
afterEach(() => vi.restoreAllMocks());

const engine = () => {
  const e = new ServerTableEngine(ids.table_id) as any;
  e.lastProgressAtMs = now;
  return e;
};
/** The database answers nobody until `until`; every attempt costs its own eight seconds. */
const save = (mayWait: () => boolean, until: number, current = () => true) => {
  const calls: unknown[] = [];
  const done = retainHandContinuation(
    ids,
    ids.lease_generation,
    [],
    batch,
    current,
    async (_name, args) => {
      calls.push(args);
      if (now < until) {
        now += 8_000;
        return { data: null, error: { code: '57014' } };
      }
      return {
        data: {
          ok: true,
          table_id: ids.table_id,
          hand_number: '42',
          sequence: '1',
          sha256: args.p_sha256,
          writer_generation: ids.lease_generation,
        },
        error: null,
      };
    },
    async (ms) => void (now += ms),
    mayWait
  );
  return { done, calls };
};

describe('a hand that cannot be saved waits at its own table', () => {
  it('asks the same bytes again until the database answers, and the table is seen waiting', async () => {
    const e = engine();
    const seen: number[] = [];
    const mayWait = e.unansweredSaveMayWait(now);
    const { done, calls } = save(
      () => {
        const yes = mayWait();
        // The reaper's clock moves with every attempt; the stall watch keeps the whole wait.
        expect(e.msSinceProgress()).toBe(0);
        seen.push(e.msInABlockedStep());
        return yes;
      },
      START + 7 * MINUTE
    );
    await expect(done).resolves.toBeUndefined();
    expect(new Set(calls.map((c) => JSON.stringify(c))).size).toBe(1);
    expect(seen.at(-1)).toBeGreaterThan(6 * MINUTE);
    // Losing the ordinary attempts is still reported, once.
    expect(dbReplyTotals().retries.fn_f06_retain_hand_continuation).toMatchObject({
      exhausted: 1,
      recovered: 1,
    });
  });

  it('a wait nobody asked to go on ends after the ordinary attempts, as before', async () => {
    const { done, calls } = save(() => false, Infinity);
    await expect(done).rejects.toThrow('[transport_error sqlstate=57014]');
    expect(calls).toHaveLength(HAND_CONTINUATION_RETRY_DELAYS_MS.length + 1);
  });

  it('lets go after ten minutes, for a maintenance break, and for a hand-off of the event', async () => {
    const e = engine();
    const { done } = save(e.unansweredSaveMayWait(now), Infinity);
    await expect(done).rejects.toThrow('[transport_error sqlstate=57014]');
    expect(now - START).toBeGreaterThanOrEqual(10 * MINUTE);
    expect(now - START).toBeLessThan(10 * MINUTE + 15_000);

    const broken = engine();
    const may = broken.unansweredSaveMayWait(now);
    expect(may()).toBe(true);
    broken.maintenancePaused = true;
    expect(may()).toBe(false);

    const handed = engine();
    const mayToo = handed.unansweredSaveMayWait(now);
    expect(mayToo()).toBe(true);
    const m = Object.create(TournamentManagerBase.prototype) as any;
    Object.assign(m, {
      running: true,
      tournamentId: ids.tournament_id,
      tournamentLeaseAuthorityIsCurrent: () => true,
      tableEngines: new Map([[ids.table_id, handed]]),
      gameServer: { handTournamentToSuccessorGeneration: vi.fn() },
    });
    handed.isRunning = () => true;
    handed.isBetweenHands = () => false;
    handed.pauseAfterHand = vi.fn();
    m.requestSuccessorDrain();
    expect(mayToo()).toBe(false);
  });

  it('lets go three minutes before a scheduled break is called, so the event is handed on in time', async () => {
    // 1:00 PM Chicago is a cutover: its last hand is called at 12:58.
    const called = Date.UTC(2027, 0, 1, 18, 58, 0);
    now = called - 8 * MINUTE;
    const { done } = save(engine().unansweredSaveMayWait(now), Infinity);
    await expect(done).rejects.toThrow('[transport_error sqlstate=57014]');
    expect(called - now).toBeLessThan(3 * MINUTE);
    expect(called - now).toBeGreaterThan(2.5 * MINUTE);
    // An hour with no cutover has no such call.
    now = Date.UTC(2027, 0, 1, 19, 57, 0);
    expect(engine().unansweredSaveMayWait(now)()).toBe(true);

    // The one schedule the break is called by decides, and unreadable it changes nothing.
    now = called - 2 * MINUTE;
    const may = engine().unansweredSaveMayWait(now);
    expect(may()).toBe(false);
    vi.mocked(schedule.nextMaintenanceAnnouncement).mockImplementationOnce(() => {
      throw new Error('daily_maintenance_schedule_unresolvable');
    });
    expect(may()).toBe(true);
  });

  it('a save that starts inside those three minutes gets the ordinary attempts and no more', async () => {
    now = Date.UTC(2027, 0, 1, 18, 56, 0);
    const { done, calls } = save(engine().unansweredSaveMayWait(now), Infinity);
    await expect(done).rejects.toThrow('[transport_error sqlstate=57014]');
    expect(calls).toHaveLength(HAND_CONTINUATION_RETRY_DELAYS_MS.length + 1);
  });

  it('an engine that lost the hand or the lease never goes on waiting', async () => {
    let current = true;
    const { done } = save(
      () => {
        current = false;
        return true;
      },
      Infinity,
      () => current
    );
    await expect(done).rejects.toThrow('[owner_changed]');
  });
});
