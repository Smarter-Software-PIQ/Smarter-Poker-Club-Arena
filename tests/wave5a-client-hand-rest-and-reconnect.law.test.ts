/**
 * ═══════════════════════════════════════════════════════════════════════════
 *  LAW: WAVE 5A CLIENT HAND-END REST, HOLE-CARD POLLING & RECONNECT COALESCING
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Pins the permanent root-cause client fixes landed in Wave 5A:
 *   1. AchievementTriggerService awaits whenActionLaneClear() and reads
 *      player_stats once a hand, writing nothing to it (2027-01-02); AchievementService caches unlocked/lastProgress per user
 *      (max 256) and removes the zero-increment call from checkHandsPlayed().
 *   2. TablePage hole-card recovery skips the guaranteed-early t=0ms query on
 *      HAND_STARTED while keeping immediate mount recovery, deletes the leaked
 *      1500ms timer, and marks heroCardsRecoveredRef.current = true on apply.
 *   3. useTournamentAddOnBreak retires permanently once a valid row proves no
 *      add-on break can happen, skips hidden reads, and yields to action lane.
 *   4. useServerCashSessionProfit coalesces HAND_COMPLETED behind 450ms settle
 *      and wake triggers behind 150ms, skips hidden reads, and yields to lane.
 *   5. TournamentDetails, TournamentHUD, useSeatedProfileSync,
 *      useTableTournament, TablePage, MultiTablePage, useSessionHandStats,
 *      and GlobalWaitlistListener coalesce mobile/visibility/reconnect bursts,
 *      cache static/short-lived mount lookups, seed tournament dock & HUD
 *      warmly across table moves, and avoid premature observer-chat queries.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { __resetAchievementSessionCacheForTests } from '../src/services/AchievementService';

const ROOT = resolve(__dirname, '..');
const read = (rel: string) => readFileSync(resolve(ROOT, rel), 'utf8');

describe('Wave 5A Client Law: hand-end REST elimination, hole-card recovery, and reconnect coalescing', () => {
  it('1. gates AchievementTriggerService on action lane, eliminates duplicate player_stats SELECT, and caches AchievementService progress', () => {
    expect(typeof __resetAchievementSessionCacheForTests).toBe('function');

    const trigger = read('src/services/AchievementTriggerService.ts');
    expect(trigger).toContain("from '../lib/actionLane'");
    expect(trigger).toContain('await whenActionLaneClear();');
    // One read of player_stats a hand, and no write at all (2027-01-02).
    expect(trigger.match(/from\('player_stats'\)/g)).toHaveLength(1);
    expect(trigger).toContain("select('hands_played, hands_dealt')");
    expect(trigger).not.toContain('upsert(');

    const service = read('src/services/AchievementService.ts');
    expect(service).toContain('MAX_SESSION_CACHE_USERS = 256');
    expect(service).toContain('export function __resetAchievementSessionCacheForTests');
    expect(service).not.toContain('await this.incrementProgress(userId, id, 0)');
  });

  it('2. eliminates guaranteed-early HAND_STARTED hole-card read, removes leaked 1500ms timer, and marks heroCardsRecoveredRef on push apply', () => {
    const tp = read('src/pages/TablePage.tsx');
    expect(tp).toContain('const startPolling = (immediate = true) => {');
    expect(tp).toContain('if (immediate) fetchExistingHand();');
    expect(tp).toContain('heroCardFetchRef.current = (immediate = false) => {');
    expect(tp).toContain('startPolling(immediate);');
    expect(tp).not.toContain('setTimeout(() => heroCardFetchRef.current?.(), 1500);');
    expect(tp).toMatch(
      /if \(formattedCards\.length >= 2\) \{\s*heroHandOutcomeRef\.current\.dealtIn = true;\s*heroCardsRecoveredRef\.current = true;/
    );
  });

  it('3. retires useTournamentAddOnBreak on non-add-on/finalized/expired tournaments and respects visibility and action lane', () => {
    const hook = read('src/hooks/useTournamentAddOnBreak.ts');
    expect(hook).toContain('let retired = false;');
    expect(hook).toContain('let dirty = false;');
    expect(hook).toContain("document.visibilityState === 'hidden'");
    expect(hook).toContain('await whenActionLaneClear();');
    expect(hook).toContain('minIntervalMs: 5_000');
  });

  it('4. coalesces useServerCashSessionProfit HAND_COMPLETED (450ms) and wake triggers (150ms) behind action lane', () => {
    const hook = read('src/hooks/useServerCashSessionProfit.ts');
    expect(hook).toContain('HAND_COMPLETED_SETTLE_MS = 450');
    expect(hook).toContain('WAKE_COALESCE_MS = 150');
    expect(hook).toContain('await whenActionLaneClear();');
    expect(hook).toContain("document.visibilityState === 'hidden'");
  });

  it('5. coalesces mobile/visibility/reconnect bursts and seeds table-move dock & HUD state across client surfaces', () => {
    const details = read('src/pages/tournament/TournamentDetails.tsx');
    expect(details).toContain('PASSIVE_WAKE_COALESCE_MS = 1_500');
    expect(details).toContain('if (opts?.passive)');

    const hud = read('src/components/tournament/TournamentHUD.tsx');
    expect(hud).toContain('PASSIVE_IN_FLIGHT_COALESCE_MS = 1_000');
    expect(hud).toContain('TOURNAMENT_HUD_CACHE_TTL_MS = 30_000');
    expect(hud).toContain('TOURNAMENT_HUD_CACHE_MAX = 16');
    expect(hud).toContain('export function __resetTournamentHudCacheForTests');
    expect(hud).toContain('private rowStartedAt = 0;');
    expect(hud).toContain('private fieldStartedAt = 0;');

    const seated = read('src/hooks/useSeatedProfileSync.ts');
    expect(seated).toContain('hadErrorOrDropRef');
    expect(seated).toContain('lastGoodReadAtRef');
    expect(seated).toContain('now - lastWakeAtRef.current < 1_500');

    const tableTourn = read('src/hooks/useTableTournament.ts');
    expect(tableTourn).toContain('hasConnectedOnceRef');
    expect(tableTourn).toContain('sawDropRef');

    const tp = read('src/pages/TablePage.tsx');
    expect(tp).toContain('addOnWsConnectedOnceRef');
    expect(tp).toContain('addOnOfferRetiredRef');
    expect(tp).toContain(
      "engineWsStatusRef.current === 'connected' && Date.now() - lastReloadSuccessAt < 5_000"
    );
    expect(tp).toContain('heroProfileUserIdRef');
    expect(tp).toContain('if (engineSnapshotRef.current?.table_id === table.id)');
    expect(tp).toContain('TIME_BANK_ALLOWANCE_CACHE_TTL_MS = 30_000');
    expect(tp).toContain('readCachedTimeBankDiamondCost');
    expect(tp).toContain('invalidateCachedTimeBankAllowance');
    expect(tp).toContain('initialTournamentId?: string;');
    expect(tp).toContain('const warmedHeroIdx = warmed ? warmed.findIndex((p) => p?.isHero) : -1;');
    expect(tp).toContain('const moveSettleWaitMs =');
    expect(tp).toMatch(
      /useLayoutEffect\(\(\)\s*=>\s*\{\s*tableStateRef\.current\s*=\s*tableState;\s*\},\s*\[tableState\]\);/
    );

    const mtp = read('src/pages/MultiTablePage.tsx');
    expect(mtp).toContain('scheduleSeatResync');
    expect(mtp).toContain('moveResyncTimersRef');
    expect(mtp).toContain('initialTournamentId={table.tournamentId}');

    const stats = read('src/hooks/useSessionHandStats.ts');
    expect(stats).toContain('debounceTimerRef');
    expect(stats).toContain('scheduleRefresh');

    const waitlist = read('src/components/common/GlobalWaitlistListener.tsx');
    expect(waitlist).toContain('WAKE_DEBOUNCE_MS = 150');
    expect(waitlist).toContain('WAKE_COOLDOWN_MS = 2_000');
    expect(waitlist).toContain('await whenActionLaneClear();');
  });
});
