/**
 * Active Now moves as it happens (Dan, 2026-11-12): the loaded roster is
 * re-ranked from the presence door and the club's live seats, seated first,
 * then online, then last active, without a roster re-read.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, fireEvent, render, renderHook, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const seatRows: { rows: unknown[] } = { rows: [] };
const rpc = vi.fn();
const cashRows: { rows: unknown[] } = { rows: [] };
const formatRows = vi.fn();
const stackRows = vi.fn();
const summary = vi.fn();
vi.mock('../../src/services/readTournamentHudSummary', () => ({
  readTournamentHudSummary: (...args: unknown[]) => summary(...args),
}));
vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    from: (table: string) => ({
      select: () =>
        table === 'tournament_players_public'
          ? {
              eq: (_: string, event: string) => ({
                in: () => ({
                  in: (_: string, users: string[]) => ({
                    abortSignal: () => stackRows(event, users),
                  }),
                }),
              }),
            }
          : { in: (field: string, ids: string[]) => formatRows(table, field, ids) },
    }),
    rpc: (...a: unknown[]) => rpc(...a),
  },
}));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: vi.fn() }));

import {
  LIVE_CASH_SEATS_RPC,
  LIVE_SEATS_RPC,
  readClubLiveSeats,
  resetClubLiveSeatsForTests,
  watchClubLiveSeats,
} from '../../src/lib/clubLiveSeats';
import {
  liveStateOf,
  orderByActivity,
  useLiveStates,
  type ClubLiveSeats,
} from '../../src/hooks/useRosterLiveOrder';
import { PRESENCE_RECHECK_MS } from '../../src/lib/profilePresence';
import { PlayerTableButton } from '../../src/components/club/PlayerTableButton';
import LiveNowStrip from '../../src/components/club/LiveNowStrip';

const seat = (
  user_id: string,
  table_id: string,
  name: string,
  alias: string,
  extra: Partial<Record<string, unknown>> = {}
) => ({
  user_id,
  table_id,
  tournament_id: null,
  name,
  stakes: '1/2',
  is_tournament: false,
  alias,
  username: alias.toLowerCase(),
  avatar_url: null,
  joined_at: '2026-11-12T20:00:00Z',
  ...extra,
});

beforeEach(() => {
  resetClubLiveSeatsForTests();
  rpc.mockClear();
  summary.mockReset().mockResolvedValue({ data: null });
  stackRows.mockReset().mockResolvedValue({ data: [], error: null });
  formatRows.mockReset().mockResolvedValue({ data: [], error: null });
  seatRows.rows = [];
  cashRows.rows = [];
  rpc.mockImplementation((fn: unknown) =>
    fn === LIVE_CASH_SEATS_RPC
      ? { abortSignal: async () => ({ data: cashRows.rows, error: null }) }
      : Promise.resolve({ data: seatRows.rows, error: null })
  );
});
/** Reads of the seat door itself; the cash figures are a second, cash-only read. */
const seatReads = () => rpc.mock.calls.filter(([fn]) => fn === LIVE_SEATS_RPC).length;
afterEach(() => {
  vi.useRealTimers();
});

