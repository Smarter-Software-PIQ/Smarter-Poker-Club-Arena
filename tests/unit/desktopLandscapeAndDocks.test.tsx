import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import {
  LANDSCAPE_SEAT_LAYOUTS,
  landscapeSeatLayoutFor,
  shouldShowDesktopLeftDock,
  shouldUseDesktopLandscape,
} from '@/lib/desktopLandscapeGeometry';
import DesktopLeftDock from '@/components/table/DesktopLeftDock';
import HandHistoryPanel from '@/components/table/HandHistoryPanel';
import { adaptServiceHandToPanel } from '@/lib/handHistoryAdapter';
import {
  _resetDesktopPreferencesStoreForTests,
  getDesktopPreferences,
  subscribeDesktopFinePointer,
  subscribeDesktopPreferences,
  updateDesktopPreferences,
} from '@/lib/desktopPreferences';
import * as shareLib from '@/lib/share';
import * as errorReporter from '@/utils/errorReporter';

vi.mock('@/hooks/useAuthUser', () => ({ useAuthUser: () => ({ user: null }) }));
vi.mock('@/services/SoundService', () => ({
  soundService: new Proxy({}, { get: () => vi.fn() }),
  haptic: new Proxy({}, { get: () => vi.fn() }),
}));

afterEach(() => {
  cleanup();
  localStorage.clear();
  _resetDesktopPreferencesStoreForTests();
  vi.restoreAllMocks();
});

const SAMPLE_HAND = adaptServiceHandToPanel(
  {
    id: 'h-copy-1',
    serial_number: '77',
    table_id: 't-1',
    table_name: 'Midway 1/2',
    played_at: '2026-12-12T01:00:00Z',
    hand_number: 77,
    total_hands: 0,
    main_pot: 42,
    side_pots: [],
    community_cards: ['Ahearts', '7clubs', '2diamonds', '9spades', '3hearts'],
    players: [
      {
        seat: 1,
        user_id: 'hero-1',
        username: 'Hero',
        avatar_url: null,
        position: 'BTN',
        hole_cards: [
          { rank: 'A', suit: 'spades' },
          { rank: 'K', suit: 'diamonds' },
        ],
        result: 18,
        is_winner: true,
        showdown_reveal: { reveal_order: 1, mucked: false, hand_name: 'Pair' },
      },
      {
        seat: 2,
        user_id: 'v-1',
        username: 'Villain',
        avatar_url: null,
        position: 'BB',
        hole_cards: [
          { rank: 'Q', suit: 'hearts' },
          { rank: 'Q', suit: 'clubs' },
        ],
        result: -18,
        is_winner: false,
        showdown_reveal: { reveal_order: 2, mucked: false, hand_name: 'Pair' },
      },
    ],
    actions: [
      { player_id: 'hero-1', action: 'raise', amount: 6, street: 'preflop', timestamp: 1 },
      { player_id: 'v-1', action: 'call', amount: 6, street: 'preflop', timestamp: 2 },
    ],
    winners: [{ user_id: 'hero-1', amount: 42, pot_index: 0, hand_name: 'Pair' }],
    winners_by_board: [],
    rake: 12,
    bbj_fee: 0,
    game_type: 'NLH',
    stakes: '1/2',
  } as unknown as Parameters<typeof adaptServiceHandToPanel>[0],
  'hero-1'
);

