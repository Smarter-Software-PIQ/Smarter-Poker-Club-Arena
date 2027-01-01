import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { useFitText } from '../../src/components/lobby/game-cards/useFitText';
import {
  preloadTournamentCobaltArt,
  __resetTournamentCobaltPreloadForTests,
} from '../../src/lib/preloadTournamentCobaltArt';
import {
  forgetTableKindsForTest,
  knownTableTournamentId,
  rememberTableTournamentId,
} from '../../src/lib/tableKindMemory';
import {
  resetTournamentDockStoreForTests,
  setTournamentDockCollapsed,
  subscribeTournamentDock,
  toggleTournamentDockCollapsed,
  toggleTournamentDockCollapsedFor,
  tournamentDockCollapsed,
  tournamentDockCollapsedFor,
  tournamentDockCollapsedMultiTable,
} from '../../src/lib/tournamentDockStore';
import {
  __resetTournamentDiagnosticsForTests,
  bucketClockOffsetMs,
  recordAddOnFunnelEvent,
  recordClockSkewSample,
  setTournamentDiagnosticSink,
} from '../../src/lib/tournamentDiagnostics';
import { __resetServerClock, recordServerTime } from '../../src/utils/serverClock';
import AddOnModal from '../../src/components/table/AddOnModal';
import { SeatStackText } from '../../src/components/table/SeatStackText';

const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');

function FitTextProbe({ text }: { text: string }) {
  const ref = useFitText<HTMLSpanElement>(text, 1, 0.05);
  return (
    <div style={{ width: '80px' }}>
      <span ref={ref}>{text}</span>
    </div>
  );
}

