/**
 * ONE FREE TIME BANK PER TOURNAMENT LEVEL (Dan 2026-12-06, binding):
 *   "SURE GIVE EACH PLAYER ONE TIME BANK PER LEVEL, (THEY DO NOT CARRY OVER)"
 *
 * Pinned here (behavioral — drives real TimeBankEngine & TournamentManagerBase):
 *  - every player at a tournament table gets one whole 20s bank per level;
 *  - it is spent before the player's own banks and costs them nothing;
 *  - it works for a player whose own pool is empty;
 *  - an unused one is REPLACED at the next level, never added to;
 *  - a player moved to another table of the same tournament does not collect
 *    a second one on the same level;
 *  - what is saved (paid uses) never includes it;
 *  - the per-street cap of 2 still holds;
 *  - TournamentManagerBase publishes Level 0 before launching tables and clears
 *    both the level registry and O(1) per-tournament spentLevelBanks on
 *    committed BAGGED stage end and terminal retirement, leaving other
 *    tournaments untouched;
 *  - stale spentLevelBanks entries absent from tournamentLevelRegistry for > 2h
 *    are pruned automatically while active tournaments remain intact.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  TimeBankEngine,
  SPENT_LEVEL_BANKS_STALE_TTL_MS,
  forgetTournamentSpentLevelBanks,
  pruneStaleSpentLevelBanks,
  type TimeBankEvent,
} from './TimeBankEngine.js';
import { PreciseActionTimer } from './PreciseActionTimer.js';
import {
  forgetTournamentLevel,
  publishTournamentLevel,
  tournamentLevelFor,
} from '../tournament/tournamentLevelRegistry.js';
import { TournamentLifecycleEpoch } from '../tournament/TournamentLifecycleEpoch.js';
import { setMaintenanceFrozen } from '../maintenance/freezeState.js';

let TournamentManagerBase: (typeof import('../tournament/TournamentManagerBase.js'))['TournamentManagerBase'];
let supabase: (typeof import('../services/supabase.js'))['supabase'];
let tableStateHub: (typeof import('../transport/TableStateHub.js'))['tableStateHub'];

const T1 = 't1';
const T2 = 't2';
const EVENT = 'tournament-1';
const FIXED_NOW = Date.UTC(2026, 11, 12, 12, 0, 0);
const noop = () => {};

function engine(events: TimeBankEvent[] = []) {
  return new TimeBankEngine(new PreciseActionTimer(), (e) => events.push(e));
}

beforeAll(async () => {
  process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'test-placeholder-key';
  ({ TournamentManagerBase } = await import('../tournament/TournamentManagerBase.js'));
  ({ supabase } = await import('../services/supabase.js'));
  ({ tableStateHub } = await import('../transport/TableStateHub.js'));
});

beforeEach(() => {
  setMaintenanceFrozen(false);
});

afterEach(() => {
  setMaintenanceFrozen(false);
  TimeBankEngine.resetLevelBankLedgerForTests();
  forgetTournamentLevel(EVENT);
  forgetTournamentLevel(`${EVENT}0`);
  forgetTournamentLevel('t-bagged');
  forgetTournamentLevel('t-other-live');
  forgetTournamentLevel('t-resume-lvl0');
  forgetTournamentLevel('t-terminal');
  vi.restoreAllMocks();
});

function installFakeSupabase(handlers: {
  tables?: Record<string, (filters: Record<string, unknown>) => unknown>;
  rpc?: Record<string, (args: any) => unknown>;
}) {
  vi.spyOn(supabase, 'from').mockImplementation(((name: string) => {
    const filters: Record<string, unknown> = {};
    const answer = async () =>
      (await handlers.tables?.[name]?.(filters)) ?? { data: null, error: null };
    const chain: any = new Proxy(
      {},
      {
        get(_target, prop) {
          if (typeof prop === 'symbol') return undefined;
          if (prop === 'then')
            return (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
              answer().then(resolve, reject);
          if (prop === 'maybeSingle') return () => answer();
          return (...args: unknown[]) => {
            if (['eq', 'in', 'gt', 'is', 'lt'].includes(String(prop))) {
              filters[String(args[0])] = args[1];
            }
            return chain;
          };
        },
      }
    );
    return chain;
  }) as never);
  vi.spyOn(
    supabase as unknown as { rpc: (n: string, a: any) => Promise<any> },
    'rpc'
  ).mockImplementation((async (name: string, args: any) => {
    const handler = handlers.rpc?.[name];
    if (!handler) return { data: null, error: { message: `unexpected rpc ${name}` } };
    return handler(args);
  }) as never);
}

function makeManager(tournamentId: string, overrides: Record<string, unknown> = {}) {
  const epoch = new TournamentLifecycleEpoch();
  const mgr: any = Object.assign(Object.create(TournamentManagerBase.prototype), {
    tournamentId,
    tournamentLeaseGeneration: 'lease-gen-1',
    tournamentLeaseProofDeadlineMonotonicMs: Number.MAX_SAFE_INTEGER,
    lifecycleEpoch: epoch,
    lifecycleTimeouts: new Set(),
    lifecycleJobs: new Set(),
    tableEngineRecoveryAttempts: new Map(),
    tableEngines: new Map(),
    running: true,
    onBreak: false,
    addOnBreakActive: false,
    handForHandActive: false,
    isProcessingEliminations: false,
    blindTimer: null,
    blindStartTimer: null,
    pendingBlindTransition: null,
    blindClockTerminalCommitted: false,
    blindClockNeedsThawResync: false,
    multiDayPlan: null,
    stageEndPause: null,
    stageBagInFlight: false,
    stageBagCommitted: false,
    stageBagHeldReason: null,
    stageBagRedrives: 0,
    stageThawUnsubscribe: null,
    stageBagFrozenRetryUsed: false,
    stageBagAskAgainWhenSettled: false,
    stageResumeInProgress: false,
    currentLevel: 0,
    lastObservedHandCompletedAtMs: FIXED_NOW,
    blindTimerStartedAt: FIXED_NOW - 600_000,
    stalledLevelHoldAnnouncedFor: new Set(),
    broadcast: vi.fn(async () => true),
    stop: vi.fn(() => Promise.resolve()),
    standDownForDatabaseFence: vi.fn(),
    armTournamentLeaseExpiryTimer: vi.fn(),
    ...overrides,
  });
  const lifecycle = epoch.begin();
  return { mgr, lifecycle };
}

describe('one free time bank per tournament level', () => {
  it('gives a player with no banks of their own one whole bank, free', () => {
    const events: TimeBankEvent[] = [];
    const tbe = engine(events);
    tbe.initializePlayer(T1, 'u', { remainingSeconds: 0, usesRemaining: 0 });
    expect(tbe.hasTimeBank(T1, 'u')).toBe(false);

    tbe.applyLevelBank(T1, EVENT, 3, ['u']);
    expect(tbe.hasTimeBank(T1, 'u')).toBe(true);
    expect(tbe.getUsesRemaining(T1, 'u')).toBe(1);
    expect(tbe.getPaidUsesRemaining(T1, 'u')).toBe(0);

    expect(tbe.tryActivate(T1, 'u', noop)).toBe('activated');
    expect(tbe.getPlayerBank(T1, 'u')!.currentUseSeconds).toBe(20);
    tbe.playerActed(T1, 'u');

    const stopped = events.find((e) => e.type === 'TIME_BANK_STOPPED')!;
    expect(stopped.fromLevelBank).toBe(true);
    expect(tbe.getRemainingSeconds(T1, 'u')).toBe(0);
    expect(tbe.getUsesRemaining(T1, 'u')).toBe(0);
    expect(tbe.tryActivate(T1, 'u', noop)).toBe('depleted');
  });

  it("is spent before the player's own banks and leaves them untouched", () => {
    const tbe = engine();
    tbe.initializePlayer(T1, 'u', { remainingSeconds: 40, usesRemaining: 2 });
    tbe.applyLevelBank(T1, EVENT, 1, ['u']);
    expect(tbe.getUsesRemaining(T1, 'u')).toBe(3);

    tbe.activate(T1, 'u', noop);
    tbe.playerActed(T1, 'u');
    expect(tbe.getRemainingSeconds(T1, 'u')).toBe(40);
    expect(tbe.getPaidUsesRemaining(T1, 'u')).toBe(2);

    tbe.activate(T1, 'u', noop);
    tbe.playerActed(T1, 'u');
    expect(tbe.getRemainingSeconds(T1, 'u')).toBe(20);
    expect(tbe.getPaidUsesRemaining(T1, 'u')).toBe(1);
  });

  it("an expiring free bank does not drain the player's own pool either", () => {
    const events: TimeBankEvent[] = [];
    const timer = new PreciseActionTimer();
    const tbe = new TimeBankEngine(timer, (e) => events.push(e));
    tbe.initializePlayer(T1, 'u', { remainingSeconds: 40, usesRemaining: 2 });
    tbe.applyLevelBank(T1, EVENT, 1, ['u']);
    tbe.activate(T1, 'u', noop);
    // Fire the countdown's expiry directly.
    (tbe as unknown as { onTimeBankExpired: (t: string, p: string) => void }).onTimeBankExpired(
      T1,
      'u'
    );
    expect(tbe.getRemainingSeconds(T1, 'u')).toBe(40);
    expect(events.find((e) => e.type === 'TIME_BANK_EXPIRED')?.fromLevelBank).toBe(true);
    timer.cancelTimer(T1, 'timebank:u');
  });

  it('does not carry over: an unused bank is replaced at the next level, not added to', () => {
    const tbe = engine();
    tbe.initializePlayer(T1, 'u', { remainingSeconds: 0, usesRemaining: 0 });
    tbe.applyLevelBank(T1, EVENT, 1, ['u']);
    tbe.applyLevelBank(T1, EVENT, 2, ['u']);
    expect(tbe.getUsesRemaining(T1, 'u')).toBe(1);
  });

  it('a spent bank comes back at the next level, and not before', () => {
    const tbe = engine();
    tbe.initializePlayer(T1, 'u', { remainingSeconds: 0, usesRemaining: 0 });
    tbe.applyLevelBank(T1, EVENT, 1, ['u']);
    tbe.activate(T1, 'u', noop);
    tbe.playerActed(T1, 'u');
    tbe.applyLevelBank(T1, EVENT, 1, ['u']);
    expect(tbe.hasTimeBank(T1, 'u')).toBe(false);
    tbe.applyLevelBank(T1, EVENT, 2, ['u']);
    expect(tbe.hasTimeBank(T1, 'u')).toBe(true);
  });

  it('a player moved to another table does not collect a second one on the same level', () => {
    const tbe1 = engine();
    const tbe2 = engine();
    tbe1.initializePlayer(T1, 'u', { remainingSeconds: 0, usesRemaining: 0 });
    tbe1.applyLevelBank(T1, EVENT, 4, ['u']);
    tbe1.activate(T1, 'u', noop);
    tbe1.playerActed(T1, 'u');

    tbe2.initializePlayer(T2, 'u', { remainingSeconds: 0, usesRemaining: 0 });
    tbe2.applyLevelBank(T2, EVENT, 4, ['u']);
    expect(tbe2.hasTimeBank(T2, 'u')).toBe(false);
    tbe2.applyLevelBank(T2, EVENT, 5, ['u']);
    expect(tbe2.hasTimeBank(T2, 'u')).toBe(true);
  });

  it('can be armed early like any bank, and still respects two per street', () => {
    const tbe = engine();
    tbe.initializePlayer(T1, 'u', { remainingSeconds: 40, usesRemaining: 2 });
    tbe.applyLevelBank(T1, EVENT, 1, ['u']);
    expect(tbe.arm(T1, 'u')).toBe(true);
    tbe.disarm(T1, 'u');
    for (let i = 0; i < 2; i++) {
      expect(tbe.activate(T1, 'u', noop)).toBe(true);
      tbe.playerActed(T1, 'u');
    }
    expect(tbe.tryActivate(T1, 'u', noop)).toBe('street_limit');
  });

  it('a cash table never gets one', () => {
    const tbe = engine();
    tbe.initializePlayer(T1, 'u', { remainingSeconds: 0, usesRemaining: 0 });
    tbe.applyLevelBank(T1, '', 1, ['u']);
    expect(tbe.hasTimeBank(T1, 'u')).toBe(false);
  });

  it('forgets spent level-bank ledger entries in O(1) for only the specified tournament', () => {
    const tbe = engine();
    const otherEvent = `${EVENT}0`;
    tbe.initializePlayer(T1, 'u1', { remainingSeconds: 0, usesRemaining: 0 });
    tbe.initializePlayer(T1, 'u2', { remainingSeconds: 0, usesRemaining: 0 });
    tbe.initializePlayer(T2, 'u1', { remainingSeconds: 0, usesRemaining: 0 });

    tbe.applyLevelBank(T1, EVENT, 0, ['u1', 'u2']);
    tbe.activate(T1, 'u1', noop);
    tbe.playerActed(T1, 'u1');
    tbe.activate(T1, 'u2', noop);
    tbe.playerActed(T1, 'u2');

    tbe.applyLevelBank(T2, otherEvent, 0, ['u1']);
    tbe.activate(T2, 'u1', noop);
    tbe.playerActed(T2, 'u1');

    expect(forgetTournamentSpentLevelBanks('')).toBe(0);
    expect(forgetTournamentSpentLevelBanks(EVENT)).toBe(2);
    expect(forgetTournamentSpentLevelBanks(EVENT)).toBe(0);

    const fresh1 = engine();
    fresh1.initializePlayer(T1, 'u1', { remainingSeconds: 0, usesRemaining: 0 });
    fresh1.applyLevelBank(T1, EVENT, 0, ['u1']);
    expect(fresh1.hasTimeBank(T1, 'u1')).toBe(true);

    // Prefix-similar tournament id is completely untouched.
    const fresh2 = engine();
    fresh2.initializePlayer(T2, 'u1', { remainingSeconds: 0, usesRemaining: 0 });
    fresh2.applyLevelBank(T2, otherEvent, 0, ['u1']);
    expect(fresh2.hasTimeBank(T2, 'u1')).toBe(false);
    expect(forgetTournamentSpentLevelBanks(otherEvent)).toBe(1);
  });

  it('prunes spentLevelBanks entries absent from tournamentLevelRegistry for > 2h while keeping active tournaments', () => {
    let now = FIXED_NOW;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    const activeEvent = 't-other-live';
    const staleEvent = EVENT;

    publishTournamentLevel(activeEvent, 2);
    publishTournamentLevel(staleEvent, 2);

    const tbe = engine();
    tbe.initializePlayer(T1, 'u-active', { remainingSeconds: 0, usesRemaining: 0 });
    tbe.initializePlayer(T2, 'u-stale', { remainingSeconds: 0, usesRemaining: 0 });
    tbe.applyLevelBank(T1, activeEvent, 2, ['u-active']);
    tbe.activate(T1, 'u-active', noop);
    tbe.playerActed(T1, 'u-active');

    tbe.applyLevelBank(T2, staleEvent, 2, ['u-stale']);
    tbe.activate(T2, 'u-stale', noop);
    tbe.playerActed(T2, 'u-stale');

    // Stale tournament leaves the registry (e.g. lease handoff / stop) while active stays registered.
    forgetTournamentLevel(staleEvent);

    // Exactly at 2h boundary: not yet stale.
    now += SPENT_LEVEL_BANKS_STALE_TTL_MS;
    expect(pruneStaleSpentLevelBanks(now)).toBe(0);
    const checkBefore = engine();
    checkBefore.initializePlayer(T2, 'u-stale', { remainingSeconds: 0, usesRemaining: 0 });
    checkBefore.applyLevelBank(T2, staleEvent, 2, ['u-stale']);
    expect(checkBefore.hasTimeBank(T2, 'u-stale')).toBe(false);

    // Advance > 2h past last touch: stale tournament is pruned, active tournament survives.
    now += SPENT_LEVEL_BANKS_STALE_TTL_MS + 1;
    expect(pruneStaleSpentLevelBanks(now)).toBe(1);
    expect(forgetTournamentSpentLevelBanks(staleEvent)).toBe(0);

    // Active tournament's ledger is still intact.
    const checkActive = engine();
    checkActive.initializePlayer(T1, 'u-active', { remainingSeconds: 0, usesRemaining: 0 });
    checkActive.applyLevelBank(T1, activeEvent, 2, ['u-active']);
    expect(checkActive.hasTimeBank(T1, 'u-active')).toBe(false);
    expect(forgetTournamentSpentLevelBanks(activeEvent)).toBe(1);
  });

  it('TournamentManagerBase clears tournamentLevelRegistry and spentLevelBanks on committed BAGGED stage end without touching other tournaments', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(FIXED_NOW);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(tableStateHub, 'emitEvent').mockImplementation(() => {});

    const baggedId = 't-bagged';
    const otherId = 't-other-live';
    publishTournamentLevel(baggedId, 3);
    publishTournamentLevel(otherId, 3);

    const tbe = engine();
    tbe.initializePlayer(T1, 'p1', { remainingSeconds: 0, usesRemaining: 0 });
    tbe.initializePlayer(T1, 'p2', { remainingSeconds: 0, usesRemaining: 0 });
    tbe.initializePlayer(T2, 'p-other', { remainingSeconds: 0, usesRemaining: 0 });
    tbe.applyLevelBank(T1, baggedId, 3, ['p1', 'p2']);
    tbe.activate(T1, 'p1', noop);
    tbe.playerActed(T1, 'p1');
    tbe.activate(T1, 'p2', noop);
    tbe.playerActed(T1, 'p2');
    tbe.applyLevelBank(T2, otherId, 3, ['p-other']);
    tbe.activate(T2, 'p-other', noop);
    tbe.playerActed(T2, 'p-other');

    installFakeSupabase({
      tables: {
        tables: () => ({
          data: [{ id: 'tbl-1', status: 'running', is_deleted: false }],
          error: null,
        }),
        hand_atomic_commits: () => ({ data: { hand_number: 12 }, error: null }),
      },
      rpc: {
        fn_bag_tournament_stage: () => ({
          data: {
            ok: true,
            players: 18,
            total_chips: 180_000,
            next_stage_no: 2,
            next_stage_start_utc: '2026-12-13T18:00:00.000Z',
            time_zone: 'America/Chicago',
          },
          error: null,
        }),
      },
    });

    const { mgr, lifecycle } = makeManager(baggedId);
    await mgr.attemptStageBag(lifecycle, 1);

    expect(mgr.stageBagCommitted).toBe(true);
    expect(tournamentLevelFor(baggedId)).toBeNull();
    // Spent ledger for the bagged tournament was cleared in O(1).
    expect(forgetTournamentSpentLevelBanks(baggedId)).toBe(0);

    // Other live tournament is completely untouched.
    expect(tournamentLevelFor(otherId)).toBe(3);
    const verifyOther = engine();
    verifyOther.initializePlayer(T2, 'p-other', { remainingSeconds: 0, usesRemaining: 0 });
    verifyOther.applyLevelBank(T2, otherId, 3, ['p-other']);
    expect(verifyOther.hasTimeBank(T2, 'p-other')).toBe(false);
    expect(forgetTournamentSpentLevelBanks(otherId)).toBe(1);
  });

  it('TournamentManagerBase publishes Level 0 before resuming table engines and cleans up on terminal retirement', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(FIXED_NOW);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(tableStateHub, 'emitEvent').mockImplementation(() => {});

    const resumeId = 't-resume-lvl0';
    let levelObservedWhenTableBuilt: number | null = null;
    const stopSentinel = new Error('stop_after_level_check');

    installFakeSupabase({
      tables: {
        tournaments: () => ({
          data: {
            id: resumeId,
            club_id: 'club-1',
            status: 'RUNNING',
            current_level: 0,
            tournament_type: 'MTT',
            format_contract: 'mtt-v1',
            variant: 'freezeout',
            blind_structure: [{ smallBlind: 25, bigBlind: 50, ante: 0, durationMinutes: 10 }],
            prize_pool_finalized: false,
            on_break: false,
          },
          error: null,
        }),
        tables: () => ({
          data: [
            {
              id: 'tbl-resume-1',
              first_button_seat: null,
              small_blind: 25,
              big_blind: 50,
              ante: 0,
              stakes: '25/50',
            },
          ],
          error: null,
        }),
      },
    });

    const { mgr, lifecycle } = makeManager(resumeId, {
      continueOriginalTerminalRequest: vi.fn(async () => false),
      readTournamentClub: vi.fn(async () => undefined),
      loadMultiDayPlan: vi.fn(async () => undefined),
      rearmStageEndPauseFromPlan: vi.fn(),
      decideAbandonedGenerations: vi.fn(async () => false),
      adoptAbandonedRetirementCustody: vi.fn(async () => undefined),
      createManagedTableEngine: vi.fn(() => {
        levelObservedWhenTableBuilt = tournamentLevelFor(resumeId);
        throw stopSentinel;
      }),
    });

    await mgr.resumeLifecycle(lifecycle);
    expect(levelObservedWhenTableBuilt).toBe(0);
    expect(tournamentLevelFor(resumeId)).toBe(0);

    // Spend a Level-0 bank and verify terminal retirement forgets both registry & spent ledger.
    const tbe = engine();
    tbe.initializePlayer(T1, 'u-term', { remainingSeconds: 0, usesRemaining: 0 });
    tbe.applyLevelBank(T1, resumeId, 0, ['u-term']);
    tbe.activate(T1, 'u-term', noop);
    tbe.playerActed(T1, 'u-term');

    mgr.retireBlindClockAfterCommittedTerminal();
    expect(tournamentLevelFor(resumeId)).toBeNull();
    expect(forgetTournamentSpentLevelBanks(resumeId)).toBe(0);
  });
});
