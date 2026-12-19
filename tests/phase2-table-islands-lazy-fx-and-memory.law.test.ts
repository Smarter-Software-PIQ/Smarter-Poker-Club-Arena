import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  __resetSharedSecondTickForTests,
  getSharedSecondTickSubscriberCount,
  isSharedSecondTickTimerRunning,
  subscribeSharedSecondTick,
} from '../src/hooks/useSharedSecondTick';
import { isNetworkBlipError, withNetworkBlipRetry } from '../src/utils/networkBlipRetry';
import {
  __resetBackgroundMemoryShedderForTests,
  configureBackgroundShedDelayForTests,
  DEFAULT_BACKGROUND_SHED_DELAY_MS,
  getRegisteredMemoryShedHandlerCount,
  isBackgroundShedTimerArmed,
  registerMemoryShedHandler,
} from '../src/hooks/useBackgroundMemoryShedder';
import {
  __resetFirstPartyPerfTelemetryForTests,
  getPerfTelemetrySessionCount,
  INP_DURATION_THRESHOLD_MS,
  MAX_PERF_REPORTS_PER_SESSION,
  recordTableReconnectDuration,
} from '../src/utils/firstPartyPerfTelemetry';
import { resolveReducedFxState, syncReducedFxAttribute } from '../src/utils/reducedFxSync';
import {
  clearCachedLobbyTablePreviews,
  readLobbyTablePreview,
  rememberLobbyTablePreviews,
} from '../src/utils/lobbyTablePreviewCache';

const ROOT = resolve(__dirname, '..');
const readRepo = (rel: string): string => readFileSync(resolve(ROOT, rel), 'utf8');

