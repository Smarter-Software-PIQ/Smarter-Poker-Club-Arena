/**
 * A LIGHTNING GAME SHOWS WHO JOINED FIRST (Dan 2026-12-24).
 *
 * "it should show there name and avatar, and there should be list of who joined
 * first last etc, so if they game breaks down to a regular game, the order is
 * tracked and accurate."
 *
 * The order was recorded all along (cash_game_roster.joined_at). The lobby hid
 * it: a Lightning game moves nobody, so its Must Move List was dropped, and that
 * was the only place the order was ever shown.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';

const mocks = vi.hoisted(() => ({ rpc: vi.fn(), from: vi.fn(), read: vi.fn() }));
vi.mock('../src/lib/supabase', () => ({ supabase: { rpc: mocks.rpc, from: mocks.from } }));
vi.mock('../src/components/common/Toast', () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() }),
}));

import { MustMoveLobbyModal } from '../src/components/table/MustMoveLobbyModal';
import { joinOrderRows, mustMoveListRows, type LobbyTable } from '../src/services/cashGameLobby';

const seat = (n: number, id: string, joined: string | null) => ({
  seat_number: n,
  user_id: id,
  alias: id.toUpperCase(),
  stack: 100,
  is_sitting_out: false,
  joined_game_at: joined,
});
const table = (id: string, main: number | null, seats: ReturnType<typeof seat>[]): LobbyTable => ({
  id,
  name: id,
  role: main ? 'main' : 'feeder',
  main_index: main,
  lifecycle: 'live',
  status: 'running',
  max_players: 6,
  seated: seats.length,
  open_seats: 6 - seats.length,
  seat_change_queue: 0,
  seats,
});
// The first to join sits on the feeder and the last on Main 1, as Lightning seats them.
const TABLES = [
  table('m1', 1, [seat(1, 'last', '2026-12-24T18:57:10.637458+00:00')]),
  table('m2', 2, [
    seat(1, 'third', '2026-12-24T17:01:12.745110+00:00'),
    seat(2, 'second', '2026-12-24T17:01:12.745109+00:00'),
  ]),
  table('f', null, [
    seat(4, 'first', '2026-12-24T16:09:09.772180+00:00'),
    seat(5, 'unrecorded', null),
  ]),
];
const lobby = (cluster_mode: string) => ({
  game: { id: 'g', name: 'G', template_name: 'madness', sb: 0.5, bb: 1, handedness: 6 },
  tables: TABLES,
  front_table_id: 'm1',
  must_move_list: [],
  waitlist: { waiting: 0, players: [] },
  lightning: { cluster_mode },
  me: null,
});
const open = () =>
  render(<MustMoveLobbyModal isOpen gameId="g" currentTableId="m1" onClose={vi.fn()} />);

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
  mocks.from.mockReturnValue({ select: () => ({ in: mocks.read }) });
  mocks.read.mockResolvedValue({
    data: [{ id: 'first', arena_avatar_url: '/avatars/table/free_fox@2x.webp' }],
    error: null,
  });
});

describe('a Lightning game shows who joined first', () => {
  it('orders every player by when they joined the game, main game included', () => {
    const rows = joinOrderRows(TABLES, 'second', 'm1');
    expect(rows.map((r) => [r.position, r.key])).toEqual([
      [1, 'first'],
      [2, 'second'],
      [3, 'third'],
      [4, 'last'],
      [5, 'unrecorded'],
    ]);
    expect(rows.map((r) => r.me)).toEqual([false, true, false, false, false]);
    expect(rows[4].joinedAt).toBeNull();
  });

  it('is the order the regular game moves players by, less the main game', () => {
    // What fn_cash_game_must_move_list answers: roster joined_at, front table left out.
    const mustMove = ['first', 'second', 'third'].map((user_id, i) => ({
      position: i + 1,
      user_id,
      alias: null,
      table_id: 'x',
      table_name: 'x',
      role: 'feeder',
      main_index: null,
      joined_at: '',
    }));
    const front = new Set(TABLES[0].seats.map((s) => s.user_id));
    expect(
      joinOrderRows(TABLES, null, 'm1')
        .filter((r) => !front.has(r.key) && r.joinedAt)
        .map((r) => r.key)
    ).toEqual(mustMoveListRows(mustMove, null).map((r) => r.key));
  });

  it.each(['lightning', 'pending_off', 'draining'])('the lobby lists it in %s', async (mode) => {
    mocks.rpc.mockResolvedValue({ data: lobby(mode), error: null });
    open();
    const list = await screen.findByRole('list', { name: 'Players, In Join Order' });
    expect([...list.querySelectorAll('.mml-list-name')].map((n) => n.textContent)).toEqual([
      'FIRST',
      'SECOND',
      'THIRD',
      'LAST',
      'UNRECORDED',
    ]);
    // Every row and every taken chair has a face; an open chair has none.
    expect(list.querySelectorAll('.mml-avatar')).toHaveLength(5);
    expect(document.querySelectorAll('.mml-seat .mml-avatar')).toHaveLength(5);
    await waitFor(() =>
      expect(list.querySelector('.mml-avatar')!.getAttribute('src')).toContain('free_fox')
    );
  });

  it('a must-move game keeps its Must Move List instead', async () => {
    mocks.rpc.mockResolvedValue({ data: lobby('must_move'), error: null });
    open();
    await screen.findByText('Must Move List');
    expect(screen.queryByText('Join Order')).toBeNull();
  });

  it('a failed face read never hides a name, and is asked again', async () => {
    mocks.read.mockResolvedValueOnce({ data: null, error: new Error('offline') });
    mocks.rpc.mockImplementation(async () => ({ data: lobby('lightning'), error: null }));
    open();
    const list = await screen.findByRole('list', { name: 'Players, In Join Order' });
    expect(list.textContent).toContain('FIRST');
    await waitFor(() => expect(mocks.read).toHaveBeenCalledTimes(1));
    document.dispatchEvent(new Event('visibilitychange'));
    await waitFor(() => expect(mocks.read).toHaveBeenCalledTimes(2));
    document.dispatchEvent(new Event('visibilitychange'));
    await waitFor(() => expect(mocks.rpc).toHaveBeenCalledTimes(3));
    expect(mocks.read).toHaveBeenCalledTimes(2); // Read once: a poll with nobody new asks nothing.
  });
});
