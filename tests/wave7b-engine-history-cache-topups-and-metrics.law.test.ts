/**
 * LAW: Wave 7B Engine History Cache, Pre-Deal Parallelism, Metrics & Fleet Pre-Filtering.
 *
 * Pins every permanent root-cause fix from Wave 7B:
 *   1. `HorseOwnPublicHistory`: routes raw DB reads through `runInBackgroundDbLane('horse_own_public_history')`
 *      with `AbortSignal.timeout` inside the bulkhead callback, adds bounded base-key single-flight +
 *      off-heap UTF-8 Buffer LRU/TTL cache (`maxEntries = 4_000`, `maxBytes = 64 MiB`, 15m positive /
 *      10m negative TTL, strict `entry.fetchedAtMs <= cutoffMs` monotonicity, zero failure caching),
 *      exports `resetHorseOwnPublicHistoryReadCache`, and leaves `ownPublicHistoryBudget.ts`,
 *      `ownPublicHistory.ts`, and `horseDecision/client.ts` invariants untouched.
 *   2. Live cash `horse_top_ups` & `horse_rebuys` + `readHorseTopUpBatch`: concurrent per-horse
 *      `autoRebuyHorse` dispatch with deterministic seat-order application under `lifecycleCanMutate()`;
 *      incremental cluster-cache new-horse update (no full 20-page invalidation thrash), parallel
 *      `[false, true]` PATCHes preserving `hasFlagMismatch`, and skipping `club_members`/`cash_player_session`
 *      queries when zero local horses need top-ups.
 *   3. Live cash `leave_pending`, `table_unlock`, and `evictExpiredSitOuts`: `processLeavePending`
 *      parallelizes disjoint-user `atomicCashout` calls and launches `knownLeavingSeats` in parallel
 *      with `readLeavePendingSeats` (deduplicated & honoring `holdSeat`); `table_unlock` skips the
 *      redundant `reconcileTableSeatCount` write when `heldDepartures.size > 0` at `dealReady`;
 *      `evictExpiredSitOuts` parallelizes multi-seat cashouts with `Promise.allSettled`.
 *   4. Boot `supabaseKeepAlive` pool pre-warm: `warmSupabaseKeepAlivePool` exported from `client.ts`
 *      (without reordering `resolveSupabaseKeepAliveDispatcher()`) and invoked in `GameServer.start()`
 *      right before `renewLeadership()`.
 *   5. Observability & alerts: expanded `NEXT_HAND_GAP_TRACKED_PHASES` (<= 24), `poker_settlement_step_duration_ms`
 *      Histogram wired into `ServerTableEngineSettlement.ts`, seeded `poker_client_hand_gap_*` RUM
 *      metrics wired into `POST /heartbeat`, 3 `severity: warning` alerts in `infra/monitoring/alert-rules.yml`
 *      with maintenance-break guards, registered in `alert-owners.json`, citing an existing runbook,
 *      with matching `tests/monitoring/next-hand-gap.test.yml`.
 *   6. Backup Engine Certification latency-regression gate in `server/standby/standby-engine.sh` ONLY:
 *      samples inside the existing 15s soak loop, fails closed via `judge_soak_latency_regression()`,
 *      and attaches `latencyRegressionCheck` before `print(json.dumps(doc))`.
 *   7. `HorseFleetManager` rollback-storm pre-filtering: 4-table concurrent limit including tournament
 *      bookings, bounded 30-min `BUYIN_BELOW_FLOOR` rejoin-floor cache, and bounded refusal backoff on
 *      `no_chips` / `no_diamonds` / `seat_reserved` / `table_closing`.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { sliceMethod } from './helpers/sourceWindow';

const ROOT = join(__dirname, '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');

describe('Wave 7B engine history cache, pre-deal parallelism, metrics, and fleet laws', () => {
  it('1. isolates HorseOwnPublicHistory inside BackgroundDatabaseBulkhead with bounded base-key raw-read cache and monotonicity guard', () => {
    const src = read('server/src/services/HorseOwnPublicHistory.ts');
    expect(src).toContain("runInBackgroundDbLane('horse_own_public_history'");
    expect(src).toContain('export const HORSE_OWN_PUBLIC_HISTORY_CACHE_MAX_ENTRIES = 16_384;');
    expect(src).toContain(
      'export const HORSE_OWN_PUBLIC_HISTORY_CACHE_MAX_BYTES = 192 * 1024 * 1024;'
    );
    expect(src).toContain('export const HORSE_OWN_PUBLIC_HISTORY_POSITIVE_TTL_MS = 15 * 60_000;');
    expect(src).toContain('export const HORSE_OWN_PUBLIC_HISTORY_NEGATIVE_TTL_MS = 10 * 60_000;');
    expect(src).toContain('export function resetHorseOwnPublicHistoryReadCache()');
    expect(src).toContain('if (entry.fetchedAtMs > cutoffMs) return null;');
    expect(src).toContain('const inFlightRawReads = new Map<string, InFlightRawRead>();');
    expect(src).toContain("Buffer.from(JSON.stringify(window), 'utf8')");

    // Timeout must start INSIDE the bulkhead callback so queueing does not prematurely abort healthy reads.
    const fetchFn = sliceMethod(src, 'async function fetchRawHorseOwnPublicHistory(');
    const laneIdx = fetchFn.indexOf("runInBackgroundDbLane('horse_own_public_history'");
    const timeoutIdx = fetchFn.indexOf('AbortSignal.timeout(HORSE_OWN_PUBLIC_HISTORY_TIMEOUT_MS)');
    expect(laneIdx).toBeGreaterThan(-1);
    expect(timeoutIdx).toBeGreaterThan(laneIdx);

    // Pinned budget invariant stays intact.
    const budget = read('server/src/engine/horseDecision/ownPublicHistoryBudget.ts');
    expect(budget).toContain('HISTORY_ACTIVE_LOADS = 16');
  });

  it('2. parallelizes live cash horse_top_ups & horse_rebuys safely and removes readHorseTopUpBatch cluster-cache thrash', () => {
    const settlement = read('server/src/engine/ServerTableEngineSettlement.ts');
    const topUpFn = sliceMethod(settlement, 'protected async topUpPlo5Horses(');
    expect(topUpFn).toContain('Promise.all(');
    expect(topUpFn).toContain('if (!this.lifecycleCanMutate()) return;');
    expect(topUpFn).toContain("bankrollEvent('topup_refused'");

    const horseRebuysStart = settlement.indexOf("await runStep('horse_rebuys'");
    const horseRebuysEnd = settlement.indexOf("await runStep('horse_top_ups'", horseRebuysStart);
    expect(horseRebuysStart).toBeGreaterThan(-1);
    expect(horseRebuysEnd).toBeGreaterThan(horseRebuysStart);
    const horseRebuysStep = settlement.slice(horseRebuysStart, horseRebuysEnd);
    expect(horseRebuysStep).toContain('Promise.all(');
    expect(horseRebuysStep).toContain('this.lifecycleCanMutate()');

    const wallets = read('server/src/services/supabase/wallets.ts');
    const batchFn = sliceMethod(wallets, 'export async function readHorseTopUpBatch(');
    // Incremental new-horse update on cached cluster plan rather than full invalidation.
    expect(batchFn).toContain('const unknownSeats = localRows.filter(');
    expect(batchFn).toContain('cachedPlan.knownUserIds.add(');
    // Preserves pinned Wave 6B hasFlagMismatch check and parallelizes [false, true] PATCHes.
    expect(batchFn).toContain('const hasFlagMismatch = localRows.some(');
    expect(batchFn).toContain('|| hasFlagMismatch');
    expect(batchFn).toContain('Promise.all(');
    expect(batchFn).toContain('if (!eligibleSeats.length) return out;');
  });

  it('3. parallelizes leave_pending & evictExpiredSitOuts and avoids table_unlock recount lock race with heldDepartures', () => {
    const seats = read('server/src/services/supabase/seats.ts');
    const leaveFn = sliceMethod(seats, 'export async function processLeavePending(');
    // KnownLeavingSeat is PendingLeaveSeat plus the cash-out started during the
    // push (2026-12-17, AHeldDepartureCashesOutDuringThePush.law.test.ts).
    expect(leaveFn).toContain('knownLeavingSeats?: readonly KnownLeavingSeat[]');
    expect(seats).toContain('export type KnownLeavingSeat = PendingLeaveSeat & {');
    expect(leaveFn).toContain(
      'const pendingSeatsPromise = readLeavePendingSeats(tableId, diagnostic);'
    );
    expect(leaveFn).toContain('dispatchedOccupancies');
    expect(leaveFn).toContain('dispatchedUsers');
    // 2026-12-17 (ALeavingSeatsCashOutDoesNotHoldTheDeal.law.test.ts): still one
    // parallel join of every seat's cash-out; the deal may stop waiting for it
    // after the bound, and without a bound it is awaited whole, as before.
    expect(leaveFn).toContain('const all = Promise.all(tasks);');
    expect(leaveFn).toContain('await all;');
    expect(leaveFn).toContain('if (tasks.length > 0) await Promise.allSettled(tasks);');

    const dealing = read('server/src/engine/ServerTableEngineDealing.ts');
    expect(dealing).toContain('const knownLeaving = this.confirmedKnownLeavingSeats();');

    const settlement = read('server/src/engine/ServerTableEngineSettlement.ts');
    const unlockStart = settlement.indexOf("await runStep('table_unlock'");
    const unlockEnd = settlement.indexOf('const finishLanesTiming', unlockStart);
    const unlockStep = settlement.slice(unlockStart, unlockEnd);
    expect(unlockStep).toContain('(this.heldDepartures?.size ?? 0) > 0');

    const base = read('server/src/engine/ServerTableEngineBase.ts');
    const evictFn = sliceMethod(base, 'protected async evictExpiredSitOuts(');
    expect(evictFn).toContain('Promise.allSettled(');
    expect(evictFn).toContain('if (isMaintenanceFrozen()) return;');
    expect(evictFn).toContain('this.handCountStack(userId, seated.stack)');
  });

  it('4. pre-warms supabaseKeepAlive pool at boot before renewLeadership without altering resolveSupabaseKeepAliveDispatcher', () => {
    const client = read('server/src/services/supabase/client.ts');
    expect(client).toContain('export const SUPABASE_KEEP_ALIVE_WARM_TIMEOUT_MS = 2_000;');
    expect(client).toContain('export async function warmSupabaseKeepAlivePool(');
    expect(client).toContain("export const SUPABASE_KEEP_ALIVE_WARM_PATH = '/auth/v1/health';");

    const gameServer = read('server/src/GameServer.ts');
    expect(gameServer).toContain('warmSupabaseKeepAlivePool');
    const startFn = sliceMethod(gameServer, 'private async performStart(');
    const warmIdx = startFn.indexOf('await warmSupabaseKeepAlivePool(4)');
    const leaderIdx = startFn.indexOf('renewLeadership(');
    expect(warmIdx).toBeGreaterThan(-1);
    expect(leaderIdx).toBeGreaterThan(warmIdx);
  });

  it('5. exposes expanded nextHandGap phases, settlement step histogram, seeded client RUM metrics, and 3 warning alerts with owners & tests', () => {
    const inst = read('server/src/observability/engineInstruments.ts');
    expect(inst).toContain("'apply_arrival_sitout_intents'");
    expect(inst).toContain("'rebuy_pause'");
    expect(inst).toContain("'mystery_bounty_hold'");
    expect(inst).toContain("'spin_reveal_hold'");
    expect(inst).toContain("'recover_busted_horses'");
    expect(inst).toContain("'poker_settlement_step_duration_ms'");
    expect(inst).toContain('export function observeSettlementStepDuration(');
    expect(inst).toContain("'poker_client_hand_gap_p50_ms'");
    expect(inst).toContain("'poker_client_hand_gap_p95_ms'");
    expect(inst).toContain("'poker_client_hand_gap_p99_ms'");
    expect(inst).toContain("'poker_client_hand_gap_reports_total'");
    expect(inst).toContain('seedClientHandGapRumSeries();');
    expect(inst).toContain('export function ingestClientHandGapRum(');

    const settlement = read('server/src/engine/ServerTableEngineSettlement.ts');
    expect(settlement).toContain('EngineMetrics.observeSettlementStepDuration(');

    const heartbeat = read('server/src/handlers/heartbeat.ts');
    expect(heartbeat).toContain('ingestClientHandGapRum(rum)');

    const rules = read('infra/monitoring/alert-rules.yml');
    const owners = JSON.parse(read('infra/monitoring/alert-owners.json')) as {
      alerts: Record<
        string,
        {
          owner: string;
          sourcePaths: string[];
          verificationCommand: string;
          incidentClass: string;
        }
      >;
    };
    const testYml = read('tests/monitoring/next-hand-gap.test.yml');

    const expectedAlerts = [
      'ClubArenaFleetNextHandGapP95Elevated',
      'ClubArenaFleetNextHandGapPhaseSlow',
      'ClubArenaFleetSettlementStepSlowP95',
    ];
    for (const alertName of expectedAlerts) {
      expect(rules).toContain(`alert: ${alertName}`);
      expect(testYml).toContain(`alertname: ${alertName}`);
      const entry = owners.alerts[alertName];
      expect(entry, `missing alert-owners.json entry for ${alertName}`).toBeTruthy();
      for (const sp of entry.sourcePaths) {
        expect(existsSync(join(ROOT, sp)), `missing sourcePath ${sp} for ${alertName}`).toBe(true);
      }
      // Every Wave 7B alert must be severity: warning (critical SMS stays on fn_ca_hand_gap_watch)
      // and carry the maintenance break guard and existing runbook reference.
      const idx = rules.indexOf(`alert: ${alertName}`);
      const nextIdx = rules.indexOf('\n      - alert:', idx + 1);
      const block = rules.slice(idx, nextIdx === -1 ? rules.length : nextIdx);
      expect(block).toContain('severity: warning');
      expect(block).not.toContain('severity: critical');
      expect(block).toContain('unless on() max_over_time(poker_maintenance_break_active[6m]) == 1');
      expect(block).toContain('docs/runbooks/engine-and-realtime-diagnostics.md');
    }
    expect(existsSync(join(ROOT, 'docs/runbooks/engine-and-realtime-diagnostics.md'))).toBe(true);
    expect(testYml).toContain('rule_files:');
    expect(testYml).toContain('../../infra/monitoring/alert-rules.yml');
    expect(testYml).toContain('poker_maintenance_break_active');
  });

  it('6. adds fail-closed soak latency-regression judge to standby-engine.sh with additive latencyRegressionCheck field', () => {
    const standby = read('server/standby/standby-engine.sh');
    expect(standby).toContain('extract_soak_latency_sample()');
    expect(standby).toContain('judge_soak_latency_regression()');
    expect(standby).toContain('STANDBY_LATENCY_GATE_MODE');
    expect(standby).toContain('extract_soak_latency_sample "$sample_ts" >> "$latency_samples"');
    const attachIdx = standby.indexOf('"latencyRegressionCheck": json.loads(sys.argv[14])');
    const printIdx = standby.indexOf('print(json.dumps(doc))', attachIdx);
    expect(attachIdx).toBeGreaterThan(-1);
    expect(printIdx).toBeGreaterThan(attachIdx);
  });

  it('7. pre-filters HorseFleetManager avoidable rollback storms (4-table limit, rejoin-floor cache, refusal backoff)', () => {
    const fleet = read('server/src/services/HorseFleetManager.ts');
    expect(fleet).toContain('static readonly RECENT_REJOIN_FLOOR_TTL_MS = 30 * 60_000;');
    expect(fleet).toContain('static readonly MAX_RECENT_REJOIN_FLOORS = 4_000;');
    expect(fleet).toContain('isHorseAtConcurrentGameLimit(');
    expect(fleet).toContain('effectiveRejoinFloorFor(');
    expect(fleet).toContain('recordRecentRejoinFloor(');
    expect(fleet).toContain('recordSeatRefusalBackoff(');
    expect(fleet).toContain('isSeatRefusalBackedOff(');
    expect(fleet).toContain("reason !== 'no_chips'");
    expect(fleet).toContain("reason !== 'seat_reserved'");
    expect(fleet).toContain("reason !== 'table_closing'");
  });
});
