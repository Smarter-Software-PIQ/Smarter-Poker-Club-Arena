/**
 * A NEW ENGINE ASKS AGAIN FOR ITS BREAK (alert 463531, 2026-12-24).
 *
 * At the 01:00 Central cutover the new engine booted inside the break and
 * claimed the break row once. The database's maintenance writer lane was busy
 * for longer than the 250 ms that claim waits, so it answered
 * "maintenance writer lane lock_not_available". The boot treated that as
 * fatal, the engine exited and the whole release rolled back. The two saves
 * of the same row already retried the same refusal.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MaintenanceBreak,
  type MaintenanceBreakStore,
  type PersistedMaintenanceBreak,
} from './MaintenanceBreak.js';

const LANE_BUSY = 'maintenance writer lane lock_not_available';

function build() {
  const now = Date.now();
  const state = {
    row: {
      phase: 'counting_down',
      announcedAt: now - 3 * 60_000,
      breakStartedAt: now - 60_000,
      breakEndsAt: now + 4 * 60_000,
      reason: 'Scheduled Engine Maintenance',
      ownershipToken: 'retired-engine',
    } as PersistedMaintenanceBreak,
    offered: [] as string[],
    readable: true,
  };
  const commit = (expected: string, replacement: string) => {
    if (state.row.ownershipToken !== expected) return null;
    state.row = { ...state.row, ownershipToken: replacement };
    return state.row;
  };
  let answer: (attempt: number, expected: string, replacement: string) => unknown = (_, e, r) =>
    commit(e, r);
  const store: MaintenanceBreakStore = {
    loadReleaseBoundary: async () => null,
    load: async () => {
      if (!state.readable) {
        state.readable = true;
        throw new Error('fetch failed');
      }
      return state.row;
    },
    save: async (next) => {
      state.row = { ...next };
    },
    claim: async (expected, replacement) => {
      state.offered.push(replacement);
      return answer(
        state.offered.length,
        expected,
        replacement
      ) as PersistedMaintenanceBreak | null;
    },
    clear: async () => {},
  };
  const mb = new MaintenanceBreak({
    engines: () => new Map().entries() as never,
    isRunning: () => true,
    emit: () => {},
    store,
  });
  return { mb, state, commit, answers: (next: typeof answer) => (answer = next) };
}

/** Attach both outcomes at once so a rejection is never unhandled. */
const outcome = (operation: Promise<void>) =>
  operation.then(
    () => 'started',
    (error: Error) => error.message
  );

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-24T07:01:38.000Z'));
});
afterEach(() => vi.useRealTimers());

describe('a new engine asks again for its break', () => {
  it('starts when the writer lane is busy once, holding the same break', async () => {
    const { mb, state, commit, answers } = build();
    const endsAt = state.row.breakEndsAt!;
    answers((attempt, e, r) => {
      if (attempt === 1) throw new Error(LANE_BUSY);
      return commit(e, r);
    });
    const started = outcome(mb.start());
    await vi.advanceTimersByTimeAsync(MaintenanceBreak.RESTORE_RETRY_MS);
    expect(await started).toBe('started');
    expect(state.offered).toHaveLength(2);
    expect(mb.isActive()).toBe(true);
    expect(mb.snapshot().durableConfirmed).toBe(true);
    expect(mb.remainingMs()).toBe(endsAt - Date.now());
    await mb.stop();
  });

  it('offers one token throughout, so a claim that landed unseen is recognised', async () => {
    const { mb, state, commit, answers } = build();
    answers((attempt, e, r) => {
      const result = commit(e, r);
      if (attempt > 1) return result;
      state.readable = false;
      throw new Error('fetch failed');
    });
    const started = outcome(mb.start());
    await vi.advanceTimersByTimeAsync(MaintenanceBreak.RESTORE_RETRY_MS);
    expect(await started).toBe('started');
    expect(state.offered).toHaveLength(2);
    expect(new Set(state.offered).size).toBe(1);
    expect(state.row.ownershipToken).toBe(state.offered[0]);
    await mb.stop();
  });

  it('gives up inside its budget when the lane never opens', async () => {
    const { mb, state, answers } = build();
    answers(() => {
      throw new Error(LANE_BUSY);
    });
    const started = outcome(mb.start());
    await vi.advanceTimersByTimeAsync(MaintenanceBreak.CLAIM_RETRY_BUDGET_MS);
    expect(await started).toBe(LANE_BUSY);
    expect(state.offered.length).toBeGreaterThan(1);
    expect(state.offered.length).toBeLessThanOrEqual(
      1 + MaintenanceBreak.CLAIM_RETRY_BUDGET_MS / MaintenanceBreak.RESTORE_RETRY_MS
    );
    expect(state.row.ownershipToken).toBe('retired-engine');
  });

  it('never retries past another owner or a deliberate refusal', async () => {
    const taken = build();
    taken.answers((attempt) => {
      if (attempt > 1) return null;
      taken.state.row = { ...taken.state.row, ownershipToken: 'newer-engine' };
      throw new Error(LANE_BUSY);
    });
    const first = outcome(taken.mb.start());
    await vi.advanceTimersByTimeAsync(MaintenanceBreak.RESTORE_RETRY_MS);
    expect(await first).toBe('maintenance_break_ownership_changed_before_adoption');
    expect(taken.state.row.ownershipToken).toBe('newer-engine');

    const refused = build();
    refused.answers(() => {
      throw new Error('MAINTENANCE_OWNERSHIP_LOST');
    });
    expect(await outcome(refused.mb.start())).toBe('MAINTENANCE_OWNERSHIP_LOST');
    expect(refused.state.offered).toHaveLength(1);
  });

  it('stops asking when the engine is told to stop', async () => {
    const { mb, state, answers } = build();
    answers(() => {
      throw new Error(LANE_BUSY);
    });
    const started = outcome(mb.start());
    await vi.advanceTimersByTimeAsync(0);
    const stopped = mb.stop();
    await vi.advanceTimersByTimeAsync(MaintenanceBreak.RESTORE_RETRY_MS);
    await stopped;
    expect(await started).toBe('started');
    expect(state.offered).toHaveLength(1);
  });
});
