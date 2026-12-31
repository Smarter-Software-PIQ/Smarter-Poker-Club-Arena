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
  });
});
