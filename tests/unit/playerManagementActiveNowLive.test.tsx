/**
 * Player Management, Active Now live (Dan, 2026-11-12): the Live Now strip
 * pins every seated member above the roster, a seated row names its table
 * and opens the observer view from it, and the loaded rows re-rank as the
 * seat and presence answers arrive, without a roster re-read.
 */
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { LiveSeat } from '../../src/lib/clubLiveSeats';

const f = vi.hoisted(() => ({
  actor: { user: { id: '00000000-0000-0000-0000-000000000042' } },
  toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() },
  page: vi.fn(),
  summary: vi.fn(),
  period: vi.fn(),
  navigate: vi.fn(),
  leaveForHub: vi.fn(),
  seatListener: null as null | ((byUser: Map<string, unknown[]>, seats: unknown[]) => void),
  presenceListener: null as null | ((answer: Map<string, boolean>) => void),
  watchAccess: vi.fn(),
}));
vi.mock('../../src/services/ClubRosterService', () => ({
  default: { getRosterPage: f.page, getSummary: f.summary, getMembersWinLoss: f.period },
}));
vi.mock('../../src/hooks/useAuthUser', () => ({ useAuthUser: () => f.actor }));
vi.mock('../../src/hooks/useMasterBusSubscription', () => ({
  useMasterBusSubscriptions: () => {},
}));
vi.mock('../../src/hooks/useMasterBusChannel', () => ({ useMasterBusChannel: () => {} }));
vi.mock('../../src/hooks/useMasterBusBroadcastChannel', () => ({
  useMasterBusBroadcastChannel: () => {},
}));
vi.mock('../../src/components/common/Toast', () => ({ useToast: () => f.toast }));
vi.mock('../../src/utils/strictClubIdResolver', () => ({
  resolveClubUUIDStrict: async () => '00000000-0000-0000-0000-000000000043',
  ClubNotFoundError: class extends Error {},
}));
vi.mock('../../src/lib/clubLiveSeats', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/lib/clubLiveSeats')>();
  return {
    ...actual,
    watchClubLiveSeats: (_club: string, listener: typeof f.seatListener) => {
      f.seatListener = listener;
      return () => {
        f.seatListener = null;
      };
    },
    recheckClubLiveSeats: () => {},
  };
});
vi.mock('../../src/lib/profilePresence', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/lib/profilePresence')>();
  return {
    ...actual,
    watchProfilePresence: (_ids: string[], listener: typeof f.presenceListener) => {
      f.presenceListener = listener;
      return () => {
        f.presenceListener = null;
      };
    },
  };
});
vi.mock('../../src/services/PlayerSearchService', () => ({
  PlayerSearchService: { getTableWatchAccess: f.watchAccess },
}));
vi.mock('../../src/lib/openExternal', () => ({ leaveForHub: f.leaveForHub }));
vi.mock('react-router-dom', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-router-dom')>();
  return { ...actual, useNavigate: () => f.navigate };
});

import ClubMembersPage from '../../src/pages/ClubMembersPage';

const row = (user_id: string, alias: string, extra: Record<string, unknown> = {}) => ({
  user_id,
  alias,
  username: alias.toLowerCase(),
  role: 'player',
  can_view_financials: false,
  can_view_notes: false,
  downline_total: null,
  total_fees: null,
  is_seated: false,
  is_online: false,
  last_login: null,
  joined_at: '2026-11-01T00:00:00Z',
  ...extra,
});
const seat = (user_id: string, alias: string, name: string): LiveSeat => ({
  user_id,
  table_id: `table-${user_id}`,
  tournament_id: null,
  name,
  stakes: '1/2',
  is_tournament: false,
  alias,
  username: alias.toLowerCase(),
  avatar_url: null,
});

