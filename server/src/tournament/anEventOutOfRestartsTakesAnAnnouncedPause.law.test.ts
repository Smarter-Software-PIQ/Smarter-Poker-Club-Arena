/**
 * LAW: AN EVENT OUT OF RESTARTS TAKES AN ANNOUNCED PAUSE (owner order,
 * December 30 2026).
 *
 * The Nightly 35K was restarted about nine times in forty minutes. The restart
 * budget (aWatchdogNeverRestartsAnEventInALoop) ended the loop, and then left
 * the event dealing with knockouts it could not record. Past the budget the
 * event now takes its own break, announced, so its database lane drains with
 * every table parked:
 *
 *  1. The pause is the manager's own break: pauseForBreak, beginBreakCountdown
 *     and resumeFromBreak, nothing else. So no hand is cut short, the level
 *     clock stops for the whole pause and no chip or blind is written.
 *  2. Players are told why and for how long: the break events carry the title
 *     and the one end time.
 *  3. It resumes when the countdown ends and no knockout is stalled.
 *  4. If a knockout still cannot be recorded it stays paused, reports once and
 *     resumes the moment one records, and no later than the limit
 *     (aHeldKnockoutPauseHasAHardLimit.law.test.ts). It never re-pauses.
 *  5. One announced pause per event an hour; every wait has an end.
 *  6. The unrecorded-knockout alert keeps counting through the pause.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GameServer } from '../GameServer.js';
import { supabase } from '../services/supabase.js';
import { reportError } from '../services/errorReporter.js';
import { raiseFinancialAlert } from '../services/financialAlerts.js';
import { eventDatabaseBulkhead } from '../services/supabase/eventDatabaseBulkhead.js';
import { tournamentFreezeSignals } from '../observability/tournamentFreezeSignals.js';
import { TournamentManagerBase } from './TournamentManagerBase.js';
import {
  BUST_STAGE_STALLED_MAX_IN_FLIGHT_MS,
  BUST_STAGE_STALLED_MS,
  KNOCKOUT_RECOVERY_LIMIT_MS,
  KNOCKOUT_RECOVERY_PARK_WAIT_CEILING_MS,
  KNOCKOUT_RECOVERY_PAUSE_MS,
  KNOCKOUT_RECOVERY_PAUSE_TITLE,
  KNOCKOUT_RECOVERY_REFUSAL_RETRY_MS,
  KNOCKOUT_RECOVERY_WINDOW_MS,
  KnockoutRecoveryPauses,
  bustStageIsStalled,
  type StalledBustStage,
} from './knockoutRecoveryPause.js';

vi.mock('../services/errorReporter.js', () => ({ reportError: vi.fn() }));
vi.mock('../services/financialAlerts.js', () => ({ raiseFinancialAlert: vi.fn(async () => {}) }));

const EVENT = '8dc7e413-0000-4000-8000-000000000001';
const MIN = 60_000;
const T0 = Date.UTC(2026, 11, 31, 2, 45, 0);
const STALLED: StalledBustStage = {
  msInFlight: 0,
  msBustWaiting: BUST_STAGE_STALLED_MAX_IN_FLIGHT_MS,
  step: null,
  msInStep: 0,
};
const pages = (key: string) =>
  vi.mocked(reportError).mock.calls.filter(([, context]) => context === key).length;
const settle = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

/** A manager whose break is a plain record, so every branch of the pause can be driven. */
function fakeManager(options: { accepts?: boolean; countdownFails?: number } = {}) {
  const m = {
    onBreak: false,
    endsAt: 0,
    parked: false,
    countdownFails: options.countdownFails ?? 0,
    pauseForKnockoutRecovery: vi.fn(async () => {
      if (options.accepts === false) return false;
      m.onBreak = true;
      return true;
    }),
    getScheduledBreakState: () => ({ onBreak: m.onBreak, countdownEndsAtMs: m.endsAt }),
    areAllTablesParked: () => m.parked,
    beginBreakCountdown: vi.fn(async (_duration: number, deadline?: number) => {
      if (m.countdownFails > 0) {
        m.countdownFails--;
        throw new Error('Tournament Break Countdown Is Not Durably Proven');
      }
      if (m.endsAt === 0) m.endsAt = deadline ?? 0;
    }),
    resumeFromBreak: vi.fn(async () => {
      m.onBreak = false;
      m.endsAt = 0;
    }),
  };
  return m;
}

