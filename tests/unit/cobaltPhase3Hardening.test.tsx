import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  TournamentCobaltBrand,
  TournamentCobaltCloseArt,
  TournamentCobaltFrame,
  TournamentCobaltHeaderArt,
} from '../../src/components/tournament/TournamentCobaltFrame';
import { FitTextPauseContext, useFitText } from '../../src/components/lobby/game-cards/useFitText';
import {
  __resetTournamentCobaltPreloadForTests,
  boostTournamentCobaltArtPriority,
  preloadTournamentCobaltArt,
} from '../../src/lib/preloadTournamentCobaltArt';
import {
  __resetTournamentDiagnosticsForTests,
  getTournamentDiagnosticsRollup,
  recordAddOnFunnelEvent,
  recordClockSkewSample,
  recordTournamentStandingsReadFailure,
  setTournamentDiagnosticSink,
} from '../../src/lib/tournamentDiagnostics';
import {
  formatTournamentBounty,
  formatTournamentBreakCountdown,
  formatTournamentChips,
  formatTournamentClock,
  formatTournamentOrdinal,
  formatTournamentPrize,
  formatTournamentWholeStack,
} from '../../src/lib/tournamentFormatting';
import {
  resetTournamentDockStoreForTests,
  setTournamentDockCollapsed,
  subscribeTournamentDock,
  tournamentDockCollapsed,
  tournamentDockCollapsedMultiTable,
} from '../../src/lib/tournamentDockStore';
import { extractTournamentEngineHudSnapshot } from '../../src/services/EngineStateClient';
import {
  clearResolvedAddOnReceipt,
  readResolvedAddOnReceipt,
} from '../../src/services/TournamentPurchaseIntent';
import {
  __resetTournamentStandingsCacheForTests,
  __setBreakEntryJitterForTests,
  pickBreakEntryStandingsJitterMs,
} from '../../src/services/readTournamentStandings';
import { useTableKeyboard } from '../../src/hooks/useTableKeyboard';
import { TableTabBar, type TabInfo } from '../../src/components/table/TableTabBar';
import { TournamentBreakScreen } from '../../src/components/table/TournamentBreakScreen';
import { seedCustomizationAccountSession } from '../e2e/support/completeCustomizationSignIn';

const ROOT = resolve(__dirname, '../..');

vi.mock('../../src/services/SoundService', () => ({
  soundService: {
    isEnabled: vi.fn(() => true),
    playTurnAlert: vi.fn(),
    playTimerWarning: vi.fn(),
    playClick: vi.fn(),
    playError: vi.fn(),
  },
  haptic: {
    light: vi.fn(),
    medium: vi.fn(),
    success: vi.fn(),
    error: vi.fn(),
  },
}));

vi.mock('../../src/utils/serverClock', () => ({
  serverNow: vi.fn(() => Date.now()),
  clockOffsetMs: vi.fn(() => 0),
}));

import { haptic, soundService } from '../../src/services/SoundService';
import { clockOffsetMs, serverNow } from '../../src/utils/serverClock';