beforeEach(() => {
  vi.useFakeTimers();
  f.page.mockReset();
  f.summary.mockReset();
  f.navigate.mockReset();
  f.leaveForHub.mockReset();
  f.watchAccess.mockReset();
  f.toast.error.mockReset();
  f.period.mockResolvedValue(new Map());
  f.seatListener = null;
  f.presenceListener = null;
  sessionStorage.clear();
  localStorage.clear();
  f.summary.mockResolvedValue({
    viewer_role: 'owner',
    capabilities: {
      can_view_financials: false,
      can_export: false,
      can_manage_members: false,
      can_view_notes: false,
    },
    counts: { total: 3, online: 0, seated: 0, agents: 0, admins: 0 },
    data_version: null,
    page_size: 80,
  });
  /* Served in the Active Now order: nobody live, Amy last active most recently. */
  f.page.mockResolvedValue({
    items: [
      row('u-amy', 'Amy', { last_login: '2026-11-12T12:00:00Z' }),
      row('u-bob', 'Bob', { last_login: '2026-11-12T11:00:00Z' }),
      row('u-cal', 'Cal', { last_login: '2026-11-12T10:00:00Z' }),
    ],
    next_cursor: null,
    has_more: false,
    filtered_total: 3,
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

async function open() {
  render(
    <MemoryRouter initialEntries={['/clubs/kings-club/members']}>
      <Routes>
        <Route path="/clubs/:clubId/members" element={<ClubMembersPage />} />
      </Routes>
    </MemoryRouter>
  );
  await act(async () => {});
  await act(async () => {
    await vi.advanceTimersByTimeAsync(400);
  });
}

const names = () =>
  within(screen.getByRole('list', { name: 'Club Member Directory' }))
    .getAllByRole('listitem')
    .map((item) => item.querySelector('.member-alias')?.textContent);

it('re-ranks the loaded roster when a player sits down or comes online, with no roster re-read', async () => {
  await open();
  expect(names()).toEqual(['Amy', 'Bob', 'Cal']);
  expect(f.page).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole('region', { name: 'Live Now' })).not.toBeInTheDocument();

  act(() => {
    f.presenceListener?.(new Map([['u-cal', true]]));
  });
  expect(names()).toEqual(['Cal', 'Amy', 'Bob']);

  const bobSeat = seat('u-bob', 'Bob', 'Midnight Cash');
  act(() => {
    f.seatListener?.(new Map([['u-bob', [bobSeat]]]), [bobSeat]);
  });
  expect(names()).toEqual(['Bob', 'Cal', 'Amy']);
  expect(f.page).toHaveBeenCalledTimes(1);

  const strip = screen.getByRole('region', { name: 'Live Now' });
  const toggle = within(strip).getByRole('button', { name: /Live Now/ });
  expect(strip).toHaveAttribute('data-expanded', 'true');
  expect(toggle).toHaveAttribute('aria-expanded', 'true');
  expect(within(within(strip).getByRole('list')).getByRole('button')).toHaveAccessibleName(
    'Watch Bob At Table, Midnight Cash'
  );
  fireEvent.click(toggle);
  expect(strip).toHaveAttribute('data-expanded', 'false');
  expect(toggle).toHaveAttribute('aria-expanded', 'false');
  expect(
    within(strip).getByRole('button', { name: 'Watch Bob At Table, Midnight Cash' })
  ).toBeEnabled();
  fireEvent.click(toggle);
  expect(strip).toHaveAttribute('data-expanded', 'true');
  expect(toggle).toHaveAttribute('aria-expanded', 'true');
  expect(screen.getByRole('button', { name: 'Open Bob, Player, At A Table' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Watch At Table, Midnight Cash' })).toHaveTextContent(
    'Midnight Cash · 1/2'
  );
});

it('keeps the live count distinct and routes Message separately from Watch and Open', async () => {
  await open();
  const count = () =>
    screen.getByText('At Tables', { selector: 'dt' }).parentElement?.querySelector('dd')
      ?.textContent;
  expect(count()).toBe('0');
  const message = () => screen.getByRole('button', { name: 'Message Bob' });
  expect(message()).toBeVisible();
  expect(message().closest('.member-row')?.querySelector('.member-seen')).toHaveTextContent('Seen');
  act(() => f.presenceListener?.(new Map([['u-bob', true]])));
  expect(
    message().closest('.member-row')?.querySelector('.player-name-line .member-online')
  ).toHaveTextContent('Online');
  fireEvent.click(message());
  expect(screen.getByRole('dialog', { name: 'Message Bob' })).toBeInTheDocument();
  expect(f.leaveForHub).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Close' }));
  expect(f.navigate).not.toHaveBeenCalled();
  const first = seat('u-bob', 'Bob', 'Night');
  const both = [first, { ...first, table_id: 'second' }];
  act(() => f.seatListener?.(new Map([['u-bob', both]]), both));
  expect(count()).toBe('1');
  expect(message()).toBeVisible();
  fireEvent.click(message());
  expect(screen.getByRole('dialog', { name: 'Message Bob' })).toBeInTheDocument();
  expect(f.leaveForHub).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Close' }));
  expect(f.watchAccess).not.toHaveBeenCalled();
  expect(f.navigate).not.toHaveBeenCalled();
  // A member on two tables gets a strip for each (2026-12-31).
  expect(screen.getAllByRole('button', { name: /Watch At Table, Night/ })).toHaveLength(2);
  act(() => f.seatListener?.(new Map(), []));
  expect(count()).toBe('0');
  expect(screen.queryByRole('button', { name: /Watch At Table, Night/ })).toBeNull();
  expect(message()).toBeVisible();
});

it('never offers a direct message to the signed-in player', async () => {
  f.page.mockResolvedValueOnce({
    items: [row(f.actor.user.id, 'Myself')],
    next_cursor: null,
    has_more: false,
    filtered_total: 1,
  });
  await open();
  expect(names()).toEqual(['Myself']);
  expect(screen.queryByRole('button', { name: 'Message Myself' })).toBeNull();
});

it('keeps the Live Now strip and seat updates when a roster search matches nobody', async () => {
  await open();
  const bob = seat('u-bob', 'Bob', 'Midnight Cash');
  act(() => f.seatListener?.(new Map([[bob.user_id, [bob]]]), [bob]));
  expect(screen.getByRole('region', { name: 'Live Now' })).toBeVisible();

  f.page.mockResolvedValue({ items: [], next_cursor: null, has_more: false, filtered_total: 0 });
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Nobody Matches' } });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(500);
  });
  expect(screen.getByText('No Results Found')).toBeVisible();
  expect(screen.getByRole('region', { name: 'Live Now' })).toBeVisible();

  const amy = seat('u-amy', 'Amy', 'Morning Cash');
  act(() => f.seatListener?.(new Map([[amy.user_id, [amy]]]), [amy]));
  expect(screen.getByRole('button', { name: 'Watch Amy At Table, Morning Cash' })).toBeVisible();
});

it('opens the observer view from the row chip after revalidating access, and reports a seat that is gone', async () => {
  await open();
  const bobSeat = seat('u-bob', 'Bob', 'Midnight Cash');
  act(() => {
    f.seatListener?.(new Map([['u-bob', [bobSeat]]]), [bobSeat]);
  });
  f.watchAccess.mockResolvedValueOnce({ can_watch: true, found: true });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Watch At Table, Midnight Cash' }));
  });
  expect(f.watchAccess).toHaveBeenCalledWith('table-u-bob', 'u-bob');
  expect(f.navigate).toHaveBeenCalledWith('/table/table-u-bob?observer=1');
  // The chip opened the table, not the player record.
  expect(f.navigate).toHaveBeenCalledTimes(1);

  f.watchAccess.mockResolvedValueOnce({ can_watch: false, found: false });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Watch Bob At Table, Midnight Cash' }));
  });
  expect(f.toast.error).toHaveBeenCalledWith('This Player Has Left The Table.');
  expect(f.navigate).toHaveBeenCalledTimes(1);
});