describe('readClubLiveSeats', () => {
  it('reads the club through ca_club_live_seats, once per player and table', async () => {
    seatRows.rows = [
      seat('u1', 't1', 'Table One', 'Moose'),
      seat('u1', 't1', 'Table One', 'Moose'),
      seat('u2', 't2', 'Table Two', 'Burls', {
        stakes: '2/5',
        tournament_id: 'mtt-1',
        is_tournament: true,
      }),
      seat('u3', 't3', '  ', '', { username: 'quiet' }),
    ];
    const seats = await readClubLiveSeats('club-a');
    expect(seatReads()).toBe(1);
    expect(rpc).toHaveBeenCalledWith(LIVE_SEATS_RPC, { p_club_id: 'club-a' });
    expect(seats.map((s) => [s.user_id, s.name, s.is_tournament, s.alias])).toEqual([
      ['u1', 'Table One', false, 'Moose'],
      ['u2', 'Table Two', true, 'Burls'],
      ['u3', 'Live Table', false, 'quiet'],
    ]);
  });

  it('uses recorded formats for all five scenes and reads each tournament once', async () => {
    const rows = [
      { id: 'a', format_contract: 'mtt-v2' },
      { id: 'b', format_contract: 'spin-v1' },
      { id: 'c', format_contract: 'sng-v1' },
      { id: 'd', format_contract: 'seat-first-satellite-v1' },
      { id: 'e', format_contract: 'mtt-v1', satellite_target_id: 'a' },
    ];
    formatRows.mockResolvedValueOnce({ data: rows, error: null });
    seatRows.rows = [
      seat('cash', 'cash', 'Spin Satellite', 'Ace'),
      ...[...rows, rows[0]].map(({ id }, i) =>
        seat('u' + i, 't' + i, 'Custom Name', 'Player', { tournament_id: id, is_tournament: true })
      ),
    ];
    const seats = await readClubLiveSeats('club-a');
    expect(formatRows).toHaveBeenCalledTimes(1);
    expect(formatRows).toHaveBeenCalledWith('tournaments', 'id', ['a', 'b', 'c', 'd', 'e']);
    const view = render(
      <>
        {seats.map((table) => (
          <PlayerTableButton key={table.user_id} table={table} onWatch={vi.fn()} />
        ))}
      </>
    );
    expect(view.getAllByRole('button').map((el) => el.dataset.tableScene)).toEqual([
      'cash',
      'mtt',
      'spin',
      'sng',
      'satellite',
      'satellite',
      'mtt',
    ]);
    view.unmount();
  });

  it('shows only frozen satellite seats, once per tournament, excluding cash remainders', async () => {
    seatRows.rows = ['a', 'b'].map((id) =>
      seat(id, id, 'Satellite', id, { tournament_id: 'sat', is_tournament: true })
    );
    const plan = {
      ok: true,
      ready: true,
      seats: 19,
      ticket_value: 25,
      source_pool: 477,
      remainder_value: 2,
      remainder_position: 20,
    };
    for (const data of [plan, { ...plan, ready: false }, { ...plan, provisional: true }, null]) {
      formatRows.mockResolvedValueOnce({
        data: [{ id: 'sat', satellite_target_id: 'target' }],
        error: null,
      });
      rpc
        // The seats arrive in the one answer (ca_club_roster_live, 2026-12-31);
        // the award plan is the next request.
        .mockResolvedValueOnce({
          data: { seats: seatRows.rows, locations: [], show_locations: true },
          error: null,
        })
        .mockReturnValueOnce({ abortSignal: async () => ({ data, error: null }) });
      const seats = await readClubLiveSeats('club');
      expect(seats).toHaveLength(2);
      expect(seats.map((s) => s.seatsAwarded)).toEqual(
        data === plan ? [19, 19] : [undefined, undefined]
      );
      const view = render(<PlayerTableButton table={seats[0]} onWatch={vi.fn()} />);
      expect(view.getByText('Seats Awarded').parentElement?.textContent).toBe(
        data === plan ? 'Seats Awarded19' : 'Seats Awarded-'
      );
      expect(view.queryByText('Players Paid')).toBeNull();
      view.unmount();
    }
    expect(rpc.mock.calls.filter(([fn]) => fn === 'fn_ca_satellite_award_plan')).toHaveLength(4);
  });

  it('shares field totals across tables, keeps stacks per entrant and gives cash its own figures', async () => {
    seatRows.rows = [
      seat('one', 'a', 'Night', 'One', { tournament_id: 'night', is_tournament: true }),
      seat('two', 'b', 'Night', 'Two', { tournament_id: 'night', is_tournament: true }),
      seat('three', 'c', 'Cash', 'Three'),
    ];
    formatRows.mockResolvedValueOnce({
      data: [
        {
          id: 'night',
          format_contract: 'mtt-v2',
          buy_in_amount: 18,
          buy_in_fee: 2,
          current_level: 7,
          prize_pool_finalized: true,
          payout_structure: [
            { place: 1, percentage: 70 },
            { place: 2, percentage: 30 },
          ],
        },
      ],
    });
    stackRows.mockResolvedValueOnce({
      data: [
        { user_id: 'two', chips: 0 },
        { user_id: 'one', chips: 45000 },
      ],
    });
    summary.mockResolvedValueOnce({ data: { active_count: 12, avg_stack: 18000 } });
    const seats = await readClubLiveSeats('club');
    expect(stackRows).toHaveBeenCalledWith('night', ['one', 'two']);
    expect(summary).toHaveBeenCalledTimes(1);
    expect(seats[0]).toMatchObject({ stack: 45000, average: 18000, left: 12, paid: 2 });
    // The stored level counts from 0; a card counts from 1.
    expect(seats[0]).toMatchObject({ entry: 20, level: 8 });
    expect(seats[1]).toMatchObject({ stack: 0, average: 18000, left: 12, paid: 2 });
    const view = render(<PlayerTableButton table={seats[0]} onWatch={vi.fn()} />);
    expect(view.getByRole('button')).toHaveTextContent(
      'Stack45,000Avg Stack18,000Players Left12Players Paid2'
    );
    view.rerender(<PlayerTableButton table={seats[2]} onWatch={vi.fn()} />);
    expect(view.queryByText('Players Left')).toBeNull();
    expect(view.getByRole('button')).toHaveTextContent('Stack-In For-Session W/L-Time Seated-');
    view.unmount();
    const next = await readClubLiveSeats('club');
    expect(next[0].stack).toBeUndefined();
    expect(next[0].paid).toBeUndefined();
    expect(next[0].left).toBeUndefined();
  });

  it('keeps authorized seats available if format lookup fails', async () => {
    seatRows.rows = [
      seat('u', 't', 'Night', 'Player', { tournament_id: 'x', is_tournament: true }),
    ];
    formatRows.mockResolvedValueOnce({ error: new Error('unavailable') });
    expect(await readClubLiveSeats('club-a')).toMatchObject([{ user_id: 'u', table_id: 't' }]);
  });

  it('surfaces a refused read instead of answering empty', async () => {
    rpc.mockImplementation(() =>
      Promise.resolve({ data: null, error: { message: 'permission denied' } })
    );
    await expect(readClubLiveSeats('club-a')).rejects.toThrow('permission denied');
  });
});

