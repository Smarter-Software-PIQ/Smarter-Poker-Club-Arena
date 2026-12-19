import React, { useState } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  __resetSharedSecondTickForTests,
  getSharedSecondTickSubscriberCount,
  isSharedSecondTickTimerRunning,
  useSharedSecondTick,
} from '../../src/hooks/useSharedSecondTick';
import { SitOutFooterIsland } from '../../src/components/table/islands/SitOutFooterIsland';
import { RitCountdownIsland } from '../../src/components/table/islands/RitCountdownIsland';
import { withNetworkBlipRetry } from '../../src/utils/networkBlipRetry';
import {
  __resetBackgroundMemoryShedderForTests,
  useBackgroundMemoryShedder,
} from '../../src/hooks/useBackgroundMemoryShedder';
import {
  __resetFirstPartyPerfTelemetryForTests,
  getPerfTelemetrySessionCount,
  observeTableActionInp,
  recordTableReconnectDuration,
} from '../../src/utils/firstPartyPerfTelemetry';
import { useReducedFxSync } from '../../src/utils/reducedFxSync';

vi.mock('../../src/utils/errorReporter', () => ({
  reportClientWarning: vi.fn(),
  reportError: vi.fn(),
}));

describe('Phase 2 Wave D Behavioral Suite: Islands, Shared 1Hz Clock, Online Retry, Memory Shedding & INP Telemetry', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'visible',
    });
    Object.defineProperty(window.navigator, 'onLine', {
      configurable: true,
      value: true,
    });
    __resetSharedSecondTickForTests();
    __resetBackgroundMemoryShedderForTests();
    __resetFirstPartyPerfTelemetryForTests();
  });

  afterEach(() => {
    cleanup();
    __resetSharedSecondTickForTests();
    __resetBackgroundMemoryShedderForTests();
    __resetFirstPartyPerfTelemetryForTests();
    vi.useRealTimers();
  });

  it('isolates 1 Hz countdown ticks inside SitOutFooterIsland without re-rendering parent host', () => {
    let parentRenders = 0;
    const sitOutSince = Date.now();
    const onSitBackIn = vi.fn();

    function ParentHost() {
      parentRenders += 1;
      const [label] = useState<'You Are Sitting Out'>('You Are Sitting Out');
      return (
        <div className="spectator-footer-bar" data-state="sitting-out">
          <SitOutFooterIsland
            sitOutSince={sitOutSince}
            isTournament={false}
            isVisible={true}
            blindOff={false}
            subject={label}
          />
          <button type="button" className="spectator-footer-bar__cta" onClick={onSitBackIn}>
            I&apos;m Back
          </button>
        </div>
      );
    }

    render(<ParentHost />);
    expect(parentRenders).toBe(1);
    expect(screen.getByRole('status').textContent).toContain('You Are Sitting Out');

    act(() => {
      vi.advanceTimersByTime(3_000);
    });
    // Parent NEVER re-rendered across 3 one-second ticks!
    expect(parentRenders).toBe(1);

    fireEvent.click(screen.getByRole('button', { name: "I'm Back" }));
    expect(onSitBackIn).toHaveBeenCalledTimes(1);
  });

  it('isolates 1 Hz RIT countdown inside RitCountdownIsland and unsubscribes once expired', () => {
    let parentRenders = 0;
    const deadlineAtMs = Date.now() + 2_000;

    function ParentHost() {
      parentRenders += 1;
      return (
        <RitCountdownIsland
          isOpen={true}
          isVisible={true}
          deadlineAtMs={deadlineAtMs}
          fallbackTimeRemaining={10}
        >
          {(remaining) => <div data-testid="rit-left">{remaining}</div>}
        </RitCountdownIsland>
      );
    }

    render(<ParentHost />);
    expect(parentRenders).toBe(1);
    expect(screen.getByTestId('rit-left').textContent).toBe('2');
    expect(getSharedSecondTickSubscriberCount()).toBe(1);

    act(() => {
      vi.advanceTimersByTime(1_000);
    });
    expect(screen.getByTestId('rit-left').textContent).toBe('1');
    expect(parentRenders).toBe(1);

    act(() => {
      vi.advanceTimersByTime(1_500);
    });
    expect(screen.getByTestId('rit-left').textContent).toBe('0');
    // Unsubscribes at 0 so expired RIT prompts consume zero background ticks
    expect(getSharedSecondTickSubscriberCount()).toBe(0);
    expect(isSharedSecondTickTimerRunning()).toBe(false);
  });

  it('pauses useSharedSecondTick when document is hidden and emits an immediate tick on visible return', () => {
    function ClockConsumer({ id }: { id: string }) {
      const now = useSharedSecondTick(true);
      return <span data-testid={id}>{now}</span>;
    }

    render(
      <>
        <ClockConsumer id="clock-a" />
        <ClockConsumer id="clock-b" />
      </>
    );

    expect(getSharedSecondTickSubscriberCount()).toBe(2);
    expect(isSharedSecondTickTimerRunning()).toBe(true);
    const beforeHide = Number(screen.getByTestId('clock-a').textContent);

    act(() => {
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        value: 'hidden',
      });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(isSharedSecondTickTimerRunning()).toBe(false);

    act(() => {
      vi.advanceTimersByTime(5_000);
    });
    // Still frozen while hidden
    expect(Number(screen.getByTestId('clock-a').textContent)).toBe(beforeHide);

    act(() => {
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        value: 'visible',
      });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    // Immediately refreshed on visibility restoration and restarted 1 Hz timer
    expect(Number(screen.getByTestId('clock-a').textContent)).toBeGreaterThanOrEqual(
      beforeHide + 5_000
    );
    expect(screen.getByTestId('clock-a').textContent).toBe(
      screen.getByTestId('clock-b').textContent
    );
    expect(isSharedSecondTickTimerRunning()).toBe(true);
  });

  it('pauses withNetworkBlipRetry while offline and wakes immediately on window online event', async () => {
    Object.defineProperty(window.navigator, 'onLine', {
      configurable: true,
      value: false,
    });

    let calls = 0;
    const promise = withNetworkBlipRetry(
      async () => {
        calls += 1;
        if (calls === 1) throw new TypeError('Load failed');
        return 'recovered';
      },
      { retries: 2, baseDelayMs: 200, maxOfflineWaitMs: 10_000 }
    );

    // First call runs immediately and fails; retry waits because navigator.onLine === false
    await act(async () => {
      await Promise.resolve();
    });
    expect(calls).toBe(1);

    // Advance 2s while still offline -> should NOT waste retry budget offline
    await act(async () => {
      vi.advanceTimersByTime(2_000);
    });
    expect(calls).toBe(1);

    // Device reconnects -> wakes immediately without waiting for maxOfflineWaitMs
    Object.defineProperty(window.navigator, 'onLine', {
      configurable: true,
      value: true,
    });
    await act(async () => {
      window.dispatchEvent(new Event('online'));
      await Promise.resolve();
    });

    await expect(promise).resolves.toBe('recovered');
    expect(calls).toBe(2);
  });

  it('syncs html[data-reduced-fx] via useReducedFxSync and fires useBackgroundMemoryShedder after 30s hidden', () => {
    const onShed = vi.fn();

    function Harness({ enhanced }: { enhanced: boolean }) {
      useReducedFxSync(enhanced);
      useBackgroundMemoryShedder(onShed);
      return null;
    }

    const { rerender } = render(<Harness enhanced={false} />);
    expect(document.documentElement.dataset.reducedFx).toBe('true');

    rerender(<Harness enhanced={true} />);
    expect(document.documentElement.dataset.reducedFx).toBe('false');

    act(() => {
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        value: 'hidden',
      });
      document.dispatchEvent(new Event('visibilitychange'));
      vi.advanceTimersByTime(29_999);
    });
    expect(onShed).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(onShed).toHaveBeenCalledTimes(1);
  });

  it('observes slow action-button INP (>200ms) while seated and enforces 3-report session cap', () => {
    let observerCallback: ((list: { getEntries: () => PerformanceEntry[] }) => void) | null = null;
    const disconnectSpy = vi.fn();

    class MockPerformanceObserver {
      static supportedEntryTypes = ['event'];
      constructor(cb: (list: { getEntries: () => PerformanceEntry[] }) => void) {
        observerCallback = cb;
      }
      observe() {}
      disconnect() {
        disconnectSpy();
      }
    }

    const originalPO = globalThis.PerformanceObserver;
    (globalThis as unknown as { PerformanceObserver: unknown }).PerformanceObserver =
      MockPerformanceObserver;

    try {
      const actionBtn = document.createElement('button');
      actionBtn.className = 'action-btn action-btn--call';
      document.body.appendChild(actionBtn);

      const stop = observeTableActionInp({
        tableId: 'table-inp-1',
        isSeated: () => true,
      });

      expect(observerCallback).not.toBeNull();
      observerCallback!({
        getEntries: () => [
          {
            name: 'pointerup',
            entryType: 'event',
            startTime: 10,
            duration: 264,
            toJSON: () => ({}),
            target: actionBtn,
          } as unknown as PerformanceEntry,
        ],
      });

      expect(getPerfTelemetrySessionCount()).toBe(1);

      recordTableReconnectDuration(820, { tableId: 'table-inp-1' });
      recordTableReconnectDuration(950, { tableId: 'table-inp-1' });
      recordTableReconnectDuration(1100, { tableId: 'table-inp-1' });
      expect(getPerfTelemetrySessionCount()).toBe(3);

      stop();
      expect(disconnectSpy).toHaveBeenCalled();
      actionBtn.remove();
    } finally {
      (globalThis as unknown as { PerformanceObserver: unknown }).PerformanceObserver = originalPO;
    }
  });
});