it('resets Live Now to expanded when everyone leaves or when switching clubs', async () => {
  render(
    <MemoryRouter initialEntries={['/clubs/kings-club/members']}>
      <Link to="/clubs/sharks-club/members">Switch Club</Link>
      <Routes>
        <Route path="/clubs/:clubId/members" element={<ClubMembersPage />} />
      </Routes>
    </MemoryRouter>
  );
  await act(async () => {});
  await act(async () => {
    await vi.advanceTimersByTimeAsync(400);
  });

  const bobSeat = seat('u-bob', 'Bob', 'Midnight Cash');
  act(() => {
    f.seatListener?.(new Map([['u-bob', [bobSeat]]]), [bobSeat]);
  });
  const firstToggle = within(screen.getByRole('region', { name: 'Live Now' })).getByRole('button', {
    name: /Live Now/,
  });
  expect(firstToggle).toHaveAttribute('aria-expanded', 'true');
  fireEvent.click(firstToggle);
  expect(firstToggle).toHaveAttribute('aria-expanded', 'false');

  // While mounted on the same club, a periodic live-seats update preserves user collapse.
  const amySeat = seat('u-amy', 'Amy', 'High Noon');
  act(() => {
    f.seatListener?.(
      new Map([
        ['u-bob', [bobSeat]],
        ['u-amy', [amySeat]],
      ]),
      [bobSeat, amySeat]
    );
  });
  expect(
    within(screen.getByRole('region', { name: 'Live Now' })).getByRole('button', {
      name: /Live Now/,
    })
  ).toHaveAttribute('aria-expanded', 'false');

  // Navigating to a different club scope resets Live Now to expanded by default.
  fireEvent.click(screen.getByRole('link', { name: 'Switch Club' }));
  await act(async () => {});
  await act(async () => {
    await vi.advanceTimersByTimeAsync(400);
  });
  act(() => {
    f.seatListener?.(new Map([['u-bob', [bobSeat]]]), [bobSeat]);
  });
  const secondClubToggle = within(screen.getByRole('region', { name: 'Live Now' })).getByRole(
    'button',
    { name: /Live Now/ }
  );
  expect(secondClubToggle).toHaveAttribute('aria-expanded', 'true');

  // Collapsing again, then everyone leaving and returning, also re-opens expanded by default.
  fireEvent.click(secondClubToggle);
  expect(secondClubToggle).toHaveAttribute('aria-expanded', 'false');
  act(() => {
    f.seatListener?.(new Map(), []);
  });
  expect(screen.queryByRole('region', { name: 'Live Now' })).not.toBeInTheDocument();

  act(() => {
    f.seatListener?.(new Map([['u-bob', [bobSeat]]]), [bobSeat]);
  });
  expect(
    within(screen.getByRole('region', { name: 'Live Now' })).getByRole('button', {
      name: /Live Now/,
    })
  ).toHaveAttribute('aria-expanded', 'true');
});