describe('Phase 2 Wave D Law: TablePage islands, React.lazy splitting, data-reduced-fx, virtualization, <16ms entry, retry, memory shedding & INP telemetry', () => {
  beforeEach(() => {
    __resetSharedSecondTickForTests();
    __resetBackgroundMemoryShedderForTests();
    __resetFirstPartyPerfTelemetryForTests();
  });

  afterEach(() => {
    __resetSharedSecondTickForTests();
    __resetBackgroundMemoryShedderForTests();
    __resetFirstPartyPerfTelemetryForTests();
    vi.useRealTimers();
  });

  it('1. splits secondary modals/overlays via React.lazy in TablePage, TableModalsLayer, and ClubHomePage and enforces TablePage chunk budget (< 900 KB raw)', () => {
    const tablePage = readRepo('src/pages/TablePage.tsx');
    const modalsLayer = readRepo('src/components/table/TableModalsLayer.tsx');
    const clubHome = readRepo('src/pages/ClubHomePage.tsx');

    for (const name of [
      'TournamentHUD',
      'PineappleDiscard',
      'DesktopLeftDock',
      'SeatNotePreview',
      'DecisionNoteStrip',
      'ShareLinkFallback',
      'TableLoadFailureOverlay',
      'InviteLandedLateOverlay',
      'LightningEndedNotice',
    ]) {
      expect(tablePage, `TablePage must lazy-split ${name}`).toMatch(
        new RegExp(`const\\s+${name}\\s*=\\s*lazy\\(`)
      );
    }

    for (const name of [
      'InsuranceModal',
      'SitOutModal',
      'WaitListModal',
      'CashierModal',
      'LeaderboardPanel',
      'LeaveTableConfirm',
      'SessionHUD',
      'RealTimeResultPanel',
      'AddOnModal',
      'RebuyModal',
      'HandReveal',
      'FinalTableOverlay',
      'HeadsUpOverlay',
    ]) {
      expect(modalsLayer, `TableModalsLayer must lazy-split ${name}`).toMatch(
        new RegExp(`const\\s+${name}\\s*=\\s*React\\.lazy\\(`)
      );
    }

    for (const name of [
      'BBJInfoModal',
      'CreatePrivateMatchModal',
      'ConfirmModal',
      'MidwayMttServerUpdateModal',
    ]) {
      expect(clubHome, `ClubHomePage must lazy-split ${name}`).toMatch(
        new RegExp(`const\\s+${name}\\s*=\\s*lazy\\(`)
      );
    }

    const distAssets = resolve(ROOT, 'dist/assets');
    if (existsSync(distAssets)) {
      const tableChunks = readdirSync(distAssets)
        .filter((f) => /^TablePage-.*\.js$/.test(f))
        .map((f) => ({ file: f, bytes: statSync(resolve(distAssets, f)).size }))
        .sort((a, b) => b.bytes - a.bytes);
      if (tableChunks.length > 0) {
        // Baseline prior to Phase 2 Wave D was 977,190 bytes; enforce < 900,000 bytes ceiling.
        expect(tableChunks[0].bytes).toBeLessThan(900_000);
      }
    }
  });

  it('2. isolates 1 Hz sit-out and RIT countdown ticks into React.memo islands and eliminates top-level 1s TablePage state ticks', () => {
    const tablePage = readRepo('src/pages/TablePage.tsx');
    const modalsLayer = readRepo('src/components/table/TableModalsLayer.tsx');
    const sitOutIsland = readRepo('src/components/table/islands/SitOutFooterIsland.tsx');
    const ritIsland = readRepo('src/components/table/islands/RitCountdownIsland.tsx');

    expect(tablePage).not.toContain('setSitOutTick(');
    expect(tablePage).toContain('<SitOutFooterIsland');
    expect(modalsLayer).toContain('<RitCountdownIsland');
    expect(sitOutIsland).toContain('memo(function SitOutFooterIsland');
    expect(sitOutIsland).toContain('useSharedSecondTick(');
    expect(ritIsland).toContain('memo(function RitCountdownIsland');
    expect(ritIsland).toContain('useSharedSecondTick(');
  });

  it('3. syncs global html[data-reduced-fx="true"] to !enhancedView and disables backdrop-filter GPU blurs in reducedFx.css', () => {
    expect(resolveReducedFxState(false, false)).toBe(true);
    expect(resolveReducedFxState(true, false)).toBe(false);
    expect(resolveReducedFxState(undefined, true)).toBe(true);

    if (typeof document !== 'undefined') {
      syncReducedFxAttribute(false);
      expect(document.documentElement.dataset.reducedFx).toBe('true');
      syncReducedFxAttribute(true);
      expect(document.documentElement.dataset.reducedFx).toBe('false');
    }

    const css = readRepo('src/styles/reducedFx.css');
    expect(css).toContain("html[data-reduced-fx='true']");
    expect(css).toContain('backdrop-filter: none !important;');
    expect(css).toContain('-webkit-backdrop-filter: none !important;');
    // Must never target .action-panel / .seat__card / .table-page * wildcards
    // that shift Blink subpixel composited-layer geometry on scaled felt.
    expect(css).not.toMatch(/html\[data-reduced-fx='true'\]\s+\[class\*='panel'\]/i);
    expect(css).not.toMatch(/html\[data-reduced-fx='true'\]\s+\[class\*='card'\]/i);
    expect(css).not.toMatch(/html\[data-reduced-fx='true'\]\s+\.table-page\s+\*/);

    expect(readRepo('src/pages/TablePage.tsx')).toContain(
      'useReducedFxSync(v8Settings.enhanced_view)'
    );
    expect(readRepo('src/pages/ClubHomePage.tsx')).toContain('useReducedFxSync(enhancedViewPref)');
  });

  it('4. shares a single visibility-aware 1 Hz clock across subscribers and virtualizes ClubHomePage & ClubMembersPage rows', () => {
    vi.useFakeTimers();
    const ticksA: number[] = [];
    const ticksB: number[] = [];
    const unsubA = subscribeSharedSecondTick(() => ticksA.push(Date.now()));
    const unsubB = subscribeSharedSecondTick(() => ticksB.push(Date.now()));

    expect(getSharedSecondTickSubscriberCount()).toBe(2);
    expect(isSharedSecondTickTimerRunning()).toBe(true);

    vi.advanceTimersByTime(1000);
    expect(ticksA).toHaveLength(1);
    expect(ticksB).toHaveLength(1);

    unsubA();
    unsubB();
    expect(getSharedSecondTickSubscriberCount()).toBe(0);
    expect(isSharedSecondTickTimerRunning()).toBe(false);

    const clubHomeCss = readRepo('src/pages/ClubHomePage.css');
    const clubMembersCss = readRepo('src/pages/ClubMembersPage.css');
    expect(clubHomeCss).toContain('content-visibility: auto;');
    expect(clubHomeCss).toContain('contain-intrinsic-size: auto 88px;');
    expect(clubMembersCss).toContain('content-visibility: auto;');
    expect(clubMembersCss).toContain('contain-intrinsic-size: auto 116px;');
  });

  it('5. wires lobby /ws/multi prewarm + tablePreview frame-1 hydration and bounded online-aware withNetworkBlipRetry', async () => {
    const clubHome = readRepo('src/pages/ClubHomePage.tsx');
    const tablePage = readRepo('src/pages/TablePage.tsx');
    const autoSeat = readRepo('src/components/tournament/TournamentAutoSeat.tsx');

    expect(clubHome).toContain('engineSocketMux.prewarm(engineBaseUrl, token)');
    expect(clubHome).toContain("preloadRoute('/table/lobby-idle-prewarm')");
    expect(clubHome).toContain('tablePreview');
    expect(clubHome).toContain('rememberLobbyTablePreviews(tables, club?.name)');
    expect(tablePage).toContain('location.state?.tablePreview');
    expect(tablePage).toContain('readLobbyTablePreview(tableId, rawPreview)');
    expect(tablePage).toContain('withNetworkBlipRetry(readHoleCardsRow');
    expect(autoSeat).toContain('withNetworkBlipRetry(');

    clearCachedLobbyTablePreviews();
    rememberLobbyTablePreviews(
      [
        {
          id: 'tbl-fast-1',
          name: 'Main 1',
          small_blind: 1,
          big_blind: 2,
          max_players: 6,
          game_variant: 'PLO',
          min_buy_in: 40,
          max_buy_in: 200,
        },
      ],
      'Shark Club'
    );
    expect(readLobbyTablePreview('tbl-fast-1')).toMatchObject({
      tableId: 'tbl-fast-1',
      name: 'Main 1',
      smallBlind: 1,
      bigBlind: 2,
      maxPlayers: 6,
      gameVariant: 'PLO',
      minBuyIn: 40,
      maxBuyIn: 200,
    });
    // Rejects mismatched navigation state tableId and falls back to cached table row
    expect(
      readLobbyTablePreview('tbl-fast-1', { tableId: 'other-table', name: 'Wrong Table' })?.name
    ).toBe('Main 1');
    clearCachedLobbyTablePreviews();
    expect(readLobbyTablePreview('tbl-fast-1')).toBeUndefined();

    expect(isNetworkBlipError(new TypeError('Failed to fetch'))).toBe(true);
    expect(isNetworkBlipError(new TypeError('Load failed'))).toBe(true);
    expect(isNetworkBlipError({ code: '42501', message: 'permission denied' })).toBe(false);

    let attempts = 0;
    const value = await withNetworkBlipRetry(
      async () => {
        attempts += 1;
        if (attempts < 2) throw new TypeError('Failed to fetch');
        return 'ok';
      },
      { retries: 2, baseDelayMs: 5 }
    );
    expect(value).toBe('ok');
    expect(attempts).toBe(2);
  });

  it('6. sheds background memory after 30s hidden or freeze while cancelling cleanly on <30s foreground return', () => {
    vi.useFakeTimers();
    expect(DEFAULT_BACKGROUND_SHED_DELAY_MS).toBe(30_000);
    configureBackgroundShedDelayForTests(30_000);

    let sheds = 0;
    const unregister = registerMemoryShedHandler(() => {
      sheds += 1;
    });
    expect(getRegisteredMemoryShedHandlerCount()).toBe(1);

    if (typeof document !== 'undefined') {
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        value: 'hidden',
      });
      document.dispatchEvent(new Event('visibilitychange'));
      expect(isBackgroundShedTimerArmed()).toBe(true);

      // Return after 15s (< 30s) -> must cancel without shedding
      vi.advanceTimersByTime(15_000);
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        value: 'visible',
      });
      document.dispatchEvent(new Event('visibilitychange'));
      expect(isBackgroundShedTimerArmed()).toBe(false);
      expect(sheds).toBe(0);

      // Freeze event sheds immediately
      document.dispatchEvent(new Event('freeze'));
      expect(sheds).toBe(1);
    }

    unregister();
    expect(getRegisteredMemoryShedHandlerCount()).toBe(0);
  });

  it('7. caps first-party INP > 200ms and WS reconnect telemetry at 3 reports/session and loads lazily from TablePage', () => {
    expect(INP_DURATION_THRESHOLD_MS).toBe(200);
    expect(MAX_PERF_REPORTS_PER_SESSION).toBe(3);

    // Below threshold -> ignored
    expect(recordTableReconnectDuration(120, { tableId: 'tbl-1', thresholdMs: 500 })).toBe(false);
    expect(getPerfTelemetrySessionCount()).toBe(0);

    // Above threshold -> capped at 3 per session
    expect(recordTableReconnectDuration(750, { tableId: 'tbl-1', thresholdMs: 500 })).toBe(true);
    expect(recordTableReconnectDuration(900, { tableId: 'tbl-1', thresholdMs: 500 })).toBe(true);
    expect(recordTableReconnectDuration(1200, { tableId: 'tbl-1', thresholdMs: 500 })).toBe(true);
    expect(recordTableReconnectDuration(1500, { tableId: 'tbl-1', thresholdMs: 500 })).toBe(false);
    expect(getPerfTelemetrySessionCount()).toBe(3);

    const tablePage = readRepo('src/pages/TablePage.tsx');
    expect(tablePage).toContain("import('../utils/firstPartyPerfTelemetry')");
    expect(tablePage).not.toMatch(/from\s+['"]\.\.\/utils\/firstPartyPerfTelemetry['"]/);
  });
});