beforeEach(() => {
  // The clock is pinned: every time the pause reads is one this file chose.
  vi.useFakeTimers({ toFake: ['Date'], now: T0 });
  vi.mocked(reportError).mockClear();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("the verdict is the watchdog's own", () => {
  it('uses the stalled-bust watchdog thresholds', () => {
    expect(BUST_STAGE_STALLED_MS).toBe(GameServer.STALLED_ELIMINATION_SWEEP_MS);
    expect(BUST_STAGE_STALLED_MAX_IN_FLIGHT_MS).toBe(
      GameServer.STALLED_ELIMINATION_SWEEP_MAX_IN_FLIGHT_MS
    );
    expect(bustStageIsStalled(null)).toBe(false);
    expect(
      bustStageIsStalled({ msInFlight: 30_000, msBustWaiting: 5_000, step: 'x', msInStep: 2_000 })
    ).toBe(false);
    // A large batch recording smoothly is in flight for minutes and is not stalled.
    expect(
      bustStageIsStalled({ msInFlight: 5 * MIN, msBustWaiting: 4_000, step: 'x', msInStep: 3_000 })
    ).toBe(false);
    expect(
      bustStageIsStalled({ msInFlight: 0, msBustWaiting: 2 * MIN, step: null, msInStep: 0 })
    ).toBe(true);
    expect(
      bustStageIsStalled({ msInFlight: 3 * MIN, msBustWaiting: 0, step: 'db', msInStep: 2 * MIN })
    ).toBe(true);
  });
});

describe('the announced pause, branch by branch', () => {
  it('announces, counts down once every table has parked, and resumes when the knockouts recorded', async () => {
    const pauses = new KnockoutRecoveryPauses();
    const m = fakeManager();
    expect(pauses.request(EVENT, m, T0, false)).toBe(true);
    expect(m.pauseForKnockoutRecovery).toHaveBeenCalledWith(
      KNOCKOUT_RECOVERY_PAUSE_MS,
      KNOCKOUT_RECOVERY_PAUSE_TITLE
    );
    await settle();
    expect(pauses.phaseOf(EVENT)).toBe('announced');
    // A hand is still in the air: no countdown, and nothing is resumed.
    pauses.drive(EVENT, m, STALLED, T0 + 5_000);
    await settle();
    expect(m.beginBreakCountdown).not.toHaveBeenCalled();
    // Every table parked: the one end time is fixed and shown.
    m.parked = true;
    pauses.drive(EVENT, m, STALLED, T0 + 20_000);
    await settle();
    expect(m.beginBreakCountdown).toHaveBeenCalledTimes(1);
    expect(m.endsAt).toBe(T0 + 20_000 + KNOCKOUT_RECOVERY_PAUSE_MS);
    pauses.drive(EVENT, m, STALLED, T0 + 25_000);
    expect(pauses.phaseOf(EVENT)).toBe('counting');
    // The knockouts record during the pause. The countdown is still honoured.
    pauses.drive(EVENT, m, null, T0 + 2 * MIN);
    await settle();
    expect(m.resumeFromBreak).not.toHaveBeenCalled();
    pauses.drive(EVENT, m, null, m.endsAt);
    await settle();
    expect(m.resumeFromBreak).toHaveBeenCalledTimes(1);
    expect(pauses.phaseOf(EVENT)).toBe('ended');
    expect(pauses.outcomeOf(EVENT)).toBe('cured');
    expect(pages('GameServer.knockout_recovery_pause_did_not_cure')).toBe(0);
  });

  it('stays paused when a knockout still cannot be recorded, reports once, and never loops', async () => {
    const pauses = new KnockoutRecoveryPauses();
    const m = fakeManager();
    pauses.request(EVENT, m, T0, false);
    await settle();
    m.parked = true;
    pauses.drive(EVENT, m, STALLED, T0 + 5_000);
    await settle();
    // Every pass up to the limit with the bust stage still stalled.
    const limitAt = T0 + KNOCKOUT_RECOVERY_LIMIT_MS;
    expect(limitAt).toBeGreaterThan(m.endsAt + 2 * MIN);
    for (let t = m.endsAt; t < limitAt - 5_000; t += 5_000) {
      pauses.drive(EVENT, m, STALLED, t);
      expect(pauses.request(EVENT, m, t, false)).toBe(false);
    }
    await settle();
    expect(pauses.phaseOf(EVENT)).toBe('held');
    expect(m.onBreak).toBe(true);
    expect(m.resumeFromBreak).not.toHaveBeenCalled();
    expect(m.pauseForKnockoutRecovery).toHaveBeenCalledTimes(1);
    expect(m.beginBreakCountdown).toHaveBeenCalledTimes(1);
    expect(pages('GameServer.knockout_recovery_pause_did_not_cure')).toBe(1);
    // The moment a knockout records, play resumes.
    pauses.drive(EVENT, m, null, limitAt - 1);
    await settle();
    expect(m.resumeFromBreak).toHaveBeenCalledTimes(1);
    expect(pauses.outcomeOf(EVENT)).toBe('cured_late');
  });

  it('takes one announced pause per event an hour', async () => {
    const pauses = new KnockoutRecoveryPauses();
    const m = fakeManager();
    pauses.request(EVENT, m, T0, false);
    await settle();
    m.parked = true;
    pauses.drive(EVENT, m, null, T0 + 1_000);
    await settle();
    pauses.drive(EVENT, m, null, m.endsAt || T0 + 1_000 + KNOCKOUT_RECOVERY_PAUSE_MS);
    await settle();
    expect(pauses.outcomeOf(EVENT)).toBe('cured');
    const endedAt = Date.now();
    expect(pauses.request(EVENT, m, endedAt + KNOCKOUT_RECOVERY_WINDOW_MS - 1_000, false)).toBe(
      false
    );
    expect(pauses.request(EVENT, m, endedAt + KNOCKOUT_RECOVERY_WINDOW_MS, false)).toBe(true);
    expect(m.pauseForKnockoutRecovery).toHaveBeenCalledTimes(2);
  });

  it('a hand that never ends does not hold the end time open', async () => {
    const pauses = new KnockoutRecoveryPauses();
    const m = fakeManager();
    pauses.request(EVENT, m, T0, false);
    await settle();
    pauses.drive(EVENT, m, STALLED, T0 + KNOCKOUT_RECOVERY_PARK_WAIT_CEILING_MS - 1);
    pauses.drive(EVENT, m, null, T0 + KNOCKOUT_RECOVERY_PARK_WAIT_CEILING_MS);
    await settle();
    // No countdown is announced over a hand in the air, and none is cut short.
    expect(m.beginBreakCountdown).not.toHaveBeenCalled();
    pauses.drive(
      EVENT,
      m,
      null,
      T0 + KNOCKOUT_RECOVERY_PARK_WAIT_CEILING_MS + KNOCKOUT_RECOVERY_PAUSE_MS
    );
    await settle();
    expect(m.resumeFromBreak).toHaveBeenCalledTimes(1);
    expect(pauses.outcomeOf(EVENT)).toBe('cured');
  });

  it('a countdown the database refused keeps its end time and is asked again', async () => {
    const pauses = new KnockoutRecoveryPauses();
    const m = fakeManager({ countdownFails: 2 });
    pauses.request(EVENT, m, T0, false);
    await settle();
    m.parked = true;
    for (let i = 1; i <= 3; i++) {
      pauses.drive(EVENT, m, STALLED, T0 + i * 5_000);
      await settle();
    }
    expect(m.beginBreakCountdown).toHaveBeenCalledTimes(3);
    const deadlines = m.beginBreakCountdown.mock.calls.map(([, deadline]) => deadline);
    expect(new Set(deadlines).size).toBe(1);
    expect(deadlines[0]).toBe(T0 + 5_000 + KNOCKOUT_RECOVERY_PAUSE_MS);
    expect(pages('KnockoutRecoveryPause.countdown_failed')).toBe(2);
  });

  it('a format that takes no break is refused, asked again no sooner than a minute, and left as it was', async () => {
    const pauses = new KnockoutRecoveryPauses();
    const m = fakeManager({ accepts: false });
    expect(pauses.request(EVENT, m, T0, false)).toBe(true);
    await settle();
    expect(pauses.outcomeOf(EVENT)).toBe('refused');
    expect(pauses.isOpen(EVENT)).toBe(false);
    const refusedAt = Date.now();
    expect(
      pauses.request(EVENT, m, refusedAt + KNOCKOUT_RECOVERY_REFUSAL_RETRY_MS - 1, false)
    ).toBe(false);
    expect(pauses.request(EVENT, m, refusedAt + KNOCKOUT_RECOVERY_REFUSAL_RETRY_MS, false)).toBe(
      true
    );
  });

  it('asks for nothing during the maintenance freeze, on a running break, or of a manager without one', () => {
    const pauses = new KnockoutRecoveryPauses();
    const m = fakeManager();
    expect(pauses.request(EVENT, m, T0, true)).toBe(false);
    m.onBreak = true;
    expect(pauses.request(EVENT, m, T0, false)).toBe(false);
    expect(pauses.request(EVENT, {}, T0, false)).toBe(false);
    expect(m.pauseForKnockoutRecovery).not.toHaveBeenCalled();
    expect(pauses.phaseOf(EVENT)).toBe(null);
  });

  it('a break released by another authority, or a replaced manager, is not taken again', async () => {
    const pauses = new KnockoutRecoveryPauses();
    const m = fakeManager();
    pauses.request(EVENT, m, T0, false);
    await settle();
    m.onBreak = false;
    pauses.drive(EVENT, m, STALLED, T0 + 5_000);
    expect(pauses.outcomeOf(EVENT)).toBe('released_elsewhere');
    expect(pages('GameServer.knockout_recovery_pause_released_uncured')).toBe(1);
    expect(pauses.request(EVENT, m, T0 + 10 * MIN, false)).toBe(false);

    const other = new KnockoutRecoveryPauses();
    const first = fakeManager();
    other.request(EVENT, first, T0, false);
    await settle();
    const successor = fakeManager();
    other.drive(EVENT, successor, STALLED, T0 + 5_000);
    expect(other.outcomeOf(EVENT)).toBe('manager_replaced');
    expect(successor.pauseForKnockoutRecovery).not.toHaveBeenCalled();
    expect(successor.resumeFromBreak).not.toHaveBeenCalled();
    expect(first.resumeFromBreak).not.toHaveBeenCalled();
  });

  it('an hourly break that fixed the end first is the end', async () => {
    const pauses = new KnockoutRecoveryPauses();
    const m = fakeManager();
    pauses.request(EVENT, m, T0, false);
    await settle();
    m.parked = true;
    m.endsAt = T0 + 5 * MIN;
    pauses.drive(EVENT, m, STALLED, T0 + 10_000);
    await settle();
    expect(m.beginBreakCountdown).not.toHaveBeenCalled();
    expect(pauses.phaseOf(EVENT)).toBe('counting');
    pauses.drive(EVENT, m, null, T0 + 4 * MIN);
    await settle();
    expect(m.resumeFromBreak).not.toHaveBeenCalled();
  });

  it('a manager that throws never throws into the watchdog pass', async () => {
    const pauses = new KnockoutRecoveryPauses();
    const m = fakeManager();
    pauses.request(EVENT, m, T0, false);
    await settle();
    m.areAllTablesParked = () => {
      throw new Error('table inspection failed');
    };
    expect(() => pauses.drive(EVENT, m, STALLED, T0 + 5_000)).not.toThrow();
    expect(pages('KnockoutRecoveryPause.drive_threw')).toBe(1);
    const broken = {
      pauseForKnockoutRecovery: () => {
        throw new Error('not a promise');
      },
      getScheduledBreakState: () => ({ onBreak: false, countdownEndsAtMs: 0 }),
    };
    const other = new KnockoutRecoveryPauses();
    expect(() => other.request(EVENT, broken as never, T0, false)).not.toThrow();
    await settle();
    // Refused like any other refusal, never left announced with nothing behind it.
    expect(pages('KnockoutRecoveryPause.announce_failed')).toBe(1);
    expect(other.outcomeOf(EVENT)).toBe('refused');
    expect(other.isOpen(EVENT)).toBe(false);
  });

  it('forgets an event that is gone once its window is over, and publishes open pauses', async () => {
    const pauses = new KnockoutRecoveryPauses();
    const m = fakeManager();
    pauses.request(EVENT, m, T0, false);
    await settle();
    expect(pauses.prometheusLines().join('\n')).toContain(
      `poker_tournament_knockout_recovery_pause_open{tournament_id="${EVENT}",phase="announced"} 1`
    );
    pauses.forgetAbsent(new Set<string>(), T0 + KNOCKOUT_RECOVERY_WINDOW_MS - 1);
    expect(pauses.phaseOf(EVENT)).toBe('announced');
    pauses.forgetAbsent(new Set<string>(), T0 + KNOCKOUT_RECOVERY_WINDOW_MS);
    expect(pauses.phaseOf(EVENT)).toBe(null);
  });
});

describe("GameServer's watchdog asks for the pause only past the budget", () => {
  function sweepManager(view: { stall: StalledBustStage | null }) {
    const m = fakeManager();
    return Object.assign(m, {
      getTableIds: () => [] as string[],
      getTablesFailingAdmission: () => [] as Array<{ tableId: string; msFailing: number }>,
      getStalledEliminationSweep: () => (view.stall ? { ...view.stall, stage: 1 } : null),
      requestSuccessorForStalledEliminationSweep: vi.fn(() => true),
      requestSuccessorForStuckTable: vi.fn(() => true),
      getSuccessorDrainHeldAtAPark: () => null,
      getLastBustRecordedAtMs: () => 0,
      lastHandCompletedAtMs: () => 0,
      isOnBreak: () => m.onBreak,
    });
  }
  function server(manager: unknown) {
    const s = Object.create(GameServer.prototype) as any;
    s.tableEngines = new Map();
    s.tournamentEngines = new Map([[EVENT, manager]]);
    s.tournamentOwnedTables = new Set();
    s.unregisterTableEngine = vi.fn(() => true);
    s.retireTournamentManagerInDiscovery = vi.fn();
    return s;
  }
  beforeEach(() => {
    vi.spyOn(eventDatabaseBulkhead, 'parkedFor').mockReturnValue(0);
  });

  it('three restarts first, then one announced pause, and no restart while it counts down', async () => {
    const view = { stall: STALLED as StalledBustStage | null };
    const m = sweepManager(view);
    const s = server(m);
    const observed = vi.spyOn(tournamentFreezeSignals, 'observeBustStage');
    let minute = 0;
    for (; m.pauseForKnockoutRecovery.mock.calls.length === 0 && minute <= 59; minute++) {
      s.escalateStuckTournamentTables(T0 + minute * MIN);
      await settle();
    }
    expect(m.requestSuccessorForStalledEliminationSweep).toHaveBeenCalledTimes(
      GameServer.TOURNAMENT_WATCHDOG_MAX_HANDOFFS
    );
    expect(pages('GameServer.stalled_elimination_handoff_budget_exhausted')).toBe(1);
    expect(m.pauseForKnockoutRecovery).toHaveBeenCalledTimes(1);
    expect(s.knockoutRecoveryPauses.phaseOf(EVENT)).toBe('announced');
    // The pause is a break, and the unrecorded knockout still counts through it.
    m.parked = true;
    observed.mockClear();
    s.escalateStuckTournamentTables(T0 + minute * MIN);
    await settle();
    expect(observed.mock.calls.at(-1)?.[3]).toBe(false);
    // The oldest restart leaves the budget inside the countdown: still no restart.
    const restarts = m.requestSuccessorForStalledEliminationSweep.mock.calls.length;
    (s.tournamentWatchdogHandoffsAt as Map<string, number[]>).set(EVENT, []);
    s.escalateStuckTournamentTables(T0 + minute * MIN + 30_000);
    expect(s.knockoutRecoveryPauses.phaseOf(EVENT)).toBe('counting');
    expect(m.requestSuccessorForStalledEliminationSweep).toHaveBeenCalledTimes(restarts);
    // The knockouts record: the countdown ends and the event resumes.
    view.stall = null;
    s.escalateStuckTournamentTables(m.endsAt);
    await settle();
    expect(m.resumeFromBreak).toHaveBeenCalledTimes(1);
    expect(s.knockoutRecoveryPauses.outcomeOf(EVENT)).toBe('cured');
  });

  it('a pause that did not cure raises one durable critical alert and asks for no restart or second pause', async () => {
    const view = { stall: STALLED as StalledBustStage | null };
    const m = sweepManager(view);
    const s = server(m);
    let minute = 0;
    for (; m.pauseForKnockoutRecovery.mock.calls.length === 0 && minute <= 59; minute++) {
      s.escalateStuckTournamentTables(T0 + minute * MIN);
      await settle();
    }
    m.parked = true;
    s.escalateStuckTournamentTables(T0 + minute * MIN);
    await settle();
    vi.mocked(raiseFinancialAlert).mockClear();
    const restarts = m.requestSuccessorForStalledEliminationSweep.mock.calls.length;
    // Still stalled at the end of the countdown, and up to the limit.
    const limitAt = T0 + (minute - 1) * MIN + KNOCKOUT_RECOVERY_LIMIT_MS;
    for (let t = m.endsAt; t < limitAt; t += 30_000) {
      s.escalateStuckTournamentTables(t);
      await settle();
    }
    expect(s.knockoutRecoveryPauses.phaseOf(EVENT)).toBe('held');
    expect(m.onBreak).toBe(true);
    expect(m.resumeFromBreak).not.toHaveBeenCalled();
    expect(m.pauseForKnockoutRecovery).toHaveBeenCalledTimes(1);
    expect(m.requestSuccessorForStalledEliminationSweep).toHaveBeenCalledTimes(restarts);
    const held = vi
      .mocked(raiseFinancialAlert)
      .mock.calls.filter(
        ([, source]) => source === 'GameServer.knockout_recovery_pause_did_not_cure'
      );
    expect(held).toHaveLength(1);
    expect(held[0][0]).toBe('critical');
    expect(held[0][4]).toBe(`tournament-knockout-recovery-held:${EVENT}`);
    expect(held[0][5]).toBe(EVENT);
  });

  it('an ordinary break still holds the unrecorded-knockout clock still', () => {
    const m = sweepManager({ stall: null });
    m.onBreak = true;
    const s = server(m);
    const observed = vi.spyOn(tournamentFreezeSignals, 'observeBustStage');
    s.escalateStuckTournamentTables(T0);
    expect(observed.mock.calls.at(-1)?.[3]).toBe(true);
  });
});

/**
 * The real manager: the pause is its break. A table engine here is the three
 * calls the break makes of it.
 */
class Event extends TournamentManagerBase {
  readonly said = vi.fn(async (_type: string, _payload: Record<string, unknown>) => true);
  constructor() {
    super(EVENT, {} as GameServer);
  }
  activate(cache: Record<string, unknown>) {
    (this as any).lifecycleEpoch.begin();
    this.running = true;
    (this as any).tournamentCache = cache;
  }
  seat(tableId: string, engine: unknown) {
    (this as any).tableEngines.set(tableId, engine);
  }
  protected override broadcast = this.said as any;
  protected override startEliminationChecker(): void {}
  protected override async recalculateEliminatedPrizes(): Promise<boolean> {
    return true;
  }
}

function realFixture(cache: Record<string, unknown>) {
  const manager = new Event();
  manager.activate(cache);
  const engine = {
    pauseAfterHand: vi.fn(),
    resumeDealing: vi.fn(),
    setTournamentRuleHoldKind: vi.fn(),
    isParkedBetweenHands: vi.fn(() => true),
    isMaintenancePaused: () => false,
    isBetweenHands: () => true,
    isRunning: () => true,
  };
  manager.seat('table-1', engine);
  let row: Record<string, unknown> = {
    id: EVENT,
    status: 'RUNNING',
    current_level: 0,
    on_break: false,
    break_started_at: null,
    break_ends_at: null,
  };
  const patches: Array<Record<string, unknown>> = [];
  vi.spyOn(supabase, 'from').mockImplementation(((table: string) => {
    let patch: Record<string, unknown> | undefined;
    const q: any = {
      update: (value: Record<string, unknown>) => {
        patch = value;
        return q;
      },
      eq: () => q,
      is: () => q,
      select: () => q,
      maybeSingle: async () => execute(),
      then: (resolve: any, reject: any) => Promise.resolve(execute()).then(resolve, reject),
    };
    function execute() {
      if (patch) {
        patches.push({ table, ...patch });
        if (table === 'tournaments') row = { ...row, ...patch };
      }
      return { data: { ...row }, error: null };
    }
    return q;
  }) as any);
  return { manager, engine, patches, row: () => row };
}

const MTT = {
  tournament_type: 'MTT',
  variant: 'mtt',
  format_contract: 'mtt-v2',
  synchronized_breaks: true,
  status: 'RUNNING',
  blind_structure: [
    { smallBlind: 100, bigBlind: 200, ante: 0, durationMinutes: 10 },
    { smallBlind: 200, bigBlind: 400, ante: 0, durationMinutes: 10 },
  ],
};

describe("the pause is the manager's own break", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: T0 });
  });

  it('calls the last hand, stops the clock, says why, and counts down to one end', async () => {
    const f = realFixture(MTT);
    const accepted = await f.manager.pauseForKnockoutRecovery(
      KNOCKOUT_RECOVERY_PAUSE_MS,
      KNOCKOUT_RECOVERY_PAUSE_TITLE
    );
    expect(accepted).toBe(true);
    expect(f.manager.getScheduledBreakState()).toEqual({ onBreak: true, countdownEndsAtMs: 0 });
    expect(f.manager.isOnBreak()).toBe(true);
    // The hand in the air is played out; no new hand is dealt until resumed.
    expect(f.engine.pauseAfterHand).toHaveBeenCalledTimes(1);
    expect(f.engine.pauseAfterHand.mock.calls[0][1]).toEqual({
      beforeNextHand: true,
      untilResumed: true,
    });
    // The level clock is stopped and the row says so.
    expect((f.manager as any).blindTimer ?? null).toBe(null);
    expect(f.row().on_break).toBe(true);
    const announced = f.manager.said.mock.calls.find(([type]) => type === 'tournament_break');
    expect(announced?.[1]).toMatchObject({
      phase: 'last_hand',
      breakEndsAt: null,
      breakTitle: KNOCKOUT_RECOVERY_PAUSE_TITLE,
      pausedFor: 'recording_knockouts',
    });
    const endsAt = T0 + KNOCKOUT_RECOVERY_PAUSE_MS;
    await f.manager.beginBreakCountdown(KNOCKOUT_RECOVERY_PAUSE_MS, endsAt);
    expect(f.manager.getScheduledBreakState()).toEqual({
      onBreak: true,
      countdownEndsAtMs: endsAt,
    });
    const counting = f.manager.said.mock.calls.find(
      ([type]) => type === 'tournament_break_started'
    );
    expect(counting?.[1]).toMatchObject({
      phase: 'counting_down',
      breakEndsAt: new Date(endsAt).toISOString(),
      breakTitle: KNOCKOUT_RECOVERY_PAUSE_TITLE,
    });
    // Nothing but the event's own break columns was written: no chip, no blind.
    for (const patch of f.patches) {
      for (const key of Object.keys(patch))
        expect(['table', 'on_break', 'break_started_at', 'break_ends_at']).toContain(key);
      expect(patch.table).toBe('tournaments');
    }
  });

  it('refuses what the break refuses, and an ordinary break carries no pause title', async () => {
    const spin = realFixture({
      ...MTT,
      tournament_type: 'SPIN',
      variant: 'spin',
      format_contract: 'spin-v1',
    });
    expect(
      await spin.manager.pauseForKnockoutRecovery(
        KNOCKOUT_RECOVERY_PAUSE_MS,
        KNOCKOUT_RECOVERY_PAUSE_TITLE
      )
    ).toBe(false);
    expect(spin.manager.isOnBreak()).toBe(false);
    expect(spin.engine.pauseAfterHand).not.toHaveBeenCalled();

    vi.restoreAllMocks();
    const f = realFixture(MTT);
    await f.manager.pauseForBreak(5 * MIN);
    expect(f.manager.isOnBreak()).toBe(true);
    const announced = f.manager.said.mock.calls.find(([type]) => type === 'tournament_break');
    expect(announced?.[1]).not.toHaveProperty('breakTitle');
    expect(announced?.[1]).not.toHaveProperty('pausedFor');
    // And a manager already on a break is not paused a second time.
    expect(
      await f.manager.pauseForKnockoutRecovery(
        KNOCKOUT_RECOVERY_PAUSE_MS,
        KNOCKOUT_RECOVERY_PAUSE_TITLE
      )
    ).toBe(false);
    expect(f.engine.pauseAfterHand).toHaveBeenCalledTimes(1);
  });
});

describe('the words players read', () => {
  it('are Title Case, plain, and carry no em dash', () => {
    expect(KNOCKOUT_RECOVERY_PAUSE_TITLE).toBe('Tournament Paused To Record Knockouts');
    expect(KNOCKOUT_RECOVERY_PAUSE_TITLE).not.toMatch(/[\u2013\u2014]/);
    for (const word of KNOCKOUT_RECOVERY_PAUSE_TITLE.split(' '))
      expect(word[0]).toBe(word[0].toUpperCase());
  });
});
