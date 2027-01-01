/**
 * LAW: Wave 6B Engine Audit Hardening.
 *
 * Pins every permanent root-cause fix from the Wave 4B/5B deep audit:
 *   1. Real Node 22 (undici 6.x) `/health.supabaseKeepAlive` stats via Symbol(clients)
 *      fallback + non-null empty-map reporting + dead-code / premature-latch fix in
 *      `resolveSupabaseKeepAliveDispatcher()`.
 *   2. Live hand-critical table actions never leak into the 4-slot BackgroundDatabaseBulkhead:
 *      `runOutsideBackgroundDbLane` (Node 22 `.run(undefined)` safe), `bindToProcessRoot`
 *      clearing, `HorseSessionRotator` engine call boundaries, and `ServerTableEngineSeating`
 *      defense-in-depth (`leaveTable`, `foldLeaverNow`, `addChips`, `sitOut`).
 *   3. MTT Hand-for-Hand staggered `resumeDealingForOneHand()` cannot re-arm pause after
 *      bubble burst: `this.handForHandActive` guard + `this.resumeStaggerEpoch += 1` in
 *      `stopHandForHandSync()`.
 *   4. Stale tournament blinds are invalidated when `publishTournamentLevel()` omits or
 *      passes invalid blinds, and all `TournamentManagerBase` call sites pass authoritative
 *      level blinds.
 *   5. HorseDecisionJournal auto-vacuum state machine: `stop()` cancels queued vacuum and
 *      `dispatch()`/`dispatchNow()`/`beginVacuum()` guard `this.stopping`; `pause()` cancels
 *      queued vacuum; 180s watchdog awaits retired writer exit (`this.writerGone`) before
 *      settling; `DELETE`-mode rollback headroom requires `Math.max(catalogBytes, liveCatalogBytes * 2) + diskFloorBytes`;
 *      and `lane.ts` resolves shard clients dynamically via `resolveTarget`.
 *   6. P2 hardening: `loadTournamentBlinds` does not let a breaking/deleted leader table
 *      poison healthy coalesced peers; `closeHourlyCashTable` invalidates cached drain
 *      candidate on `within_cap_or_human`, `human_departure_dwell`, and `not_cash`;
 *      `readHorseTopUpBatch` writes table flags on cached hits whenever `localRows` has an
 *      `auto_rebuy` mismatch; `GameServer` exposes `backgroundDbBulkheadPrometheusLines()`
 *      and guards `releasePark` stagger timers against stopped/replaced managers; and
 *      `operator-image-read.test.py` positively exercises `MALLOC_ARENA_MAX`.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { supabase } from '../server/src/services/supabase/client';
import {
  closeHourlyCashTable,
  invalidateHourlyDrainCandidateCache,
  readCachedHourlyDrainCandidate,
} from '../server/src/services/supabase/cashHourlyTables';
import { sliceCall, sliceMethod } from './helpers/sourceWindow';

const ROOT = join(__dirname, '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');

describe('Wave 6B engine audit hardening laws', () => {
  it('1. reads Node 22 undici v6 Symbol(clients) Map in getSupabaseKeepAliveStats and fixes resolveSupabaseKeepAliveDispatcher dead code / premature latch', () => {
    const client = read('server/src/services/supabase/client.ts');
    expect(client).toContain("sym.description === 'clients'");
    expect(client).toContain('readUndiciClientsMap(dispatcher)');
    expect(client).toContain('hasUndiciGlobalDispatcher(');

    const resolveFn = sliceMethod(client, 'function resolveSupabaseKeepAliveDispatcher(');
    const attemptedIdx = resolveFn.indexOf('if (supabaseDispatcherAttempted) return undefined;');
    const createIdx = resolveFn.indexOf('createSupabaseKeepAliveDispatcher()');
    const hasGlobalIdx = resolveFn.indexOf('if (!hasUndiciGlobalDispatcher()) return undefined;');
    expect(attemptedIdx).toBeGreaterThan(-1);
    expect(hasGlobalIdx).toBeGreaterThan(attemptedIdx);
    expect(createIdx).toBeGreaterThan(hasGlobalIdx);
  });

  it('2. isolates live cash hand-critical table actions outside the 4-slot BackgroundDatabaseBulkhead', () => {
    const bg = read('server/src/services/supabase/backgroundDatabaseBulkhead.ts');
    expect(bg).toContain('export function runOutsideBackgroundDbLane<T>(fn: () => T): T');
    expect(bg).toContain('backgroundDbLane.run(undefined as unknown as string, fn)');
    expect(bg).not.toContain('backgroundDbLane.exit(');

    const actor = read('server/src/services/supabase/dataActorContext.ts');
    const bindRoot = sliceMethod(actor, 'export function bindToProcessRoot<');
    expect(bindRoot).toContain('runOutsideBackgroundDbLane(');

    const rotator = read('server/src/services/HorseSessionRotator.ts');
    expect(rotator).toContain('runOutsideBackgroundDbLane');
    const rotatorCode = rotator
      .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
      .replace(/\/\/[^\n]*/g, '');
    const mutatorRe = /\b(?:engine|breakEngine)\??\.(?:leaveTable|addChips|sitOut)(?:\?\.|!)?\(/g;
    // Collect every runOutsideBackgroundDbLane(...) call span in HorseSessionRotator.ts
    // and assert EVERY engine mutator call lies strictly inside one of those spans.
    const protectedSpans: Array<[number, number]> = [];
    let searchAt = 0;
    while (searchAt < rotatorCode.length) {
      const idx = rotatorCode.indexOf('runOutsideBackgroundDbLane(', searchAt);
      if (idx < 0) break;
      const callText = sliceCall(rotatorCode, 'runOutsideBackgroundDbLane(', idx);
      protectedSpans.push([idx, idx + callText.length]);
      searchAt = idx + callText.length;
    }
    expect(protectedSpans.length).toBeGreaterThanOrEqual(11);
    let mutatorCount = 0;
    for (const match of rotatorCode.matchAll(mutatorRe)) {
      mutatorCount += 1;
      const pos = match.index!;
      const inside = protectedSpans.some(([start, end]) => pos >= start && pos < end);
      expect(inside, `unwrapped engine mutator at offset ${pos}: ${match[0]}`).toBe(true);
    }
    expect(mutatorCount).toBeGreaterThanOrEqual(11);

    const seating = read('server/src/engine/ServerTableEngineSeating.ts');
    expect(sliceMethod(seating, 'public async leaveTable(')).toContain(
      'runOutsideBackgroundDbLane('
    );
    expect(sliceMethod(seating, 'protected foldLeaverNow(')).toContain(
      'runOutsideBackgroundDbLane('
    );
    expect(sliceMethod(seating, 'public async addChips(')).toContain('runOutsideBackgroundDbLane(');
    expect(sliceMethod(seating, 'public sitOut(')).toContain('runOutsideBackgroundDbLane(');
  });

  it('3. prevents MTT Hand-for-Hand staggered resumeDealingForOneHand from firing after bubble burst', () => {
    const tmBase = read('server/src/tournament/TournamentManagerBase.ts');
    const barrier = sliceMethod(tmBase, 'private advanceHandForHandBarrier(');
    expect(barrier).toContain('this.handForHandActive &&');

    const stopSync = sliceMethod(tmBase, 'protected stopHandForHandSync(');
    expect(stopSync).toContain('this.resumeStaggerEpoch += 1;');
  });

  it('4. clears stale cached blinds on omitted/invalid publishTournamentLevel and passes authoritative blinds at every TournamentManagerBase call site', () => {
    const reg = read('server/src/tournament/tournamentLevelRegistry.ts');
    const pubLevel = sliceMethod(reg, 'export function publishTournamentLevel(');
    expect(pubLevel).toContain('blindsByTournament.delete(tournamentId);');

    const tmBase = read('server/src/tournament/TournamentManagerBase.ts');
    expect(tmBase).not.toContain('publishTournamentLevel(this.tournamentId, this.currentLevel);');
  });

  it('5. closes all 4 HorseDecisionJournal auto-vacuum state-machine and disk-headroom bugs', () => {
    const journal = read('server/src/services/HorseDecisionJournal.ts');
    expect(sliceMethod(journal, 'stop(): Promise<void>')).toContain(
      "this.settleVacuumFailure('failed');"
    );
    expect(sliceMethod(journal, 'private beginVacuum(): void')).toContain('this.stopping ||');
    expect(sliceMethod(journal, 'private dispatch(): void')).toContain(
      'if (this.vacuumRequest && !this.stopping)'
    );
    expect(sliceMethod(journal, 'private dispatchNow(): void')).toContain(
      'if (this.vacuumRequest && !this.stopping)'
    );
    expect(sliceMethod(journal, 'private pause(')).toContain("this.settleVacuumFailure('failed');");

    const watchdog = sliceMethod(journal, 'private startWatchdog(');
    expect(watchdog).toContain('this.detachVacuumRequest()');
    expect(watchdog).toContain('this.writerGone.then(');

    const store = read('server/src/services/horseDecisionJournal/store.ts');
    const migrate = sliceMethod(store, 'migrateLegacyAutoVacuumIfNeeded(');
    expect(migrate).toContain('Math.max(catalogBytes, liveCatalogBytes * 2) + diskFloorBytes');

    const lane = read('server/src/engine/horseDecision/lane.ts');
    expect(lane).toContain('resolveTarget: (idx) =>');
    expect(lane).toContain('this.clients[idx]');
    expect(lane).toContain('client.ready()');

    const runtime = read('server/src/engine/horseDecision/workerRuntime.ts');
    const recv = sliceMethod(runtime, 'receive(message: HorseDecisionWorkerRequest): void');
    expect(recv).toContain("'JOURNAL_MIGRATE_AUTO_VACUUM'");
    expect(recv).toContain("'JOURNAL_MIGRATE_AUTO_VACUUM_ACK'");
  });

  // Asked of the code itself, whichever function reads the answer (2027-01-01).
  it.each(['within_cap_or_human', 'human_departure_dwell', 'not_cash'])(
    '6. the cached drain candidate is read again after a close answers %s',
    async (reason) => {
      const TABLE = '11111111-1111-4111-8111-111111111111';
      let reads = 0;
      vi.spyOn(supabase, 'rpc').mockImplementation((async (fn: string) =>
        fn === 'fn_cash_hourly_table_drain_candidate'
          ? { data: TABLE, error: null, reads: (reads += 1) }
          : { data: { closed: false, reason }, error: null }) as never);
      try {
        invalidateHourlyDrainCandidateCache();
        await readCachedHourlyDrainCandidate();
        await readCachedHourlyDrainCandidate();
        expect(reads).toBe(1);
        expect(await closeHourlyCashTable(TABLE, TABLE, 'engine', TABLE)).toMatchObject({ reason });
        await readCachedHourlyDrainCandidate();
        expect(reads).toBe(2);
      } finally {
        vi.restoreAllMocks();
      }
    }
  );

  it('6. enforces P2 fixes across tables, cashHourlyTables, wallets, GameServer metrics/releasePark, and operator-image-read tests', () => {
    const tables = read('server/src/services/supabase/tables.ts');
    const loadBlinds = sliceMethod(tables, 'export async function loadTournamentBlinds(');
    expect(loadBlinds).toContain('TournamentTableNotFoundError');
    expect(loadBlinds).toContain('existing.leaderTableId !== tableId');

    const wallets = read('server/src/services/supabase/wallets.ts');
    const batchFn = sliceMethod(wallets, 'export async function readHorseTopUpBatch(');
    expect(batchFn).toContain('const hasFlagMismatch = localRows.some(');
    expect(batchFn).toContain('|| hasFlagMismatch');

    const bg = read('server/src/services/supabase/backgroundDatabaseBulkhead.ts');
    expect(bg).toContain('export function backgroundDbBulkheadPrometheusLines(): string[]');
    expect(bg).toContain('poker_background_db_bulkhead_in_flight');

    const gs = read('server/src/GameServer.ts');
    expect(gs).toContain('...backgroundDbBulkheadPrometheusLines(),');
    expect(gs).toContain('this.tournamentEngines.get(unit.key) !== m || !m.isRunning()');
    expect(gs).toContain('this.tableEngines.get(tableId) !== engine || !engine.isRunning()');

    const pyTest = read('tests/operations/operator-image-read.test.py');
    expect(pyTest).toContain('MALLOC_ARENA_MAX');
  });
});
