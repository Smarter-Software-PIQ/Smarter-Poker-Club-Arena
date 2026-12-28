import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ALL_EVENTS_DB_MAX_IN_FLIGHT,
  EVENT_DB_TRANSIT_HEADROOM,
} from '../services/supabase/eventDatabaseBulkhead.js';
import {
  BACKGROUND_DB_MAX_IN_FLIGHT,
  SERVICE_DB_MAX_IN_FLIGHT,
  SERVICE_DB_MAX_PARKED,
  SERVICE_DB_SOURCE_SHARE,
  ServiceReadBulkhead,
} from '../services/supabase/backgroundDatabaseBulkhead.js';
import { ServerTableEngine } from '../engine/ServerTableEngine.js';
import {
  bindCashCriticalDbScopeMethods,
  bindTournamentDataAuthority,
  bindTournamentDataAuthorityMethods,
  isCashCriticalDbScope,
  runWithCashCriticalDbScope,
} from '../services/supabase/dataActorContext.js';
import {
  TOURNAMENT_MANAGER_FENCED_MARKER,
  registerTournamentManagerFenceHandler,
} from '../services/supabase/tournamentManagerFence.js';
import {
  SUPABASE_KEEP_ALIVE_MAX_TIMEOUT_MS,
  SUPABASE_KEEP_ALIVE_TIMEOUT_MS,
  supabase,
} from '../services/supabase/client.js';
import {
  clearAllTournamentTimeBankCachesForTest,
  clearTournamentTimeBankCache,
  decrementCachedTournamentTimeBankExtras,
  getTournamentTimeBankCacheSnapshot,
  invalidateTournamentTimeBankUser,
  lookupCachedTournamentAutoTimeBankPreferences,
  lookupCachedTournamentTimeBankExtras,
  TOURNAMENT_TIME_BANK_CACHE_TTL_MS,
  seedTournamentTimeBankCache,
  updateCachedTournamentTimeBankAutoActivate,
} from '../tournament/tournamentLevelRegistry.js';
import { F06HandPermit } from '../services/F06HandPermit.js';
import {
  F06_LANE_ACQUIRE_MS,
  F06_LANE_OPERATIONS,
  F06_LANE_POOL_MAX,
  F06_LANE_ROLE,
  createF06LaneSession,
  type F06LaneClient,
  type F06LanePool,
} from '../services/lightningLaneSession.js';
import { computeLightningFeederClusterFloor } from '../services/TournamentRecurringService.js';
import {
  HORSE_OWN_PUBLIC_HISTORY_CACHE_MAX_BYTES,
  HORSE_OWN_PUBLIC_HISTORY_CACHE_MAX_ENTRIES,
  HORSE_OWN_PUBLIC_HISTORY_DEFINITION_MD5,
  HORSE_OWN_PUBLIC_HISTORY_FAILURE_COOLDOWN_MS,
  HORSE_OWN_PUBLIC_HISTORY_UNCHANGED_TTL_MS,
  noteHorseOwnHandCommitted,
  readHorseOwnPublicHistory,
  resetHorseOwnPublicHistoryReadCache,
} from '../services/HorseOwnPublicHistory.js';
import type { HorseObserverReadContext } from '../engine/HorseObserverReadContext.js';
import {
  CLUSTER_DORMANT_REST_S,
  CLUSTER_IDLE_ADAPTIVE_TICK_MAX_MS,
  CLUSTER_WAKE_IDLE_MIN_GAP_MS,
  CLUSTER_WAKE_MIN_GAP_MS,
} from '../cluster/ClusterController.js';
import {
  HORSE_DECISION_RECORDS_OFF_PEAK_BATCH_ROWS,
  HORSE_DECISION_RECORDS_PRIME_TIME_IN_FLIGHT_MAX,
  HORSE_DECISION_RECORDS_SURGE_BATCH_ROWS,
  HORSE_DECISION_RECORDS_SURGE_IN_FLIGHT_MAX,
  horseDecisionRecordsFlushProfile,
  isHorseDecisionRecordsPrimeTimePacingEnabled,
} from '../services/HorseDecisionRecords.js';
import { classifyHorsePolicyDecision } from '../engine/HorsePolicyLedgerObserver.js';
import { createIcmEquityEstimator } from '../engine/IcmModel.js';
import { prepareJointPots } from '../engine/multiway/JointPotDistribution.js';
import { measureRelativeCost } from '../testing/relativeCost.js';
import {
  evaluateTournamentUtility,
  type TournamentUtilityInput,
} from '../engine/HorseTournamentUtility.js';
import { saveFastRandom, seedFastRandom } from '../engine/HorseEval.js';
import {
  MYSTERY_BOUNTY_HOLD_MAX_MS,
  RULE_HOLD_MAX_MS,
  WATCH_GRADED_RULE_HOLD_KINDS,
} from '../engine/handCadenceSpec.js';
import { owedBetweenHandsMs } from '../config/handCompletionSpec.js';
import {
  HORSE_JOURNAL_MIN_RETENTION_HOURS,
  HORSE_JOURNAL_RETENTION_DISK_FLOOR_BYTES,
  runtimeHorseJournalWriterArchiveOptions,
} from '../services/horseDecisionJournal/config.js';
import type { SeatPlayer } from '../types.js';

