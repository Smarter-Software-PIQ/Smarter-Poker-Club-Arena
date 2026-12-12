import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, renderHook, within } from '@testing-library/react';
import ActionPanel from '../../src/components/table/ActionPanel';
import DesktopShortcutSheet from '../../src/components/table/DesktopShortcutSheet';
import DesktopLeftDock from '../../src/components/table/DesktopLeftDock';
import { useTableKeyboard } from '../../src/hooks/useTableKeyboard';
import { normalizeActionController, validBetPresets } from '../../src/lib/actionController';
import {
  _resetDesktopPreferencesStoreForTests,
  getDesktopPreferences,
  sanitizeCustomPresets,
  subscribeDesktopFinePointer,
} from '../../src/lib/desktopPreferences';
import {
  openTablePopoutWindow,
  postTablePopoutMessage,
  type TablePopoutMessage,
} from '../../src/lib/desktopMultiTable';
import { createDesktopPopoutRelay } from '../../src/lib/desktopPopoutRelay';
import { LANDSCAPE_SEAT_LAYOUTS } from '../../src/lib/desktopLandscapeGeometry';
import { SEAT_LAYOUTS } from '../../src/lib/tableSeatGeometry';
import {
  boardCardWidthPx,
  isHeroSeat,
  tabledCardWidthPx,
} from '../../src/components/table/tableGeometry';
import { placeEquityBadges } from '../../src/lib/equityBadgePlacement';

