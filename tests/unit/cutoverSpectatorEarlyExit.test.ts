import { describe, expect, it } from 'vitest';
import {
  classifyCutoverPollState,
  isPastScheduledBreakEndGrace,
  keptServingNotObservedRecord,
  SPECTATOR_OUTCOME_KEPT_SERVING,
} from '../e2e/support/cutoverSpectatorEarlyExit';

const PREDECESSOR = 'a'.repeat(40);
const TARGET = 'b'.repeat(40);

describe('cutover spectator early-exit on clean kept-serving break', () => {
  it('detects when nowMs is at least 60s past the next :06 boundary after startMs', () => {
    const start0358 = Date.parse('2026-12-11T09:58:00Z');
    // Next :06 boundary is 10:06:00Z; +60s grace is 10:07:00Z.
    expect(isPastScheduledBreakEndGrace(start0358, Date.parse('2026-12-11T10:06:59Z'))).toBe(false);
    expect(isPastScheduledBreakEndGrace(start0358, Date.parse('2026-12-11T10:07:00Z'))).toBe(true);

    const start0401 = Date.parse('2026-12-11T10:01:00Z');
    expect(isPastScheduledBreakEndGrace(start0401, Date.parse('2026-12-11T10:06:59Z'))).toBe(false);
    expect(isPastScheduledBreakEndGrace(start0401, Date.parse('2026-12-11T10:07:00Z'))).toBe(true);
  });

  it('returns swapped when candidate SHA serves with maintenance inactive', () => {
    const state = classifyCutoverPollState(
      { releaseSha: TARGET, maintenance: { active: false, phase: 'idle' } },
      {
        target: TARGET,
        predecessor: PREDECESSOR,
        armedAt: Date.parse('2026-12-11T09:58:00Z'),
        observedMaintenanceBreak: true,
        nowMs: Date.parse('2026-12-11T10:05:10Z'),
      }
    );
    expect(state).toEqual({ kind: 'swapped' });
  });

  it('tracks maintenance break activation while waiting', () => {
    const state = classifyCutoverPollState(
      { releaseSha: PREDECESSOR, maintenance: { active: true, phase: 'counting_down' } },
      {
        target: TARGET,
        predecessor: PREDECESSOR,
        armedAt: Date.parse('2026-12-11T09:58:00Z'),
        observedMaintenanceBreak: false,
        nowMs: Date.parse('2026-12-11T10:00:05Z'),
      }
    );
    expect(state).toEqual({ kind: 'waiting', observedMaintenanceBreak: true });
  });

  it('exits early with kept-serving-no-swap once predecessor thaws idle after an observed break', () => {
    const armedAt = Date.parse('2026-12-11T09:58:00Z');
    const finishedAt = Date.parse('2026-12-11T10:05:12Z');
    const state = classifyCutoverPollState(
      {
        releaseSha: PREDECESSOR,
        maintenance: {
          active: false,
          phase: 'idle',
          resumeWaves: { finishedAt },
        },
      },
      {
        target: TARGET,
        predecessor: PREDECESSOR,
        armedAt,
        observedMaintenanceBreak: true,
        nowMs: Date.parse('2026-12-11T10:05:15Z'),
      }
    );
    expect(state.kind).toBe('kept-serving-no-swap');
    if (state.kind === 'kept-serving-no-swap') {
      expect(state.resumeWavesFinishedAt).toBe(finishedAt);
      expect(state.reason).toContain(PREDECESSOR);
      expect(state.reason).toContain(TARGET);
    }
  });

  it('also exits early past the :06 + 60s grace boundary even if active break polls were missed', () => {
    const armedAt = Date.parse('2026-12-11T09:58:00Z');
    const finishedAt = Date.parse('2026-12-11T10:05:12Z');
    const state = classifyCutoverPollState(
      {
        releaseSha: PREDECESSOR,
        maintenance: {
          active: false,
          phase: 'idle',
          resumeWaves: { finishedAt },
        },
      },
      {
        target: TARGET,
        predecessor: PREDECESSOR,
        armedAt,
        observedMaintenanceBreak: false,
        nowMs: Date.parse('2026-12-11T10:07:05Z'),
      }
    );
    expect(state.kind).toBe('kept-serving-no-swap');
  });

  it('keeps waiting if resumeWaves.finishedAt is from a prior break before armedAt', () => {
    const armedAt = Date.parse('2026-12-11T09:58:00Z');
    const priorFinishedAt = Date.parse('2026-12-11T09:05:12Z');
    const state = classifyCutoverPollState(
      {
        releaseSha: PREDECESSOR,
        maintenance: {
          active: false,
          phase: 'idle',
          resumeWaves: { finishedAt: priorFinishedAt },
        },
      },
      {
        target: TARGET,
        predecessor: PREDECESSOR,
        armedAt,
        observedMaintenanceBreak: false,
        nowMs: Date.parse('2026-12-11T10:07:05Z'),
      }
    );
    expect(state).toEqual({ kind: 'waiting', observedMaintenanceBreak: false });
  });

  it('builds a structured not-observed record with outcome kept-serving-no-swap', () => {
    const at = Date.parse('2026-12-11T10:05:20Z');
    const finishedAt = Date.parse('2026-12-11T10:05:12Z');
    const record = keptServingNotObservedRecord({
      runId: '12345-1',
      target: TARGET,
      reason: 'predecessor thawed cleanly',
      health: { releaseSha: PREDECESSOR, maintenance: { active: false, phase: 'idle' } },
      resumeWavesFinishedAt: finishedAt,
      at,
    });
    expect(record).toEqual({
      runId: '12345-1',
      outcome: SPECTATOR_OUTCOME_KEPT_SERVING,
      target: TARGET,
      reason: 'predecessor thawed cleanly',
      servingSha: PREDECESSOR,
      maintenancePhase: 'idle',
      resumeWavesFinishedAt: finishedAt,
      at,
    });
  });
});