describe('Phase 3C — Landscape Oval Geometry, Left-Wing Dock & Copy Hand History', () => {
  it('gates opt-in landscape oval (>= 1100x600) and left-wing dock (>= 1440x640) strictly to single-table desktop', () => {
    expect(
      shouldUseDesktopLandscape({
        enabled: true,
        viewportWidth: 1440,
        viewportHeight: 900,
        isMultiTable: false,
      })
    ).toBe(true);
    expect(
      shouldUseDesktopLandscape({
        enabled: false,
        viewportWidth: 1920,
        viewportHeight: 1080,
        isMultiTable: false,
      })
    ).toBe(false);
    expect(
      shouldUseDesktopLandscape({
        enabled: true,
        viewportWidth: 1440,
        viewportHeight: 900,
        isMultiTable: true,
      })
    ).toBe(false);
    expect(
      shouldUseDesktopLandscape({
        enabled: true,
        viewportWidth: 980,
        viewportHeight: 700,
        isMultiTable: false,
      })
    ).toBe(false);

    expect(
      shouldShowDesktopLeftDock({
        open: true,
        viewportWidth: 1440,
        viewportHeight: 800,
        isMultiTable: false,
      })
    ).toBe(true);
    expect(
      shouldShowDesktopLeftDock({
        open: true,
        viewportWidth: 1280,
        viewportHeight: 800,
        isMultiTable: false,
      })
    ).toBe(false);
    expect(
      shouldShowDesktopLeftDock({
        open: true,
        viewportWidth: 1920,
        viewportHeight: 1080,
        isMultiTable: true,
      })
    ).toBe(false);
  });

  it('defines valid horizontal oval rings for 2 through 10 seats with Hero at bottom-center', () => {
    for (let n = 2; n <= 10; n += 1) {
      expect(LANDSCAPE_SEAT_LAYOUTS[n]).toHaveLength(n);
      const ring = landscapeSeatLayoutFor(n);
      expect(ring).toHaveLength(n);
      expect(ring[0]).toEqual({ x: 50, y: 92 });
      for (const pos of ring) {
        expect(pos.x).toBeGreaterThanOrEqual(8);
        expect(pos.x).toBeLessThanOrEqual(92);
        expect(pos.y).toBeGreaterThanOrEqual(8);
        expect(pos.y).toBeLessThanOrEqual(92);
      }
    }
  });

  it('renders DesktopLeftDock on SpadeConsole with live cash session metrics and tournament lobby action', () => {
    const onClose = vi.fn();
    const onOpenLobby = vi.fn();
    const { getByText, rerender } = render(
      <DesktopLeftDock
        isOpen
        onClose={onClose}
        tableName="Holdem 1/2"
        isTournament={false}
        blindsLabel="1/2"
        ante={0}
        bigBlind={2}
        heroStack={240}
        seatedCount={6}
        maxPlayers={6}
        pot={36}
        handNumber={42}
        sessionStats={{
          tableId: 't1',
          userId: 'u1',
          sessionStartTime: Date.now() - 3_600_000,
          initialStack: 200,
          currentStack: 240,
          buyInTotal: 200,
          handsPlayed: 55,
          handsWon: 14,
          handsPerHour: 60,
          vpipHands: 13,
          vpipPercent: 24,
          pfrHands: 10,
          pfrPercent: 18,
          profitLoss: 40,
          bigBlindsWon: 20,
          bigBlind: 2,
          trajectory: [],
        }}
      />
    );
    expect(getByText('Holdem 1/2')).toBeTruthy();
    expect(getByText('240 (120 BB)')).toBeTruthy();
    expect(getByText('+40 (+20.0 BB)')).toBeTruthy();
    expect(getByText('24% / 18%')).toBeTruthy();

    rerender(
      <DesktopLeftDock
        isOpen
        onClose={onClose}
        tableName="Midway Free Buy"
        isTournament
        blindsLabel="300/600"
        ante={75}
        bigBlind={600}
        heroStack={15000}
        seatedCount={9}
        maxPlayers={9}
        pot={4200}
        handNumber={18}
        sessionStats={null}
        onOpenTournamentLobby={onOpenLobby}
      />
    );
    fireEvent.click(getByText('Open Tournament Lobby'));
    expect(onOpenLobby).toHaveBeenCalledTimes(1);
  });

  it('copies a single hand via single-door copyText without rake and docks HandHistoryPanel non-modally at >= 1280px', async () => {
    const origW = window.innerWidth;
    const origH = window.innerHeight;
    Object.defineProperty(window, 'innerWidth', { value: 1440, configurable: true });
    Object.defineProperty(window, 'innerHeight', { value: 900, configurable: true });

    const copySpy = vi.spyOn(shareLib, 'copyText').mockResolvedValue(true);
    const onClose = vi.fn();

    const { container, getByRole, getByText } = render(
      <HandHistoryPanel isOpen onClose={onClose} hands={[SAMPLE_HAND]} heroId="hero-1" />
    );

    const dialog = container.querySelector('.hh-panel') as HTMLElement;
    expect(dialog.getAttribute('aria-modal')).toBeNull();

    // Expand hand #77 and click Copy Hand
    fireEvent.click(getByText('#77'));
    const copyBtn = getByRole('button', { name: 'Copy Hand History Text' });
    fireEvent.click(copyBtn);

    await waitFor(() => {
      expect(copySpy).toHaveBeenCalledWith(
        expect.stringContaining('Hand #77'),
        'HandHistoryPanel.copy_hand'
      );
      const copied = copySpy.mock.calls[0]?.[0] ?? '';
      expect(copied.toLowerCase()).not.toContain('rake');
      expect(getByText('Copied')).toBeTruthy();
    });

    Object.defineProperty(window, 'innerWidth', { value: origW, configurable: true });
    Object.defineProperty(window, 'innerHeight', { value: origH, configurable: true });
  });

  it('surfaces Copy Failed on clipboard refusal or rejection and cleans up timers on unmount', async () => {
    const origW = window.innerWidth;
    const origH = window.innerHeight;
    Object.defineProperty(window, 'innerWidth', { value: 1440, configurable: true });
    Object.defineProperty(window, 'innerHeight', { value: 900, configurable: true });

    const copySpy = vi.spyOn(shareLib, 'copyText').mockResolvedValueOnce(false);
    const reportSpy = vi.spyOn(errorReporter, 'reportError').mockImplementation(() => {});

    const { getByRole, getByText, unmount } = render(
      <HandHistoryPanel isOpen onClose={vi.fn()} hands={[SAMPLE_HAND]} heroId="hero-1" />
    );

    fireEvent.click(getByText('#77'));
    const copyBtn = getByRole('button', { name: 'Copy Hand History Text' });
    fireEvent.click(copyBtn);

    await waitFor(() => {
      expect(getByText('Copy Failed')).toBeTruthy();
    });

    // Clipboard throwing unexpectedly is caught, reported, and surfaces Copy Failed without unhandled rejection.
    copySpy.mockRejectedValueOnce(new Error('Clipboard unavailable'));
    fireEvent.click(copyBtn);
    await waitFor(() => {
      expect(reportSpy).toHaveBeenCalledWith(expect.any(Error), 'HandHistoryPanel.copy_hand');
      expect(getByText('Copy Failed')).toBeTruthy();
    });

    // Unmounting with an active copy reset timer clears cleanly with zero errors.
    unmount();

    Object.defineProperty(window, 'innerWidth', { value: origW, configurable: true });
    Object.defineProperty(window, 'innerHeight', { value: origH, configurable: true });
  });

  it('closes DesktopLeftDock on Escape only when focused inside, restores focus, and guards non-finite session stats', () => {
    const outsideBtn = document.createElement('button');
    outsideBtn.textContent = 'Table Control';
    document.body.appendChild(outsideBtn);
    outsideBtn.focus();

    const onClose = vi.fn();
    const onOpenLobby = vi.fn();
    const { container, getByText, rerender } = render(
      <DesktopLeftDock
        isOpen
        onClose={onClose}
        tableName="Holdem 1/2"
        isTournament={false}
        blindsLabel="1/2"
        ante={Number.NaN}
        bigBlind={2}
        heroStack={Number.NaN}
        seatedCount={6}
        maxPlayers={6}
        pot={0}
        handNumber={1}
        sessionStats={{
          tableId: 't1',
          userId: 'u1',
          sessionStartTime: Number.NaN,
          initialStack: 200,
          currentStack: 200,
          buyInTotal: 200,
          handsPlayed: Number.NaN,
          handsWon: 0,
          handsPerHour: Number.POSITIVE_INFINITY,
          vpipHands: 0,
          vpipPercent: Number.NaN,
          pfrHands: 0,
          pfrPercent: Number.NaN,
          profitLoss: Number.NaN,
          bigBlindsWon: Number.NaN,
          bigBlind: 2,
          trajectory: [],
        }}
      />
    );
    expect(container.textContent).not.toContain('NaN');
    expect(getByText('0m')).toBeTruthy();

    // Pressing Escape while focus is outside the dock must NOT close the non-modal dock.
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();

    // Switch to tournament dock, focus inside it, and press Escape -> closes dock & restores focus on close.
    rerender(
      <DesktopLeftDock
        isOpen
        onClose={onClose}
        tableName="Sunday Major"
        isTournament
        blindsLabel="100/200"
        ante={25}
        bigBlind={200}
        heroStack={10000}
        seatedCount={8}
        maxPlayers={9}
        pot={500}
        handNumber={12}
        sessionStats={null}
        onOpenTournamentLobby={onOpenLobby}
      />
    );
    const lobbyBtn = getByText('Open Tournament Lobby');
    fireEvent.focus(lobbyBtn, { relatedTarget: outsideBtn });
    lobbyBtn.focus();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);

    rerender(
      <DesktopLeftDock
        isOpen={false}
        onClose={onClose}
        tableName="Sunday Major"
        isTournament
        blindsLabel="100/200"
        ante={25}
        bigBlind={200}
        heroStack={10000}
        seatedCount={8}
        maxPlayers={9}
        pot={500}
        handNumber={12}
        sessionStats={null}
        onOpenTournamentLobby={onOpenLobby}
      />
    );
    expect(document.activeElement).toBe(outsideBtn);
    outsideBtn.remove();
  });

  it('persists highContrastDeck per account, syncs across tabs via StorageEvent, and detaches window listeners cleanly', () => {
    const addSpy = vi.spyOn(window, 'addEventListener');
    const removeSpy = vi.spyOn(window, 'removeEventListener');

    const listener = vi.fn();
    const unsub = subscribeDesktopPreferences(listener);
    expect(addSpy).toHaveBeenCalledWith('storage', expect.any(Function));

    expect(getDesktopPreferences('user-a').highContrastDeck).toBe(false);
    updateDesktopPreferences({ highContrastDeck: true }, 'user-a');
    expect(getDesktopPreferences('user-a').highContrastDeck).toBe(true);
    expect(getDesktopPreferences('user-b').highContrastDeck).toBe(false);

    // Another tab toggles highContrastDeck for user-b -> cached store updates & notifies subscribers.
    const payload = JSON.stringify({
      ...getDesktopPreferences('user-b'),
      highContrastDeck: true,
      landscapeMode: true,
    });
    localStorage.setItem('sp_desktop_prefs_v1:user-b', payload);
    window.dispatchEvent(
      new StorageEvent('storage', {
        key: 'sp_desktop_prefs_v1:user-b',
        newValue: payload,
      })
    );
    expect(getDesktopPreferences('user-b').highContrastDeck).toBe(true);
    expect(getDesktopPreferences('user-b').landscapeMode).toBe(true);
    expect(listener).toHaveBeenCalled();

    // Malformed storage payload from another tab falls back safely to defaults without throwing.
    window.dispatchEvent(
      new StorageEvent('storage', {
        key: 'sp_desktop_prefs_v1:user-b',
        newValue: '{not-json',
      })
    );
    expect(getDesktopPreferences('user-b').highContrastDeck).toBe(false);

    unsub();
    expect(removeSpy).toHaveBeenCalledWith('storage', expect.any(Function));

    // Fine-pointer listener also detaches cleanly on last unsubscribe.
    const unsubPointer = subscribeDesktopFinePointer(vi.fn());
    unsubPointer();
    expect(removeSpy).toHaveBeenCalledWith('pointermove', expect.any(Function));
  });

  it('handles non-finite or non-positive ring sizes safely in landscapeSeatLayoutFor', () => {
    expect(landscapeSeatLayoutFor(Number.NaN)).toHaveLength(6);
    expect(landscapeSeatLayoutFor(Number.POSITIVE_INFINITY)).toHaveLength(6);
    expect(landscapeSeatLayoutFor(-3)).toHaveLength(6);
    expect(landscapeSeatLayoutFor(0)).toHaveLength(6);
  });
});
