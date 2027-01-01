/**
 * LAW: A HELD KNOCKOUT PAUSE HAS A HARD LIMIT (review of #15384, December 31 2026).
 *
 * An event out of watchdog restarts takes an announced pause to record its
 * knockouts (anEventOutOfRestartsTakesAnAnnouncedPause.law.test.ts). As first
 * written, a pause whose countdown ended with a knockout still unrecorded was
 * held with no end of its own. GameServer stops believing a parked table is
 * parked on purpose after MAX_HEALTHY_PAUSE_MS, so ten minutes in, the zombie
 * sweep would have rebuilt every table of the event at once, through the same
 * database lane that could not record the knockout.
 *
 *  1. From the announcement to the resume is never longer than
 *     KNOCKOUT_RECOVERY_LIMIT_MS, whatever the pause is waiting for.
 *  2. At the limit it resumes through the manager's own resumeFromBreak, ends
 *     as `released_uncured`, has raised its critical alert once, and takes no
 *     second pause that hour.
 *  3. The limit sits above every end players are shown, below the database
 *     stall watch's excuse for a break and below MAX_HEALTHY_PAUSE_MS.
 *  4. Over the real watchdog, the real break, real table engines and the real
 *     zombie sweep, no table of the event is rebuilt for being paused.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ServerTableEngine } from '../engine/ServerTableEngine.js';
import { GameServer } from '../GameServer.js';
import { reportError } from '../services/errorReporter.js';
import { raiseFinancialAlert } from '../services/financialAlerts.js';
import { supabase } from '../services/supabase.js';
import { eventDatabaseBulkhead } from '../services/supabase/eventDatabaseBulkhead.js';
import * as pause from './knockoutRecoveryPause.js';
import { TournamentManagerBase } from './TournamentManagerBase.js';

vi.mock('../services/errorReporter.js', () => ({ reportError: vi.fn() }));
vi.mock('../services/financialAlerts.js', () => ({ raiseFinancialAlert: vi.fn(async () => {}) }));

const EVENT = '8dc7e413-0000-4000-8000-000000000002';
const MIN = 60_000;
const T0 = Date.UTC(2026, 11, 31, 2, 10, 0);
const STALLED: pause.StalledBustStage = {
  msInFlight: 0,
  msBustWaiting: 11 * MIN,
  step: null,
  msInStep: 0,
};
const settle = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};
const pages = (key: string) =>
  vi.mocked(reportError).mock.calls.filter(([, context]) => context === key).length;

beforeEach(() => {
  vi.mocked(reportError).mockClear();
  vi.mocked(raiseFinancialAlert).mockClear();
  for (const say of ['log', 'info', 'warn'] as const)
    vi.spyOn(console, say).mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('the constants keep their order', () => {
  it('is longer than every end players are shown and shorter than a healthy pause', () => {
    const { KNOCKOUT_RECOVERY_LIMIT_MS: limit } = pause;
    expect(limit).toBeGreaterThan(
      pause.KNOCKOUT_RECOVERY_PARK_WAIT_CEILING_MS + pause.KNOCKOUT_RECOVERY_PAUSE_MS
    );
    // Two minutes to spare: a release the database refuses at first is retried
    // by resumeFromBreak while every table is still parked.
    expect(limit + 2 * MIN).toBeLessThan(GameServer.MAX_HEALTHY_PAUSE_MS);
  });

  it('ends inside the time the stall watch excuses a paused table of a break', () => {
    const dir = resolve(__dirname, '../../../supabase/migrations');
    const name = readdirSync(dir)
      .sort()
      .filter((file) => file.endsWith('.sql'))
      .filter((file) => /^20261128075816_/.test(file))[0];
    const excuse = readFileSync(resolve(dir, name), 'utf8').match(
      /break_started_at''\)::timestamptz > p_now - interval ''(\d+) minutes''/
    );
    expect(excuse).not.toBeNull();
    // Half a minute to spare: a reading taken just before the release is
    // judged just after it, up to one ten second pass later.
    expect(pause.KNOCKOUT_RECOVERY_LIMIT_MS + 30_000).toBeLessThanOrEqual(Number(excuse![1]) * MIN);
  });
});

describe('the pause, at its limit', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: T0 });
  });

  function fakeManager(
    options: { hangs?: 'announce' | 'countdown'; resumeRefusals?: number } = {}
  ) {
    let refusals = options.resumeRefusals ?? 0;
    const m = {
      onBreak: false,
      endsAt: 0,
      parked: true,
      pauseForKnockoutRecovery: vi.fn(async () => {
        m.onBreak = true;
        if (options.hangs === 'announce') await new Promise(() => {});
        return true;
      }),
      getScheduledBreakState: () => ({ onBreak: m.onBreak, countdownEndsAtMs: m.endsAt }),
      areAllTablesParked: () => m.parked,
      beginBreakCountdown: vi.fn(async (_ms: number, deadline?: number) => {
        if (options.hangs === 'countdown') await new Promise(() => {});
        if (m.endsAt === 0) m.endsAt = deadline ?? 0;
      }),
      resumeFromBreak: vi.fn(async () => {
        if (refusals-- > 0) return;
        m.onBreak = false;
        m.endsAt = 0;
      }),
    };
    return m;
  }
  /** Every five second pass from the announcement; answers when it came off its break. */
  async function run(
    m: ReturnType<typeof fakeManager>,
    pauses: pause.KnockoutRecoveryPauses,
    until = 30 * MIN,
    stalled: pause.StalledBustStage | null = STALLED
  ): Promise<number | null> {
    pauses.request(EVENT, m, T0, false);
    await settle();
    for (let ms = 5_000; ms <= until; ms += 5_000) {
      vi.setSystemTime(T0 + ms);
      pauses.drive(EVENT, m, stalled, T0 + ms);
      await settle();
      expect(pauses.request(EVENT, m, T0 + ms, false)).toBe(false);
      if (!m.onBreak) return ms;
    }
    return null;
  }

  it('a stall that never cures resumes before MAX_HEALTHY_PAUSE_MS, uncured, alerted once, not paused again', async () => {
    const onHeld = vi.fn();
    const pauses = new pause.KnockoutRecoveryPauses({ onHeld });
    const m = fakeManager();
    const resumedAfter = await run(m, pauses);
    expect(resumedAfter).not.toBeNull();
    expect(resumedAfter!).toBeLessThan(GameServer.MAX_HEALTHY_PAUSE_MS);
    expect(resumedAfter).toBe(pause.KNOCKOUT_RECOVERY_LIMIT_MS);
    expect(m.resumeFromBreak).toHaveBeenCalledTimes(1);
    expect(pauses.phaseOf(EVENT)).toBe('ended');
    expect(pauses.outcomeOf(EVENT)).toBe('released_uncured');
    expect(pauses.isOpen(EVENT)).toBe(false);
    expect(pauses.prometheusLines()).toContain(
      'poker_tournament_knockout_recovery_ended_total{outcome="released_uncured"} 1'
    );
    expect(onHeld).toHaveBeenCalledTimes(1);
    expect(pages('GameServer.knockout_recovery_pause_did_not_cure')).toBe(1);
    // No second pause for an hour after it ended, then one is allowed again.
    const endedAt = T0 + resumedAfter!;
    const window = pause.KNOCKOUT_RECOVERY_WINDOW_MS;
    expect(pauses.request(EVENT, m, endedAt + window - 1, false)).toBe(false);
    expect(m.pauseForKnockoutRecovery).toHaveBeenCalledTimes(1);
    expect(pauses.request(EVENT, m, endedAt + window, false)).toBe(true);
  });

  it.each(['announce', 'countdown'] as const)(
    'a manager call that never answers (%s) does not hold the field past the limit',
    async (hangs) => {
      const onHeld = vi.fn();
      const pauses = new pause.KnockoutRecoveryPauses({ onHeld });
      const m = fakeManager({ hangs });
      expect(await run(m, pauses)).toBe(pause.KNOCKOUT_RECOVERY_LIMIT_MS);
      expect(pauses.outcomeOf(EVENT)).toBe('released_uncured');
      expect(onHeld).toHaveBeenCalledTimes(1);
    }
  );

  it('a hand that never ends does not move the limit', async () => {
    const pauses = new pause.KnockoutRecoveryPauses();
    const m = fakeManager();
    m.parked = false;
    expect(await run(m, pauses)).toBe(pause.KNOCKOUT_RECOVERY_LIMIT_MS);
    expect(pauses.outcomeOf(EVENT)).toBe('released_uncured');
  });

  it('an end another break fixed past the limit does not move the limit', async () => {
    const pauses = new pause.KnockoutRecoveryPauses();
    const m = fakeManager();
    m.endsAt = T0 + 12 * MIN;
    expect(await run(m, pauses, 30 * MIN, null)).toBe(pause.KNOCKOUT_RECOVERY_LIMIT_MS);
    expect(pauses.outcomeOf(EVENT)).toBe('cured');
  });

  it('a release the manager could not finish is asked again, and alerts once', async () => {
    const onHeld = vi.fn();
    const pauses = new pause.KnockoutRecoveryPauses({ onHeld });
    const m = fakeManager({ resumeRefusals: 2 });
    expect(await run(m, pauses)).toBe(pause.KNOCKOUT_RECOVERY_LIMIT_MS + 10_000);
    expect(pauses.outcomeOf(EVENT)).toBe('released_uncured');
    expect(onHeld).toHaveBeenCalledTimes(1);
  });

  it("a release the manager's own retry finished is still this pause's release", async () => {
    const pauses = new pause.KnockoutRecoveryPauses();
    const m = fakeManager({ resumeRefusals: 1 });
    pauses.request(EVENT, m, T0, false);
    await settle();
    pauses.drive(EVENT, m, STALLED, T0 + pause.KNOCKOUT_RECOVERY_LIMIT_MS);
    await settle();
    expect(m.onBreak).toBe(true);
    m.onBreak = false; // armBreakResumeRetry landed between two passes
    pauses.drive(EVENT, m, STALLED, T0 + pause.KNOCKOUT_RECOVERY_LIMIT_MS + 5_000);
    expect(pauses.outcomeOf(EVENT)).toBe('released_uncured');
    expect(pages('GameServer.knockout_recovery_pause_released_uncured')).toBe(0);
  });
});