describe('Cobalt Phase 2 hardening — perf, zero-CLS, multi-table store, diagnostics, AddOnModal, and a11y', () => {
  const originalRO = globalThis.ResizeObserver;
  const originalRAF = globalThis.requestAnimationFrame;
  const originalCAF = globalThis.cancelAnimationFrame;

  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    resetTournamentDockStoreForTests();
    forgetTableKindsForTest();
    __resetTournamentCobaltPreloadForTests();
    __resetTournamentDiagnosticsForTests();
    __resetServerClock();
  });

  afterEach(() => {
    cleanup();
    globalThis.ResizeObserver = originalRO;
    globalThis.requestAnimationFrame = originalRAF;
    globalThis.cancelAnimationFrame = originalCAF;
    vi.restoreAllMocks();
  });

  it('useFitText ignores height-only ResizeObserver ticks while still refitting width changes and empty entries', () => {
    let roCallback: ResizeObserverCallback | null = null;
    const rafQueue: FrameRequestCallback[] = [];
    globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
      rafQueue.push(cb);
      return rafQueue.length;
    }) as typeof requestAnimationFrame;
    globalThis.cancelAnimationFrame = vi.fn();
    globalThis.ResizeObserver = class MockRO {
      constructor(cb: ResizeObserverCallback) {
        roCallback = cb;
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;

    const flushRaf = () => {
      while (rafQueue.length > 0) {
        const cb = rafQueue.shift()!;
        cb(0);
      }
    };

    render(<FitTextProbe text="125,000,000" />);
    // Initial mount queues 1 rAF
    expect(rafQueue.length).toBe(1);
    flushRaf();

    // First RO entry records width=80 -> queues 1 rAF
    roCallback?.(
      [{ contentRect: { width: 80, height: 20 } } as ResizeObserverEntry],
      {} as ResizeObserver
    );
    expect(rafQueue.length).toBe(1);
    flushRaf();

    // Height-only change (width still 80) -> MUST NOT re-queue a layout pass
    roCallback?.(
      [{ contentRect: { width: 80, height: 28 } } as ResizeObserverEntry],
      {} as ResizeObserver
    );
    expect(rafQueue.length).toBe(0);

    // Sub-half-pixel jitter -> MUST NOT re-queue
    roCallback?.(
      [{ contentRect: { width: 80.2, height: 24 } } as ResizeObserverEntry],
      {} as ResizeObserver
    );
    expect(rafQueue.length).toBe(0);

    // Horizontal width change >= 0.5px -> DOES re-queue
    roCallback?.(
      [{ contentRect: { width: 96, height: 24 } } as ResizeObserverEntry],
      {} as ResizeObserver
    );
    expect(rafQueue.length).toBe(1);
    flushRaf();

    // Fixed width with zone font-size change (Desktop Text Size Large/XL) -> DOES re-queue
    const zone = document.querySelector('span')!.parentElement!;
    zone.style.fontSize = '22px';
    roCallback?.(
      [{ contentRect: { width: 96, height: 30 } } as ResizeObserverEntry],
      {} as ResizeObserver
    );
    expect(rafQueue.length).toBe(1);
    flushRaf();

    // Empty entries fallback (preserved for test harnesses) -> DOES re-queue
    roCallback?.([], {} as ResizeObserver);
    expect(rafQueue.length).toBe(1);
    flushRaf();
  });

  it('preloadTournamentCobaltArt injects exactly one WebP preload link per session', () => {
    preloadTournamentCobaltArt();
    preloadTournamentCobaltArt();
    preloadTournamentCobaltArt();
    const links = document.head.querySelectorAll('link[data-ca-cobalt-preload="true"]');
    expect(links).toHaveLength(1);
    expect(links[0].getAttribute('rel')).toBe('preload');
    expect(links[0].getAttribute('as')).toBe('image');
    expect(links[0].getAttribute('type')).toBe('image/webp');
    expect(links[0].getAttribute('href')).toContain(
      'assets/club-buttons/cobalt-dashboard/approved-reference.webp'
    );
  });

  it('tableKindMemory remembers tournamentId across memory and sessionStorage for zero-CLS remount', () => {
    expect(knownTableTournamentId('tbl-1')).toBeUndefined();
    rememberTableTournamentId('tbl-1', 'tourn-99');
    expect(knownTableTournamentId('tbl-1')).toBe('tourn-99');
    expect(sessionStorage.getItem('ca:table-tournament-id:v1')).toContain('tourn-99');
    forgetTableKindsForTest();
    expect(knownTableTournamentId('tbl-1')).toBeUndefined();
  });

  it('tournamentDockStore keeps single-table and multi-table collapse preferences independent and syncs storage events', () => {
    const notify = vi.fn();
    const unsub = subscribeTournamentDock(notify);

    expect(tournamentDockCollapsed()).toBe(false);
    expect(tournamentDockCollapsedMultiTable()).toBe(false);

    // Collapse in multi-table mode -> single-table stays expanded
    toggleTournamentDockCollapsedFor(true);
    expect(tournamentDockCollapsedFor(true)).toBe(true);
    expect(tournamentDockCollapsedFor(false)).toBe(false);
    expect(localStorage.getItem('ca.tournamentDock.collapsed.multiTable')).toBe('1');

    // Expand in single-table via explicit setter, then collapse single-table -> multi-table stays collapsed
    setTournamentDockCollapsed(true, false);
    expect(tournamentDockCollapsed()).toBe(true);
    toggleTournamentDockCollapsed();
    expect(tournamentDockCollapsed()).toBe(false);
    expect(tournamentDockCollapsedMultiTable()).toBe(true);

    // Cross-tab localStorage.clear() resets both keys
    window.dispatchEvent(new StorageEvent('storage', { key: null, newValue: null }));
    expect(tournamentDockCollapsed()).toBe(false);
    expect(tournamentDockCollapsedMultiTable()).toBe(false);
    expect(notify).toHaveBeenCalled();

    unsub();
  });

  it('first-party tournament diagnostics record anonymized funnel and clock-skew buckets without throwing', () => {
    const events: Array<{ type: string; payload: Record<string, unknown> }> = [];
    setTournamentDiagnosticSink((type, payload) => events.push({ type, payload }));

    expect(bucketClockOffsetMs(120)).toBe('synced_lt_500ms');
    expect(bucketClockOffsetMs(1500)).toBe('minor_500ms_2s');
    expect(bucketClockOffsetMs(-4500)).toBe('moderate_2s_10s');
    expect(bucketClockOffsetMs(25_000)).toBe('large_10s_60s');
    expect(bucketClockOffsetMs(120_000)).toBe('extreme_gt_60s');

    // Simulate 5s client clock skew ahead of server
    recordServerTime(Date.now() - 5_000);
    recordClockSkewSample('break');
    recordClockSkewSample('break'); // once per source per session
    recordAddOnFunnelEvent('cta_shown', { tournamentId: 't-1', arenaAsset: 'chips' });

    const skewEvents = events.filter((e) => e.type === 'TOURNAMENT_CLOCK_SKEW');
    expect(skewEvents).toHaveLength(1);
    expect(skewEvents[0].payload.source).toBe('break');
    expect(skewEvents[0].payload.offsetBucket).toBe('moderate_2s_10s');

    const funnelEvents = events.filter((e) => e.type === 'TOURNAMENT_ADDON_FUNNEL');
    expect(funnelEvents).toHaveLength(1);
    expect(funnelEvents[0].payload.stage).toBe('cta_shown');
    expect(funnelEvents[0].payload.arenaAsset).toBe('chips');
  });

  it('AddOnModal shows exact shortfall and top-up shortcut without offering chip conversion on diamond tables', () => {
    const onTopUp = vi.fn();
    const events: Array<{ type: string; payload: Record<string, unknown> }> = [];
    setTournamentDiagnosticSink((type, payload) => events.push({ type, payload }));

    const { rerender } = render(
      <AddOnModal
        isVisible={true}
        arenaAsset="chips"
        addOnCost={100}
        addOnFee={10}
        addOnChips={10000}
        walletBalance={80}
        timeRemaining={45}
        onAccept={async () => true}
        onDecline={vi.fn()}
        onTopUpAccount={onTopUp}
        tournamentId="t-chips"
      />
    );

    const alert = screen.getByRole('alert');
    expect(alert.textContent).toMatch(/you need 110 chips/i);
    expect(alert.textContent).toMatch(/30 chips short/i);
    const cashierBtn = screen.getByRole('button', { name: 'Open Cashier' });
    fireEvent.click(cashierBtn);
    expect(onTopUp).toHaveBeenCalledTimes(1);
    expect(events.some((e) => e.payload.stage === 'topup_clicked')).toBe(true);

    rerender(
      <AddOnModal
        isVisible={true}
        arenaAsset="diamonds"
        addOnCost={100}
        addOnFee={0}
        addOnChips={10000}
        walletBalance={40}
        timeRemaining={45}
        onAccept={async () => true}
        onDecline={vi.fn()}
        onTopUpAccount={onTopUp}
        tournamentId="t-diamonds"
      />
    );

    expect(screen.getByRole('alert').textContent).toMatch(/60 diamonds short/i);
    expect(screen.getByRole('button', { name: 'Get Diamonds' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Open Cashier' })).toBeNull();
  });

  it('SeatStackText renders 9-digit MTT stacks, non-US separators, and large BB values cleanly', () => {
    for (const label of ['125,000,000', '125.000.000', '125\u202f000\u202f000', '12,345 BB']) {
      const { unmount } = render(
        <div className="seat__stack">
          <SeatStackText text={label} />
        </div>
      );
      const span = document.querySelector('.seat__stack-text');
      expect(span?.textContent).toBe(label);
      unmount();
    }
  });

  it('pins Wave 3 CSS reduced-motion, centered PKO bounty caps, and TournamentLobbyModal aria-modal fixes', () => {
    const seatCss = read('src/components/table/SeatSlot.css');
    expect(seatCss).toContain(".seat--winner .seat__info[data-motion='keep']::after");
    expect(seatCss).toContain(".seat__info[data-motion='keep'] .seat__stack {");
    expect(seatCss).toContain('max-width: 96px;');
    expect(seatCss).toContain('translateX(-50%) scaleX(var(--sp-bounty-fit, 1))');
    expect(seatCss).toContain('top: var(--sp-bounty-top,');
    expect(seatCss).not.toMatch(
      /\.seat-wrapper--cap[^{}]*\.seat__bounty\s*\{[^}]*calc\(100% - 2px\)/
    );

    const lobbyModal = read('src/components/table/TournamentLobbyModal.tsx');
    expect(lobbyModal).toContain("aria-modal={isOpen ? 'true' : undefined}");
    expect(lobbyModal).toContain('aria-hidden={!isOpen || undefined}');

    const walletCss = read('src/components/wallet/DiamondWalletModal.css');
    const walletZ = Number(
      walletCss.match(/\.diamond-wallet-backdrop[\s\S]*?z-index:\s*(\d+)/)?.[1]
    );
    expect(walletZ).toBeGreaterThan(9999);
  });
});

// Touch-swipe and Wave 2 HUD / Break interactions are also exercised below
describe('TournamentBreakScreen Wave 2 interactions — drawer links, hidden modal Escape, urgency cues & final table title', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    __resetServerClock();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('ignores hidden display:none modals on Escape, opens quick links, and renders Final Table / server break titles', async () => {
    const { TournamentBreakScreen } =
      await import('../../src/components/table/TournamentBreakScreen');
    const onLobby = vi.fn();
    const onHandHistory = vi.fn();
    const endsAt = Date.now() + 12_000;

    // Hidden TournamentLobbyModal left mounted in DOM must NOT block Escape
    const hiddenOverlay = document.createElement('div');
    hiddenOverlay.style.display = 'none';
    const hiddenModal = document.createElement('div');
    hiddenModal.setAttribute('role', 'dialog');
    hiddenModal.setAttribute('aria-modal', 'true');
    hiddenOverlay.appendChild(hiddenModal);
    document.body.appendChild(hiddenOverlay);

    try {
      const { rerender } = render(
        <TournamentBreakScreen
          isVisible={true}
          breakTimeRemaining={60}
          breakEndsAtMs={endsAt}
          phase="counting_down"
          tournamentName="Sunday Main"
          isFinalTable={true}
          onOpenTournamentLobby={onLobby}
          onOpenHandHistory={onHandHistory}
        />
      );

      expect(screen.getByRole('heading', { name: 'Final Table Break' })).toBeTruthy();
      // <= 15s resume urgency class is active on the timer
      expect(screen.getByRole('timer').className).toContain('break-screen__time--urgent');

      fireEvent.click(screen.getByRole('button', { name: 'Payouts' }));
      fireEvent.click(screen.getByRole('button', { name: 'Standings' }));
      fireEvent.click(screen.getByRole('button', { name: 'Blinds' }));
      fireEvent.click(screen.getByRole('button', { name: 'Hand History' }));
      expect(onLobby).toHaveBeenNthCalledWith(1, 'rewards');
      expect(onLobby).toHaveBeenNthCalledWith(2, 'ranking');
      expect(onLobby).toHaveBeenNthCalledWith(3, 'blinds');
      expect(onHandHistory).toHaveBeenCalledTimes(1);

      // Server-provided breakTitle overrides Final Table Break (and strips em dashes)
      rerender(
        <TournamentBreakScreen
          isVisible={true}
          breakTimeRemaining={60}
          breakEndsAtMs={endsAt}
          phase="counting_down"
          tournamentName="Sunday Main"
          isFinalTable={true}
          breakTitle="hourly sync — break"
          onOpenTournamentLobby={onLobby}
          onOpenHandHistory={onHandHistory}
        />
      );
      expect(screen.getByRole('heading', { name: 'Hourly Sync - Break' })).toBeTruthy();

      // Escape still minimizes because the sibling modal is display:none
      fireEvent.keyDown(window, { key: 'Escape' });
      expect(screen.getByRole('button', { name: 'Open Break Screen' })).toBeTruthy();

      // Countdown still expires cleanly via leaf clock store
      await act(async () => {
        vi.advanceTimersByTime(13_000);
      });
      expect(screen.queryByRole('button', { name: 'Open Break Screen' })).toBeNull();
    } finally {
      hiddenOverlay.remove();
    }
  });
});