describe('a cash seat (Dan, 2026-12-31)', () => {
  it('prints its chips, what the player is in for, the session result and the time seated', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-31T19:00:00Z') });
    seatRows.rows = [
      seat('down', 't1', 'PLO Madness', 'Down'),
      seat('up', 't2', 'Holdem', 'Up'),
      seat('even', 't3', 'Holdem', 'Even'),
      seat('event', 't4', 'Night', 'Event', { tournament_id: 'night', is_tournament: true }),
    ];
    cashRows.rows = [
      {
        user_id: 'down',
        table_id: 't1',
        stack: '263.19',
        buy_in_total: '400',
        seated_at: '2026-12-31T15:55:00Z',
      },
      {
        user_id: 'up',
        table_id: 't2',
        stack: 26.95,
        buy_in_total: 20,
        seated_at: '2026-12-31T18:18:00Z',
      },
      { user_id: 'even', table_id: 't3', stack: 200, buy_in_total: 200, seated_at: null },
      { user_id: 'event', table_id: 't4', stack: 1, buy_in_total: 1, seated_at: null },
    ];
    const seats = await readClubLiveSeats('club');
    expect(rpc).toHaveBeenCalledWith(LIVE_CASH_SEATS_RPC, { p_club_id: 'club' });
    expect(seats[0]).toMatchObject({ stack: 263.19, buyIn: 400 });
    /* The cash door never writes over a tournament seat. */
    expect(seats[3].buyIn).toBeUndefined();
    const view = render(<PlayerTableButton table={seats[0]} onWatch={vi.fn()} />);
    expect(view.getByRole('button')).toHaveTextContent(
      'Stack263.19In For400.00Session W/L-136.81Time Seated3h 05m'
    );
    expect(view.getByText('Session W/L').parentElement).toHaveAttribute('data-tone', 'down');
    view.rerender(<PlayerTableButton table={seats[1]} onWatch={vi.fn()} />);
    expect(view.getByRole('button')).toHaveTextContent(
      'Stack26.95In For20.00Session W/L+6.95Time Seated42m'
    );
    expect(view.getByText('Session W/L').parentElement).toHaveAttribute('data-tone', 'up');
    view.rerender(<PlayerTableButton table={seats[2]} onWatch={vi.fn()} />);
    expect(view.getByRole('button')).toHaveTextContent('Session W/L0.00Time Seated-');
    expect(view.getByText('Session W/L').parentElement).not.toHaveAttribute('data-tone');
    view.unmount();
  });

  it('keeps every seat and its Watch button when the cash figures cannot be read', async () => {
    seatRows.rows = [seat('u1', 't1', 'Table One', 'Moose')];
    rpc.mockImplementation((fn: unknown) =>
      fn === LIVE_CASH_SEATS_RPC
        ? { abortSignal: async () => ({ data: null, error: { message: 'timeout' } }) }
        : Promise.resolve({ data: seatRows.rows, error: null })
    );
    const seats = await readClubLiveSeats('club');
    expect(seats).toHaveLength(1);
    expect(seats[0].stack).toBeUndefined();
  });
});