describe('PR 4A — multi-table ActionPanel safety, 4-slot bet presets, landscape math, popout & perf fixes', () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    _resetDesktopPreferencesStoreForTests();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('prevents unfocused ActionPanel (isActive=false) from intercepting Enter, direct digits, or Escape', () => {
    const onActiveAction = vi.fn();
    const onInactiveAction = vi.fn();

    const active = render(
      <ActionPanel
        isActive={true}
        canFold
        canCheck={false}
        canCall
        canRaise
        canAllIn
        callAmount={20}
        currentBet={20}
        minRaise={40}
        maxRaise={500}
        allInTo={500}
        pot={100}
        bigBlind={10}
        smallBlind={5}
        isMyTurn
        onAction={onActiveAction}
      />
    );
    const inactive = render(
      <ActionPanel
        isActive={false}
        canFold
        canCheck={false}
        canCall
        canRaise
        canAllIn
        callAmount={20}
        currentBet={20}
        minRaise={40}
        maxRaise={500}
        allInTo={500}
        pot={100}
        bigBlind={10}
        smallBlind={5}
        isMyTurn
        onAction={onInactiveAction}
      />
    );

    // Open raise slider on BOTH tables
    fireEvent.click(within(active.container).getByRole('button', { name: /Open Raise Panel/i }));
    fireEvent.click(within(inactive.container).getByRole('button', { name: /Open Raise Panel/i }));
    expect(active.container.querySelector('.raise-layout')).not.toBeNull();
    expect(inactive.container.querySelector('.raise-layout')).not.toBeNull();

    // Direct digit typing only hits the active table, never the unfocused pane
    fireEvent.keyDown(document, { key: '8', code: 'Digit8' });
    expect(active.container.querySelector('.raise-value__input')).not.toBeNull();
    expect(inactive.container.querySelector('.raise-value__input')).toBeNull();

    // Commit draft on active table, then press Enter to confirm raise
    const input = active.container.querySelector('.raise-value__input') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '120' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    fireEvent.keyDown(document, { key: 'Enter' });

    expect(onActiveAction).toHaveBeenCalledWith('raise', 120);
    expect(onInactiveAction).not.toHaveBeenCalled();

    // Escape closes active raise panel without mutating unfocused raise panel
    fireEvent.click(within(active.container).getByRole('button', { name: /Open Raise Panel/i }));
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(active.container.querySelector('.raise-layout')).toBeNull();
    expect(inactive.container.querySelector('.raise-layout')).not.toBeNull();
  });

  it('honors parent-owned focusGuardArmedAtMs on conditional ActionPanel mount when turn arrives', () => {
    vi.useFakeTimers();
    vi.setSystemTime(10_000);
    const onAction = vi.fn();

    const { getByRole } = render(
      <ActionPanel
        isActive
        focusGuardEnabled
        focusGuardArmedAtMs={10_000}
        canFold
        canCheck={false}
        canCall
        canRaise
        canAllIn
        callAmount={20}
        currentBet={20}
        minRaise={40}
        maxRaise={500}
        allInTo={500}
        pot={100}
        bigBlind={10}
        smallBlind={5}
        isMyTurn
        onAction={onAction}
      />
    );

    // Immediately upon mount (0ms elapsed), the 250ms turn-arrival guard absorbs misclicks
    fireEvent.click(getByRole('button', { name: /Fold/i }));
    expect(onAction).not.toHaveBeenCalled();

    // After 260ms, the button responds normally
    vi.setSystemTime(10_260);
    fireEvent.click(getByRole('button', { name: /Fold/i }));
    expect(onAction).toHaveBeenCalledWith('fold');
  });

  it('persists 4-slot DesktopShortcutSheet presets compatible with actionController.ts and migrates legacy 3-slot storage', () => {
    const pre4 = sanitizeCustomPresets([2, 2.5, 3, 4], 'preflop');
    const post4 = sanitizeCustomPresets([25, 50, 75, 125], 'postflop');
    expect(pre4).toEqual([2, 2.5, 3, 4]);
    expect(post4).toEqual([25, 50, 75, 125]);
    expect(validBetPresets(pre4, 100)).toBe(true);
    expect(validBetPresets(post4, 1000)).toBe(true);

    const normalized = normalizeActionController({ preflop: pre4!, postflop: post4! });
    expect(normalized.preflop).toEqual([2, 2.5, 3, 4]);
    expect(normalized.postflop).toEqual([25, 50, 75, 125]);

    // Legacy 3-slot values migrate cleanly into valid 4-slot actionController arrays
    const migratedPre = sanitizeCustomPresets([2, 2.5, 3], 'preflop');
    const migratedPost = sanitizeCustomPresets([0.33, 0.5, 0.75], 'postflop');
    expect(validBetPresets(migratedPre, 100)).toBe(true);
    expect(validBetPresets(migratedPost, 1000)).toBe(true);
    expect(migratedPre).toEqual([2, 2.5, 3, 3.5]);
    expect(migratedPost).toEqual([33, 50, 75, 100]);

    // DesktopShortcutSheet saves 4-slot presets directly through UI
    const { getByRole, getByLabelText, getByText } = render(
      <DesktopShortcutSheet isOpen onClose={vi.fn()} userId="p4a-user" />
    );
    fireEvent.click(getByRole('tab', { name: 'Controls And Presets' }));
    fireEvent.change(getByLabelText('Preflop Bet Multipliers'), {
      target: { value: '2.2, 2.8, 3.5, 4.5' },
    });
    fireEvent.change(getByLabelText('Postflop Pot Percentages'), {
      target: { value: '25, 50, 80, 120' },
    });
    fireEvent.click(getByRole('button', { name: 'Apply Presets' }));
    expect(getByText('Custom Bet Presets Saved')).toBeTruthy();

    const saved = getDesktopPreferences('p4a-user');
    expect(saved.customPreflopPresets).toEqual([2.2, 2.8, 3.5, 4.5]);
    expect(saved.customPostflopPresets).toEqual([25, 50, 80, 120]);
    expect(validBetPresets(saved.customPreflopPresets, 100)).toBe(true);
    expect(validBetPresets(saved.customPostflopPresets, 1000)).toBe(true);
  });

  it('routes M to per-table mute (when multi-tabling) and Shift+M to global sound toggle', () => {
    const onToggleSound = vi.fn();
    const onToggleTableMute = vi.fn();

    renderHook(() =>
      useTableKeyboard({
        isActive: true,
        isHeroTurn: false,
        isSpectator: false,
        isModalOpen: false,
        isSizingOpen: false,
        onToggleSound,
        onToggleTableMute,
      })
    );

    fireEvent.keyDown(window, { key: 'm' });
    expect(onToggleTableMute).toHaveBeenCalledTimes(1);
    expect(onToggleSound).not.toHaveBeenCalled();

    fireEvent.keyDown(window, { key: 'M', shiftKey: true });
    expect(onToggleSound).toHaveBeenCalledTimes(1);
    expect(onToggleTableMute).toHaveBeenCalledTimes(1);
  });

  it('recognizes Landscape Hero seat, sizes landscape board cards accurately, and clamps top equity badges', () => {
    for (const [seats, ring] of Object.entries(LANDSCAPE_SEAT_LAYOUTS)) {
      expect(isHeroSeat(ring[0]), `landscape ${seats}-max hero`).toBe(true);
      for (let i = 1; i < ring.length; i++) {
        expect(isHeroSeat(ring[i]), `landscape ${seats}-max villain ${i}`).toBe(false);
      }
    }
    for (const [seats, ring] of Object.entries(SEAT_LAYOUTS)) {
      expect(isHeroSeat(ring[0]), `portrait ${seats}-max hero`).toBe(true);
      for (let i = 1; i < ring.length; i++) {
        expect(isHeroSeat(ring[i]), `portrait ${seats}-max villain ${i}`).toBe(false);
      }
    }

    // Landscape 1040px scaler uses 84% felt * 54% board width -> ~89.5px (not portrait's 139.8px)
    const landscapeW = boardCardWidthPx(1040, 1440, false, true);
    const portraitW = boardCardWidthPx(1040, 1440, false, false);
    expect(landscapeW).toBeGreaterThan(80);
    expect(landscapeW).toBeLessThan(98);
    expect(landscapeW).toBeLessThan(portraitW - 35);
    expect(tabledCardWidthPx(1040, 1440, false, 9, false, true)).toBe(landscapeW);

    // Top-row equity badge never clips above y < 0
    const [badge] = placeEquityBadges(
      [
        {
          seatNumber: 4,
          seat: { left: 260, top: 8, width: 88, height: 96 },
          size: { width: 52, height: 22 },
          order: ['above', 'right', 'left', 'below'],
        },
      ],
      [],
      { width: 1040 }
    );
    expect(badge.top).toBeGreaterThanOrEqual(2);
  });

  it('detaches fine-pointer window listener when last subscriber unsubscribes', () => {
    const addSpy = vi.spyOn(window, 'addEventListener');
    const removeSpy = vi.spyOn(window, 'removeEventListener');

    const unsub1 = subscribeDesktopFinePointer(() => {});
    const unsub2 = subscribeDesktopFinePointer(() => {});
    expect(addSpy.mock.calls.filter(([t]) => t === 'pointermove')).toHaveLength(1);

    unsub1();
    expect(removeSpy.mock.calls.filter(([t]) => t === 'pointermove')).toHaveLength(0);

    unsub2();
    expect(removeSpy.mock.calls.filter(([t]) => t === 'pointermove')).toHaveLength(1);
  });

  it('reuses a shared BroadcastChannel, opens landscape pop-outs in 16:10, and resigns on pagehide', () => {
    const created: Array<{ posted: TablePopoutMessage[]; closed: boolean }> = [];
    const subscribers = new Set<(event: MessageEvent<TablePopoutMessage>) => void>();

    class FakeBroadcastChannel {
      posted: TablePopoutMessage[] = [];
      closed = false;
      constructor() {
        created.push(this);
      }
      postMessage(msg: TablePopoutMessage) {
        this.posted.push(msg);
        for (const fn of subscribers) {
          fn({ data: msg } as MessageEvent<TablePopoutMessage>);
        }
      }
      addEventListener(_t: string, fn: (event: MessageEvent<TablePopoutMessage>) => void) {
        subscribers.add(fn);
      }
      removeEventListener(_t: string, fn: (event: MessageEvent<TablePopoutMessage>) => void) {
        subscribers.delete(fn);
      }
      close() {
        this.closed = true;
      }
    }

    const origBC = globalThis.BroadcastChannel;
    globalThis.BroadcastChannel = FakeBroadcastChannel as unknown as typeof BroadcastChannel;
    try {
      postTablePopoutMessage({ type: 'POPOUT_FOCUS', tableId: 't1', senderId: 'main' });
      postTablePopoutMessage({ type: 'POPOUT_FOCUS', tableId: 't2', senderId: 'main' });
      expect(created).toHaveLength(1);
      expect(created[0].posted).toHaveLength(2);
      expect(created[0].closed).toBe(false);

      // Landscape pop-out opens with wider-than-tall 16:10 proportions on wide monitors
      const origAvailW = screen.availWidth;
      const origAvailH = screen.availHeight;
      Object.defineProperty(screen, 'availWidth', { value: 1920, configurable: true });
      Object.defineProperty(screen, 'availHeight', { value: 1080, configurable: true });
      const openSpy = vi
        .spyOn(window, 'open')
        .mockReturnValue({ focus: vi.fn() } as unknown as Window);
      const pop = openTablePopoutWindow('tbl-landscape', 'main', { landscapeMode: true });
      expect(pop.opened).toBe(true);
      expect(pop.geometry.width).toBeGreaterThan(pop.geometry.height);
      expect(pop.geometry.width).toBeGreaterThanOrEqual(980);
      openSpy.mockRestore();
      Object.defineProperty(screen, 'availWidth', { value: origAvailW, configurable: true });
      Object.defineProperty(screen, 'availHeight', { value: origAvailH, configurable: true });

      // DesktopPopoutRelay resigns leadership cleanly on pagehide (Safari/bfcache)
      const received: TablePopoutMessage[] = [];
      const relay = createDesktopPopoutRelay({
        isPopout: false,
        windowId: 'main-pagehide-test',
        onMessage: (m) => received.push(m),
      });
      const postedBefore = created[0].posted.length;
      window.dispatchEvent(new Event('pagehide'));
      const newMsgs = created[0].posted.slice(postedBefore);
      expect(
        newMsgs.some((m) => m.type === 'LEADER_RESIGN' && m.senderId === 'main-pagehide-test')
      ).toBe(true);
      relay.destroy();
    } finally {
      globalThis.BroadcastChannel = origBC;
    }
  });

  it('keeps DesktopLeftDock session duration live across minute ticks between hands', () => {
    vi.useFakeTimers();
    const startedAt = 1_700_000_000_000;
    vi.setSystemTime(startedAt + 2 * 60_000);

    const { getByText } = render(
      <DesktopLeftDock
        isOpen
        onClose={vi.fn()}
        tableName="Cash Table"
        isTournament={false}
        blindsLabel="1 / 2"
        ante={0}
        bigBlind={2}
        heroStack={200}
        seatedCount={6}
        maxPlayers={6}
        pot={10}
        handNumber={5}
        sessionStats={{
          tableId: 't1',
          userId: 'u1',
          sessionStartTime: startedAt,
          initialStack: 150,
          currentStack: 200,
          buyInTotal: 150,
          handsPlayed: 12,
          handsWon: 4,
          handsPerHour: 60,
          vpipHands: 3,
          vpipPercent: 28,
          pfrHands: 2,
          pfrPercent: 20,
          profitLoss: 50,
          bigBlindsWon: 25,
          bigBlind: 2,
          trajectory: [],
        }}
      />
    );

    expect(getByText('2m')).toBeTruthy();
    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(getByText('3m')).toBeTruthy();
  });
});