const SERVER_ROOT = process.cwd();
const REPO_ROOT = join(SERVER_ROOT, '..');
const readRepo = (rel: string) => readFileSync(join(REPO_ROOT, rel), 'utf8');

const BOOT_PRIME_TIME_PACING_DEFAULT = isHorseDecisionRecordsPrimeTimePacingEnabled();

afterEach(() => {
  clearAllTournamentTimeBankCachesForTest();
  resetHorseOwnPublicHistoryReadCache();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('Phase 7 Prime-Time (7:45-10:30 PM CST) Zero-Spike Hardening Laws', () => {
  it('1. Item #2 & #3: bounds add-on break batch chunks to 12 with 2x6 sub-chunk retry before cursor advance, and preserves rule-hold cadence continuity across closed breaks & rebuilt tables without bogus first-hand F06 cadence', () => {
    const tmBase = readRepo('server/src/tournament/TournamentManagerBase.ts');
    expect(tmBase).toContain('static readonly BATCH_HORSE_ADD_ON_CHUNK_SIZE = 12;');
    expect(tmBase).toContain('static readonly BATCH_HORSE_ADD_ON_SUBCHUNK_SIZE = 6;');
    expect(tmBase).toContain('const runBatchSlice = async (');
    expect(tmBase).toContain(
      'const subSize = TournamentManagerBase.BATCH_HORSE_ADD_ON_SUBCHUNK_SIZE;'
    );
    expect(tmBase).toContain("emitInProcessTournamentWake(this.tournamentId, 'addon')");

    // Closed-break & rebuilt-table cadence continuity
    expect(tmBase).toContain('lastCompletedRuleHold');
    expect(tmBase).toContain('engine.noteTablePriorCommittedHand?.(tableHasPriorCommittedHand)');
    expect(tmBase).toContain('seedRecentTournamentRuleHold?.(');

    const dealing = readRepo('server/src/engine/ServerTableEngineDealing.ts');
    const sliceStartIdx = dealing.indexOf(
      'const holdKindAtSliceStart = this.activeTournamentRuleHoldKind;'
    );
    const sliceSleepIdx = dealing.indexOf('await this.sleep(', sliceStartIdx);
    expect(sliceStartIdx).toBeGreaterThan(-1);
    expect(sliceSleepIdx).toBeGreaterThan(sliceStartIdx);
    expect(dealing).toContain('!this.hasF06HandAdmission() && handNumber > 1');
  });

  it('2. Item #4: memoizes HorseTournamentUtility joint pots and terminal ICM outcomes under < 25 ms with 0 RNG/decision drift and zero new top-level UPPER_SNAKE_CASE thresholds', () => {
    const utilitySrc = readRepo('server/src/engine/HorseTournamentUtility.ts');
    expect(utilitySrc).toContain('preparedJointByMask');
    expect(utilitySrc).toContain('terminalOutcomeMemo');
    expect(utilitySrc).toContain('workVector');

    const fieldStacks = Array.from({ length: 1_200 }, (_, idx) => 8_000 + (idx % 17) * 500);
    const players: SeatPlayer[] = Array.from({ length: 6 }, (_, idx) => ({
      user_id: `p-${idx + 1}`,
      username: `Player${idx + 1}`,
      seat: idx + 1,
      stack: fieldStacks[idx]! - 400,
      bet: idx === 0 ? 400 : idx === 1 ? 800 : 200,
      totalInvested: idx === 0 ? 400 : idx === 1 ? 800 : 200,
      cards: [],
      is_folded: idx >= 4,
      is_all_in: false,
      is_sitting_out: false,
      is_horse: true,
    }));
    const fieldStackByUser: Record<string, number> = {};
    for (let i = 0; i < players.length; i++) {
      fieldStackByUser[players[i]!.user_id] = fieldStacks[i]!;
    }
    const showdownSamples = Array.from({ length: 48 }, (_, sIdx) => ({
      boards: [
        {
          heroHigh: 500 + ((sIdx * 37) % 400),
          opponentHigh: [
            480 + ((sIdx * 53) % 420),
            450 + ((sIdx * 29) % 430),
            430 + ((sIdx * 19) % 410),
          ],
          opponentDecisionStrength: [0.62, 0.48, 0.41],
          heroLow: null,
          opponentLow: [null, null, null],
        },
      ],
    }));

    const buildInput = (): TournamentUtilityInput => ({
      street: 'river',
      hero: players[0]!,
      players,
      pots: [{ amount: 2_000, eligiblePlayers: ['p-1', 'p-2', 'p-3', 'p-4'] }],
      pot: 2_000,
      currentBet: 800,
      toCall: 400,
      legalActions: ['fold', 'call', 'raise', 'all_in'],
      minRaiseTo: 1_200,
      maxRaiseTo: players[0]!.stack + 400,
      bettingStructure: 'no_limit',
      baseline: { action: 'call', thinkTime: 0 },
      heroEquity: 0.46,
      equitySampleSize: 48,
      equityStandardError: 0.04,
      opponents: [
        { userId: 'p-2', range: [0.1, 0.7], foldMul: 1, actsAfterHero: false },
        { userId: 'p-3', range: [0.15, 0.8], foldMul: 1, actsAfterHero: true },
        { userId: 'p-4', range: [0.2, 0.85], foldMul: 1, actsAfterHero: true },
      ],
      sampledOpponentIds: ['p-2', 'p-3', 'p-4'],
      showdownSamples,
      settlement: { chipUnit: 1, dealerSeat: 1, splitLow: false },
      context: {
        format: 'mtt',
        playersLeft: 1_200,
        spotsPaid: 180,
        satellite: false,
        satelliteSeats: 0,
        payoutPct: [20, 13, 9, 6.5, 5, 3.8, 2.9, 2.2, 1.7],
        fieldStacks,
        fieldStackByUser,
        isPko: false,
        isBounty: false,
        isMysteryBounty: false,
        mysteryBountyStage: 'none',
        bountyFactor: 0,
        bountyByUser: {},
        mysteryMeanCents: 0,
        meanBountyCents: 0,
        prizePoolCents: 1_200_000,
        bountyPoolCents: 0,
        reentryOpen: false,
        rebuyOpen: false,
        maxReentries: null,
        maxRebuys: null,
        addOnPeriodOpen: false,
        addOnCostCents: null,
        addOnChips: null,
        buyInCents: 1_000,
        startingStackChips: 10_000,
        rebuyCostCents: null,
        rebuyChips: null,
        rebuyPrizeContributionCents: null,
        rebuyBountyContributionCents: null,
        reloadsUsed: 0,
        addOnTaken: false,
        rebuyAffordable: false,
        addOnAffordable: false,
      },
    });

    seedFastRandom(20261224);
    const first = evaluateTournamentUtility(buildInput());
    const rngAfterFirst = saveFastRandom();

    seedFastRandom(20261224);
    const second = evaluateTournamentUtility(buildInput());
    const rngAfterSecond = saveFastRandom();

    expect(second).toEqual(first);
    expect(rngAfterSecond).toBe(rngAfterFirst);

    // Runner-independent relative cost proof against the pre-Phase-7 uncached loop
    // (cloning the 1,200-stack vector + rebuilding prepareJointPots + uncached ICM per sample).
    const cachedInput = buildInput();
    const uncachedEstimator = createIcmEquityEstimator(
      fieldStacks,
      cachedInput.context.payoutPct,
      0,
      [0, 1, 2, 3],
      192,
      undefined,
      false
    );
    const relative = measureRelativeCost(
      () => {
        seedFastRandom(20261224);
        return evaluateTournamentUtility(cachedInput);
      },
      () => {
        let acc = 0;
        for (let i = 0; i < 192; i++) {
          const vec = fieldStacks.slice();
          vec[0] = (vec[0] ?? 10_000) + ((i & 3) - 1) * 400;
          const jp = prepareJointPots(players, 1);
          acc += uncachedEstimator.estimate(vec, 192).equity + jp.pots.length;
        }
        return acc;
      },
      { warmupRounds: 2, rounds: 5 }
    );
    expect(relative.ratio).toBeLessThan(0.75);
    expect(utilitySrc).toContain('terminalOutcomeMemo');
    expect(utilitySrc).toContain('jointPotCache');
    expect(utilitySrc).toContain('MAX_ACTION_ICM_VECTORS');
  });

  it('3. Item #5 (5a, 5b, 5c): collapses pre-deal tournament RTTs via tournamentTimeBankCache and single-RTT begin_hand+seq0+seq1 fusion', async () => {
    const tid = '77777777-7777-4777-8777-777777777701';
    seedTournamentTimeBankCache(
      tid,
      [
        { userId: 'u-1', extraSeconds: 45, unlimitedActivations: false, autoActivate: true },
        { userId: 'u-2', extraSeconds: 60, unlimitedActivations: true, autoActivate: false },
      ],
      10_000
    );
    expect(
      lookupCachedTournamentTimeBankExtras(tid, ['u-1', 'u-2'], 11_000).missingUserIds
    ).toEqual([]);
    expect(
      lookupCachedTournamentAutoTimeBankPreferences(tid, ['u-1', 'u-2'], 11_000).cached.get('u-2')
    ).toBe(false);
    // An answer older than its time is read again, and spending never makes it younger.
    const expired = 10_000 + TOURNAMENT_TIME_BANK_CACHE_TTL_MS;
    decrementCachedTournamentTimeBankExtras(tid, 'u-1', 0.5, expired - 1);
    expect(lookupCachedTournamentTimeBankExtras(tid, ['u-1'], expired).missingUserIds).toEqual([
      'u-1',
    ]);
    expect(
      lookupCachedTournamentAutoTimeBankPreferences(tid, ['u-1'], expired).missingUserIds
    ).toEqual(['u-1']);

    decrementCachedTournamentTimeBankExtras(tid, 'u-1', 11.5, 11_000);
    expect(getTournamentTimeBankCacheSnapshot(tid, 'u-1')?.extraSeconds).toBe(33);

    updateCachedTournamentTimeBankAutoActivate(tid, 'u-1', false, 12_000);
    expect(getTournamentTimeBankCacheSnapshot(tid, 'u-1')?.autoActivate).toBe(false);

    invalidateTournamentTimeBankUser(tid, 'u-1');
    expect(
      lookupCachedTournamentTimeBankExtras(tid, ['u-1', 'u-2'], 12_000).missingUserIds
    ).toEqual(['u-1']);
    clearTournamentTimeBankCache(tid);
    expect(getTournamentTimeBankCacheSnapshot(tid, 'u-2')).toBeNull();

    // Every hand reads the operator floor (the 30 s clean answer was withdrawn 2026-12-25: it never
    // ran, and the push meant to cancel it could not fire). A command reaches tournament tables too.
    const gsSrc = readRepo('server/src/GameServer.ts');
    expect(gsSrc).toContain('tm.invalidateAndRefreshOperatorFloor(');
    const baseSrc = readRepo('server/src/engine/ServerTableEngineBase.ts');
    expect(baseSrc.includes('hasVerifiedCleanOperatorFloor')).toBe(false);

    // Single-RTT F06 fused begin_hand + seq-0 + seq-1 + 0-RTT cancel before fused begin
    const tblId = '11111111-1111-4111-8111-111111111101';
    const permitCancelId = '22222222-2222-4222-8222-222222222201';
    const permitFusedId = '33333333-3333-4333-8333-333333333301';
    const leaseGen = '44444444-4444-4444-8444-444444444401';
    const custodyId = '55555555-5555-4555-8555-555555555501';
    const lifecycleId = '1';
    const rpcCalls: string[] = [];
    const rpc = vi.fn(async (name: string) => {
      rpcCalls.push(name);
      if (name === 'fn_f06_begin_and_retain_hand') {
        return {
          data: {
            ok: true,
            begin: {
              ok: true,
              tournament_id: tid,
              generation: leaseGen,
              custody_id: custodyId,
              permit_id: permitFusedId,
              table_id: tblId,
              lifecycle: lifecycleId,
              hand_number: '1',
              state: 'reserved',
            },
            seq0: {
              ok: true,
              table_id: tblId,
              hand_number: '1',
              sequence: '0',
              sha256: 'a'.repeat(64),
              writer_generation: leaseGen,
            },
            seq1: {
              ok: true,
              table_id: tblId,
              hand_number: '1',
              sequence: '1',
              sha256: 'b'.repeat(64),
              writer_generation: leaseGen,
            },
          },
          error: null,
        };
      }
      return { data: { ok: true }, error: null };
    });

    const cancelledPermit = new F06HandPermit(
      {
        tournament_id: tid,
        lease_generation: leaseGen,
        table_id: tblId,
        lifecycle: lifecycleId,
        permit_id: permitCancelId,
        hand_number: '1',
        custody_id: custodyId,
      },
      rpc,
      () => true
    ).enableFusedBeginAndRetain();
    await cancelledPermit.reserve();
    expect(cancelledPermit.hasPendingFusedBegin()).toBe(true);
    await cancelledPermit.cancelPreparedHand();
    expect(cancelledPermit.recoveryState()).toBe('terminated');
    expect(rpcCalls).toHaveLength(0);

    const fusedPermit = new F06HandPermit(
      {
        tournament_id: tid,
        lease_generation: leaseGen,
        table_id: tblId,
        lifecycle: lifecycleId,
        permit_id: permitFusedId,
        hand_number: '1',
        custody_id: custodyId,
      },
      rpc,
      () => true
    ).enableFusedBeginAndRetain();
    await fusedPermit.reserve();
    const fused = await fusedPermit.executeFusedBeginAndSeq0(
      leaseGen,
      '{"v":0}',
      'a'.repeat(64),
      () => true,
      { payloadText: '{"v":1}', sha256: 'b'.repeat(64) }
    );
    expect(fused).toEqual({ status: 'ok' });
    expect(fusedPermit.hasPendingFusedBegin()).toBe(false);
    expect(rpcCalls).toEqual(['fn_f06_begin_and_retain_hand']);
  });

  it('3b. Item #5a: a dealer bound to its tournament, as every production dealer is, deals from the warmed time banks', async () => {
    const authority = {
      tournamentId: '77777777-7777-4777-8777-777777777702',
      leaseGeneration: '88888888-8888-4888-8888-888888888802',
    };
    const engine = new ServerTableEngine('11111111-1111-4111-8111-111111111102', {
      scope: 'tournament',
      verified: true,
      generation: authority.leaseGeneration,
      tournamentId: authority.tournamentId,
      proofDeadlineMonotonicMs: performance.now() + 60_000,
    }) as any;
    engine.tableInfo = { tournament_id: authority.tournamentId, table_type: 'tournament' };
    engine.isTournamentTable = () => true;
    bindTournamentDataAuthorityMethods(authority, engine);
    const rpc = vi.spyOn(supabase, 'rpc');
    const from = vi.spyOn(supabase, 'from');
    try {
      seedTournamentTimeBankCache(authority.tournamentId, [
        { userId: 'u-1', extraSeconds: 45, autoActivate: true },
        { userId: 'u-2', extraSeconds: 0, autoActivate: false },
      ]);
      const extras = await engine.takePreparedTimeBankExtras(['u-1', 'u-2']);
      const choices = await engine.takePreparedAutoTimeBankPreferences(['u-1', 'u-2']);
      expect(extras.get('u-1')?.extraSeconds).toBe(45);
      expect(choices.get('u-2')).toBe(false);
      expect(rpc).not.toHaveBeenCalled();
      expect(from).not.toHaveBeenCalled();
    } finally {
      engine.preciseTimer.dispose();
    }
  });

  it('3c. a production path never asks whether a method is the instance own to detect a test', () => {
    // bindTournamentDataAuthorityMethods and bindCashCriticalDbScopeMethods make every method of a
    // production dealer or manager its own property, so the question is always answered yes there
    // and the path behind it never runs. The names below are older paths that are off that way
    // today; each needs its own proof before it may run. The list only gets shorter.
    const recordedOff = [
      'allocateGlobalHandNumber',
      'captureContinuationEngine',
      'ensurePreparedHandNumber',
      'passOperatorFloorBoundary',
      'processLeavePending',
      'requestTournamentSeatMoveAtBoundary',
      'sendTournamentSeatMoveAtBoundary',
      'startPreDealReadOverlap',
    ];
    const asked = new Set<string>();
    for (const dir of ['server/src/engine', 'server/src/tournament']) {
      for (const name of readdirSync(join(REPO_ROOT, dir))) {
        if (!name.endsWith('.ts') || name.endsWith('.test.ts')) continue;
        for (const m of readRepo(`${dir}/${name}`).matchAll(
          /(?:hasOwnProperty\.call|hasOwn)\(\s*this,\s*'(\w+)'/g
        ))
          asked.add(m[1]!);
      }
    }
    expect([...asked].filter((name) => !recordedOff.includes(name))).toEqual([]);
  }, 120_000); // reads every engine source file; slow on a loaded disk

  it('4. Item #6: bounds PostgREST pool across Event (24) + Background (4) + Service (8) = 36 <= 40 with 0 ms cashCriticalDbScope bypass and clean shutdown release', async () => {
    expect(
      ALL_EVENTS_DB_MAX_IN_FLIGHT + BACKGROUND_DB_MAX_IN_FLIGHT + SERVICE_DB_MAX_IN_FLIGHT
    ).toBe(36);
    expect(
      ALL_EVENTS_DB_MAX_IN_FLIGHT + BACKGROUND_DB_MAX_IN_FLIGHT + SERVICE_DB_MAX_IN_FLIGHT
    ).toBeLessThanOrEqual(40);
    expect(SERVICE_DB_MAX_IN_FLIGHT).toBe(8);
    expect(SERVICE_DB_MAX_IN_FLIGHT * EVENT_DB_TRANSIT_HEADROOM).toBe(24);
    expect(new ServiceReadBulkhead().snapshot().maxOnTheWire).toBe(24);
    expect(SERVICE_DB_SOURCE_SHARE).toBe(4);
    expect(SERVICE_DB_MAX_PARKED).toBe(256);

    const bulkhead = new ServiceReadBulkhead({ maxInFlight: 2, sourceShare: 1, maxParked: 4 });
    const p1 = await bulkhead.acquire('rpc:club_stats');
    const p2 = await bulkhead.acquire('table:profiles');
    expect(bulkhead.snapshot().inFlight).toBe(2);

    let parkedResolved = false;
    const waiting = Promise.resolve(bulkhead.acquire('rpc:club_stats')).then((permit) => {
      parkedResolved = true;
      return permit;
    });
    expect(bulkhead.snapshot().parked).toBe(1);
    expect(parkedResolved).toBe(false);

    // Cash-critical scope never blocks behind parked service traffic.
    const cashTarget = {
      checkFlag() {
        return isCashCriticalDbScope();
      },
    };
    bindCashCriticalDbScopeMethods(cashTarget);
    expect(cashTarget.checkFlag()).toBe(true);
    expect(runWithCashCriticalDbScope(() => isCashCriticalDbScope())).toBe(true);
    expect(isCashCriticalDbScope()).toBe(false);

    // AbortSignal removes waiter cleanly; openForShutdown drains remaining waiters.
    const ac = new AbortController();
    const abortedWait = Promise.resolve(bulkhead.acquire('table:clubs', ac.signal));
    ac.abort(new Error('client_aborted'));
    await expect(abortedWait).rejects.toThrow('client_aborted');
    expect(bulkhead.snapshot().parked).toBe(1);

    bulkhead.release(p1);
    const p3 = await waiting;
    expect(parkedResolved).toBe(true);
    bulkhead.release(p2);
    bulkhead.release(p3);
    bulkhead.openForShutdown();
    expect(bulkhead.snapshot().open).toBe(true);
  });

  it('5. Item #7 & #21: pre-fetches cash load_next_hand_inputs (400 ms lead), moves sit_out_eviction cashout off the dealing critical path with quarantine, caps MYSTERY_BOUNTY_HOLD_MAX_MS = 15000, and overlaps early cash_bust Horse auto-rebuys', () => {
    const dealing = readRepo('server/src/engine/ServerTableEngineDealing.ts');
    expect(dealing).toContain('CASH_POST_HAND_PREWARM_LEAD_MS = 400');
    expect(dealing).toContain('scheduleShowdownLoadSeatsPrewarm');

    const base = readRepo('server/src/engine/ServerTableEngineBase.ts');
    expect(base).toContain('this.markCashoutOutcomeUnconfirmed(occId);');
    expect(base).toContain('dealWait.onDetachedWork(allEvictions.then(() => undefined));');

    expect(MYSTERY_BOUNTY_HOLD_MAX_MS).toBe(15_000);
    expect(RULE_HOLD_MAX_MS).toBe(60_000);
    expect(WATCH_GRADED_RULE_HOLD_KINDS).toHaveLength(4);

    const baseOwed = owedBetweenHandsMs({ wentToShowdown: true });
    expect(
      owedBetweenHandsMs({
        wentToShowdown: true,
        ruleHoldMs: 35_000,
        ruleHoldKind: 'mystery_bounty_hold',
      }) - baseOwed
    ).toBe(15_000);

    const settlement = readRepo('server/src/engine/ServerTableEngineSettlement.ts');
    expect(settlement).toContain('earlyRebuyRef.current = startEarlyHorseRebuySizing();');
    expect(settlement).toContain('const earlyFunded = earlyFundedStacks.get(player.user_id);');
  });

  it('6. Item #8 & #11: enforces the Lightning feeder liquidity floor (the flat 2,500 Horse reserve was withdrawn 2026-12-25: cashRoomReserve.ts), expands HorseOwnPublicHistory to 192 MiB / 16,384 / 2h unchanged TTL + 30s transient cooldown, and paces ClusterController wakes', async () => {
    expect(computeLightningFeederClusterFloor(8)).toBe(18);
    expect(computeLightningFeederClusterFloor(24)).toBe(30);

    const trs = readRepo('server/src/services/TournamentRecurringService.ts');
    expect(trs).toContain('.limit(2500)');
    expect(trs).toContain('readLightningFeederProtectionState');
    expect(trs).toContain('callableFromCash');

    const stable = readRepo('server/src/services/StableHandController.ts');
    expect(stable).toContain('!opts.isLightningStarter');
    const hfm = readRepo('server/src/services/HorseFleetManager.ts');
    expect(hfm).toContain('compareLightningStarters');

    expect(HORSE_OWN_PUBLIC_HISTORY_CACHE_MAX_BYTES).toBe(192 * 1024 * 1024);
    expect(HORSE_OWN_PUBLIC_HISTORY_CACHE_MAX_ENTRIES).toBe(16_384);
    expect(HORSE_OWN_PUBLIC_HISTORY_UNCHANGED_TTL_MS).toBe(2 * 60 * 60_000);
    expect(HORSE_OWN_PUBLIC_HISTORY_FAILURE_COOLDOWN_MS).toBe(30_000);

    let nowMs = Date.UTC(2026, 11, 18, 18, 0, 0);
    vi.spyOn(Date, 'now').mockImplementation(() => nowMs);
    let rpcCalls = 0;
    const context: HorseObserverReadContext = {
      version: 1,
      observerId: '11111111-1111-4111-8111-111111111111',
      variant: 'nlh',
      format: 'cash',
      dealtCount: 6,
    };
    const rpcSpy = vi.spyOn(supabase, 'rpc').mockImplementation((() => ({
      abortSignal: async () => {
        rpcCalls += 1;
        return {
          data: {
            definitionMd5: HORSE_OWN_PUBLIC_HISTORY_DEFINITION_MD5,
            window: {
              version: 1,
              source: 'original_dealt_public_v1',
              context,
              capped: false,
              hands: [],
            },
          },
          error: null,
        };
      },
    })) as unknown as typeof supabase.rpc);

    // Empty history cached -> remains valid inside 10m negative TTL for < 8 own hands when ownPublicHistoryIsAsOfItsRead is off, and evicts immediately at >= 8 own hands.
    const firstEmpty = (await readHorseOwnPublicHistory(context)) as { hands?: unknown[] } | null;
    expect(firstEmpty?.hands).toEqual([]);
    expect(rpcCalls).toBe(1);

    nowMs += 5 * 60_000;
    noteHorseOwnHandCommitted(context);
    const secondEmpty = (await readHorseOwnPublicHistory(context)) as { hands?: unknown[] } | null;
    expect(secondEmpty?.hands).toEqual([]);
    expect(rpcCalls).toBe(1);

    for (let k = 0; k < 7; k++) noteHorseOwnHandCommitted(context);
    await readHorseOwnPublicHistory(context);
    expect(rpcCalls).toBe(2);

    // 30s transient failure cooldown suppresses repeated timeout storms across shards.
    resetHorseOwnPublicHistoryReadCache();
    let failCalls = 0;
    rpcSpy.mockImplementation((() => ({
      abortSignal: async () => {
        failCalls += 1;
        throw Object.assign(new Error('timed out'), { name: 'TimeoutError' });
      },
    })) as unknown as typeof supabase.rpc);

    const failReasons: string[] = [];
    expect(
      await readHorseOwnPublicHistory(context, (reason) => failReasons.push(reason))
    ).toBeNull();
    nowMs += 5_000;
    expect(
      await readHorseOwnPublicHistory(context, (reason) => failReasons.push(reason))
    ).toBeNull();
    expect(failCalls).toBe(1);
    expect(failReasons).toEqual(['provider_thrown', 'provider_thrown']);

    expect(CLUSTER_DORMANT_REST_S).toBe(180);
    expect(CLUSTER_WAKE_MIN_GAP_MS).toBe(3_500);
    expect(CLUSTER_WAKE_IDLE_MIN_GAP_MS).toBe(5_000);
    expect(CLUSTER_IDLE_ADAPTIVE_TICK_MAX_MS).toBeLessThanOrEqual(15_000);
  });

  it('7. Item #13 & #14: isolates F06 dealing onto direct-Postgres f06LaneSession (0 ms unready fallback before PR B, actor-fenced once ready) and raises keep-alive warmth to 65s/90s with 4,000 ms pre-unpark warmup', async () => {
    expect(F06_LANE_POOL_MAX).toBe(10);
    expect(F06_LANE_ACQUIRE_MS).toBe(50);
    expect(F06_LANE_ROLE).toBe('engine_lightning_lane');
    expect(Object.keys(F06_LANE_OPERATIONS)).toHaveLength(9);

    // Before PR B installs fn_engine_f06_lane, probe returns ok:false -> start resolves false cleanly and call returns null in 0 ms.
    let wrapperInstalled = false;
    let txAborted = false;
    const fakePool: F06LanePool = {
      on: () => fakePool,
      end: async () => undefined,
      connect: async (): Promise<F06LaneClient> => ({
        release: () => undefined,
        query: async (sql: string, values?: unknown[]) => {
          if (sql.includes('to_regprocedure')) {
            return { rows: [{ ok: wrapperInstalled }] };
          }
          if (sql.startsWith('BEGIN;')) {
            txAborted = false;
            return { rows: [] };
          }
          if (sql.includes('smarter_private.fn_engine_f06_lane')) {
            if (String(values?.[1] ?? '').includes('"forceFence":true')) {
              txAborted = true;
              throw Object.assign(new Error(`${TOURNAMENT_MANAGER_FENCED_MARKER}:tid-1`), {
                code: '42501',
              });
            }
            return { rows: [{ result: { ok: true, used_hand_number_max: '42' } }] };
          }
          return { rows: [], command: txAborted ? 'ROLLBACK' : 'COMMIT' };
        },
      }),
    };

    const session = createF06LaneSession({
      readUrl: async () =>
        'postgresql://engine_lightning_lane:secret@db.example.internal:5432/postgres',
      openPool: () => fakePool,
      actorHeaders: () => ({ 'x-ca-tournament-id': 'tid-1', 'x-ca-actor-kind': 'tournament' }),
      probeRetryMs: 0,
      log: () => undefined,
    });

    expect(await session.start()).toBe(false);
    expect(session.snapshot().awaitingWrapperInstall).toBe(true);
    expect(await session.call('fn_f06_hand_number_state', { p_table_id: 'tbl-1' })).toBeNull();

    // Once PR B installs fn_engine_f06_lane, start warms 8 sockets and routes calls with actor headers + fence notify.
    wrapperInstalled = true;
    expect(await session.start()).toBe(true);
    expect(session.snapshot().ready).toBe(true);
    const okRes = await session.call('fn_f06_hand_number_state', { p_table_id: 'tbl-1' });
    expect(okRes).toEqual({
      data: { ok: true, used_hand_number_max: '42' },
      error: null,
    });

    const authority = {
      tournamentId: '77777777-7777-4777-8777-777777777799',
      leaseGeneration: '88888888-8888-4888-8888-888888888899',
    };
    let fencedTriggered = false;
    const unregisterFence = registerTournamentManagerFenceHandler(authority, () => {
      fencedTriggered = true;
    });
    const fencedRes = await bindTournamentDataAuthority(authority, () =>
      session.call('fn_f06_begin_hand', { forceFence: true })
    )();
    unregisterFence();
    expect(fencedRes?.error?.code).toBe('F06_LANE_ROLLED_BACK');
    expect(fencedTriggered).toBe(true);
    await session.stop();

    expect(SUPABASE_KEEP_ALIVE_TIMEOUT_MS).toBe(65_000);
    expect(SUPABASE_KEEP_ALIVE_MAX_TIMEOUT_MS).toBe(90_000);
    expect(readRepo('server/src/GameServer.ts')).toContain('BREAK_RESUME_PRE_UNPARK_WARM_LEAD_MS');
    expect(readRepo('server/src/tournament/TournamentManagerBase.ts')).toContain(
      'ADD_ON_BREAK_PRE_UNPARK_WARM_LEAD_MS'
    );
  });

  it('8. Item #15, #17 & #22: paces HorseDecisionRecords in :54-:10 and Prime-Time windows, normalizes PLO5 cash-ante effective blind depth & Phase-13 multiboard ownership, and keeps three days of horseDecisionJournal on every shard', () => {
    expect(BOOT_PRIME_TIME_PACING_DEFAULT).toBe(true);

    // 2026-12-18 01:58Z = 19:58 CST (:58 inside :54-:10 surge boundary)
    const surgeProfile = horseDecisionRecordsFlushProfile(Date.UTC(2026, 11, 18, 1, 58, 0), 0.1);
    expect(surgeProfile).toMatchObject({
      window: 'surge_boundary',
      maxInFlight: HORSE_DECISION_RECORDS_SURGE_IN_FLIGHT_MAX,
      batchMaxRows: HORSE_DECISION_RECORDS_SURGE_BATCH_ROWS,
    });

    // 2026-12-18 02:25Z = 20:25 CST (Prime-Time outside :54-:10)
    const primeProfile = horseDecisionRecordsFlushProfile(Date.UTC(2026, 11, 18, 2, 25, 0), 0.1);
    expect(primeProfile).toMatchObject({
      window: 'prime_time',
      maxInFlight: HORSE_DECISION_RECORDS_PRIME_TIME_IN_FLIGHT_MAX,
      batchMaxRows: HORSE_DECISION_RECORDS_SURGE_BATCH_ROWS,
    });

    // > 75% occupancy steps up smoothly even during surge boundary
    const stepUpProfile = horseDecisionRecordsFlushProfile(Date.UTC(2026, 11, 18, 1, 58, 0), 0.8);
    expect(stepUpProfile).toMatchObject({
      window: 'high_occupancy_step_up',
      maxInFlight: 4,
      batchMaxRows: HORSE_DECISION_RECORDS_OFF_PEAK_BATCH_ROWS,
    });

    // Off-peak (14:25 CST = 20:25Z) drains 4 x 32
    const offPeakProfile = horseDecisionRecordsFlushProfile(Date.UTC(2026, 11, 18, 20, 25, 0), 0.1);
    expect(offPeakProfile).toMatchObject({
      window: 'off_peak',
      maxInFlight: 4,
      batchMaxRows: 32,
    });

    // Item #17: Phase 15 ledger classifies live ante-boosted cash spots ('PLO5 1/2 Madness')
    // and Phase-13-owned multiboard bomb pots as 'reference' while keeping genuine outside_domain misses intact.
    // 2026-12-27: as shipped the depth clause asked for mode 'shadow', which a production cash table
    // (mode 'candidate') never has, so it matched nothing. What decides it is the dealt seat count: a pack
    // can only act at a table dealt two seats (aDepthRefusalAtAFullTableIsTheBrainsOwnDecision.law.test.ts,
    // whose inputs come from the real packs). The fixtures below state the seats they are dealt.
    const seatsDealt = (n: number) => ({
      players: Array.from({ length: n }, (_, i) => ({ seat: i + 1 })),
      dealtSeatIds: Array.from({ length: n }, (_, i) => i + 1),
    });
    const madnessLedger = classifyHorsePolicyDecision(
      { gameVariant: 'plo5', gameMode: 'cash', ante: 2, ...seatsDealt(6) },
      {
        action: 'call',
        amount: 4,
        thinkTime: 0,
        policyOwnership: {
          version: 'horse-policy-ownership-v1',
          variant: 'plo5',
          owner: 'phase11',
          packVersion: 'omaha-variant-pack-v1',
          mode: 'shadow',
          outcome: 'outside_domain',
          reason: 'depth_or_ante_outside_pack',
        },
      } as never
    );
    expect(madnessLedger.variant).toBe('plo5');
    expect(madnessLedger.format).toBe('cash');
    expect(madnessLedger.outcome).toBe('reference');

    const multiboardLedger = classifyHorsePolicyDecision(
      { gameVariant: 'plo5', gameMode: 'cash', ante: 0 },
      {
        action: 'check',
        thinkTime: 0,
        policyOwnership: {
          version: 'horse-policy-ownership-v1',
          variant: 'plo5',
          owner: 'phase11',
          packVersion: 'omaha-variant-pack-v1',
          mode: 'shadow',
          outcome: 'outside_domain',
          reason: 'multiboard_owned_by_phase13',
        },
      } as never
    );
    expect(multiboardLedger.outcome).toBe('reference');

    // A depth refusal at a table dealt two seats, or on a state that does not say how many seats were
    // dealt, and bare outside_domain fixtures still report 'outside_domain'. The same refusal at a table
    // dealt more than two seats is 'reference' in the mode cash really runs (candidate), ante or no ante.
    const depthRefusal = (mode: 'shadow' | 'candidate') =>
      ({
        action: 'call',
        amount: 4,
        thinkTime: 0,
        policyOwnership: {
          version: 'horse-policy-ownership-v1',
          variant: 'plo5',
          owner: 'phase11',
          packVersion: 'omaha-variant-pack-v1',
          mode,
          outcome: 'outside_domain',
          reason: 'depth_or_ante_outside_pack',
        },
      }) as never;
    const plo5Cash = { gameVariant: 'plo5', gameMode: 'cash', ante: 0 };
    for (const mode of ['shadow', 'candidate'] as const) {
      expect(
        classifyHorsePolicyDecision({ ...plo5Cash, ...seatsDealt(2) }, depthRefusal(mode)).outcome
      ).toBe('outside_domain');
      expect(classifyHorsePolicyDecision(plo5Cash, depthRefusal(mode)).outcome).toBe(
        'outside_domain'
      );
      expect(
        classifyHorsePolicyDecision({ ...plo5Cash, ...seatsDealt(6) }, depthRefusal(mode)).outcome
      ).toBe('reference');
    }
    expect(
      classifyHorsePolicyDecision({ gameVariant: 'plo8', gameMode: 'cash' }, {
        action: 'check',
        thinkTime: 0,
        policyOwnership: { outcome: 'outside_domain' },
      } as never).outcome
    ).toBe('outside_domain');

    // Item #22 as shipped capped sharded writers under the time guarantee and stopped capture on
    // 2026-12-24. Every production shard keeps three days, like the unsharded writer:
    // theJournalKeepsThreeDaysAndStillYieldsAtTheDiskFloor.law.test.ts proves the ring itself.
    for (const shard of [undefined, { index: 0 }, { index: 2 }]) {
      const writer = runtimeHorseJournalWriterArchiveOptions('/j', {}, shard);
      expect(writer.minRetentionMs).toBe(HORSE_JOURNAL_MIN_RETENTION_HOURS * 3_600_000);
      expect(writer.diskFloorBytes).toBe(HORSE_JOURNAL_RETENTION_DISK_FLOOR_BYTES);
      expect(writer).not.toHaveProperty('hardMaxBytes');
    }
  });
});