describe('watchClubLiveSeats', () => {
  it('asks once per club per minute while visible, shares the answer, and stops when nobody watches', async () => {
    vi.useFakeTimers();
    seatRows.rows = [seat('u1', 't1', 'Table One', 'Moose')];
    const a = vi.fn();
    const b = vi.fn();
    const stopA = watchClubLiveSeats('club-a', a);
    const stopB = watchClubLiveSeats('club-a', b);
    await vi.advanceTimersByTimeAsync(0);
    expect(seatReads()).toBe(1);
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(1);
    expect(a.mock.calls[0][0].get('u1')).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(PRESENCE_RECHECK_MS);
    expect(seatReads()).toBe(2);
    stopA();
    stopB();
    await vi.advanceTimersByTimeAsync(PRESENCE_RECHECK_MS * 2);
    expect(seatReads()).toBe(2);
  });
});

describe('orderByActivity', () => {
  /* In the order the server serves Active Now: online, then last active. */
  const rows = [
    { user_id: 'b', is_seated: false, is_online: true, last_login: '2026-11-12T09:00:00Z' },
    { user_id: 'c', is_seated: false, is_online: false, last_login: '2026-11-12T12:00:00Z' },
    { user_id: 'a', is_seated: false, is_online: false, last_login: '2026-11-12T10:00:00Z' },
    { user_id: 'd', is_seated: false, is_online: false, last_login: null },
  ];
  const noSeats: ClubLiveSeats = { byUser: new Map(), seats: [], known: false };

  it('keeps the server order when nothing has changed', () => {
    const presence = new Map<string, boolean>();
    expect(orderByActivity(rows, noSeats, presence)).toBe(rows);
  });

  it('puts a player who just sat down first, then the online, then last active', () => {
    const seat = {
      user_id: 'c',
      table_id: 't1',
      tournament_id: null,
      name: 'T',
      stakes: '',
      is_tournament: false,
      alias: 'C',
      username: 'c',
      avatar_url: null,
    };
    const seats: ClubLiveSeats = { byUser: new Map([['c', [seat]]]), seats: [seat], known: true };
    const presence = new Map<string, boolean>([
      ['a', true],
      ['b', false],
    ]);
    expect(orderByActivity(rows, seats, presence).map((r) => r.user_id)).toEqual([
      'c',
      'a',
      'b',
      'd',
    ]);
    expect(liveStateOf(rows[1], seats, presence)).toMatchObject({ seated: true, online: true });
    expect(liveStateOf(rows[0], seats, presence)).toMatchObject({ seated: false, online: false });
  });

  it('trusts the loaded row until the seat answer and the door have spoken', () => {
    const seated = [{ ...rows[3], is_seated: true, is_online: true }];
    expect(liveStateOf(seated[0], noSeats, new Map())).toMatchObject({
      seated: true,
      online: true,
    });
    const known: ClubLiveSeats = { byUser: new Map(), seats: [], known: true };
    expect(liveStateOf(seated[0], known, new Map())).toMatchObject({ seated: false, online: true });
  });
});