/**
 * The real path. GameServer's own watchdog pass and its own discovery pass
 * (which holds the zombie sweep), the manager's own break, and real table
 * engines at their own pause gate. Only the database, the lease and the
 * dealing of cards are stood in for.
 */
describe('over the real watchdog and the real zombie sweep', () => {
  class RealEvent extends TournamentManagerBase {
    constructor(server: GameServer) {
      super(EVENT, server);
    }
    begin(cache: Record<string, unknown>, bustSince: number) {
      (this as any).lifecycleEpoch.begin();
      this.running = true;
      (this as any).tournamentCache = cache;
      this.bustAwaitingSinceMs = bustSince;
    }
    seat(tableId: string, engine: ServerTableEngine) {
      (this as any).tableEngines.set(tableId, engine);
    }
    protected override broadcast = (async () => true) as any;
    protected override startEliminationChecker(): void {}
    protected override async recalculateEliminatedPrizes(): Promise<boolean> {
      return true;
    }
  }
  const id = (kind: string, n: number) =>
    `${kind}0000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

  function databaseRow() {
    let row: Record<string, unknown> = {
      id: EVENT,
      status: 'RUNNING',
      current_level: 0,
      on_break: false,
      break_started_at: null,
      break_ends_at: null,
      level_started_at: new Date(T0).toISOString(),
    };
    vi.spyOn(supabase, 'from').mockImplementation(((table: string) => {
      let patch: Record<string, unknown> | undefined;
      const answer = () => {
        if (table !== 'tournaments') return { data: null, error: null };
        if (patch) row = { ...row, ...patch };
        return { data: { ...row }, error: null };
      };
      const q: any = new Proxy(
        {},
        {
          get: (_t, key) => {
            if (key === 'then') {
              const answered = Promise.resolve(answer());
              return answered.then.bind(answered);
            }
            if (key === 'update')
              return (value: Record<string, unknown>) => {
                patch = value;
                return q;
              };
            if (key === 'maybeSingle' || key === 'single') return async () => answer();
            return () => q;
          },
        }
      );
      return q;
    }) as any);
    return () => row;
  }

  it('no table of an event whose knockouts never record is rebuilt for being paused', async () => {
    vi.useFakeTimers({ now: T0 });
    vi.spyOn(eventDatabaseBulkhead, 'parkedFor').mockReturnValue(0);
    const row = databaseRow();
    const server = Object.create(GameServer.prototype) as any;
    const event = new RealEvent(server);
    const reaped: string[] = [];
    const table = (tableId: string, tournamentId: string | null) => {
      const engine = new ServerTableEngine(tableId) as any;
      engine.running = true;
      engine.isCurrentEngine = () => true;
      engine.handController = null;
      engine.dealThreshold = () => 2;
      engine.getEngineLeaseAuthority = () => ({
        scope: tournamentId ? 'tournament' : 'cash',
        verified: true,
        generation: 'g',
        tournamentId,
        proofDeadlineMonotonicMs: null,
      });
      engine.persistPresenceForRestart = async () => undefined;
      engine.fenceForEngineLeaseLoss = (reason: string) => {
        reaped.push(`${tableId}:${reason}`);
        engine.running = false;
      };
      engine.markProgress();
      return engine;
    };
    const eventTables = Array.from({ length: 12 }, (_, n) => table(id('e', n), EVENT));
    // The rest of the floor deals, so the event is under a third of the fleet
    // and the sweep's fleet-wide stand-down does not apply.
    const floor = Array.from({ length: 40 }, (_, n) => table(id('c', n), null));
    event.begin(
      {
        tournament_type: 'MTT',
        variant: 'mtt',
        format_contract: 'mtt-v2',
        synchronized_breaks: true,
        status: 'RUNNING',
        blind_structure: [
          { smallBlind: 100, bigBlind: 200, ante: 0, durationMinutes: 60 },
          { smallBlind: 200, bigBlind: 400, ante: 0, durationMinutes: 60 },
        ],
      },
      T0 - 11 * MIN
    );
    for (const engine of eventTables) event.seat(engine.tableId, engine);
    Object.assign(server, {
      running: true,
      lifecycleGeneration: 1,
      engineStartFailures: 0,
      engineStartBudget: 25,
      fleetWideZombieRefusals: 0,
      tableEngines: new Map([...eventTables, ...floor].map((e) => [e.tableId, e])),
      tournamentEngines: new Map([[EVENT, event]]),
      tournamentOwnedTables: new Set(eventTables.map((e) => e.tableId)),
      maintenanceBreak: { isHoldingTable: () => false },
      adjustEngineStartBudget: vi.fn(),
      sweepIdleCashTables: vi.fn(async () => {}),
      // Three hand-offs already spent in this hour: the budget is gone.
      tournamentWatchdogHandoffsAt: new Map([
        [EVENT, [T0 - 20 * MIN, T0 - 15 * MIN, T0 - 10 * MIN]],
      ]),
    });
    vi.spyOn(supabase, 'rpc').mockImplementation((async (name: string) => ({
      data:
        name === 'cash_tables_needing_engine'
          ? floor.map((e) => ({ table_id: e.tableId, player_count: 6, human_count: 0 }))
          : null,
      error: null,
    })) as any);
    // One turn of the discovery loop: its sleep at the end stops it.
    server.sleep = async () => {
      server.running = false;
    };

    let resumedAt: number | null = null;
    let pausedAt: number | null = null;
    const outcomes: string[] = [];
    for (let ms = 0; ms <= 25 * MIN; ms += 5_000) {
      vi.setSystemTime(T0 + ms);
      // A dealer that may deal does; one told to stop reaches its real gate.
      for (const engine of [...eventTables, ...floor]) {
        if (!engine.running) continue;
        if (!engine.isPausedByDesign()) engine.markProgress();
        else if (engine.handForHandResolve === null) void engine.awaitPauseGate();
      }
      server.escalateStuckTournamentTables(Date.now());
      server.running = true;
      await server.discoverCashTables();
      await vi.advanceTimersByTimeAsync(2_000);
      if (pausedAt === null && event.isOnBreak()) pausedAt = ms;
      if (pausedAt !== null && resumedAt === null && !event.isOnBreak()) resumedAt = ms;
      const outcome = server.knockoutRecoveryPauses?.outcomeOf(EVENT);
      if (outcome && outcomes.at(-1) !== outcome) outcomes.push(outcome);
    }

    expect(pausedAt).not.toBeNull();
    // What the first version did here: twelve tables rebuilt ten minutes in.
    expect(reaped).toEqual([]);
    expect(resumedAt).not.toBeNull();
    expect(resumedAt! - pausedAt!).toBeLessThan(GameServer.MAX_HEALTHY_PAUSE_MS);
    expect(outcomes).toEqual(['released_uncured']);
    expect(row().on_break).toBe(false);
    for (const engine of eventTables) {
      expect(engine.isPausedByDesign()).toBe(false);
      expect(engine.msPaused()).toBe(0);
    }
    const alerts = vi
      .mocked(raiseFinancialAlert)
      .mock.calls.filter(
        ([, source]) => source === 'GameServer.knockout_recovery_pause_did_not_cure'
      );
    expect(alerts).toHaveLength(1);
    expect(alerts[0][0]).toBe('critical');
  });
});