describe('Cobalt Phase 3 hardening — sprites, FitText pause, preload, formatting, diagnostics, sync, hotkeys, tabs & break resilience', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    sessionStorage.clear();
    __resetTournamentCobaltPreloadForTests();
    __resetTournamentDiagnosticsForTests();
    __resetTournamentStandingsCacheForTests();
    resetTournamentDockStoreForTests();
  });

  afterEach(() => {
    vi.useRealTimers();
    __resetTournamentCobaltPreloadForTests();
    __resetTournamentDiagnosticsForTests();
    __resetTournamentStandingsCacheForTests();
    resetTournamentDockStoreForTests();
  });

  it('Item #1: TournamentCobaltFrame renders shared CSS sprites with zero nested <svg> elements', () => {
    const { container } = render(
      <div>
        <TournamentCobaltFrame variant="dashboard" />
        <TournamentCobaltFrame variant="break" />
        <TournamentCobaltFrame variant="silver" />
        <TournamentCobaltFrame variant="status" />
        <TournamentCobaltBrand />
        <TournamentCobaltCloseArt />
        <TournamentCobaltHeaderArt />
      </div>
    );
    expect(container.querySelectorAll('svg').length).toBe(0);
    const sprites = container.querySelectorAll<HTMLElement>('.tournament-cobalt__art');
    // The dashboard stays matte silver. The break, button and status each have nine slices.
    expect(container.querySelectorAll('.tournament-cobalt__chrome--dashboard:empty')).toHaveLength(
      1
    );
    for (const variant of ['break', 'silver', 'status']) {
      expect(
        container.querySelectorAll(
          '.tournament-cobalt__chrome--' + variant + ' .tournament-cobalt__slice'
        )
      ).toHaveLength(9);
    }
    expect(sprites.length).toBe(28);
    for (const sprite of Array.from(sprites)) {
      expect(sprite.style.backgroundImage).toContain('approved-reference.webp');
      expect(sprite.style.backgroundSize).toContain('%');
      expect(sprite.style.backgroundPosition).toContain('%');
    }
  });

  it('Item #2: useFitText disconnects ResizeObserver when paused via FitTextPauseContext and re-fits on resume', () => {
    const observed: Element[] = [];
    const disconnected: number[] = [];
    let callback: ResizeObserverCallback | null = null;
    class MockRO {
      constructor(cb: ResizeObserverCallback) {
        callback = cb;
      }
      observe(el: Element) {
        observed.push(el);
      }
      disconnect() {
        disconnected.push(1);
      }
      unobserve() {}
    }
    const prevRO = globalThis.ResizeObserver;
    const prevRAF = globalThis.requestAnimationFrame;
    const prevCAF = globalThis.cancelAnimationFrame;
    globalThis.ResizeObserver = MockRO as unknown as typeof ResizeObserver;
    let rafCount = 0;
    globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
      rafCount += 1;
      cb(16);
      return rafCount;
    }) as typeof requestAnimationFrame;
    globalThis.cancelAnimationFrame = vi.fn();

    function Sample({ text }: { text: string }) {
      const ref = useFitText<HTMLSpanElement>(text, 1, 0.35);
      return (
        <div>
          <span ref={ref}>{text}</span>
        </div>
      );
    }

    try {
      const { rerender, unmount } = render(
        <FitTextPauseContext.Provider value={true}>
          <Sample text="125,000,000" />
        </FitTextPauseContext.Provider>
      );
      expect(observed.length).toBe(0);
      expect(rafCount).toBe(0);

      rerender(
        <FitTextPauseContext.Provider value={false}>
          <Sample text="125,000,000" />
        </FitTextPauseContext.Provider>
      );
      expect(observed.length).toBe(1);
      expect(rafCount).toBe(1);

      // Zero-width display:none resize entry is ignored without scheduling rAF
      act(() => {
        callback?.(
          [{ contentRect: { width: 0, height: 0 } } as ResizeObserverEntry],
          {} as ResizeObserver
        );
      });
      expect(rafCount).toBe(1);

      // Pausing again disconnects the observer cleanly
      rerender(
        <FitTextPauseContext.Provider value={true}>
          <Sample text="125,000,000" />
        </FitTextPauseContext.Provider>
      );
      expect(disconnected.length).toBe(1);
      unmount();
    } finally {
      globalThis.ResizeObserver = prevRO;
      globalThis.requestAnimationFrame = prevRAF;
      globalThis.cancelAnimationFrame = prevCAF;
    }
  });

  it('Item #24: preloadTournamentCobaltArt defaults to low priority and boosts to high without duplicating links', () => {
    preloadTournamentCobaltArt();
    const linksAfterPreload = document.head.querySelectorAll('link[data-ca-cobalt-preload="true"]');
    expect(linksAfterPreload.length).toBe(1);
    expect(linksAfterPreload[0].getAttribute('fetchpriority')).toBe('low');

    boostTournamentCobaltArtPriority();
    const linksAfterBoost = document.head.querySelectorAll('link[data-ca-cobalt-preload="true"]');
    expect(linksAfterBoost.length).toBe(1);
    expect(linksAfterBoost[0].getAttribute('fetchpriority')).toBe('high');
  });

  it('Item #20: tournamentFormatting formats chips, whole stacks, bounties, prizes, ordinals, and clocks cleanly', () => {
    expect(formatTournamentChips(125000)).toBe('125,000');
    expect(formatTournamentChips(12.349)).toBe('12.34');
    expect(formatTournamentWholeStack(42500.9)).toBe('42,500');
    expect(formatTournamentPrize(500, 1)).toBe('500.00');
    expect(formatTournamentBounty(250, 1)).toBe('250');
    expect(formatTournamentBounty(50, 100)).toBe('50');
    expect(formatTournamentOrdinal(1)).toBe('1st');
    expect(formatTournamentOrdinal(2)).toBe('2nd');
    expect(formatTournamentOrdinal(3)).toBe('3rd');
    expect(formatTournamentOrdinal(11)).toBe('11th');
    expect(formatTournamentOrdinal(18)).toBe('18th');
    expect(formatTournamentOrdinal(21)).toBe('21st');
    expect(formatTournamentClock(125)).toBe('2:05');
    expect(formatTournamentClock(3665)).toBe('1:01:05');
    expect(formatTournamentBreakCountdown(45)).toBe('<1m');
    expect(formatTournamentBreakCountdown(840)).toBe('14m');
  });

  it('Item #10: TournamentDiagnostics tracks rollups and emits once-per-threshold TOURNAMENT_DIAGNOSTIC_ALERT', () => {
    const events: Array<{ type: string; payload: Record<string, unknown> }> = [];
    setTournamentDiagnosticSink((type, payload) => events.push({ type, payload }));

    recordAddOnFunnelEvent('rejected', { tournamentId: 't1', reason: 'insufficient' });
    recordAddOnFunnelEvent('rejected', { tournamentId: 't1', reason: 'insufficient' });
    recordAddOnFunnelEvent('rejected', { tournamentId: 't1', reason: 'insufficient' });
    recordAddOnFunnelEvent('rejected', { tournamentId: 't1', reason: 'insufficient' });

    vi.mocked(clockOffsetMs).mockReturnValueOnce(75_000);
    recordClockSkewSample('hud');

    recordTournamentStandingsReadFailure('hud', 't1');
    recordTournamentStandingsReadFailure('break', 't1');
    recordTournamentStandingsReadFailure('break', 't1');

    const rollup = getTournamentDiagnosticsRollup();
    expect(rollup.funnelCounts.rejected).toBe(4);
    expect(rollup.skewBuckets.extreme_gt_60s).toBe(1);
    expect(rollup.standingsFailures).toBe(3);
    expect(rollup.alertsEmitted).toEqual([
      'addon_rejected_burst',
      'clock_skew_extreme',
      'standings_read_failure_burst',
    ]);

    const alerts = events.filter((e) => e.type === 'TOURNAMENT_DIAGNOSTIC_ALERT');
    expect(alerts).toHaveLength(3);
  });

  it('Item #9: readResolvedAddOnReceipt hydrates confirmed add-on across hard refresh and clears cleanly', () => {
    const key = 'ca:tournament-purchase:v1:user-1:tourney-1:addon';
    localStorage.setItem(
      key,
      JSON.stringify({
        version: 1,
        state: 'resolved',
        request: {
          p_tournament_id: 'tourney-1',
          p_user_id: 'user-1',
          p_rebuy_type: 'addon',
          p_cost: 100,
          p_chips: 20000,
          p_current_level: 5,
          p_client_token: null,
        },
      })
    );
    expect(readResolvedAddOnReceipt('tourney-1', 'user-1')).toEqual({ chips: 20000 });
    expect(readResolvedAddOnReceipt('tourney-2', 'user-1')).toBeNull();
    clearResolvedAddOnReceipt('tourney-1', 'user-1');
    expect(readResolvedAddOnReceipt('tourney-1', 'user-1')).toBeNull();
  });

  it('Item #14: extractTournamentEngineHudSnapshot parses valid shared engine HUD fields and ignores empty payloads', () => {
    expect(extractTournamentEngineHudSnapshot(null)).toBeNull();
    expect(extractTournamentEngineHudSnapshot({ hand_number: 4 })).toBeNull();
    expect(
      extractTournamentEngineHudSnapshot({
        tournament_hud_snapshot: {
          tournament_id: 't-1',
          level_number: 6,
          small_blind: 300,
          big_blind: 600,
          ante: 60,
          players_remaining: 18,
          average_stack: 42500.9,
          hand_for_hand: true,
          paid_places: 15,
          is_addon_period: true,
        },
      } as Record<string, unknown>)
    ).toEqual({
      tournamentId: 't-1',
      levelIndex: 5,
      levelNumber: 6,
      smallBlind: 300,
      bigBlind: 600,
      ante: 60,
      playersRemaining: 18,
      averageStack: 42500,
      handForHand: true,
      paidPlaces: 15,
      isAddOnPeriod: true,
    });
  });

  it('Item #18: tournamentDockStore synchronizes collapse changes over BroadcastChannel across windows', () => {
    const channels: MockBC[] = [];
    class MockBC {
      name: string;
      private listeners = new Set<(e: MessageEvent) => void>();
      constructor(name: string) {
        this.name = name;
        channels.push(this);
      }
      addEventListener(_type: string, fn: (e: MessageEvent) => void) {
        this.listeners.add(fn);
      }
      removeEventListener(_type: string, fn: (e: MessageEvent) => void) {
        this.listeners.delete(fn);
      }
      postMessage(data: unknown) {
        for (const ch of channels) {
          if (ch !== this && ch.name === this.name) {
            for (const fn of ch.listeners) fn({ data } as MessageEvent);
          }
        }
      }
      close() {
        const idx = channels.indexOf(this);
        if (idx >= 0) channels.splice(idx, 1);
      }
    }
    const prevBC = globalThis.BroadcastChannel;
    globalThis.BroadcastChannel = MockBC as unknown as typeof BroadcastChannel;
    try {
      const notified = vi.fn();
      const unsub = subscribeTournamentDock(notified);
      expect(tournamentDockCollapsed()).toBe(false);

      // Simulate another browser window broadcasting a collapse update
      const remote = new MockBC('ca.tournamentDock.sync.v1');
      remote.postMessage({ senderId: 'remote-window', kind: 'collapsed', value: true });
      expect(tournamentDockCollapsed()).toBe(true);
      expect(notified).toHaveBeenCalledTimes(1);

      remote.postMessage({ senderId: 'remote-window', kind: 'multiTableCollapsed', value: true });
      expect(tournamentDockCollapsedMultiTable()).toBe(true);
      expect(notified).toHaveBeenCalledTimes(2);

      // Local write broadcasts without throwing
      setTournamentDockCollapsed(false, false);
      expect(tournamentDockCollapsed()).toBe(false);
      remote.close();
      unsub();
    } finally {
      globalThis.BroadcastChannel = prevBC;
    }
  });

  it('Items #7 & #17: Alt+T toggles Cobalt dock and Alt+B toggles break screen without conflicting with single-key hotkeys', () => {
    const onToggleTournamentDock = vi.fn();
    const onToggleBreakMinimize = vi.fn();
    const onDisarmPreAction = vi.fn();
    const onActivateTimeBank = vi.fn();

    function Harness() {
      useTableKeyboard({
        isActive: true,
        isHeroTurn: true,
        isSpectator: false,
        isModalOpen: false,
        onToggleTournamentDock,
        onToggleBreakMinimize,
        onDisarmPreAction,
        onActivateTimeBank,
      });
      return <div />;
    }

    const { unmount } = render(<Harness />);
    fireEvent.keyDown(window, { key: '†', code: 'KeyT', altKey: true });
    expect(onToggleTournamentDock).toHaveBeenCalledTimes(1);
    expect(onActivateTimeBank).not.toHaveBeenCalled();

    fireEvent.keyDown(window, { key: '∫', code: 'KeyB', altKey: true });
    expect(onToggleBreakMinimize).toHaveBeenCalledTimes(1);

    // Escape does not disarm pre-action when an aria-modal dialog is visible
    const modal = document.createElement('div');
    modal.setAttribute('aria-modal', 'true');
    document.body.appendChild(modal);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onDisarmPreAction).not.toHaveBeenCalled();
    modal.remove();
    unmount();

    const sheetSrc = readFileSync(
      resolve(ROOT, 'src/components/table/DesktopShortcutSheet.tsx'),
      'utf8'
    );
    expect(sheetSrc).toContain("keys: 'Alt+T'");
    expect(sheetSrc).toContain("keys: 'Alt+B'");
  });

  it('Item #6: TableTabBar renders background Add-On Open / On Break alerts strictly behind cards and only on inactive tabs', () => {
    const tabs: TabInfo[] = [
      {
        id: 'active-t',
        name: 'Active MTT',
        gameCode: 'NLH',
        isTournament: true,
        isMyTurn: false,
        seated: true,
        heroSeated: true,
        heroInHand: false,
        tournamentAlert: 'addon',
      },
      {
        id: 'bg-addon',
        name: 'Background Add-On',
        gameCode: 'NLH',
        isTournament: true,
        isMyTurn: false,
        seated: true,
        heroSeated: true,
        heroInHand: false,
        tournamentAlert: 'addon',
      },
      {
        id: 'bg-break',
        name: 'Background Break',
        gameCode: 'NLH',
        isTournament: true,
        isMyTurn: false,
        seated: true,
        heroSeated: true,
        heroInHand: false,
        tournamentAlert: 'break',
      },
      {
        id: 'bg-cards',
        name: 'Background With Cards',
        gameCode: 'NLH',
        isTournament: true,
        isMyTurn: false,
        seated: true,
        heroSeated: true,
        heroInHand: true,
        holeCards: 'As,Kd',
        tournamentAlert: 'addon',
      },
    ];
    render(
      <TableTabBar tabs={tabs} activeTabId="active-t" onSelectTab={vi.fn()} onCloseTab={vi.fn()} />
    );
    // Only bg-addon shows background Add-On Open (not active-t, not bg-cards)
    expect(screen.getAllByTestId('background-addon-alert')).toHaveLength(1);
    expect(screen.getAllByTestId('background-break-alert')).toHaveLength(1);
    expect(screen.getByRole('button', { name: /Background Add-On, Add-On Open/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Background Break, On Break/ })).toBeTruthy();
  });

  it('Items #15, #16, #21: TournamentBreakScreen isolates Escape on background tiles, shows Auto badges, and suppresses duplicate cues on wake', () => {
    vi.useFakeTimers();
    const baseMs = 1_800_000_000_000;
    vi.setSystemTime(baseMs);
    vi.mocked(serverNow).mockImplementation(() => Date.now());

    // 1. Background tile (isActive=false) ignores Escape and shows Auto-Add-On/Auto-Rebuy badges
    const { rerender, unmount } = render(
      <TournamentBreakScreen
        isVisible={true}
        isActive={false}
        tournamentName="Sunday Deep Stack"
        phase="counting_down"
        breakTimeRemaining={240}
        breakEndsAtMs={baseMs + 240_000}
        addOnNotice={{ cost: 100, chips: 20000, asset: 'chips' }}
        onAddOn={vi.fn()}
        autoAddOnEnabled={true}
        autoRebuyEnabled={true}
      />
    );
    expect(screen.getByText('Auto Add-On On')).toBeTruthy();
    expect(screen.getByText('Auto Rebuy On')).toBeTruthy();
    fireEvent.keyDown(window, { key: 'Escape' });
    // Still expanded because isActive=false
    expect(screen.getByRole('dialog')).toBeTruthy();

    // 2. Phone lock at 4:00 -> unlock at 0:12 (crosses both 60s Add-On and 15s Resume):
    // must play ONLY the higher-priority 15s resume cue, never double-firing turnAlert + timerWarning.
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    vi.setSystemTime(baseMs + 228_000); // 12s left
    Object.defineProperty(document, 'hidden', { configurable: true, value: false });
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(soundService.playTimerWarning).toHaveBeenCalledTimes(1);
    expect(soundService.playTurnAlert).not.toHaveBeenCalled();
    expect(haptic.medium).toHaveBeenCalledTimes(1);
    expect(haptic.light).not.toHaveBeenCalled();

    // 3. Alt+B toggle sequence minimizes only when isActive=true
    rerender(
      <TournamentBreakScreen
        isVisible={true}
        isActive={true}
        breakMinimizeToggleSeq={1}
        tournamentName="Sunday Deep Stack"
        phase="counting_down"
        breakTimeRemaining={240}
        breakEndsAtMs={baseMs + 240_000}
        addOnNotice={{ cost: 100, chips: 20000, asset: 'chips' }}
        onAddOn={vi.fn()}
      />
    );
    expect(screen.getByRole('button', { name: 'Open Break Screen' })).toBeTruthy();
    unmount();
  });

  it('Item #11 & #13a: seedCustomizationAccountSession seeds only smarter-poker-auth and break jitter bounds cleanly', async () => {
    const scripts: Array<{ fn: (arg: { session: unknown }) => void; arg: { session: unknown } }> =
      [];
    const fakePage = {
      context: () => ({
        addInitScript: vi.fn(
          async (fn: (arg: { session: unknown }) => void, arg: { session: unknown }) => {
            scripts.push({ fn, arg });
          }
        ),
      }),
    };
    const fakeAccount = {
      id: 'acct-123',
      client: {
        auth: {
          getSession: vi.fn(async () => ({
            data: { session: { access_token: 'tok', user: { id: 'acct-123' } } },
          })),
        },
      },
    };
    await seedCustomizationAccountSession(fakePage as never, fakeAccount as never);
    expect(scripts).toHaveLength(1);
    scripts[0].fn(scripts[0].arg);
    expect(JSON.parse(localStorage.getItem('smarter-poker-auth') || '{}').user.id).toBe('acct-123');
    expect(localStorage.getItem('ca_enrolled_device_id')).toBeNull();

    __setBreakEntryJitterForTests(750);
    expect(pickBreakEntryStandingsJitterMs()).toBe(750);
    __setBreakEntryJitterForTests(9999);
    expect(pickBreakEntryStandingsJitterMs()).toBe(1500);
  });

  it('Item #23: TablePage re-entry carries tournamentId in TABLE_SEATED and clears auto-purchase flags on terminal exit', () => {
    const tableSrc = readFileSync(resolve(ROOT, 'src/pages/TablePage.tsx'), 'utf8');
    expect(tableSrc).toContain(
      '...(tableState.tournamentId ? { tournamentId: tableState.tournamentId } : {}),'
    );
    expect(tableSrc).toContain(
      'exitStarted = true;\n            setTournamentAutoRebuy(false);\n            setTournamentAutoAddOn(false);'
    );
    expect(tableSrc).toContain('<FitTextPauseContext.Provider value={!isVisible}>');
  });
});
