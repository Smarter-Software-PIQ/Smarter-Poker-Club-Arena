/**
 * ═══════════════════════════════════════════════════════════════════════════
 *  LAW: WAVE 4A CLIENT SHOWDOWN UX, REALTIME SCALING & RENDER HYGIENE
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Pins the permanent root-cause fixes landed in Wave 4A Track 4A:
 *   1. Showdown hold double-count eliminated; bets sweep aligned to
 *      HAND_COMPLETION.BETS_SWEEP_MS; stillShowingCompletedHand guards ALL
 *      tables and handCompleteTimerRef cancels on hand advance.
 *   2. MTT table_rebalance filters moves[] / live-seated hero / randomized
 *      jitter (250-1,500ms) to prevent 200-500 client DB stampedes.
 *   3. EngineSocketMux adopts in-flight readyState === 0 warm sockets without
 *      closing or resending SUBSCRIBE, and supports replacingTableId on 4-table
 *      committed seat moves.
 *   4. Zero dead postgres_changes bindings on unpublished tournament_players in
 *      TournamentClock, RankingTab, and TournamentDetails; TablePage puts its
 *      t-break postgres_changes bindings on a per-mount channel key.
 *   5. GPU-composited dealFly & confirmShimmer (transform/opacity only),
 *      .motion-lite & coarse-pointer backdrop-filter fallbacks (without
 *      touching .table-room-blur), contain: layout style, scoped squeeze
 *      will-change, entry-chunk ErrorBoundary direct import, engine preconnect,
 *      and deduplicated ButtonImagePreloader.
 *   6. Stabilized callbacks, React.memo on hot table/lobby components,
 *      MultiTablePage 1 Hz clock isolation + isVisible polling pause, WS-gated
 *      10s seat-sitout poll, NATIVE_PAUSE_EVENT heartbeat stop, parallelized
 *      REST waterfalls, seated-scoped PKO bounty queries, in-flight standings
 *      dedup, synchronous 0ms deal presentation, and bounded long-session caches.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { POT_FLOAT_TAIL_MS, winningCardAwardResetAt } from '../src/utils/winningCardTiming';

const ROOT = resolve(__dirname, '..');
const read = (rel: string) => readFileSync(resolve(ROOT, rel), 'utf8');
const stripComments = (src: string) =>
  src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '');

describe('Wave 4A Client Law: showdown hold, realtime scaling, GPU motion & render hygiene', () => {
  it('1. eliminates showdown hold double-count, aligns bets sweep, and guards completed-hand reset on all tables', () => {
    expect(POT_FLOAT_TAIL_MS).toBe(400);
    expect(winningCardAwardResetAt(12_000, { wentToShowdown: true, ritRuns: 1, speed: 1 })).toBe(
      12_000 + POT_FLOAT_TAIL_MS
    );
    expect(winningCardAwardResetAt(12_000, { wentToShowdown: true, ritRuns: 2, speed: 0.75 })).toBe(
      12_000 + POT_FLOAT_TAIL_MS
    );
    expect(winningCardAwardResetAt(12_000, { wentToShowdown: false, ritRuns: 1, speed: 1 })).toBe(
      12_000 + POT_FLOAT_TAIL_MS
    );

    const tp = stripComments(read('src/pages/TablePage.tsx'));
    expect(tp).toContain('HAND_COMPLETION.BETS_SWEEP_MS * getAnimationSpeed()');
    expect(tp).toContain('betsSweepOwed: finalMask.some(Boolean)');
    expect(tp).toContain('const handCompleteHandNumberRef = useRef<number>(0);');
    expect(tp).toContain('mapped.handNumber > handCompleteHandNumberRef.current');
    expect(tp).not.toMatch(
      /const stillShowingCompletedHand = \(\) =>\s*!lightningRoomRef\.current \|\|/
    );
  });

  it('2. prevents MTT table_rebalance thundering herds via moves filtering and randomized jitter', () => {
    const hook = read('src/hooks/useTournamentRebalance.ts');
    expect(hook).toContain('export const REBALANCE_JITTER_MIN_MS = 250;');
    expect(hook).toContain('export const REBALANCE_JITTER_MAX_MS = 1_500;');
    expect(hook).toContain('export function classifyRebalanceBroadcast(');

    const tp = read('src/pages/TablePage.tsx');
    expect(tp).toContain('classifyRebalanceBroadcast(data?.payload, userId, tableId)');
    expect(tp).toContain('pickRebalanceJitterMs()');
  });

  it('3. adopts in-flight warm facades on seat moves and releases replacingTableId when 4-tabling', () => {
    const mux = read('src/services/EngineSocketMux.ts');
    expect(mux).toContain('_adoptInFlight()');
    expect(mux).toContain('adoptInFlightWarm');
    expect(mux).toContain('replacingTableId?: string');

    const warmup = read('src/services/tableWarmup.ts');
    expect(warmup).toContain('replacingTableId?: string');
    expect(warmup).toContain('entry.facade.isWarmSubscription?.() !== false');
  });

  it('4. removes dead unpublished tournament_players postgres_changes and isolates TablePage t-break postgres_changes per mount', () => {
    for (const rel of [
      'src/components/tournament/TournamentClock.tsx',
      'src/components/tournament/details/RankingTab.tsx',
      'src/pages/tournament/TournamentDetails.tsx',
    ]) {
      expect(
        stripComments(read(rel)),
        `${rel} must not subscribe to unpublished tournament_players`
      ).not.toMatch(/table:\s*['"]tournament_players['"]/);
    }

    const tp = stripComments(read('src/pages/TablePage.tsx'));
    expect(tp).toContain('`t-break-pg-${durableTournamentId}-${breakPgSuffix}`');
    expect(tp).toContain('masterBus.removeRegisteredChannel(breakPgChanKey, breakPgChannel)');
  });

  it('5. uses GPU-composited dealFly/confirmShimmer, touch/motion-lite backdrop fallbacks, entry-chunk direct ErrorBoundary import, engine preconnect, and deduplicated ButtonImagePreloader', () => {
    const dealCss = stripComments(read('src/components/table/DealAnimation.css'));
    const dealFly = dealCss.slice(
      dealCss.indexOf('@keyframes dealFly'),
      dealCss.indexOf('@keyframes dealTrail')
    );
    expect(dealCss).toContain('container-type: size;');
    expect(dealFly).toContain('translate3d(');
    expect(dealFly).not.toMatch(/\b(?:left|top|filter)\s*:/);

    const dealTsx = read('src/components/table/DealAnimation.tsx');
    expect(dealTsx).toContain("'--delta-x':");
    expect(dealTsx).toContain("'--delta-y':");

    const actionCss = stripComments(read('src/components/table/ActionPanel.css'));
    const shimmer = actionCss.slice(actionCss.indexOf('@keyframes confirmShimmer'));
    expect(shimmer.slice(0, shimmer.indexOf('}'))).toContain('translateX(');
    expect(actionCss).toContain('contain: layout style;');
    expect(actionCss).toContain('.motion-lite .action-panel');
    expect(actionCss).toContain('@media (hover: none) and (pointer: coarse)');

    const seatCss = stripComments(read('src/components/table/SeatSlot.css'));
    expect(seatCss).toMatch(
      /\.seat__cards--squeeze\[data-peeling\][\s\S]*?will-change:\s*clip-path/
    );

    const tableCss = stripComments(read('src/pages/TablePage.css'));
    expect(tableCss).toContain('.seat-slot');
    expect(tableCss).toContain('contain: layout style;');
    expect(tableCss).toContain('.motion-lite .table-page .seat__info');
    expect(tableCss).toContain('@media (hover: none) and (pointer: coarse)');

    const mainTsx = stripComments(read('src/main.tsx'));
    expect(mainTsx).toContain("import ErrorBoundary from './components/common/ErrorBoundary';");
    expect(mainTsx).not.toMatch(/from\s+['"]\.\/components\/common['"]/);

    const html = read('index.html');
    expect(html).toContain(
      '<link rel="preconnect" href="https://engine.smarter.poker" crossorigin />'
    );

    const preloader = read('src/components/table/ButtonImagePreloader.tsx');
    expect(preloader).toContain('let buttonImagesPreloaded = false;');
    expect(preloader).toContain('React.memo(ButtonImagePreloaderImpl)');
  });

  it('6. enforces memoization, isolated 1 Hz MultiTablePage clock, paused hidden lobby polling, WS-gated sit-out poll, parallel REST calls, and bounded long-session caches', () => {
    for (const [rel, pattern] of [
      ['src/components/table/ActionPanel.tsx', /memo\(ActionPanelImpl\)/],
      ['src/components/table/TableChat.tsx', /React\.memo\(TableChatImpl\)/],
      ['src/components/table/ChipAnimation.tsx', /memo\(ChipAnimationManagerImpl\)/],
      ['src/components/table/PreActionBar.tsx', /memo\(PreActionBarImpl\)/],
      ['src/components/table/TableHUD.tsx', /React\.memo\(TableHUDImpl\)/],
      [
        'src/components/table/TournamentBreakScreen.tsx',
        /React\.memo\(TournamentBreakScreenImpl\)/,
      ],
      ['src/pages/ClubHomePage.tsx', /memo\(function ClubHomePage/],
      ['src/pages/tournament/TournamentDetails.tsx', /memo\(function TournamentDetailsBody/],
    ] as const) {
      expect(read(rel), `${rel} must be wrapped in React.memo`).toMatch(pattern);
    }

    const mtp = read('src/pages/MultiTablePage.tsx');
    expect(mtp).not.toContain('const [nowMs, setNowMs] = useState');
    expect(mtp).toContain('createMultiTableClockStore');
    expect(mtp).toContain('isVisible={contentVisible}');

    const club = read('src/pages/ClubHomePage.tsx');
    expect(club).toContain(
      'if (!isCurrent() || occupancyInFlight || !isVisibleRef.current) return;'
    );
    expect(club).toContain('if (!isVisibleRef.current) return;');

    const details = read('src/pages/tournament/TournamentDetails.tsx');
    expect(details).toContain('if (document.hidden || !isVisibleRef.current) return;');
    expect(details).toContain('await Promise.all([');

    const tp = read('src/pages/TablePage.tsx');
    expect(tp).toContain("if (engineWsStatusRef.current === 'connected') {");
    expect(tp).toContain('if (!heroLocallySeated || heroSeatedWithChipsInSnap)');
    expect(tp).toContain('window.addEventListener(NATIVE_PAUSE_EVENT, stopHeartbeat);');
    expect(tp).toContain('if (beatMs <= 0) {');
    expect(tp).toContain("bountyQuery.in('user_id', seatedIds)");
    expect(tp).not.toContain('boardStage={tableState.boardStage}');

    const standings = read('src/services/readTournamentStandings.ts');
    expect(standings).toContain('inFlightStandings');

    const hud = read('src/services/playerHud/PlayerHudService.ts');
    expect(hud).toContain('MAX_PLAYER_HUD_TABLES');
    expect(hud).toContain('MAX_PLAYER_HUD_PLAYERS');

    const chat = read('src/hooks/useTableChat.ts');
    expect(chat).toContain('MAX_SHOWN_ROW_IDS');

    const animQ = read('src/hooks/useAnimationQueue.ts');
    expect(animQ).toContain('advanceTimerRef');
  });
});
