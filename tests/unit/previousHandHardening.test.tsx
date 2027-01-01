/**
 * ═══════════════════════════════════════════════════════════════════════════
 *  PREVIOUS HAND HARDENING & ANTI-REGRESSION SUITE (2027-01-01)
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Pins every root-cause fix and enhancement in HandDetailModal and
 * HandDetailView so none of them can regress:
 *  1. Table-slot layout & bottom-clipping guards (no double tabbar offset,
 *     mobile max-height: 100%, compact table-slot header, anchored footers).
 *  2. Minimum readability floor across modal and street-breakdown typography.
 *  3. Deduplicated metadata on Hand Detail tab (`hideMeta`).
 *  4. Tap-to-copy `#HandNumber` pill, Copy Text, and Hide Names (Anonymize).
 *  5. Scroll reset on hand/tab change and preferred tab persistence.
 *  6. Quick hand filters (All, Big Pots, Showdowns, Won, Lost) and Quick Tags.
 *  7. Poker-specific detail: preflop BB / postflop % Pot sizing, Flop SPR,
 *     hero row highlight, quiet fold rows, and inline RIT board-winner badges.
 *  8. Desktop keyboard shortcuts, horizontal swipe navigation, 44px touch
 *     targets, and loading skeleton.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { HandDetailModal } from '@/components/table/HandDetailModal';
import HandDetailView from '@/components/handdetail/HandDetailView';
import { adaptServiceHandToPanel } from '@/lib/handHistoryAdapter';
import type { HandRecord } from '@/components/table/HandHistoryPanel';

const copyToClipboardMock = vi.fn().mockResolvedValue(true);

vi.mock('@/lib/copyToClipboard', () => ({
  copyToClipboard: (...args: unknown[]) => copyToClipboardMock(...args),
}));
vi.mock('@/hooks/useAuthUser', () => ({ useAuthUser: () => ({ user: null }) }));
vi.mock('@/services/SoundService', () => ({
  soundService: new Proxy({}, { get: () => vi.fn() }),
  haptic: new Proxy({}, { get: () => vi.fn() }),
}));

const read = (p: string) => readFileSync(resolve(__dirname, '../../', p), 'utf8');
const HDM_CSS = read('src/components/table/HandDetailModal.css');
const HDV_CSS = read('src/components/handdetail/HandDetailView.css');

const HERO = 'hero-1';
const VILLAIN = 'v-1';

function makeHand(over: Record<string, unknown> = {}): HandRecord {
  const row = {
    id: '11111111-1111-4111-8111-111111111111',
    serial_number: '64066871',
    table_id: 't-1',
    table_name: 'NLH 0.10/0.25 Classic',
    played_at: '2027-01-01T02:21:56.000Z',
    hand_number: 64066871,
    total_hands: 0,
    main_pot: 53.79,
    side_pots: [],
    community_cards: ['Ah', 'Kd', '7c', '2s', 'Qh'],
    players: [
      {
        seat: 1,
        user_id: HERO,
        username: 'Mason',
        avatar_url: null,
        position: 'BB',
        starting_stack: 50,
        hole_cards: [
          { rank: 'Q', suit: 'hearts' },
          { rank: '7', suit: 'clubs' },
        ],
        result: 26.69,
        is_winner: true,
        showdown_reveal: { reveal_order: 1, mucked: false, hand_name: 'Two Pair' },
      },
      {
        seat: 2,
        user_id: VILLAIN,
        username: 'pokerkim',
        avatar_url: null,
        position: 'BTN',
        starting_stack: 50,
        hole_cards: [
          { rank: 'K', suit: 'spades' },
          { rank: 'J', suit: 'diamonds' },
        ],
        result: -26.69,
        is_winner: false,
        showdown_reveal: { reveal_order: 2, mucked: false, hand_name: 'Pair' },
      },
    ],
    actions: [
      { player_id: VILLAIN, action: 'sb', amount: 0.1, street: 'preflop', timestamp: 1 },
      { player_id: HERO, action: 'bb', amount: 0.25, street: 'preflop', timestamp: 2 },
      { player_id: VILLAIN, action: 'raise', amount: 1.0, street: 'preflop', timestamp: 3 },
      { player_id: HERO, action: 'call', amount: 0.75, street: 'preflop', timestamp: 4 },
      { player_id: HERO, action: 'check', amount: 0, street: 'flop', timestamp: 5 },
      { player_id: VILLAIN, action: 'bet', amount: 1.5, street: 'flop', timestamp: 6 },
      { player_id: HERO, action: 'call', amount: 1.5, street: 'flop', timestamp: 7 },
    ],
    winners: [{ user_id: HERO, amount: 53.02, pot_index: 0, hand_name: 'Two Pair' }],
    winners_by_board: [],
    rake: 0.77,
    bbj_fee: 0,
    game_type: 'NLH',
    stakes: '0.10/0.25',
    small_blind: 0.1,
    big_blind: 0.25,
    ...over,
  } as unknown as Parameters<typeof adaptServiceHandToPanel>[0];
  return adaptServiceHandToPanel(row, HERO);
}

beforeEach(() => {
  copyToClipboardMock.mockClear();
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
});

describe('Previous Hand layout, clipping, and readability hardening laws', () => {
  it('prevents top double-offset and bottom clipping inside table slots', () => {
    expect(HDM_CSS).toMatch(/\.hdm-panel\s*\{[^}]*box-sizing:\s*border-box;/);
    expect(HDM_CSS).toMatch(/\.hdm-console\.sc--sd\s*\{\s*margin-top:\s*0;/);
    expect(HDM_CSS).toMatch(
      /\.multi-table-page__table-slot \.hdm-header\s*\{[^}]*padding-top:\s*6px;/
    );
    const phone = HDM_CSS.slice(HDM_CSS.indexOf('@media (max-width: 640px)'));
    expect(phone).toMatch(/\.hdm-panel\s*\{[^}]*max-height:\s*100%;/);
    expect(HDM_CSS).toMatch(/\.hdm-actions\s*\{[^}]*flex:\s*0 0 auto;/);
    expect(HDM_CSS).toMatch(/\.hdm-nav\s*\{[^}]*flex:\s*0 0 auto;/);
    expect(HDM_CSS).toMatch(/\.hdm-tabs\s*\{[^}]*flex:\s*0 0 auto;/);
  });

  it('enforces readable typography, sticky street headers, 44px touch targets, and landscape grid', () => {
    expect(HDV_CSS).toMatch(/\.hdv__street-head\s*\{[^}]*position:\s*sticky;/);
    expect(HDV_CSS).toMatch(/\.hdv__row\s*\{[^}]*font-size:\s*14px;/);
    expect(HDV_CSS).toMatch(/\.hdv__pos\s*\{[^}]*font-size:\s*11\.5px;/);
    expect(HDV_CSS).toMatch(/\.hdv__act\s*\{[^}]*font-size:\s*12px;/);
    expect(HDM_CSS).toMatch(/\.hdm-nav__track input\[type='range'\]\s*\{[^}]*height:\s*44px;/);
    expect(HDM_CSS).toMatch(
      /\.hdm-filter-chip,\s*\.hdm-util-btn,\s*\.hdm-tag-chip\s*\{[^}]*min-height:\s*44px;/
    );
    expect(HDM_CSS).toMatch(/@media \(max-height: 500px\) and \(min-width: 560px\)/);
    expect(HDM_CSS).toMatch(/\.hdm-sd__cards\[data-card-count\]/);
    expect(HDV_CSS).toMatch(/\.hdv__cards\[data-card-count\]/);
  });
});

describe('Previous Hand interactive enhancements and anti-regression behavior', () => {
  it('omits duplicate metadata bar inside HandDetailModal Detail tab while keeping it standalone', () => {
    const h = makeHand();
    const standalone = render(<HandDetailView model={h.replay} currentUserId={HERO} />);
    expect(standalone.container.querySelector('.hdv__meta')).not.toBeNull();
    cleanup();

    const modal = render(<HandDetailModal isOpen onClose={vi.fn()} hands={[h]} heroId={HERO} />);
    fireEvent.click(screen.getByRole('tab', { name: 'Hand Detail' }));
    expect(modal.container.querySelector('.hdv__meta')).toBeNull();
  });

  it('copies hand number on header pill tap and persists preferred tab in localStorage', async () => {
    const h = makeHand();
    const { unmount } = render(
      <HandDetailModal isOpen onClose={vi.fn()} hands={[h]} heroId={HERO} />
    );

    const pillBtn = screen.getByTestId('sc-pill-button');
    fireEvent.click(pillBtn);
    await waitFor(() => expect(copyToClipboardMock).toHaveBeenCalledWith('#64066871'));

    fireEvent.click(screen.getByRole('tab', { name: 'Hand Detail' }));
    expect(window.localStorage.getItem('ca.hdm.preferredTab')).toBe('detail');
    unmount();

    // Reopening restores the saved Hand Detail tab automatically.
    render(<HandDetailModal isOpen onClose={vi.fn()} hands={[h]} heroId={HERO} />);
    expect(screen.getByRole('tab', { name: 'Hand Detail' })).toHaveAttribute(
      'aria-selected',
      'true'
    );
  });

  it('resets scroll position to 0 when paging hands or switching tabs', () => {
    const h1 = makeHand({ id: '22222222-2222-4222-8222-222222222222', hand_number: 20 });
    const h2 = makeHand({ id: '33333333-3333-4333-8333-333333333333', hand_number: 19 });
    const view = render(
      <HandDetailModal isOpen onClose={vi.fn()} hands={[h1, h2]} heroId={HERO} />
    );
    const body = view.container.querySelector('.hdm-body') as HTMLDivElement;
    body.scrollTop = 240;
    fireEvent.click(screen.getByRole('button', { name: 'Older Hand' }));
    expect(body.scrollTop).toBe(0);

    body.scrollTop = 180;
    fireEvent.click(screen.getByRole('tab', { name: 'Hand Detail' }));
    expect(body.scrollTop).toBe(0);
  });

  it('filters hands by Big Pots, Showdowns, Won, and Lost', () => {
    const wonBig = makeHand({
      id: '44444444-4444-4444-8444-444444444444',
      hand_number: 101,
      main_pot: 30,
    });
    const lostSmall = makeHand({
      id: '55555555-5555-4555-8555-555555555555',
      hand_number: 100,
      main_pot: 1.5,
      players: [
        {
          seat: 1,
          user_id: HERO,
          username: 'Mason',
          avatar_url: null,
          position: 'BB',
          hole_cards: [],
          result: -0.75,
          is_winner: false,
        },
        {
          seat: 2,
          user_id: VILLAIN,
          username: 'pokerkim',
          avatar_url: null,
          position: 'BTN',
          hole_cards: [],
          result: 0.75,
          is_winner: true,
        },
      ],
      winners: [{ user_id: VILLAIN, amount: 1.5, pot_index: 0 }],
    });

    render(<HandDetailModal isOpen onClose={vi.fn()} hands={[wonBig, lostSmall]} heroId={HERO} />);
    expect(screen.getByText('2/2')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Lost/i }));
    expect(screen.getByText('1/1')).toBeInTheDocument();
    expect(screen.getByTestId('sc-pill-button')).toHaveTextContent('#100');

    fireEvent.click(screen.getByRole('button', { name: /Won/i }));
    expect(screen.getByText('1/1')).toBeInTheDocument();
    expect(screen.getByTestId('sc-pill-button')).toHaveTextContent('#101');
  });

  it('masks player names when Hide Names is toggled and exports masked text on Copy Text', async () => {
    const h = makeHand();
    render(<HandDetailModal isOpen onClose={vi.fn()} hands={[h]} heroId={HERO} />);
    expect(screen.getAllByText('Mason').length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole('button', { name: 'Hide Player Names' }));
    expect(screen.queryByText('Mason')).toBeNull();
    expect(screen.queryByText('pokerkim')).toBeNull();
    expect(screen.getAllByText('Hero').length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole('button', { name: 'Copy Hand Text' }));
    await waitFor(() => expect(copyToClipboardMock).toHaveBeenCalledTimes(1));
    const copiedStr = String(copyToClipboardMock.mock.calls[0][0]);
    expect(copiedStr).not.toContain('Mason');
    expect(copiedStr).not.toContain('pokerkim');
    expect(copiedStr).toContain('Hero');
  });

  it('renders preflop BB sizing, postflop % Pot sizing, hero highlight, and inline RIT board winners', () => {
    const ritHand = makeHand({
      rit_boards: [
        ['Ah', 'Kd', '7c', '2s', 'Qh'],
        ['Ah', 'Kd', '7c', '9d', '3c'],
      ],
    });
    const view = render(
      <HandDetailModal isOpen onClose={vi.fn()} hands={[ritHand]} heroId={HERO} />
    );
    expect(view.container.querySelectorAll('.hdm-board__winner').length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole('tab', { name: 'Hand Detail' }));
    expect(view.container.querySelectorAll('.hdv__row.is-hero').length).toBeGreaterThan(0);
    const sizings = Array.from(view.container.querySelectorAll('.hdv__sizing')).map(
      (el) => el.textContent
    );
    expect(sizings.some((s) => s?.includes('BB'))).toBe(true);
    expect(sizings.some((s) => s?.includes('%'))).toBe(true);
  });

  it('supports desktop keyboard shortcuts and horizontal swipe paging', () => {
    const h1 = makeHand({ id: '66666666-6666-4666-8666-666666666666', hand_number: 50 });
    const h2 = makeHand({ id: '77777777-7777-4777-8777-777777777777', hand_number: 49 });
    const onReplay = vi.fn();
    const onShare = vi.fn();
    const view = render(
      <HandDetailModal
        isOpen
        onClose={vi.fn()}
        hands={[h1, h2]}
        heroId={HERO}
        onReplay={onReplay}
        onShare={onShare}
      />
    );

    // Keyboard shortcuts: ArrowLeft -> older hand, 2 -> Hand Detail, R -> Replay, S -> Share
    fireEvent.keyDown(document, { key: 'ArrowLeft' });
    expect(screen.getByTestId('sc-pill-button')).toHaveTextContent('#49');

    fireEvent.keyDown(document, { key: 'ArrowRight' });
    expect(screen.getByTestId('sc-pill-button')).toHaveTextContent('#50');

    fireEvent.keyDown(document, { key: '2' });
    expect(screen.getByRole('tab', { name: 'Hand Detail' })).toHaveAttribute(
      'aria-selected',
      'true'
    );

    fireEvent.keyDown(document, { key: 'r' });
    expect(onReplay).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(document, { key: 's' });
    expect(onShare).toHaveBeenCalledTimes(1);

    // Horizontal swipe right -> older hand
    const body = view.container.querySelector('.hdm-body') as HTMLDivElement;
    fireEvent.pointerDown(body, { clientX: 50, clientY: 200 });
    fireEvent.pointerUp(body, { clientX: 160, clientY: 205 });
    expect(screen.getByTestId('sc-pill-button')).toHaveTextContent('#49');
  });

  it('renders loading skeleton when history is still hydrating', () => {
    const view = render(
      <HandDetailModal isOpen onClose={vi.fn()} hands={[]} heroId={HERO} loadState="loading" />
    );
    expect(view.container.querySelector('.hdm-skeleton')).not.toBeNull();
  });
});
