import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  from: vi.fn(),
  kickPlayer: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
}));

vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    rpc: (...args: unknown[]) => mocks.rpc(...args),
    from: (...args: unknown[]) => mocks.from(...args),
  },
}));
vi.mock('../../src/components/common/Toast', () => ({ useToast: () => mocks.toast }));
vi.mock('../../src/services/TableService', () => ({
  tableService: {
    kickPlayer: (...args: unknown[]) => mocks.kickPlayer(...args),
  },
}));

import { MustMoveLobbyModal } from '../../src/components/table/MustMoveLobbyModal';
import {
  LOBBY_KICK_FALLBACK,
  lobbyKickErrorText,
} from '../../src/components/table/mustMoveLobbyCopy';
import {
  lobbySeatStatusBadge,
  resolveLobbyKickAuthority,
  type CashGameLobby,
  type LobbySeat,
} from '../../src/services/cashGameLobby';
import { formatPopupText } from '../../src/utils/popupStyle';
import { parseLightningClusterMeta } from '../../src/lightning/lightningSession';
import { alertTitle } from '../../src/lightning/lightningOperatorApi';

const ROOT = resolve(__dirname, '../..');
const readRepo = (rel: string) => readFileSync(resolve(ROOT, rel), 'utf8');

const GAME = 'g-wave3-1';
const CLUB = '11111111-1111-4111-8111-111111111111';
const UNION = '22222222-2222-4222-8222-222222222222';
const MAIN1 = '33333333-3333-4333-8333-333333333333';
const FEEDER = '44444444-4444-4444-8444-444444444444';
const ADMIN_USER = '55555555-5555-4555-8555-555555555555';
const TARGET_A = '66666666-6666-4666-8666-666666666666';
const TARGET_B = '77777777-7777-4777-8777-777777777777';

function makeSeat(overrides: Partial<LobbySeat> & { seat_number: number }): LobbySeat {
  return {
    user_id: null,
    alias: null,
    stack: null,
    is_sitting_out: false,
    joined_game_at: null,
    ...overrides,
  };
}

function makeLobby(opts?: {
  clubId?: string | null;
  unionId?: string | null;
  seats?: LobbySeat[];
}): CashGameLobby {
  const seats = opts?.seats ?? [
    makeSeat({ seat_number: 1, user_id: TARGET_A, alias: 'Alpha', stack: 150 }),
    makeSeat({
      seat_number: 2,
      user_id: TARGET_B,
      alias: 'Bravo',
      stack: 225,
      is_sitting_out: true,
    }),
  ];
  return {
    game: {
      id: GAME,
      club_id: opts?.clubId,
      union_id: opts?.unionId,
      name: 'NLH 1/2 Action',
      template_name: 'action',
      variant: 'nlh',
      sb: 1,
      bb: 2,
      handedness: 6,
      state: 'live',
      must_move: true,
      enabled: true,
      last_tick_at: null,
    },
    tables: [
      {
        id: MAIN1,
        name: 'NLH 1/2 Action',
        role: 'main',
        main_index: 1,
        lifecycle: 'live',
        status: 'running',
        max_players: 6,
        seated: seats.filter((s) => Boolean(s.user_id)).length,
        open_seats: 6 - seats.filter((s) => Boolean(s.user_id)).length,
        seat_change_queue: 0,
        seats,
      },
    ],
    front_table_id: MAIN1,
    must_move_list: [],
    waitlist: { waiting: 0 },
    seat_changes_requested: 0,
    me: {
      user_id: ADMIN_USER,
      seated: false,
      table_id: null,
      seat_number: null,
      stack: null,
      role: null,
      main_index: null,
      lifecycle: null,
      on_main_one: null,
      joined_game_at: null,
      must_move_position: null,
      seat_change: { available: false, used_at: null, request: null },
      pending_move: null,
    },
    as_of: '2026-12-13T05:30:00Z',
  };
}

