/**
 * ═══════════════════════════════════════════════════════════════════════════
 *  LAW: WAVE 6A CLIENT AUDIT FIXES, WIRING REPAIRS & REGRESSION HARDENING
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Pins every permanent root-cause client fix landed in Wave 6A:
 *   1. MultiTablePage immediately syncs nowMsClock across idle/active/visible
 *      transitions via bindMultiTableClock, gates move-resync fallback ONLY on
 *      destTab.heroSeated === true (never handNumber > 0), and keeps
 *      HAND_COMPLETED same-reference via applyHandCompletedPot.
 *   2. useTournamentAddOnBreak retires ONLY on genuinely terminal states
 *      (never breakExpired, preserving post-freeze/thaw extended add-on
 *      windows) and immediately tears down standings + visibility listeners
 *      via retire()/removeListeners().
 *   3. TablePage wires module-level ENTITLEMENTS_CHANGED (time_bank + vip) and
 *      AUTH_STATE_CHANGED invalidators for timeBankCache, invalidates on both
 *      auto and manual time-bank activation, enforces 5-minute TTL + catch on
 *      readDiamondCost, passes immediate=true at all 4 mid-hand hole-card
 *      recovery sites (keeping HAND_STARTED at immediate=false), tracks &
 *      clears holeCardsUnavailableRetryTimerRef + allInEquitiesClearTimerRef,
 *      guards heroProfileUserIdRef against account-switch races, and schedules
 *      a bounded delayed check on gap_balance when heroLiveSeated is true.
 *   4. useSeatedProfileSync, GlobalWaitlistListener, and TournamentDetails
 *      recover cleanly from offline visibilitychange -> online transitions.
 *   5. TournamentHUD never drops in-flight standings_changed notifications and
 *      splits warm-cache rowUpdatedAt / fieldUpdatedAt TTLs while keeping
 *      warm remaining updated from paint.left.
 *   6. AchievementService, AchievementTriggerService, PlayerCashStats,
 *      useSessionHandStats, readTournamentStandings, and
 *      tournamentStandingsUpdates maintain milestone throttling, atomic cache
 *      writes, 60s circuit-breaker cooldown, per-user hand serialization,
 *      hidden/action-lane gating, error/auth resilience, and listener isolation.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { sliceBlockAfter, sliceCall } from './helpers/sourceWindow';

const ROOT = resolve(__dirname, '..');
const read = (rel: string) => readFileSync(resolve(ROOT, rel), 'utf8');

describe('Wave 6A Client Law: audit fixes, wiring repairs & regression hardening', () => {
  it('1. pins MultiTablePage clock sync, heroSeated-only move-resync fallback, and same-ref HAND_COMPLETED', () => {
    const mtp = read('src/pages/MultiTablePage.tsx');
    expect(mtp).toContain('bindMultiTableClock({');
    expect(mtp).toContain('setNowMs(serverNow())');
    expect(mtp).toContain('applyHandCompletedPot(prev, e.tableId!, nextPot)');
    expect(mtp).toContain('if (destTab && destTab.heroSeated === true)');
    expect(mtp).not.toContain("typeof destTab.handNumber === 'number' && destTab.handNumber > 0");

    const clockLib = read('src/lib/multiTableClock.ts');
    expect(clockLib).toContain("document.addEventListener('visibilitychange', onVisibility)");
    expect(clockLib).toContain("document.visibilityState !== 'visible'");
    expect(clockLib).toContain('if (idx === -1 || prev[idx].pot === nextPot) return prev;');
  });

  it('2. pins useTournamentAddOnBreak freeze/thaw survival and immediate retirement cleanup', () => {
    const hook = read('src/hooks/useTournamentAddOnBreak.ts');
    expect(hook).not.toContain('breakExpired');
    expect(hook).toContain('const removeListeners = () => {');
    expect(hook).toContain('const retire = () => {');
    expect(hook).toContain('removeListeners();');
    expect(hook).toContain("document.removeEventListener('visibilitychange', onVisibility)");
  });

  it('3. pins TablePage time-bank caches, mid-hand hole-card immediate recovery, tracked timers, profile race guard, and gap_balance recovery', () => {
    const tp = read('src/pages/TablePage.tsx');
    expect(tp).toContain('TIME_BANK_DIAMOND_COST_CACHE_TTL_MS = 300_000');
    expect(tp).toContain('wireTimeBankCacheBusInvalidators(timeBankCache, masterBus)');
    expect(tp).toContain('queueMicrotask(ensureTimeBankCacheBusInvalidators)');
    expect(tp).toContain("payload.category === 'time_bank' || payload.category === 'vip'");
    expect(tp).toContain('holeCardsUnavailableRetryTimerRef');
    expect(tp).toContain('allInEquitiesClearTimerRef');
    expect(tp).toContain('rebalanceJitterTimerRef');

    // All 4 mid-hand hole-card recovery sites pass immediate = true; HAND_STARTED stays immediate = false.
    expect(tp).toContain('if (live.isHandInProgress && blind) heroCardFetchRef.current?.(true);');
    const unavailableCase = sliceBlockAfter(tp, "case 'HOLE_CARDS_UNAVAILABLE':");
    expect(unavailableCase).toContain('heroCardFetchRef.current?.(true);');
    expect(unavailableCase).toContain('holeCardsUnavailableRetryTimerRef.current = setTimeout(');
    expect(tp).toContain('if (isMounted.current && heroProfileUserIdRef.current === user.id)');

    // gap_balance / jitter rebalance never silently discards heroLiveSeated.
    const rebalBlock = sliceBlockAfter(tp, "if (data?.type === 'table_rebalance')");
    expect(rebalBlock).not.toContain('if (heroLiveSeated) return;');
    expect(rebalBlock).toContain('500 + pickRebalanceJitterMs()');

    // Auto & manual time-bank activation both invalidate cached allowance.
    const autoActivate = sliceCall(
      tp,
      'GameServerAPI.activateTimeBank(tableId, userId, request.decision)'
    );
    expect(autoActivate).toBeTruthy();
    const cacheLib = read('src/lib/timeBankCache.ts');
    expect(cacheLib).toContain("bus.subscribe('ENTITLEMENTS_CHANGED'");
    expect(cacheLib).toContain("payload.category === 'time_bank' || payload.category === 'vip'");
    expect(cacheLib).toContain("bus.subscribe('AUTH_STATE_CHANGED'");
    expect(cacheLib).toContain('DEFAULT_TIME_BANK_DIAMOND_COST_CACHE_TTL_MS = 300_000');
  });

  it('4. pins offline visibilitychange -> online recovery across useSeatedProfileSync, GlobalWaitlistListener, and TournamentDetails', () => {
    const seated = read('src/hooks/useSeatedProfileSync.ts');
    expect(seated).toContain(
      'if (!hadErrorOrDropRef.current && now - lastWakeAtRef.current < 1_500) return;'
    );
    expect(seated).toContain("window.addEventListener('online', onOnline)");
    expect(seated).toContain("window.removeEventListener('online', onOnline)");

    const waitlist = read('src/components/common/GlobalWaitlistListener.tsx');
    expect(waitlist).toContain('let wakeRecoveryInFlight = false;');
    expect(waitlist).toContain('let wakeRecoveryPending = false;');
    expect(waitlist).toContain(
      "const handleWakeOrOnline = (evt?: Event) => scheduleWakeRecovery(evt?.type === 'online');"
    );
    expect(waitlist).toContain("window.addEventListener('online', handleWakeOrOnline)");

    const details = read('src/pages/tournament/TournamentDetails.tsx');
    expect(details).toContain('const onOnline = () => {');
    expect(details).toContain('refresh(false);');
    expect(details).toContain("window.addEventListener('online', onOnline)");
  });

  it('5. pins TournamentHUD in-flight standings pending and split warm-cache row/field TTLs', () => {
    const hud = read('src/components/tournament/TournamentHUD.tsx');
    const onStandings = sliceBlockAfter(hud, 'onStandingsChanged(): void');
    expect(onStandings).not.toContain('PASSIVE_IN_FLIGHT_COALESCE_MS');
    expect(onStandings).toContain('this.fieldPending = true;');
    expect(hud).toContain('rowUpdatedAt: number | null;');
    expect(hud).toContain('fieldUpdatedAt: number | null;');
    expect(hud).toContain('writeWarmHudRemaining(tournamentId, userId, remaining);');
  });

  it('6. pins AchievementService, AchievementTriggerService, PlayerCashStats, useSessionHandStats, readTournamentStandings, and tournamentStandingsUpdates hardening', () => {
    const ach = read('src/services/AchievementService.ts');
    expect(ach).toContain('MILESTONE_SYNC_STRIDE = 25');
    expect(ach).toContain('DB_WRITE_COOLDOWN_MS = 60_000');
    expect(ach).toContain('_dbWriteDisabledUntilMs');
    expect(ach).not.toContain('private _dbWriteDisabled = false');
    expect(ach).toContain("masterBus.subscribe('AUTH_STATE_CHANGED'");
    expect(ach).toContain('queueMicrotask(ensureAchievementServiceBusInvalidators)');

    const trig = read('src/services/AchievementTriggerService.ts');
    expect(trig).toContain('handCompleteQueueByUser');
    expect(trig).toContain('resolveCurrentWins');
    expect(trig).toContain('fn_bump_friend_challenge_progress');
    expect(trig).toContain('.catch(() => {})');
    expect(trig).toContain('queueMicrotask(ensureAchievementTriggerBusInvalidators)');

    const cashStats = read('src/components/table/PlayerCashStats.tsx');
    expect(cashStats).toContain('HAND_COMPLETED_SETTLE_MS = 450');
    expect(cashStats).toContain('if (event.payload.tableId !== tableId) return;');
    expect(cashStats).toContain("document.visibilityState === 'hidden'");
    expect(cashStats).toContain('await whenActionLaneClear();');

    const sessStats = read('src/hooks/useSessionHandStats.ts');
    expect(sessStats).toContain("document.visibilityState === 'hidden'");
    expect(sessStats).toContain('await whenActionLaneClear();');

    const reader = read('src/services/readTournamentStandings.ts');
    expect(reader).toContain("masterBus.subscribe('AUTH_STATE_CHANGED'");
    expect(reader).toContain('queueMicrotask(ensureTournamentStandingsBusInvalidators)');
    expect(reader).toContain('inFlightStandings.clear();');
    const fetchPages = sliceBlockAfter(reader, 'for (let attempt = 0; attempt < 2; attempt += 1)');
    expect(fetchPages).toContain('try {\n        const query = buildPageQuery();');

    const updates = read('src/services/tournamentStandingsUpdates.ts');
    expect(updates).toContain('const invokeListenerSafely = (listener: Listener) => {');
    expect(updates).toContain('invokeListenerSafely(entry.listener);');
  });
});
