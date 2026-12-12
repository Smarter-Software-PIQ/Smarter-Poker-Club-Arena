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
import * as shareLib from '@/lib/share';

vi.mock('@/hooks/useAuthUser', () => ({ useAuthUser: () => ({ user: null }) }));
vi.mock('@/services/SoundService', () => ({
  soundService: new Proxy({}, { get: () => vi.fn() }),
  haptic: new Proxy({}, { get: () => vi.fn() }),
}));

afterEach(() => {
  cleanup();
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
});
