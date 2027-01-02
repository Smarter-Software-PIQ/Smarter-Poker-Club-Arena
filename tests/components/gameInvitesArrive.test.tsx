import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  nudge: vi.fn(),
  navigate: vi.fn(),
  emit: vi.fn(),
  markAsRead: vi.fn(() => Promise.resolve(true)),
  send: vi.fn(),
  results: vi.fn(),
  next: vi.fn(),
  players: { data: [] as { user_id: string }[], error: null as unknown },
}));
vi.mock('@/lib/pushNudgePolicy', () => ({ requestPushNudge: h.nudge }));
vi.mock('@/stores/useHeaderDataStore', () => ({ GAME_INVITE_EVENT: 'ca:game-invite' }));
vi.mock('react-router-dom', async (original) => ({
  ...(await original<typeof import('react-router-dom')>()),
  useNavigate: () => h.navigate,
}));
vi.mock('@/core/MasterBus', () => ({ masterBus: { emit: h.emit, subscribe: () => () => {} } }));
vi.mock('@/services/NotificationService', () => ({
  buildTableInviteDeepLink: () => '/',
  notificationService: { markAsRead: h.markAsRead },
}));
vi.mock('@/utils/errorReporter', () => ({ reportError: vi.fn() }));
vi.mock('@/hooks/useVisibilityRefresh', () => ({ useVisibilityRefresh: () => {} }));
vi.mock('@/services/playAgain', () => ({ findPlayAgainDestination: h.next }));
vi.mock('@/lib/supabase', () => {
  const chain: Record<string, unknown> = {};
  for (const m of ['select', 'eq', 'limit']) chain[m] = () => chain;
  chain.then = (done: (v: unknown) => unknown) => Promise.resolve(h.players).then(done);
  return { supabase: { from: () => chain } };
});
vi.mock('@/services/TableInviteService', async (original) => ({
  ...(await original<typeof import('@/services/TableInviteService')>()),
  sendGameInvites: h.send,
  readGameInviteResults: h.results,
}));

import GameInviteAlertHost from '@/components/common/GameInviteAlertHost';
import { GAME_INVITE_CARD_MS, gameInviteFromRow } from '@/lib/gameInviteCard';
import InviteBack from '@/components/tournament/InviteBack';
import { GameInviteResultsCase } from '@/components/agent/GameInviteResultsCase';

const EVENT = '20000000-0000-4000-8000-000000000001';
const row = (over: Record<string, unknown> = {}) => ({
  id: 'n-1',
  type: 'table_invite',
  read: false,
  action_url: `/hub/club-arena/tournaments/${EVENT}?i=ABC2345`,
  data: { from_name: 'AgentAce', table_name: '5 Chip Spin' },
  ...over,
});
const arrive = (detail: unknown) =>
  act(() => void window.dispatchEvent(new CustomEvent('ca:game-invite', { detail })));
const card = () => screen.queryByTestId('game-invite-card');