describe('useLiveStates', () => {
  const rows = [
    { user_id: 'a', is_seated: false, is_online: false, last_login: null },
    { user_id: 'b', is_seated: false, is_online: true, last_login: null },
  ];
  const noSeats: ClubLiveSeats = { byUser: new Map(), seats: [], known: true };

  it('hands back the identical object while a row is unchanged, a new one when it moves', () => {
    const { result, rerender } = renderHook(
      ({ presence }: { presence: Map<string, boolean> }) => useLiveStates(rows, noSeats, presence),
      { initialProps: { presence: new Map<string, boolean>() } }
    );
    const a1 = result.current.get('a');
    const b1 = result.current.get('b');
    expect(b1).toMatchObject({ online: true });
    // A fresh presence answer that says the same thing: both objects survive,
    // so memoized rows skip work.
    rerender({
      presence: new Map<string, boolean>([
        ['a', false],
        ['b', true],
      ]),
    });
    expect(result.current.get('a')).toBe(a1);
    expect(result.current.get('b')).toBe(b1);
    // b goes dark: only b gets a new object.
    rerender({
      presence: new Map<string, boolean>([
        ['a', false],
        ['b', false],
      ]),
    });
    expect(result.current.get('a')).toBe(a1);
    expect(result.current.get('b')).not.toBe(b1);
    expect(result.current.get('b')).toMatchObject({ online: false });
  });
});

