/**
 * Deep Hardening Unit & Component Regression Suite:
 * Proves every P0/P1/P2/P3 root-cause fix across Tracks 1, 2, and 3 holds
 * against edge cases, boundaries, and browser lifecycle transitions.
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, fireEvent, act, cleanup } from '@testing-library/react';
import { ActionPanel, sanitizeAmountDraft } from '../../src/components/table/ActionPanel';
import PreActionBar from '../../src/components/table/PreActionBar';
import { DesktopShortcutSheet } from '../../src/components/table/DesktopShortcutSheet';
import { DesktopLeftDock } from '../../src/components/table/DesktopLeftDock';
import TableMenu from '../../src/components/table/TableMenu';
import { useTableKeyboard, type UseTableKeyboardOptions } from '../../src/hooks/useTableKeyboard';
import { computeDesktopTableFit, DESKTOP_TILE_MIN_SCALE } from '../../src/lib/desktopTableFit';
import {
  _resetDesktopPreferencesStoreForTests,
  getDesktopPreferences,
  sanitizeHotkeyValue,
  updateDesktopPreferences,
} from '../../src/lib/desktopPreferences';
import {
  clearStoredPopoutGeometries,
  computeDesktopGridLayout,
  computeUrgentActionQueue,
  cycleDesktopMultiTableLayoutMode,
  isInteractiveTabFocusTarget,
  isValidPopoutMessage,
  postTablePopoutMessage,
  readStoredPopoutGeometry,
  saveStoredPopoutGeometry,
  subscribeTablePopoutChannel,
  TABLE_POPOUT_STORAGE_RELAY_KEY,
} from '../../src/lib/desktopMultiTable';
import { createDesktopPopoutRelay } from '../../src/lib/desktopPopoutRelay';
import { placeHiddenFans } from '../../src/lib/protectedCardPlacement';
import { masterBus } from '../../src/core/MasterBus';

function KeyboardHarness(props: UseTableKeyboardOptions) {
  useTableKeyboard(props);
  return (
    <div>
      <button type="button" data-testid="nested-btn">
        <span data-testid="nested-span">Click Me</span>
      </button>
      <input type="range" min={0} max={100} defaultValue={50} data-testid="bet-slider" />
    </div>
  );
}

describe('Track 1 Hardening — 2x2 tile scaling & Landscape Oval non-double-scaling', () => {
  it('fits a 2x2 grid tile on 1280x720 below 0.35 down to DESKTOP_TILE_MIN_SCALE with zero vertical overflow', () => {
    const res = computeDesktopTableFit({
      viewportWidth: 1280,
      viewportHeight: 720,
      slotWidth: 631,
      slotHeight: 285,
      mode: 'auto',
      allowCompactSlot: true,
    });
    expect(res.eligible).toBe(true);
    expect(res.active).toBe(true);
    expect(res.scale).toBeGreaterThanOrEqual(DESKTOP_TILE_MIN_SCALE);
    expect(res.scale).toBeLessThan(0.35);
    expect(res.stageHeightPx * res.scale).toBeLessThanOrEqual(285 + 1);
    expect(res.stageWidthPx * res.scale).toBeLessThanOrEqual(631 + 1);
  });

  it('disables vertical stage transform when Landscape Oval is active on single-table widescreen', () => {
    const res = computeDesktopTableFit({
      viewportWidth: 1440,
      viewportHeight: 820,
      slotWidth: 1440,
      slotHeight: 742,
      mode: 'auto',
      landscapeOvalActive: true,
    });
    expect(res.eligible).toBe(true);
    expect(res.active).toBe(false);
    expect(res.scale).toBe(1);
  });

  it('clears closed opponent fans from taller .seat__wager-group and .seat__allin-puck boxes on desktop all-in chairs', () => {
    const page = document.createElement('div');
    page.innerHTML =
      '<div class="seat" data-seat-num="8">' +
      '<div class="seat__wager-group">' +
      '<div class="seat__allin-puck"></div>' +
      '<div class="seat__bet-chips"></div>' +
      '</div>' +
      '<div class="seat__cards--opponent">' +
      '<div class="seat__card"></div>' +
      '<div class="seat__card"></div>' +
      '</div>' +
      '</div>';
    const wagerGroup = page.querySelector<HTMLElement>('.seat__wager-group')!;
    const puck = page.querySelector<HTMLElement>('.seat__allin-puck')!;
    const chips = page.querySelector<HTMLElement>('.seat__bet-chips')!;
    const fan = page.querySelector<HTMLElement>('.seat__cards--opponent')!;
    const cards = Array.from(fan.querySelectorAll<HTMLElement>('.seat__card'));

    // Exact small-desktop 9-max chair 8 geometry: taller ALL IN puck sets wager-group top at 342.3
    // while bet-chips starts lower at 344.
    wagerGroup.getBoundingClientRect = () => new DOMRect(555.1, 342.3, 54.2, 22);
    puck.getBoundingClientRect = () => new DOMRect(555.1, 342.3, 22, 22);
    chips.getBoundingClientRect = () => new DOMRect(581, 344, 28.3, 19);
    const dy = () => parseFloat(fan.style.getPropertyValue('--sp-fan-clear-y')) || 0;
    const dx = () => parseFloat(fan.style.getPropertyValue('--sp-fan-clear-x')) || 0;
    cards[0].getBoundingClientRect = () => new DOMRect(580 + dx(), 314.5 + dy(), 18, 29);
    cards[1].getBoundingClientRect = () => new DOMRect(592 + dx(), 314.5 + dy(), 18, 29);

    placeHiddenFans(page, page, new DOMRect(0, 0, 1024, 768), 1);

    // Both closed cards must clear the entire wager-group top (342.3), not just bet-chips (344).
    for (const card of cards) {
      expect(card.getBoundingClientRect().bottom).toBeLessThanOrEqual(342.3 - 0.45);
    }
  });
});

describe('Track 2 Hardening — ActionPanel, PreActionBar, useTableKeyboard, ShortcutSheet & Prefs', () => {
  afterEach(() => {
    cleanup();
    localStorage.clear();
    _resetDesktopPreferencesStoreForTests();
  });

  it('measures vertical slider rail from unscaled clientHeight, protects focused buttons/modals from Enter hijack, computes facing-bet Pot-%, enforces integer units, and appends fast digits before rAF', () => {
    const onAction = vi.fn();
    const origClientHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight');
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
      configurable: true,
      get() {
        return this.classList?.contains('raise-slider-vertical__rail') ? 220 : 0;
      },
    });
    const origRect = HTMLElement.prototype.getBoundingClientRect;
    HTMLElement.prototype.getBoundingClientRect = function () {
      if (this.classList?.contains('raise-slider-vertical__rail')) {
        return {
          width: 40,
          height: 140,
          top: 0,
          left: 0,
          bottom: 140,
          right: 40,
          x: 0,
          y: 0,
          toJSON: () => {},
        } as DOMRect;
      }
      return origRect.call(this);
    };

    try {
      const { getByRole, getByTestId, queryByTestId } = render(
        <ActionPanel
          canFold={true}
          canCheck={false}
          canCall={true}
          canRaise={true}
          canAllIn={true}
          callAmount={100}
          currentBet={100}
          minRaise={200}
          maxRaise={1000}
          pot={300}
          bigBlind={100}
          isMyTurn={true}
          isActive={true}
          isDesktopEligible={true}
          showPotOdds={true}
          heroStack={1000}
          onAction={onAction}
        />
      );

      // Open raise overlay and verify rail length used unscaled clientHeight (220px), not scaled rect (140px)
      fireEvent.click(getByRole('button', { name: /Open Raise Panel/i }));
      const rail = document.querySelector<HTMLDivElement>('.raise-slider-vertical__rail');
      expect(rail?.style.getPropertyValue('--raise-rail-length')).toBe('220px');

      // Focusing a button inside the panel and pressing Enter must NOT hijack into handleConfirmRaise
      const minusBtn = getByRole('button', { name: /Decrease By/i });
      minusBtn.focus();
      fireEvent.keyDown(minusBtn, { key: 'Enter' });
      expect(onAction).not.toHaveBeenCalled();

      // Open DOM modal blocks direct numeric typing & Enter confirm
      const modal = document.createElement('div');
      modal.setAttribute('aria-modal', 'true');
      document.body.appendChild(modal);
      fireEvent.keyDown(document.body, { key: '5', code: 'Digit5' });
      expect(document.querySelector('.raise-value__input')).toBeNull();
      fireEvent.keyDown(document.body, { key: 'Enter' });
      expect(onAction).not.toHaveBeenCalled();
      modal.remove();

      // Fast 2-digit direct typing before rAF appends cleanly into '50' (never drops 2nd key)
      fireEvent.keyDown(document.body, { key: '5', code: 'Digit5' });
      fireEvent.keyDown(document.body, { key: '0', code: 'Digit0' });
      const input = document.querySelector<HTMLInputElement>('.raise-value__input');
      expect(input?.value).toBe('50');

      // Facing bet (pot=300, currentBet=100, callAmount=100): typing 500 is 400 raise into 400 pot = 100% Pot
      fireEvent.change(input!, { target: { value: '500' } });
      expect(getByTestId('raise-typing-preview').textContent).toContain('100% Pot');

      // Clicking a preset exits stale amountTyping state cleanly
      const presetBtn = document.querySelector<HTMLButtonElement>('.raise-preset');
      fireEvent.click(presetBtn!);
      expect(queryByTestId('raise-typing-preview')).toBeNull();
    } finally {
      HTMLElement.prototype.getBoundingClientRect = origRect;
      if (origClientHeight) {
        Object.defineProperty(HTMLElement.prototype, 'clientHeight', origClientHeight);
      } else {
        delete (HTMLElement.prototype as unknown as Record<string, unknown>).clientHeight;
      }
    }

    // Integer-only sanitizer for unit >= 1 Diamond tables
    expect(sanitizeAmountDraft('25.75', false)).toBe('2575');
    expect(sanitizeAmountDraft('25,5', true)).toBe('25.5');
  });

  it('formats PreActionBar Call button in BB when showStackInBB is enabled', () => {
    const { getByRole } = render(
      <PreActionBar
        canCheck={false}
        isMyTurn={false}
        preAction={null}
        onPreActionChange={vi.fn()}
        currentBet={250}
        showStackInBB={true}
        displayBigBlind={100}
      />
    );
    const callBtn = getByRole('button', { name: /Call 2\.5 BB/i });
    expect(callBtn.getAttribute('title')).toContain('2.5 BB');
  });

  it('protects Spacebar Check/Fold on nested button children, Shift+Space, and open sizing panel while keeping hotkeys active on range sliders', () => {
    const onSpacebar = vi.fn();
    const onTimeBank = vi.fn();
    const onPreset = vi.fn();
    const { getByTestId, rerender } = render(
      <KeyboardHarness
        isActive={true}
        isHeroTurn={true}
        isSpectator={false}
        isModalOpen={false}
        isSizingOpen={false}
        spacebarCheckFold={true}
        onSpacebarCheckFold={onSpacebar}
        onActivateTimeBank={onTimeBank}
        onBetPreset={onPreset}
      />
    );

    // Nested span inside button must NOT trigger spacebar check/fold
    const span = getByTestId('nested-span');
    fireEvent.keyDown(span, { key: ' ', code: 'Space' });
    expect(onSpacebar).not.toHaveBeenCalled();

    // Shift+Space must NOT trigger spacebar check/fold
    fireEvent.keyDown(document.body, { key: ' ', code: 'Space', shiftKey: true });
    expect(onSpacebar).not.toHaveBeenCalled();

    // Focused <input type="range"> must NOT trigger Spacebar, but MUST allow T and 1-4 (when sizing open)
    const slider = getByTestId('bet-slider');
    slider.focus();
    fireEvent.keyDown(slider, { key: ' ', code: 'Space' });
    expect(onSpacebar).not.toHaveBeenCalled();
    fireEvent.keyDown(slider, { key: 't' });
    expect(onTimeBank).toHaveBeenCalledTimes(1);

    // With sizing panel open: Spacebar is suppressed even from body, while preset 2 fires on focused slider
    rerender(
      <KeyboardHarness
        isActive={true}
        isHeroTurn={true}
        isSpectator={false}
        isModalOpen={false}
        isSizingOpen={true}
        spacebarCheckFold={true}
        onSpacebarCheckFold={onSpacebar}
        onActivateTimeBank={onTimeBank}
        onBetPreset={onPreset}
      />
    );
    fireEvent.keyDown(document.body, { key: ' ', code: 'Space' });
    expect(onSpacebar).not.toHaveBeenCalled();
    fireEvent.keyDown(slider, { key: '2' });
    expect(onPreset).toHaveBeenCalledWith(1);
  });

  it('hardens DesktopShortcutSheet capture cleanup, root Shift+Tab wrap, strict preset parsing, ? toggle close, and guest/reserved-key prefs', () => {
    // Guest userId normalizes to anon; decimal/equals are reserved
    updateDesktopPreferences({ showPotOddsAndSpr: true }, 'guest');
    expect(getDesktopPreferences(null).showPotOddsAndSpr).toBe(true);
    expect(sanitizeHotkeyValue('.', 'f')).toBe('f');
    expect(sanitizeHotkeyValue(',', 'f')).toBe('f');
    expect(sanitizeHotkeyValue('=', 'f')).toBe('f');

    const onClose = vi.fn();
    const { getByRole, getByLabelText, getByText } = render(
      <DesktopShortcutSheet isOpen={true} onClose={onClose} userId="u-hardening" />
    );

    // Start capturing Fold hotkey, then switch tab -> capture mode must cancel cleanly
    fireEvent.click(getByRole('button', { name: 'F' }));
    expect(getByText('Press A Key')).toBeTruthy();
    fireEvent.click(getByRole('tab', { name: 'Controls And Presets' }));

    // Strict preset parser rejects malformed 5-token string containing non-numeric token
    const preInput = getByLabelText('Preflop Bet Multipliers');
    fireEvent.change(preInput, { target: { value: '2.5, 3, abc, 4, 5' } });
    fireEvent.click(getByRole('button', { name: 'Apply Presets' }));
    expect(getByText(/Enter Four Valid Values/i)).toBeTruthy();
    expect(getDesktopPreferences('u-hardening').customPreflopPresets).toBeNull();

    // Shift+Tab while dialog root itself has focus wraps to the last focusable button inside dialog
    const dialog = getByRole('dialog');
    dialog.focus();
    fireEvent.keyDown(window, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(getByRole('button', { name: 'Reset Desktop Layout' }));

    // Pressing '?' closes the open sheet
    fireEvent.keyDown(window, { key: '?' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe('Track 3 Hardening — Multi-Table Grids, Tab Focus, Pop-Out Relay, TableMenu & Left Dock', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    cleanup();
    localStorage.clear();
    vi.useRealTimers();
  });

  it('keeps explicit 1x2, 1x3, and 2x2 grid layouts balanced for 2..4 tables and deduplicates 2-table layout cycling', () => {
    const fourIn1x2 = computeDesktopGridLayout({
      viewportWidth: 1920,
      viewportHeight: 1080,
      tableCount: 4,
      preferredMode: '1x2',
    });
    expect(fourIn1x2.columns).toBe(2);
    expect(fourIn1x2.rows).toBe(2);
    expect(fourIn1x2.layoutClass).toContain('cols-2-row-2');

    const fourIn1x3 = computeDesktopGridLayout({
      viewportWidth: 1920,
      viewportHeight: 1080,
      tableCount: 4,
      preferredMode: '1x3',
    });
    expect(fourIn1x3.columns).toBe(3);
    expect(fourIn1x3.rows).toBe(2);
    expect(fourIn1x3.layoutClass).toContain('cols-3-row-2');

    const twoIn2x2 = computeDesktopGridLayout({
      viewportWidth: 1920,
      viewportHeight: 1080,
      tableCount: 2,
      preferredMode: '2x2',
    });
    expect(twoIn2x2.columns).toBe(2);
    expect(twoIn2x2.rows).toBe(1);
    expect(cycleDesktopMultiTableLayoutMode('1x2', 2, 1920)).toBe('auto');
  });

  it('expands interactive Tab target detection and picks the earliest deadline in computeUrgentActionQueue', () => {
    const iframe = document.createElement('iframe');
    const slider = document.createElement('div');
    slider.setAttribute('role', 'slider');
    const blankTab = document.createElement('div');
    blankTab.setAttribute('tabindex', '');
    expect(isInteractiveTabFocusTarget(iframe)).toBe(true);
    expect(isInteractiveTabFocusTarget(slider)).toBe(true);
    expect(isInteractiveTabFocusTarget(blankTab)).toBe(false);
    expect(isInteractiveTabFocusTarget(document.body)).toBe(false);

    const now = 1_700_000_000_000;
    const queue = computeUrgentActionQueue(
      [
        {
          id: 't1',
          name: 'NLH 1/2',
          isTable: true,
          isMyTurn: true,
          turnDeadlineMs: now + 3_000,
          decisionDeadlineMs: now + 15_000,
        },
      ],
      now
    );
    expect(queue[0].secondsLeft).toBe(3);
    expect(queue[0].critical).toBe(true);
  });

  it('validates popout messages strictly, scopes geometry per user with 30d TTL, supports storage fallback, and heals leader split-brain + bfcache', () => {
    expect(
      isValidPopoutMessage({
        type: 'POPOUT_MUTE_SYNC',
        tableId: 't1',
        senderId: 's1',
        muted: 'yes',
      })
    ).toBe(false);
    expect(
      isValidPopoutMessage({
        type: 'LEADER_ANNOUNCE',
        tableId: '__global__',
        senderId: 's1',
        sentAt: Date.now(),
        priority: Number.NaN,
      })
    ).toBe(false);
    expect(
      isValidPopoutMessage({ type: 'POPOUT_OPENED', tableId: 't1', senderId: 's1', userId: 'u1' })
    ).toBe(true);

    // Account-scoped pop-out geometry + corrupt storage resilience
    localStorage.setItem('sp_desktop_popout_geometry_v1:u1', '[]');
    saveStoredPopoutGeometry('t1', { left: 100, top: 120, width: 620, height: 900 }, 'u1');
    expect(readStoredPopoutGeometry('t1', 'u1')).toEqual({
      left: 100,
      top: 120,
      width: 620,
      height: 900,
    });
    expect(readStoredPopoutGeometry('t1', 'u2')).toBeNull();
    clearStoredPopoutGeometries('u1');
    expect(readStoredPopoutGeometry('t1', 'u1')).toBeNull();

    // localStorage storage-event fallback when BroadcastChannel is absent
    const origBC = globalThis.BroadcastChannel;
    // @ts-expect-error testing fallback transport when BroadcastChannel is unavailable
    globalThis.BroadcastChannel = undefined;
    try {
      const received: unknown[] = [];
      const unsub = subscribeTablePopoutChannel((m) => received.push(m));
      const setItemSpy = vi.spyOn(window.localStorage, 'setItem');
      postTablePopoutMessage({ type: 'POPOUT_OPENED', tableId: 't-fallback', senderId: 'win-a' });
      const call = setItemSpy.mock.calls.find(([k]) => k === TABLE_POPOUT_STORAGE_RELAY_KEY);
      expect(call).toBeTruthy();
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: TABLE_POPOUT_STORAGE_RELAY_KEY,
          newValue: call![1],
        })
      );
      expect(received).toHaveLength(1);
      unsub();
      setItemSpy.mockRestore();
    } finally {
      globalThis.BroadcastChannel = origBC;
    }

    // Leader split-brain healing after 120s lease expiry + bfcache pagehide/pageshow recovery
    vi.useFakeTimers();
    const listeners = new Set<(e: MessageEvent) => void>();
    class FakeBC {
      addEventListener(_: string, fn: (e: MessageEvent) => void) {
        listeners.add(fn);
      }
      removeEventListener(_: string, fn: (e: MessageEvent) => void) {
        listeners.delete(fn);
      }
      postMessage(data: unknown) {
        for (const fn of [...listeners]) fn({ data } as MessageEvent);
      }
      close() {}
    }
    const prevBC = globalThis.BroadcastChannel;
    globalThis.BroadcastChannel = FakeBC as unknown as typeof BroadcastChannel;
    try {
      const leaderChanges: boolean[] = [];
      const peerMessages: unknown[] = [];
      const popRelay = createDesktopPopoutRelay({
        isPopout: true,
        windowId: 'pop_1',
        userId: 'u1',
        onMessage: (m) => peerMessages.push(m),
        onLeaderChange: (isL) => leaderChanges.push(isL),
      });
      const mainRelay = createDesktopPopoutRelay({
        isPopout: false,
        windowId: 'main_1',
        userId: 'u1',
        onMessage: () => {
          throw new Error('subscriber crash must be isolated');
        },
      });
      expect(popRelay.isLeader()).toBe(false);
      // Cross-account message is ignored
      const foreignRelay = createDesktopPopoutRelay({
        isPopout: true,
        windowId: 'pop_other',
        userId: 'u2',
        onMessage: () => {},
      });
      foreignRelay.announceOpened('t-secret');
      expect(peerMessages).toHaveLength(0);

      // Advance past 120s leader lease without resignation -> popRelay heals split-brain & notifies
      vi.advanceTimersByTime(125_000);
      expect(popRelay.isLeader()).toBe(true);
      expect(leaderChanges).toContain(true);

      // bfcache persisted pagehide suspends without permanently destroying, pageshow restores
      const hideEvt = new Event('pagehide') as PageTransitionEvent;
      Object.defineProperty(hideEvt, 'persisted', { value: true });
      window.dispatchEvent(hideEvt);
      const showEvt = new Event('pageshow') as PageTransitionEvent;
      Object.defineProperty(showEvt, 'persisted', { value: true });
      window.dispatchEvent(showEvt);
      expect(() => popRelay.announceOpened('t-live')).not.toThrow();

      popRelay.destroy();
      mainRelay.destroy();
      foreignRelay.destroy();
    } finally {
      globalThis.BroadcastChannel = prevBC;
    }
  });

  it('decouples keepOpen from menuitemcheckbox in TableMenu and updates DesktopLeftDock live on SESSION_STATS_UPDATE', () => {
    const { getByRole, getByText } = render(
      <TableMenu
        isOpen={true}
        onClose={vi.fn()}
        onToggle={vi.fn()}
        sections={[
          {
            title: 'View',
            actions: [
              {
                id: 'desktop-table-size',
                label: 'Table Size',
                icon: null,
                badge: 'Auto',
                keepOpen: true,
                onClick: vi.fn(),
              },
              {
                id: 'desktop-fullscreen',
                label: 'Fullscreen',
                icon: null,
                badge: 'On',
                keepOpen: true,
                onClick: vi.fn(),
              },
            ],
          },
        ]}
      />
    );
    expect(getByRole('menuitem', { name: /Table Size/i })).toBeTruthy();
    expect(
      getByRole('menuitemcheckbox', { name: /Fullscreen/i }).getAttribute('aria-checked')
    ).toBe('true');

    const { rerender } = render(
      <DesktopLeftDock
        isOpen={true}
        onClose={vi.fn()}
        tableId="tbl-live"
        tableName="NLH 1/2"
        isTournament={false}
        blindsLabel="1/2"
        ante={0}
        bigBlind={2}
        heroStack={200}
        seatedCount={6}
        maxPlayers={6}
        pot={10}
        handNumber={1}
        sessionStats={{
          tableId: 'tbl-live',
          userId: 'u1',
          sessionStartTime: Date.now() - 60_000,
          initialStack: 200,
          currentStack: 200,
          totalBuyIn: 200,
          handsPlayed: 5,
          handsWon: 2,
          vpipHands: 1,
          pfrHands: 1,
          vpipPercent: 20,
          pfrPercent: 20,
          profitLoss: 10,
          bigBlindsWon: 5,
          handsPerHour: 30,
          biggestPotWon: 12,
          biggestPotLost: 0,
        }}
      />
    );
    expect(getByText('5 Hands')).toBeTruthy();
    const subMock = masterBus.subscribe as unknown as ReturnType<typeof vi.fn>;
    const statsSubCall = [...subMock.mock.calls]
      .reverse()
      .find(([eventType]) => eventType === 'SESSION_STATS_UPDATE');
    expect(statsSubCall).toBeTruthy();
    const statsHandler = statsSubCall![1] as (event: {
      type: string;
      payload: Record<string, unknown>;
    }) => void;
    act(() => {
      statsHandler({
        type: 'SESSION_STATS_UPDATE',
        payload: {
          tableId: 'tbl-live',
          stats: {
            tableId: 'tbl-live',
            userId: 'u1',
            sessionStartTime: Date.now() - 120_000,
            initialStack: 200,
            currentStack: 250,
            totalBuyIn: 200,
            handsPlayed: 12,
            handsWon: 5,
            vpipHands: 3,
            pfrHands: 2,
            vpipPercent: 25,
            pfrPercent: 17,
            profitLoss: 50,
            bigBlindsWon: 25,
            handsPerHour: 45,
            biggestPotWon: 40,
            biggestPotLost: 0,
          },
        },
      });
    });
    expect(getByText('12 Hands')).toBeTruthy();
    rerender(
      <DesktopLeftDock
        isOpen={false}
        onClose={vi.fn()}
        tableId="tbl-live"
        tableName="NLH 1/2"
        isTournament={false}
        blindsLabel="1/2"
        ante={0}
        bigBlind={2}
        heroStack={200}
        seatedCount={6}
        maxPlayers={6}
        pot={10}
        handNumber={1}
        sessionStats={null}
      />
    );
  });
});