beforeEach(() => {
  vi.clearAllMocks();
  document.body.dataset.caLiveTables = '0';
  window.history.replaceState(null, '', '/hub/club-arena/');
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('an invite is on screen for a player who is here', () => {
  it('says who and which game, and only Join goes there', () => {
    render(<GameInviteAlertHost />);
    arrive(row());
    expect(card()?.textContent).toContain('AgentAce Invited You');
    expect(card()?.textContent).toContain('5 Chip Spin');
    expect(h.navigate).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Join' }));
    expect(h.navigate).toHaveBeenCalledWith(`/tournaments/${EVENT}?i=ABC2345`);
    expect(h.markAsRead).toHaveBeenCalledWith('n-1');
    expect(card()).toBeNull();
  });

  it('a player with tables running keeps them: the event opens in the lobby tab', () => {
    document.body.dataset.caLiveTables = '2';
    window.history.replaceState(null, '', '/hub/club-arena/table/t-1');
    render(<GameInviteAlertHost />);
    arrive(row());
    fireEvent.click(screen.getByRole('button', { name: 'Join' }));
    expect(h.navigate).not.toHaveBeenCalled();
    expect(h.emit).toHaveBeenCalledWith('OPEN_LOBBY_TAB', {
      tournament: { tournamentId: EVENT, search: '?i=ABC2345' },
    });
  });

  it('Not Now moves nobody, and is when alerts are offered', () => {
    render(<GameInviteAlertHost />);
    arrive(row());
    expect(h.nudge).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Not Now' }));
    expect(h.navigate).not.toHaveBeenCalled();
    expect(h.nudge).toHaveBeenCalledWith('game_invite');
  });

  it('an unanswered card leaves by itself and stays unread in Notifications', () => {
    vi.useFakeTimers();
    render(<GameInviteAlertHost />);
    arrive(row());
    act(() => void vi.advanceTimersByTime(GAME_INVITE_CARD_MS + 1));
    expect(card()).toBeNull();
    expect(h.markAsRead).not.toHaveBeenCalled();
  });

  it('shows one card for a game however many times it is sent', () => {
    render(<GameInviteAlertHost />);
    arrive(row());
    arrive(row({ id: 'n-2', data: { from_name: 'RiverRita', table_name: '5 Chip Spin' } }));
    expect(screen.getAllByTestId('game-invite-card')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Not Now' }));
    expect(card()).toBeNull();
  });

  it.each([
    ['another kind of notice', row({ type: 'new_message' })],
    ['one the player has turned off', row({ data: { turned_off: true } })],
    ['one already read', row({ read: true })],
    ['an address outside the arena', row({ action_url: 'https://elsewhere.example/table/1' })],
    ['a page that is not a game', row({ action_url: '/hub/club-arena/cashier' })],
    ['nothing', null],
  ])('shows nothing for %s', (_what, detail) => {
    expect(gameInviteFromRow(detail)).toBeNull();
  });
});

describe('Invite Back', () => {
  const sent = {
    ok: true,
    sent: 2,
    seenLater: 0,
    statuses: new Map([
      ['a', 'sent'],
      ['b', 'sent'],
    ]),
  };

  it('invites everyone who was in the game to the next open one', async () => {
    h.players = { data: [{ user_id: 'a' }, { user_id: 'me' }, { user_id: 'b' }], error: null };
    h.next.mockResolvedValue({ path: '/x', tournamentId: EVENT });
    h.send.mockResolvedValue(sent);
    render(<InviteBack tournamentId="done" userId="me" />);
    fireEvent.click(await screen.findByRole('button', { name: /Invite Them Back/ }));
    await screen.findByText(/Invite Sent To 2 Players/);
    expect(h.send).toHaveBeenCalledWith({ kind: 'tournament', tournamentId: EVENT }, ['a', 'b']);
    expect((screen.getByRole('button') as HTMLButtonElement).disabled).toBe(true);
  });

  it('sends nothing when no game is open, says so, and can be tried again', async () => {
    h.players = { data: [{ user_id: 'a' }], error: null };
    h.next.mockResolvedValue({ path: '/tournaments?type=spin' });
    render(<InviteBack tournamentId="done" userId="me" />);
    fireEvent.click(await screen.findByRole('button', { name: /Invite Them Back/ }));
    await screen.findByText('No New Game Is Open Yet. Try Again In A Moment.');
    expect(h.send).not.toHaveBeenCalled();
    expect((screen.getByRole('button') as HTMLButtonElement).disabled).toBe(false);
  });

  it('a failed read leaves the result card as it was', async () => {
    h.players = { data: [], error: { message: 'down' } };
    const { container } = render(<InviteBack tournamentId="done" userId="me" />);
    await act(async () => {});
    expect(container.innerHTML).toBe('');
  });

  it('is not offered when nobody else was in it', async () => {
    h.players = { data: [], error: null };
    const { container } = render(<InviteBack tournamentId="done" userId="me" />);
    await act(async () => {});
    expect(container.innerHTML).toBe('');
  });
});

describe("an agent's invite results", () => {
  const empty = { days: 30, sent: 0, seen: 0, joined: 0, hands: 0, players: [] };

  it('shows what the invites brought, player by player', async () => {
    h.results.mockResolvedValue({
      ...empty,
      sent: 5,
      seen: 3,
      joined: 2,
      hands: 1240,
      players: [
        { userId: 'a', name: 'RiverRita', sent: 3, seen: 2, joined: 2, hands: 1240 },
        { userId: 'b', name: 'QuietQuin', sent: 2, seen: 0, joined: 0, hands: 0 },
      ],
    });
    render(<GameInviteResultsCase clubId="c" />);
    expect(await screen.findByText('Joined 2 Of 3 Invites, 1,240 Hands Played')).toBeTruthy();
    expect(screen.getByText('2 Invites Not Opened Yet')).toBeTruthy();
  });

  it('is absent before the first invite, and says when it cannot be read', async () => {
    h.results.mockResolvedValueOnce(empty);
    const first = render(<GameInviteResultsCase clubId="c" />);
    await waitFor(() => expect(h.results).toHaveBeenCalled());
    expect(first.container.innerHTML).toBe('');
    first.unmount();
    h.results.mockRejectedValueOnce(new Error('down'));
    render(<GameInviteResultsCase clubId="c" />);
    expect(await screen.findByText('Your Invites Could Not Be Read')).toBeTruthy();
  });
});