describe('LiveNowStrip', () => {
  it('prints one chip per seated player, alphabetical, and opens the watch door on tap', () => {
    const onWatch = vi.fn();
    const seat = (user_id: string, alias: string, name: string) => ({
      user_id,
      table_id: `t-${user_id}`,
      tournament_id: null,
      name,
      stakes: '1/2',
      is_tournament: false,
      alias,
      username: alias.toLowerCase(),
      avatar_url: null,
    });
    render(
      <LiveNowStrip
        seats={[
          seat('u2', 'Zed', 'Table Two'),
          seat('u1', 'Amy', 'Table One'),
          seat('u1', 'Amy', 'Table Three'),
        ]}
        onWatch={onWatch}
      />
    );
    const strip = screen.getByRole('region', { name: 'Live Now' });
    const toggle = within(strip).getByRole('button', { name: /^Live Now/ });
    expect(strip).toHaveAttribute('data-expanded', 'true');
    expect(toggle).toHaveAttribute('aria-expanded', 'true');

    const chips = within(screen.getByRole('list'))
      .getAllByRole('listitem')
      .map((item) => within(item).getByRole('button'));
    expect(chips.map((c) => c.getAttribute('aria-label'))).toEqual([
      'Watch Amy At Table, Table One',
      'Watch Zed At Table, Table Two',
    ]);
    expect(screen.getByText('2')).toBeInTheDocument();
    act(() => {
      fireEvent.click(chips[1]);
    });
    expect(onWatch).toHaveBeenCalledWith(expect.objectContaining({ user_id: 'u2' }), {
      userId: 'u2',
      name: 'Zed',
    });

    act(() => {
      fireEvent.click(toggle);
    });
    expect(strip).toHaveAttribute('data-expanded', 'false');
    expect(toggle).toHaveAttribute('aria-expanded', 'false');

    act(() => {
      fireEvent.click(toggle);
    });
    expect(strip).toHaveAttribute('data-expanded', 'true');
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
  });

  it('re-opens by default when seated players return after everyone left', () => {
    const oneSeat = {
      user_id: 'u1',
      table_id: 't1',
      tournament_id: null,
      name: 'Table One',
      stakes: '1/2',
      is_tournament: false,
      alias: 'Amy',
      username: 'amy',
      avatar_url: null,
    };
    const { rerender } = render(<LiveNowStrip seats={[oneSeat]} onWatch={() => {}} />);
    const toggle = screen.getByRole('button', { name: /^Live Now/ });
    expect(toggle).toHaveAttribute('aria-expanded', 'true');

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');

    rerender(<LiveNowStrip seats={[]} onWatch={() => {}} />);
    expect(screen.queryByRole('region', { name: 'Live Now' })).toBeNull();

    rerender(<LiveNowStrip seats={[oneSeat]} onWatch={() => {}} />);
    expect(screen.getByRole('button', { name: /^Live Now/ })).toHaveAttribute(
      'aria-expanded',
      'true'
    );
  });

  it('labels the strip My Downline for an agent and stays plain for the club', () => {
    const seat = {
      user_id: 'u1',
      table_id: 't1',
      tournament_id: null,
      name: 'Table One',
      stakes: '1/2',
      is_tournament: false,
      alias: 'Amy',
      username: 'amy',
      avatar_url: null,
    };
    const { rerender } = render(
      <LiveNowStrip seats={[seat]} onWatch={() => {}} scope="downline" />
    );
    expect(screen.getByRole('region', { name: 'Live Now, My Downline' })).toBeInTheDocument();
    expect(screen.getByText('My Downline')).toBeInTheDocument();
    rerender(<LiveNowStrip seats={[seat]} onWatch={() => {}} />);
    expect(screen.getByRole('region', { name: 'Live Now' })).toBeInTheDocument();
    expect(screen.queryByText('My Downline')).toBeNull();
  });

  it('renders nothing with nobody seated', () => {
    const { container } = render(<LiveNowStrip seats={[]} onWatch={() => {}} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('centers the avatar and alias/table text in the expanded column chip', () => {
    const css = readFileSync(
      resolve(__dirname, '../../src/components/club/LiveNowStrip.css'),
      'utf8'
    );
    const expandedChipRule = css.match(
      /\.members-live-now\[data-expanded\]\s+\.members-live-now__chip\s*\{([^}]+)\}/
    );
    expect(expandedChipRule?.[1]).toMatch(/flex-direction:\s*column/);
    expect(expandedChipRule?.[1]).toMatch(/align-items:\s*center/);
    expect(expandedChipRule?.[1]).toMatch(/text-align:\s*center/);

    const expandedTextRule = css.match(
      /\.members-live-now\[data-expanded='true'\]\s+\.members-live-now__text\s*\{([^}]+)\}/
    );
    expect(expandedTextRule?.[1]).toMatch(/text-align:\s*center/);
  });
});

it('keeps the four-pixel portrait ring inside the horizontal scroller regardless of CSS order', () => {
  const css = readFileSync(resolve(__dirname, '../../src/components/club/PlayerCards.css'), 'utf8');
  const inset = css.match(
    /\[data-player-cards\] \.members-live-now\[data-expanded\] \.members-live-now__chips\s*\{[^}]*padding:\s*(\d+)px/
  );
  expect(Number(inset?.[1])).toBeGreaterThanOrEqual(4);
  expect(css).toMatch(/\.members-live-now__avatar img\s*\{[^}]*object-fit:\s*contain/);
});