it('releases a stalled watch, ignores late permission and lets the player retry', async () => {
  await open();
  const bob = seat('u-bob', 'Bob', 'Midnight Cash');
  act(() => f.seatListener?.(new Map([[bob.user_id, [bob]]]), [bob]));
  let finish!: (result: { found: boolean; can_watch: boolean }) => void;
  f.watchAccess.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    })
  );
  const watch = () =>
    fireEvent.click(screen.getByRole('button', { name: 'Watch At Table, Midnight Cash' }));
  watch();
  watch();
  expect(f.watchAccess).toHaveBeenCalledTimes(1);
  expect(f.toast.info).toHaveBeenCalledWith('Checking Table Access');
  await act(async () => {
    await vi.advanceTimersByTimeAsync(15000);
  });
  expect(f.toast.error).toHaveBeenCalledWith('Could Not Verify Table Access. Please Try Again.');
  await act(async () => {
    finish({ found: true, can_watch: true });
  });
  expect(f.navigate).not.toHaveBeenCalled();
  f.watchAccess.mockResolvedValueOnce({ found: true, can_watch: true });
  await act(async () => {
    watch();
  });
  expect(f.navigate).toHaveBeenCalledTimes(1);
  expect(f.navigate).toHaveBeenCalledWith('/table/table-u-bob?observer=1');
});