function mockQueryChain(result: { data: unknown; error: unknown }) {
  const chain: Record<string, unknown> = {};
  for (const method of ['select', 'eq', 'in', 'is', 'limit']) {
    chain[method] = vi.fn(() => chain);
  }
  chain.maybeSingle = vi.fn(() => Promise.resolve(result));
  chain.then = (onFulfilled?: (v: unknown) => unknown, onRejected?: (r: unknown) => unknown) =>
    Promise.resolve(result).then(onFulfilled, onRejected);
  return chain;
}

beforeEach(() => {
  mocks.rpc.mockReset();
  mocks.from.mockReset();
  mocks.kickPlayer.mockReset();
  mocks.toast.success.mockReset();
  mocks.toast.error.mockReset();
  mocks.toast.warning.mockReset();
  mocks.toast.info.mockReset();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('lobbySeatStatusBadge', () => {
  it('returns null for null, undefined, open, or active seats', () => {
    expect(lobbySeatStatusBadge(null)).toBeNull();
    expect(lobbySeatStatusBadge(undefined)).toBeNull();
    expect(
      lobbySeatStatusBadge(
        makeSeat({ seat_number: 1, user_id: null, is_sitting_out: true, leave_pending: true })
      )
    ).toBeNull();
    expect(
      lobbySeatStatusBadge(
        makeSeat({ seat_number: 1, user_id: TARGET_A, alias: 'Alpha', stack: 100 })
      )
    ).toBeNull();
  });

  it('returns Sitting Out for ordinary sat-out seats (backwards-compatible payload)', () => {
    expect(
      lobbySeatStatusBadge(
        makeSeat({
          seat_number: 2,
          user_id: TARGET_A,
          alias: 'Alpha',
          stack: 100,
          is_sitting_out: true,
        })
      )
    ).toEqual({ label: 'Sitting Out', tone: 'sitting-out' });
  });

  it('returns Blinding Off with and without positive hands remaining', () => {
    expect(
      lobbySeatStatusBadge(
        makeSeat({
          seat_number: 3,
          user_id: TARGET_A,
          alias: 'Alpha',
          stack: 100,
          hr_blind_off: true,
          hr_hands_remaining: 4,
        })
      )
    ).toEqual({ label: 'Blinding Off (4 Left)', tone: 'blind-off' });

    for (const hands of [0, null, undefined, -2, Number.NaN]) {
      expect(
        lobbySeatStatusBadge(
          makeSeat({
            seat_number: 3,
            user_id: TARGET_A,
            alias: 'Alpha',
            stack: 100,
            hr_blind_off: true,
            hr_hands_remaining: hands,
          })
        )
      ).toEqual({ label: 'Blinding Off', tone: 'blind-off' });
    }
  });

  it('enforces priority Leaving > Blinding Off > Sitting Out', () => {
    expect(
      lobbySeatStatusBadge(
        makeSeat({
          seat_number: 1,
          user_id: TARGET_A,
          leave_pending: true,
          hr_blind_off: true,
          hr_hands_remaining: 3,
          is_sitting_out: true,
        })
      )
    ).toEqual({ label: 'Leaving', tone: 'leaving' });

    expect(
      lobbySeatStatusBadge(
        makeSeat({
          seat_number: 1,
          user_id: TARGET_A,
          leave_pending: false,
          hr_blind_off: true,
          hr_hands_remaining: 2,
          is_sitting_out: true,
        })
      )
    ).toEqual({ label: 'Blinding Off (2 Left)', tone: 'blind-off' });
  });
});

describe('resolveLobbyKickAuthority', () => {
  it.each(['owner', 'co_owner', 'admin', 'super_agent'])(
    'grants kick authority to active club %s matching server authorizeTableAdmin',
    async (role) => {
      mocks.from.mockImplementation((table: string) => {
        if (table === 'clubs') return mockQueryChain({ data: { union_id: null }, error: null });
        if (table === 'club_members') return mockQueryChain({ data: { role }, error: null });
        return mockQueryChain({ data: null, error: null });
      });
      await expect(resolveLobbyKickAuthority({ userId: ADMIN_USER, clubId: CLUB })).resolves.toBe(
        true
      );
    }
  );

  it.each(['player', 'agent', 'sub_agent', 'manager', 'member', ''])(
    'refuses non-admin club role %s fail-closed',
    async (role) => {
      mocks.from.mockImplementation((table: string) => {
        if (table === 'clubs') return mockQueryChain({ data: { union_id: null }, error: null });
        if (table === 'club_members') return mockQueryChain({ data: { role }, error: null });
        return mockQueryChain({ data: null, error: null });
      });
      await expect(resolveLobbyKickAuthority({ userId: ADMIN_USER, clubId: CLUB })).resolves.toBe(
        false
      );
    }
  );

  it('fails closed on DB error, guest user, or missing clubId', async () => {
    mocks.from.mockImplementation(() =>
      mockQueryChain({ data: null, error: new Error('db down') })
    );
    await expect(resolveLobbyKickAuthority({ userId: ADMIN_USER, clubId: CLUB })).resolves.toBe(
      false
    );
    await expect(resolveLobbyKickAuthority({ userId: 'guest', clubId: CLUB })).resolves.toBe(false);
    await expect(resolveLobbyKickAuthority({ userId: ADMIN_USER, clubId: null })).resolves.toBe(
      false
    );
  });

  it('authorizes union owners, union admins, and active admins of union member clubs', async () => {
    // Union owner
    mocks.from.mockImplementation((table: string) => {
      if (table === 'clubs') return mockQueryChain({ data: { union_id: UNION }, error: null });
      if (table === 'unions')
        return mockQueryChain({ data: { owner_id: ADMIN_USER }, error: null });
      return mockQueryChain({ data: null, error: null });
    });
    await expect(resolveLobbyKickAuthority({ userId: ADMIN_USER, clubId: CLUB })).resolves.toBe(
      true
    );

    // Member club co_owner in union
    mocks.from.mockImplementation((table: string) => {
      if (table === 'clubs') return mockQueryChain({ data: { union_id: UNION }, error: null });
      if (table === 'unions') return mockQueryChain({ data: { owner_id: 'other' }, error: null });
      if (table === 'union_admins') return mockQueryChain({ data: null, error: null });
      if (table === 'club_members')
        return mockQueryChain({
          data: [{ club_id: 'member-club-1', role: 'co_owner' }],
          error: null,
        });
      if (table === 'union_clubs')
        return mockQueryChain({ data: { club_id: 'member-club-1' }, error: null });
      return mockQueryChain({ data: null, error: null });
    });
    await expect(resolveLobbyKickAuthority({ userId: ADMIN_USER, clubId: CLUB })).resolves.toBe(
      true
    );
  });

  it('gates Diamond Arena tables solely on platform staff roles', async () => {
    mocks.from.mockImplementation((table: string) => {
      if (table === 'profiles')
        return mockQueryChain({ data: { role: 'superadmin' }, error: null });
      return mockQueryChain({ data: { role: 'owner' }, error: null });
    });
    await expect(
      resolveLobbyKickAuthority({ userId: ADMIN_USER, clubId: CLUB, asset: 'diamonds' })
    ).resolves.toBe(true);

    mocks.from.mockImplementation((table: string) => {
      if (table === 'profiles') return mockQueryChain({ data: { role: 'player' }, error: null });
      return mockQueryChain({ data: { role: 'owner' }, error: null });
    });
    await expect(
      resolveLobbyKickAuthority({ userId: ADMIN_USER, clubId: CLUB, asset: 'diamonds' })
    ).resolves.toBe(false);
  });

  it('authorizes union hub club (is_union: true, union_id: null) for union owner, union_admins, and member-club admins', async () => {
    // Union owner when club is the union hub (union_id is null, is_union is true)
    mocks.from.mockImplementation((table: string) => {
      if (table === 'clubs')
        return mockQueryChain({ data: { union_id: null, is_union: true }, error: null });
      if (table === 'unions')
        return mockQueryChain({ data: { owner_id: ADMIN_USER }, error: null });
      return mockQueryChain({ data: null, error: null });
    });
    await expect(resolveLobbyKickAuthority({ userId: ADMIN_USER, clubId: CLUB })).resolves.toBe(
      true
    );

    // Union admin on union hub club
    mocks.from.mockImplementation((table: string) => {
      if (table === 'clubs')
        return mockQueryChain({ data: { union_id: null, is_union: true }, error: null });
      if (table === 'unions') return mockQueryChain({ data: { owner_id: 'other' }, error: null });
      if (table === 'union_admins')
        return mockQueryChain({ data: { user_id: ADMIN_USER }, error: null });
      return mockQueryChain({ data: null, error: null });
    });
    await expect(resolveLobbyKickAuthority({ userId: ADMIN_USER, clubId: CLUB })).resolves.toBe(
      true
    );

    // Member-club admin on union hub club
    mocks.from.mockImplementation((table: string) => {
      if (table === 'clubs')
        return mockQueryChain({ data: { union_id: null, is_union: true }, error: null });
      if (table === 'unions') return mockQueryChain({ data: { owner_id: 'other' }, error: null });
      if (table === 'union_admins') return mockQueryChain({ data: null, error: null });
      if (table === 'club_members')
        return mockQueryChain({
          data: [{ club_id: 'member-club-2', role: 'admin' }],
          error: null,
        });
      if (table === 'union_clubs')
        return mockQueryChain({ data: { club_id: 'member-club-2' }, error: null });
      return mockQueryChain({ data: null, error: null });
    });
    await expect(resolveLobbyKickAuthority({ userId: ADMIN_USER, clubId: CLUB })).resolves.toBe(
      true
    );
  });

  it('honors explicit unionId: null (non-union table inside a union member club) without promoting to union scope', async () => {
    const queriedTables: string[] = [];
    mocks.from.mockImplementation((table: string) => {
      queriedTables.push(table);
      // Even though the club belongs to a union, the table itself has union_id: null.
      if (table === 'clubs')
        return mockQueryChain({ data: { union_id: UNION, is_union: false }, error: null });
      if (table === 'unions')
        return mockQueryChain({ data: { owner_id: ADMIN_USER }, error: null });
      // Caller is NOT an admin of CLUB itself (only of another club in the union).
      if (table === 'club_members') return mockQueryChain({ data: null, error: null });
      return mockQueryChain({ data: null, error: null });
    });

    await expect(
      resolveLobbyKickAuthority({ userId: ADMIN_USER, clubId: CLUB, unionId: null })
    ).resolves.toBe(false);
    // Must not consult clubs or unions when table/cluster unionId is explicitly null.
    expect(queriedTables).toEqual(['club_members']);

    // A direct club admin of CLUB IS still authorized on that private table.
    mocks.from.mockImplementation((table: string) => {
      if (table === 'club_members') return mockQueryChain({ data: { role: 'owner' }, error: null });
      return mockQueryChain({ data: null, error: null });
    });
    await expect(
      resolveLobbyKickAuthority({ userId: ADMIN_USER, clubId: CLUB, unionId: null })
    ).resolves.toBe(true);
  });
});

describe('MustMoveLobbyModal seat badges and admin 2-click kick', () => {
  it('renders Sitting Out, Blinding Off, and Leaving badges on occupied seats without mutating stack cells', async () => {
    const data = makeLobby({
      seats: [
        makeSeat({ seat_number: 1, user_id: 'u-active', alias: 'Active', stack: 100 }),
        makeSeat({
          seat_number: 2,
          user_id: 'u-sitout',
          alias: 'SitOut',
          stack: 80,
          is_sitting_out: true,
        }),
        makeSeat({
          seat_number: 3,
          user_id: 'u-blindoff',
          alias: 'BlindOff',
          stack: 250,
          hr_blind_off: true,
          hr_hands_remaining: 3,
        }),
        makeSeat({
          seat_number: 4,
          user_id: 'u-blindoff-0',
          alias: 'BlindZero',
          stack: 120,
          hr_blind_off: true,
          hr_hands_remaining: 0,
        }),
        makeSeat({
          seat_number: 5,
          user_id: 'u-leaving',
          alias: 'Leaver',
          stack: 310,
          leave_pending: true,
          hr_blind_off: true,
          is_sitting_out: true,
        }),
      ],
    });
    mocks.rpc.mockResolvedValue({ data, error: null });

    const { container } = render(
      <MustMoveLobbyModal
        isOpen
        gameId={GAME}
        currentTableId={MAIN1}
        canKickPlayers={false}
        onClose={vi.fn()}
      />
    );

    await screen.findByText('NLH 1/2 Action');
    expect(screen.getByText('Sitting Out')).toHaveAttribute('data-seat-status', 'sitting-out');
    expect(screen.getByText('Blinding Off (3 Left)')).toHaveAttribute(
      'data-seat-status',
      'blind-off'
    );
    expect(screen.getByText('Blinding Off')).toHaveAttribute('data-seat-status', 'blind-off');
    expect(screen.getByText('Leaving')).toHaveAttribute('data-seat-status', 'leaving');
    // 4 badges total (Active seat + Open seat 6 render no badge).
    expect(container.querySelectorAll('.mml-seat-status')).toHaveLength(4);
    // Stack readouts remain clean numbers only.
    const stacks = [...container.querySelectorAll('.mml-seat-stack')].map((el) => el.textContent);
    expect(stacks).toEqual(['100.00', '80.00', '250.00', '120.00', '310.00', '']);
    // Non-admin never sees Kick controls.
    expect(screen.queryByRole('button', { name: /Kick/i })).toBeNull();
  });

  it('hides Kick controls when club role resolves non-admin or errors', async () => {
    mocks.rpc.mockResolvedValue({ data: makeLobby({ clubId: CLUB }), error: null });
    mocks.from.mockImplementation((table: string) => {
      if (table === 'clubs') return mockQueryChain({ data: { union_id: null }, error: null });
      if (table === 'club_members')
        return mockQueryChain({ data: { role: 'player' }, error: null });
      return mockQueryChain({ data: null, error: null });
    });

    render(<MustMoveLobbyModal isOpen gameId={GAME} currentTableId={MAIN1} onClose={vi.fn()} />);
    await screen.findByText('Alpha');
    await waitFor(() => expect(mocks.from).toHaveBeenCalled());
    expect(screen.queryByRole('button', { name: /Kick/i })).toBeNull();
  });

  it('resolves club admin authority from lobby.game.club_id and performs 2-click confirmed immediate kick', async () => {
    mocks.rpc.mockResolvedValue({ data: makeLobby({ clubId: CLUB }), error: null });
    mocks.from.mockImplementation((table: string) => {
      if (table === 'clubs') return mockQueryChain({ data: { union_id: null }, error: null });
      if (table === 'club_members') return mockQueryChain({ data: { role: 'owner' }, error: null });
      return mockQueryChain({ data: null, error: null });
    });
    mocks.kickPlayer.mockResolvedValue({ deferred: false });

    render(<MustMoveLobbyModal isOpen gameId={GAME} currentTableId={MAIN1} onClose={vi.fn()} />);

    const kickAlpha = await screen.findByRole('button', { name: 'Kick Alpha' });
    // Occupied seats only (Alpha + Bravo = 2; open seats 3..6 have no Kick button).
    expect(screen.getAllByRole('button', { name: /^Kick / })).toHaveLength(2);

    // Step 1: first click opens inline Confirm / Cancel, does not kick yet.
    fireEvent.click(kickAlpha);
    expect(mocks.kickPlayer).not.toHaveBeenCalled();
    const cancelBtn = screen.getByRole('button', { name: 'Cancel Kick Alpha' });
    fireEvent.click(cancelBtn);
    expect(mocks.kickPlayer).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Kick Alpha' })).toBeInTheDocument();

    // Step 2: Kick -> Confirm invokes tableService.kickPlayer and refreshes lobby.
    fireEvent.click(screen.getByRole('button', { name: 'Kick Alpha' }));
    const rpcCallsBefore = mocks.rpc.mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: 'Confirm Kick Alpha' }));

    await waitFor(() =>
      expect(mocks.kickPlayer).toHaveBeenCalledWith(
        MAIN1,
        TARGET_A,
        'Removed from game lobby by admin'
      )
    );
    await waitFor(() =>
      expect(mocks.toast.success).toHaveBeenCalledWith('Player Removed From The Table.')
    );
    await waitFor(() => expect(mocks.rpc.mock.calls.length).toBeGreaterThan(rpcCallsBefore));
  });

  it('surfaces deferred mid-hand removal toast and clean house-copy error toast', async () => {
    mocks.rpc.mockResolvedValue({ data: makeLobby({ clubId: CLUB }), error: null });
    mocks.kickPlayer.mockResolvedValueOnce({ deferred: true });

    render(
      <MustMoveLobbyModal
        isOpen
        gameId={GAME}
        currentTableId={FEEDER}
        canKickPlayers
        onClose={vi.fn()}
      />
    );

    const kickBravo = await screen.findByRole('button', { name: 'Kick Bravo' });
    fireEvent.click(kickBravo);
    fireEvent.click(screen.getByRole('button', { name: 'Confirm Kick Bravo' }));

    await waitFor(() =>
      expect(mocks.toast.info).toHaveBeenCalledWith(
        'Removal Accepted. Cashout Is Pending Until The Hand Finishes.'
      )
    );

    // Error case: raw server/SQL error becomes clean Title Case house copy.
    mocks.kickPlayer.mockRejectedValueOnce(new Error('42501: permission denied for table_seats'));
    fireEvent.click(await screen.findByRole('button', { name: 'Kick Alpha' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm Kick Alpha' }));

    await waitFor(() => expect(mocks.toast.error).toHaveBeenCalledWith(LOBBY_KICK_FALLBACK));
  });

  it('disables kick buttons while busy and clears confirm state when modal closes', async () => {
    mocks.rpc.mockResolvedValue({ data: makeLobby({ clubId: CLUB }), error: null });
    let resolveKick: (v: { deferred: boolean }) => void = () => {};
    mocks.kickPlayer.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveKick = resolve;
        })
    );

    const { rerender } = render(
      <MustMoveLobbyModal
        isOpen
        gameId={GAME}
        currentTableId={MAIN1}
        canKickPlayers
        onClose={vi.fn()}
      />
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Kick Alpha' }));
    const confirmBtn = screen.getByRole('button', { name: 'Confirm Kick Alpha' });
    fireEvent.click(confirmBtn);

    expect(confirmBtn).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Cancel Kick Alpha' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Kick Bravo' })).toBeDisabled();

    await waitFor(() => expect(mocks.kickPlayer).toHaveBeenCalledTimes(1));
    resolveKick({ deferred: false });
    await waitFor(() => expect(mocks.toast.success).toHaveBeenCalled());

    // Enter confirm mode, close and reopen -> confirm state must reset.
    fireEvent.click(await screen.findByRole('button', { name: 'Kick Alpha' }));
    expect(screen.getByRole('button', { name: 'Confirm Kick Alpha' })).toBeInTheDocument();

    rerender(
      <MustMoveLobbyModal
        isOpen={false}
        gameId={GAME}
        currentTableId={MAIN1}
        canKickPlayers
        onClose={vi.fn()}
      />
    );
    rerender(
      <MustMoveLobbyModal
        isOpen
        gameId={GAME}
        currentTableId={MAIN1}
        canKickPlayers
        onClose={vi.fn()}
      />
    );
    expect(await screen.findByRole('button', { name: 'Kick Alpha' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Confirm Kick Alpha' })).toBeNull();
  });

  it('translates every kick failure into Title Case house copy without em dashes or raw codes', () => {
    const samples = [
      new Error('Admin role required'),
      new Error('Union admin role required'),
      new Error('No Seat Was Found For This Leave Request.'),
      new Error('Table engine not found'),
      new Error('The engine could not be reached.'),
      new Error('A Removal Is Already In Progress For This Table.'),
      new Error('An Earlier Removal Must Be Confirmed Before Removing A Different Seat.'),
      new Error('Reload the table before removing a player.'),
      new Error('Cashout Outcome Could Not Be Confirmed'),
      new Error('Tournament Players Can Only Be Removed Before The Tournament Starts'),
      new Error('PGRST301: 11111111-1111-4111-8111-111111111111 raw_sql_error'),
    ];
    for (const err of samples) {
      const copy = lobbyKickErrorText(err);
      expect(copy).toBe(formatPopupText(copy));
      expect(copy).not.toMatch(/—|_|PGRST|[0-9a-f]{8}-/i);
    }
  });

  it('excludes admin self-kick and forwards seat occupancyId when present', async () => {
    const occA = 'aaaaaaaa-1111-4111-8111-111111111111';
    const occAdmin = 'bbbbbbbb-2222-4222-8222-222222222222';
    mocks.rpc.mockResolvedValue({
      data: makeLobby({
        clubId: CLUB,
        unionId: null,
        seats: [
          makeSeat({
            seat_number: 1,
            user_id: ADMIN_USER,
            occupancy_id: occAdmin,
            alias: 'AdminHero',
            stack: 300,
          }),
          makeSeat({
            seat_number: 2,
            user_id: TARGET_A,
            occupancy_id: occA,
            alias: 'Alpha',
            stack: 150,
          }),
        ],
      }),
      error: null,
    });
    mocks.kickPlayer.mockResolvedValue({ deferred: false });

    render(
      <MustMoveLobbyModal
        isOpen
        gameId={GAME}
        currentTableId={MAIN1}
        canKickPlayers
        onClose={vi.fn()}
      />
    );

    const kickAlpha = await screen.findByRole('button', { name: 'Kick Alpha' });
    // Self-kick button is never rendered for the viewer's own seat.
    expect(screen.queryByRole('button', { name: 'Kick AdminHero' })).toBeNull();
    expect(screen.getAllByRole('button', { name: /^Kick / })).toHaveLength(1);

    fireEvent.click(kickAlpha);
    fireEvent.click(screen.getByRole('button', { name: 'Confirm Kick Alpha' }));

    await waitFor(() =>
      expect(mocks.kickPlayer).toHaveBeenCalledWith(
        MAIN1,
        TARGET_A,
        'Removed from game lobby by admin',
        { seatNumber: 2, occupancyId: occA }
      )
    );
  });

  it('waits to resolve kick authority while explicit asset prop is undefined (Diamond Lightning race)', async () => {
    mocks.rpc.mockResolvedValue({ data: makeLobby({ clubId: CLUB, unionId: null }), error: null });
    mocks.from.mockImplementation((table: string) => {
      if (table === 'club_members') return mockQueryChain({ data: { role: 'owner' }, error: null });
      if (table === 'profiles') return mockQueryChain({ data: { role: 'player' }, error: null });
      return mockQueryChain({ data: null, error: null });
    });

    const { rerender } = render(
      <MustMoveLobbyModal
        isOpen
        gameId={GAME}
        asset={undefined}
        clubId={CLUB}
        unionId={null}
        currentTableId={MAIN1}
        onClose={vi.fn()}
      />
    );

    await screen.findByText('Alpha');
    // The faces are one read of profiles; nothing has asked who may kick yet.
    await waitFor(() => expect(mocks.from).toHaveBeenCalledTimes(1));
    expect(mocks.from).toHaveBeenCalledWith('profiles');
    expect(screen.queryByRole('button', { name: /Kick/i })).toBeNull();

    mocks.from.mockClear();
    // Once useLightningFundingArena resolves to diamonds, platform staff check runs (not club_members).
    rerender(
      <MustMoveLobbyModal
        isOpen
        gameId={GAME}
        asset="diamonds"
        clubId={CLUB}
        unionId={null}
        currentTableId={MAIN1}
        onClose={vi.fn()}
      />
    );
    await waitFor(() => expect(mocks.from).toHaveBeenCalledWith('profiles'));
    expect(mocks.from).not.toHaveBeenCalledWith('club_members');
    expect(screen.queryByRole('button', { name: /Kick/i })).toBeNull();
  });

  it('renders inline Lightning conversion banner inside MustMoveLobbyModal when ready', async () => {
    mocks.rpc.mockResolvedValue({ data: makeLobby({ clubId: CLUB }), error: null });
    const onViewLightningGame = vi.fn();

    render(
      <MustMoveLobbyModal
        isOpen
        gameId={GAME}
        currentTableId={MAIN1}
        canKickPlayers={false}
        readyLightningSessionId="99999999-9999-4999-8999-999999999999"
        onViewLightningGame={onViewLightningGame}
        onClose={vi.fn()}
      />
    );

    const banner = await screen.findByTestId('mml-lightning-ready');
    expect(banner).toHaveTextContent('Your Game Is Now Lightning. Your Seat Is Ready.');
    const viewBtn = screen.getByRole('button', { name: 'View Game' });
    fireEvent.click(viewBtn);
    expect(onViewLightningGame).toHaveBeenCalledTimes(1);
  });

  it('enforces 44px touch targets on .mml-seat-kick-btn and 1-column mobile seat layout', () => {
    const css = readRepo('src/components/table/MustMoveLobbyModal.css');
    expect(css).toMatch(/\.mml-seat-kick-btn\s*\{[^}]*min-height:\s*44px;[^}]*min-width:\s*44px;/);
    expect(css).toMatch(
      /\.mml-panel\.mml-panel \.mml-seat-kick-btn\s*\{[^}]*min-height:\s*44px;[^}]*min-width:\s*44px;/
    );
    expect(css).toMatch(
      /@media \(max-width:\s*640px\)\s*\{[\s\S]*?\.mml-seats\.mml-seats--with-actions[\s\S]*?grid-template-columns:\s*1fr;/
    );
  });

  it('propagates unionId in parseLightningClusterMeta and maps new operator alert titles', () => {
    const unionMeta = parseLightningClusterMeta({
      id: '11111111-1111-4111-8111-111111111111',
      club_id: CLUB,
      union_id: UNION,
      name: 'Union Lightning',
      sb: 1,
      bb: 2,
      handedness: 6,
      cluster_mode: 'lightning',
    });
    expect(unionMeta?.unionId).toBe(UNION);

    const clubMeta = parseLightningClusterMeta({
      id: '11111111-1111-4111-8111-111111111111',
      club_id: CLUB,
      union_id: null,
      name: 'Club Lightning',
      sb: 1,
      bb: 2,
      handedness: 6,
      cluster_mode: 'lightning',
    });
    expect(clubMeta?.unionId).toBeNull();

    const makeAlert = (check: string) => ({
      id: 'a-1',
      severity: 'high',
      source: 'lightning_alert_sweep',
      check,
      message: null,
      createdAt: null,
    });
    expect(alertTitle(makeAlert('stranded_anchor_seat'))).toBe('Stranded Anchor Seat');
    expect(alertTitle(makeAlert('stalled_blind_off'))).toBe('Stalled Blind Off');
    expect(alertTitle(makeAlert('stuck_leave_pending'))).toBe('Stuck Leave Pending');
  });
});
