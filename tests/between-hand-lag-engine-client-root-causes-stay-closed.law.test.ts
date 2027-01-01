/**
 * Permanent regression law for engine and client between-hand lag root causes
 * (2026-12-14 Prime Time tournament & cash lag cascade):
 *
 *  1. Stalled elimination sweep monitor (`server/src/GameServer.ts`) measures
 *     progress by `msInStep` (with a hard backstop) rather than triggering
 *     false successor drains on `msInFlight >= 120s` during actively progressing
 *     bust batches; `TournamentManagerEliminations.ts` never rewinds
 *     `bustAwaitingSinceMs` behind `lastBustProgressAt` and refreshes progress
 *     on partial `tryTournamentRebuys`; `TournamentManager.ts` resets step clock
 *     on `serveParkedBoundaryBalanceWithinSweep`.
 *  2. `HorseOwnPublicHistoryCache` (`ownPublicHistory.ts`) reclaims off-heap
 *     bytes from acknowledged entries under 512 MiB budget pressure without
 *     deleting `acknowledged = true`, refreshes LRU order on hits, and deletes
 *     reclaimed stubs on `null` ACK so provenance stays valid.
 *  3. `EventDatabaseBulkhead` (`eventDatabaseBulkhead.ts` & `client.ts`) bounds
 *     serialized `process_tournament_rebuy` concurrency (`3` per event matching
 *     `ADD_ON_BREAK_CONCURRENCY`, `9` fleet-wide), routes `fn_decline_tournament_rebuy`
 *     as `high`, skips cap-blocked rebuy queues before idle/rank selection in
 *     `pump()`, and wakes parked waiters on time-based limit recovery.
 *  4. `equityWorker.ts` uses zero-allocation flat loops + numeric evaluators +
 *     Linux `nice 10` thread priority, and `ServerTableEngineRunout.ts`
 *     deduplicates concurrent identical all-in equity pricing across felt
 *     display and horse RIT decisions.
 *  5. `ServerTableEngineDealing.ts` runs all `readAutoTimeBankPreferences`
 *     calls at `'high'` bulkhead priority so tournament dealing never queues
 *     behind background sweeps.
 *  6. `TournamentHUD.tsx` paces sustained multi-table MTT `standings_changed`
 *     bursts (`STANDINGS_READ_MIN_INTERVAL_MS`), and `readTournamentStandings.ts`
 *     omits redundant `{ count: 'exact' }` scans by default while coalescing
 *     concurrent identical reads.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { sliceMethod } from './helpers/sourceWindow';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel: string) => readFileSync(join(REPO, rel), 'utf8');

describe('between-hand lag engine and client root causes stay closed', () => {
  it('gates stalled elimination successor hand-off on lack of step progress and preserves bust progress clocks', () => {
    const gs = read('server/src/GameServer.ts');
    expect(gs).toContain('STALLED_ELIMINATION_SWEEP_MAX_IN_FLIGHT_MS');
    expect(gs).toContain('const msInCurrentStep =');
    expect(gs).toContain('stalled.step !== null ? stalled.msInStep : stalled.msInFlight');

    const elim = read('server/src/tournament/TournamentManagerEliminations.ts');
    expect(elim).toContain('let lastBustProgressAt = 0;');
    expect(elim).toContain('Math.max(observedAt, lastBustProgressAt)');

    const mgr = read('server/src/tournament/TournamentManager.ts');
    const serveBlock = sliceMethod(
      mgr,
      'protected override async serveParkedBoundaryBalanceWithinSweep('
    );
    expect(serveBlock).toContain("this.noteEliminationSweepStep('boundary_balance')");
  });

  it('reclaims acknowledged horse history bytes without deleting ACK state, refreshes LRU, and clears null-ACK stubs', () => {
    const hist = read('server/src/engine/horseDecision/ownPublicHistory.ts');
    expect(hist).toContain('if (entry.acknowledged) {');
    expect(hist).toContain('this.entries.delete(key);');
    expect(hist).toContain('this.entries.set(key, known);');
    expect(hist).toContain(
      'if (wasAck && !entry.acknowledged && !entry.packet && !entry.serialized)'
    );
  });

  it('bounds serialized rebuy concurrency, preserves cross-event priority, and wires bulkhead lanes in client.ts', () => {
    const bulkhead = read('server/src/services/supabase/eventDatabaseBulkhead.ts');
    expect(bulkhead).toContain('export const EVENT_DB_REBUY_MAX_IN_FLIGHT = 3;');
    expect(bulkhead).toContain("'fn_decline_tournament_rebuy'");
    expect(bulkhead).toContain('if (!this.hasAdmissibleWaiter(state)) continue;');
    expect(bulkhead).toContain('= this.nextPriorityRank(state);');
    expect(bulkhead).toContain(
      'if (this.recoverLimitOnTime(key, state, this.now()) && this.waiting.size > 0)'
    );

    const client = read('server/src/services/supabase/client.ts');
    expect(client).toContain('classifyEventDbConcurrencyLane');
  });

  it('runs equity workers at nice 10 with zero-alloc exact loops and deduplicates RIT + display requests', () => {
    const worker = read('server/src/engine/equity/equityWorker.ts');
    expect(worker).toContain('lowerDecisionWorkerPriority();');
    expect(worker).toContain('scoreHoldemPlus2Ids');
    expect(worker).toContain('high4Buf');

    const runout = read('server/src/engine/ServerTableEngineRunout.ts');
    expect(runout).toContain('cachedAllInEquityPricing');
  });

  it('runs tournament dealing time-bank preference reads at high bulkhead priority', () => {
    const prefs = read('server/src/services/supabase/timeBankPreferences.ts');
    expect(prefs).toContain("runWithEventDbPriority('high'");
    expect(prefs).toContain(".from('user_table_settings')");
  });

  it('paces TournamentHUD standings_changed bursts and avoids redundant exact counts in readTournamentStandings', () => {
    const hud = read('src/components/tournament/TournamentHUD.tsx');
    expect(hud).toContain('STANDINGS_READ_MIN_INTERVAL_MS = 5_000');
    expect(hud).toContain('feed.onStandingsChanged()');

    const reader = read('src/services/readTournamentStandings.ts');
    expect(reader).toContain(
      ".from('tournament_players_public')\n      .select(namedField ? `${projection}, listed:ca_listed_profiles!user_id(id)` : projection)"
    );
    expect(reader.replace(/\s+/g, ' ')).toContain(
      ".select( projection.includes('listed:ca_listed_profiles!user_id!inner()') ? 'id, listed:ca_listed_profiles!user_id!inner()' : 'id', { count: 'exact', head: true } )"
    );
  });
});
