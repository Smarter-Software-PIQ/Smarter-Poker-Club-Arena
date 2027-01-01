/**
 * LAW: HOURLY CLOSE PHASE ATTRIBUTION, TOURNAMENT RESUME/POST-COMMIT HIGH PRIORITY,
 *      AND DEPARTED TOURNAMENT FREEZE-SIGNAL SETTLEMENT (2026-12-31)
 *
 * Registry: docs/laws.d/hourly-close-phase-and-tournament-resume-priority.md
 *
 * Hardens four root causes from the 2026-12-30 / 2026-12-31 live incidents:
 *   1. `UNINTENDED DELAY BETWEEN HANDS` (`NLH 1/2 Classic` a43de46f, alert 466578):
 *      - Deterministic SQLSTATE class-23 refusals on `fn_cash_hourly_table_close`
 *        (e.g. `23514` `ca_promo_unlock_is_paid_for`) rolled back the entire transaction
 *        under the locked operation receipt, yet `passHourlyCashBoundary` treated them
 *        as unknown transport outcomes and paused dealing for 3,000 ms on every hand.
 *      - Furthermore, `passOperatorFloorBoundary` piggybacked `passHourlyCashBoundary`,
 *        and the dealing loop unconditionally overwrote the loop phase with
 *        `'operator_floor_hold'`, misattributing hourly-close holds to Operator Floor Hold
 *        and overwriting `'hourly_cash_close'` on actual closes.
 *   2. `GameServer.tournament_orphan_claim_exhausted` (Nightly 35K 8dc7e413, alert 466256):
 *      - `TournamentManagerBase.start()` ran under `runWithEventDbPriority('high', ...)`,
 *        whereas `resume()`, `resumeStage()`, `recoverMixedF06Custody()`, and
 *        `prepareF06SuccessorAdmission()` ran at default (`normal`) bulkhead priority,
 *        queueing behind 200+ parked calls of the dead generation until the 20 s lease
 *        proof expired and tore down the lease across 5 consecutive orphan claims.
 *   3. `fn_ca_post_commit_lag_watch` / `PokerSettlementBlocked` / `post_commit_obligations_pending`:
 *      - `handProjection.ts` ran its receipt-readback fallback at `'high'` bulkhead
 *        priority, while the actual post-commit obligation RPCs and predecessor scan
 *        ran at default (`normal`) priority behind lower-priority table reads.
 *   4. `TOURNAMENT IS FROZEN` sibling cleanup:
 *      - `TournamentFreezeSignals.settleRunningBoard` immediately forgets any tracked
 *        handoffs or bust waits once a tournament leaves the `RUNNING` board and holds
 *        no live manager (covering cancellations and operator aborts as well as finishes).
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  classifyEventDbPriority,
  EVENT_DB_HIGH_PRIORITY_RPCS,
  eventDbAdmissionPriority,
} from '../services/supabase/eventDatabaseBulkhead.js';
import { TournamentFreezeSignals } from './tournamentFreezeSignals.js';

const REPO_ROOT = resolve(__dirname, '../../..');
const readRepo = (rel: string) => readFileSync(resolve(REPO_ROOT, rel), 'utf8');

describe('tournament resume/post-commit high EventDatabaseBulkhead priority and freeze-signal board settlement', () => {
  it('1. TournamentManager resume, resumeStage, recoverMixedF06Custody, and prepareF06SuccessorAdmission all execute at high EventDatabaseBulkhead priority', () => {
    const base = readRepo('server/src/tournament/TournamentManagerBase.ts');
    const manager = readRepo('server/src/tournament/TournamentManager.ts');
    const drained = readRepo('server/src/tournament/drainedF06Custody.ts');

    expect(base).toContain(
      "const operation = runWithEventDbPriority('high', () => this.startLifecycle(lifecycle));"
    );
    expect(base).toContain(
      "const operation = runWithEventDbPriority('high', () => this.resumeLifecycle(lifecycle));"
    );
    expect(base).toContain(
      "const operation = runWithEventDbPriority('high', () => this.resumeStageLifecycle(lifecycle));"
    );
    expect(manager).toMatch(
      /recoverMixedF06Custody[\s\S]{0,6000}?this\.trackLifecycleJob\(\s*runWithEventDbPriority\('high',\s*async\s*\(\)\s*=>/
    );
    expect(drained).toMatch(
      /runWithTournamentDataAuthority\(\{\s*tournamentId,\s*leaseGeneration\s*\},\s*\(\)\s*=>\s*runWithEventDbPriority\('high',\s*\(\)\s*=>\s*resumeRetainedHandSubmission\(/
    );
  });

  it('3. handProjection runs post-commit obligation RPCs and predecessor scans at high EventDatabaseBulkhead priority', () => {
    const projection = readRepo('server/src/services/supabase/handProjection.ts');

    expect(projection).toMatch(
      /const callPostCommitObligationsOnly = \(targetId: string\) =>\s*runWithEventDbPriority\('high',\s*\(\)\s*=>\s*speakPostCommitContract\(\s*supabase\.rpc\('fn_ca_process_hand_post_commit_obligations'/
    );
    expect(projection).toMatch(
      /runWithEventDbPriority\('high',\s*\(\)\s*=>\s*speakPostCommitContract\(\s*supabase\.rpc\('fn_ca_hand_post_commit_with_f06_receipt'/
    );
    expect(projection).toMatch(
      /const \{ data: earlier, error: earlierError \} = await runWithEventDbPriority\('high',\s*\(\)\s*=>\s*supabase\s*\.from\('hand_atomic_commits'\)/
    );
  });

  it('4. TournamentFreezeSignals.settleRunningBoard immediately clears departed/cancelled tournaments while keeping still-running or live-managed ones', () => {
    const signals = new TournamentFreezeSignals();
    const mgrCancelled = {};
    const mgrRunning = {};
    const mgrUnlistedButLive = {};

    signals.noteWatchdogHandoff('t-cancelled', 'stuck_table', 1_000);
    signals.noteWatchdogHandoff('t-cancelled', 'manager_rebuilt', 2_000);
    signals.observeBustStage(
      't-cancelled',
      mgrCancelled,
      { msBustWaiting: 120_000, msSweepInFlight: 10_000 },
      false,
      10_000
    );

    signals.noteWatchdogHandoff('t-running', 'stuck_table', 2_000);
    signals.observeBustStage(
      't-running',
      mgrRunning,
      { msBustWaiting: 150_000, msSweepInFlight: 5_000 },
      false,
      10_000
    );

    signals.observeBustStage(
      't-live-only',
      mgrUnlistedButLive,
      { msBustWaiting: 90_000, msSweepInFlight: 0 },
      false,
      10_000
    );

    expect(signals.witnessedUnrecordedBustMs('t-cancelled', 15_000)).toBeGreaterThan(0);
    expect(signals.handoffsInWindow('t-cancelled', 15_000)).toBe(2);

    // Board read shows only t-running is RUNNING, while t-live-only still has a live manager
    signals.settleRunningBoard([{ id: 't-running' }], (id) => id === 't-live-only');

    expect(signals.witnessedUnrecordedBustMs('t-cancelled', 15_000)).toBe(0);
    expect(signals.unrecordedBustMs('t-cancelled', 15_000)).toBe(0);
    expect(signals.handoffsInWindow('t-cancelled', 15_000)).toBe(0);

    expect(signals.witnessedUnrecordedBustMs('t-running', 15_000)).toBeGreaterThan(0);
    expect(signals.handoffsInWindow('t-running', 15_000)).toBe(1);
    expect(signals.witnessedUnrecordedBustMs('t-live-only', 15_000)).toBeGreaterThan(0);

    const server = readRepo('server/src/GameServer.ts');
    expect(server).toContain('tournamentFreezeSignals.settleRunningBoard(running,');
    expect(server).toContain('m.hasCommittedCancellation?.() !== true');
  });

  it('5. elevates F06 20-second custody admission and non-discovery table-break RPCs to high priority while elevating change-lane bust/bounty doors via runEliminationSweep high scope', () => {
    const requiredHighRpcs = [
      'fn_f06_assert_drained_manager_custody',
      'fn_f06_prepare_mixed_manager_custody',
      'fn_f06_admit_mixed_manager_custody',
      'fn_f06_dispose_dead_origin_originals',
      'fn_f06_find_mixed_manager_custody',
      'fn_f06_mixed_custody_intent',
      'fn_f06_complete_mixed_manager_custody',
      'fn_f06_abort_abandoned_generation',
      'fn_bounty_obligation_has_complete_marker',
      'fn_ca_bounty_only_pko_final_two',
      'fn_f06_admit_parked_movement',
      'fn_close_empty_tournament_table',
      'fn_f06_break_state',
      'fn_f06_close_break',
      'fn_f06_claim_custody',
      'fn_f06_ack_cleanup',
      'fn_f06_amend_attempt',
      'fn_f06_table_state',
      'fn_f06_continue_no_start_last_table',
      'fn_f06_withdraw_unplaceable_park',
      'fn_f06_withdraw_unproven_movement_park',
    ];
    for (const rpc of requiredHighRpcs) {
      expect(EVENT_DB_HIGH_PRIORITY_RPCS.has(rpc), `${rpc} must be high priority`).toBe(true);
      expect(classifyEventDbPriority(`https://example.supabase.co/rest/v1/rpc/${rpc}`)).toBe(
        'high'
      );
    }

    // Background break discovery stays normal by default; change-lane bust/bounty doors
    // stay normal outside a table-wait scope and elevate to high under active bust recording.
    expect(
      classifyEventDbPriority('https://example.supabase.co/rest/v1/rpc/fn_f06_discover_breaks')
    ).toBe('normal');
    for (const laneRpc of [
      'fn_eliminate_tournament_player_atomic',
      'fn_claim_tournament_bounty_elimination',
      'fn_collect_bounty',
      'fn_collect_bounty_obligation',
    ]) {
      const url = `https://example.supabase.co/rest/v1/rpc/${laneRpc}`;
      expect(eventDbAdmissionPriority(url, undefined), `${laneRpc} default`).toBe('normal');
      expect(eventDbAdmissionPriority(url, 'high'), `${laneRpc} high scope`).toBe('high');
    }

    const drained = readRepo('server/src/tournament/drainedF06Custody.ts');
    const mixed = readRepo('server/src/tournament/mixedF06Custody.ts');
    const breakRpc = readRepo('server/src/tournament/tournamentTableBreakRpc.ts');
    const eliminations = readRepo('server/src/tournament/TournamentManagerEliminations.ts');

    expect(drained).toMatch(
      /runWithEventDbPriority\('high',\s*\(\)\s*=>\s*supabase\.rpc\('fn_f06_assert_drained_manager_custody'/
    );
    expect(mixed).toContain("supabase.rpc('fn_f06_admit_mixed_manager_custody'");
    expect(mixed).toContain("runWithEventDbPriority('high'");
    expect(breakRpc).toContain(
      "name === 'fn_f06_discover_breaks' ? call() : runWithEventDbPriority('high', call)"
    );
    expect(breakRpc).toContain('async () => await supabase.rpc(name, parameters)');
    expect(eliminations).toContain(
      "const bustBatchOutcome = await runWithEventDbPriority('high', async () => {"
    );
    expect(eliminations).toContain(
      'const eliminated = await this.eliminatePlayer(bustedOrdered[i].user_id, place);'
    );
  });

  it('6. prevents post-break bust progress from rewinding wait.since backward and clears freeze clocks on satellite, deal, and cancellation endings', () => {
    const signals = new TournamentFreezeSignals();
    const mgr = {};

    // Bust A at t=0 (wait.since=0, reporterSince=0)
    signals.observeBustStage(
      't-break',
      mgr,
      { msBustWaiting: 10_000, msSweepInFlight: 0 },
      false,
      10_000
    );
    expect(signals.witnessedUnrecordedBustMs('t-break', 60_000)).toBe(60_000);

    // 5-minute break from t=60_000 to t=360_000 shifts wait.since forward by +300_000 (wait.since=300_000)
    signals.observeBustStage(
      't-break',
      mgr,
      { msBustWaiting: 60_000, msSweepInFlight: 0 },
      false,
      60_000
    );
    signals.observeBustStage(
      't-break',
      mgr,
      { msBustWaiting: 360_000, msSweepInFlight: 0 },
      true,
      360_000
    );
    expect(signals.witnessedUnrecordedBustMs('t-break', 360_000)).toBe(60_000);

    // Break ends at t=360_000; Bust A is recorded and Bust B (from t=30_000, reporterSince=30_000) is now oldest.
    // Without Math.max(wait.since, reporterSince), wait.since rewound from 300_000 to 30_000 (330s false freeze!).
    signals.observeBustStage(
      't-break',
      mgr,
      { msBustWaiting: 330_000, msSweepInFlight: 1_000 },
      false,
      360_000
    );
    expect(signals.witnessedUnrecordedBustMs('t-break', 360_000)).toBe(60_000);

    const eliminations = readRepo('server/src/tournament/TournamentManagerEliminations.ts');
    const base = readRepo('server/src/tournament/TournamentManagerBase.ts');
    expect(eliminations).toMatch(
      /cleanupCommittedSatellite\([\s\S]{0,300}?this\.noteFinishCommitted\(\);\s*this\.committedSatelliteReceipt = receipt;/
    );
    expect(eliminations).toMatch(
      /cleanupCommittedSatelliteQualifiers\([\s\S]{0,300}?this\.noteFinishCommitted\(\);\s*this\.committedSatelliteQualifierReceipt = receipt;/
    );
    expect(eliminations).toMatch(
      /settleFinalTableDeal\([\s\S]{0,300}?this\.noteFinishCommitted\(\);\s*this\.committedFinalTableDealReceipt = receipt;/
    );
    expect(base).toMatch(
      /noteCancellationCommitted\(\): void \{\s*this\.cancellationCommitted = true;\s*this\.bustAwaitingSinceMs = 0;\s*this\.knockoutWaits\?\.clear\(\);\s*\}/
    );
  });

  it('7. attributes adoptMovedPresence and its 5s retry sleep separately from apply_arrival_sitout_intents and wires waitAtOperatorFloorBoundary in start_wait_for_players', () => {
    const dealing = readRepo('server/src/engine/ServerTableEngineDealing.ts');
    const base = readRepo('server/src/engine/ServerTableEngineBase.ts');
    const instruments = readRepo('server/src/observability/engineInstruments.ts');

    expect(instruments).toContain("'adopt_moved_presence'");
    expect(dealing).toMatch(
      /this\.setLoopPhase\('adopt_moved_presence'\);\s*if \(!\(await this\.adoptMovedPresence\(\)\)\) \{[\s\S]{0,180}?this\.setLoopPhase\('adopt_moved_presence_backoff'\);\s*await this\.sleep\(5000\);/
    );
    expect(base).toContain('await this.waitAtOperatorFloorBoundary();');
  });
});
