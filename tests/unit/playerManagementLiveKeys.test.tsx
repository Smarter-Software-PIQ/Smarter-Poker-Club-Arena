/**
 * Player Management's live keys and session sort (2026-12-31): four chrome
 * keys count and filter the LOADED roster (At Cash, In Tournaments, Browsing,
 * Needs Attention), Biggest Loss and Biggest Win re-order it by open cash
 * session, a watcher's location strip opens the watched table, and a club
 * that hides locations shows none. No roster re-read for any of it.
 */
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { LiveSeat } from '../../src/lib/clubLiveSeats';
import type { MemberLocation } from '../../src/lib/memberLocation';

type Locations = Map<string, MemberLocation>;
const f = vi.hoisted(() => ({
  actor: { user: { id: '00000000-0000-0000-0000-000000000042' } },
  toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() },
  page: vi.fn(),
  summary: vi.fn(),
  period: vi.fn(),
  navigate: vi.fn(),
  seatListener: null as null | ((byUser: Map<string, unknown[]>, seats: unknown[]) => void),
  whereListener: null as null | ((locations: Map<string, unknown>, show: boolean) => void),
  presenceListener: null as null | ((answer: Map<string, boolean>) => void),
  watchAccess: vi.fn(),
  trail: vi.fn(),
}));
vi.mock('../../src/lib/memberLocationTrail', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/lib/memberLocationTrail')>()),
  readMemberLocationTrail: f.trail,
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
    watchClubMemberLocations: (_club: string, listener: typeof f.whereListener) => {
      f.whereListener = listener;
      return () => {
        f.whereListener = null;
      };
    },
    setClubLiveFastRefresh: () => {},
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
  can_view_financials: true,
  can_view_notes: false,
  downline_total: 0,
  total_fees: null,
  player_wallet: 25,
  is_seated: false,
  is_online: false,
  last_login: null,
  joined_at: '2026-11-01T00:00:00Z',
  ...extra,
});
const seat = (user_id: string, extra: Partial<LiveSeat> = {}): LiveSeat => ({
  user_id,
  table_id: `table-${user_id}`,
  tournament_id: null,
  name: 'PLO Madness',
  stakes: '0.50/1',
  is_tournament: false,
  alias: user_id,
  username: user_id,
  avatar_url: null,
  ...extra,
});
const at = (page: string, extra: Partial<MemberLocation> = {}): MemberLocation => ({
  label: `Club Arena \u00b7 ${page}`,
  area: 'Club Arena',
  page,
  detail: null,
  tableId: null,
  tableName: null,
  idleSeconds: 0,
  online: true,
  seenAt: Date.now(),
  ...extra,
});

beforeEach(() => {
  vi.useFakeTimers();
  for (const mock of [f.page, f.summary, f.navigate, f.watchAccess, f.toast.error, f.trail])
    mock.mockReset();
  f.trail.mockResolvedValue({ showLocations: true, rows: [] });
  f.period.mockResolvedValue(new Map());
  f.seatListener = f.whereListener = f.presenceListener = null;
  sessionStorage.clear();
  localStorage.clear();
  f.summary.mockResolvedValue({
    viewer_role: 'owner',
    capabilities: {
      can_view_financials: true,
      can_export: false,
      can_manage_members: false,
      can_view_notes: false,
    },
    counts: { total: 6, online: 0, seated: 0, agents: 0, admins: 0 },
    data_version: null,
    page_size: 80,
  });
  f.page.mockResolvedValue({
    items: [
      row('u-amy', 'Amy'),
      row('u-bob', 'Bob'),
      row('u-cal', 'Cal'),
      row('u-dee', 'Dee'),
      row('u-eve', 'Eve', { player_wallet: 0 }),
      row('u-fay', 'Fay'),
    ],
    next_cursor: null,
    has_more: false,
    filtered_total: 6,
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

/** Amy up at cash, Bob stuck at cash, Cal in a tournament, Dee watching, Eve at the Cashier. */
function goLive(showLocations = true) {
  const seats = [
    seat('u-amy', { stack: 150, buyIn: 100, bigBlind: 1 }),
    seat('u-bob', { stack: 50, buyIn: 400, bigBlind: 1 }),
    seat('u-cal', { tournament_id: 'ev', is_tournament: true, name: 'Nightly' }),
  ];
  const locations: Locations = new Map([
    ['u-dee', at('Watching A Table', { tableId: 'table-9', tableName: 'NLH Classic \u00b7 1/2' })],
    ['u-eve', at('Cashier')],
  ]);
  act(() => {
    f.presenceListener?.(
      new Map([
        ['u-dee', true],
        ['u-eve', true],
      ])
    );
    f.seatListener?.(new Map(seats.map((s) => [s.user_id, [s]])), seats);
    f.whereListener?.(locations, showLocations);
  });
}

const names = () =>
  within(screen.getByRole('list', { name: 'Club Member Directory' }))
    .getAllByRole('listitem')
    .map((item) => item.querySelector('.member-alias')?.textContent);
const key = (label: string) =>
  within(screen.getByRole('group', { name: 'Live Views' })).getByRole('button', {
    name: new RegExp(`^${label}, `),
  });

it('counts and filters the loaded roster with four keys, and clears on a second tap', async () => {
  await open();
  for (const label of ['At Cash', 'In Tournaments', 'Browsing', 'Needs Attention']) {
    expect(key(label)).toHaveAccessibleName(`${label}, 0`);
    expect(key(label)).toBeDisabled();
  }
  goLive();
  expect(key('At Cash')).toHaveAccessibleName('At Cash, 2');
  expect(key('In Tournaments')).toHaveAccessibleName('In Tournaments, 1');
  expect(key('Browsing')).toHaveAccessibleName('Browsing, 2');
  expect(key('Needs Attention')).toHaveAccessibleName('Needs Attention, 2');
  expect(names()).toHaveLength(6);

  fireEvent.click(key('At Cash'));
  expect(key('At Cash')).toHaveAttribute('aria-pressed', 'true');
  expect(names()).toEqual(['Amy', 'Bob']);
  fireEvent.click(key('In Tournaments'));
  expect(key('At Cash')).toHaveAttribute('aria-pressed', 'false');
  expect(names()).toEqual(['Cal']);
  fireEvent.click(key('Browsing'));
  expect(names()).toEqual(['Dee', 'Eve']);
  fireEvent.click(key('Needs Attention'));
  expect(names()).toEqual(['Bob', 'Eve']);
  expect(
    [...document.querySelectorAll('.member-flags > .player-tag')].map((tag) => tag.textContent)
  ).toEqual(['Stuck', 'At Cashier, Empty Wallet']);
  fireEvent.click(key('Needs Attention'));
  expect(key('Needs Attention')).toHaveAttribute('aria-pressed', 'false');
  expect(names()).toHaveLength(6);
  // The keys work on what is loaded: the roster was read once.
  expect(f.page).toHaveBeenCalledTimes(1);
});

it('keeps a pressed key usable when its last member leaves, and says so in a list item', async () => {
  await open();
  goLive();
  fireEvent.click(key('In Tournaments'));
  act(() => f.seatListener?.(new Map(), []));
  expect(key('In Tournaments')).toHaveAccessibleName('In Tournaments, 0');
  expect(key('In Tournaments')).toBeEnabled();
  const list = screen.getByRole('list', { name: 'Club Member Directory' });
  expect(within(list).getByRole('listitem')).toHaveTextContent(
    'No Players FoundNo Listed Players Match This View.'
  );
  fireEvent.click(key('In Tournaments'));
  expect(names()).toHaveLength(6);
});

it('sorts by open cash session from the roster sort control without a roster read', async () => {
  await open();
  goLive();
  const sort = screen.getByRole('combobox', { name: 'Sort Players' });
  expect(within(sort).getByRole('option', { name: 'Biggest Loss' })).toBeInTheDocument();
  expect(within(sort).getByRole('option', { name: 'Biggest Win' })).toBeInTheDocument();
  fireEvent.change(sort, { target: { value: 'session:loss' } });
  expect(names().slice(0, 2)).toEqual(['Bob', 'Amy']);
  fireEvent.change(sort, { target: { value: 'session:win' } });
  expect(names().slice(0, 2)).toEqual(['Amy', 'Bob']);
  expect(sort).toHaveValue('session:win');
  await act(async () => {
    await vi.advanceTimersByTimeAsync(600);
  });
  expect(f.page).toHaveBeenCalledTimes(1);
  // A roster sort takes over again and is read from the server as before.
  fireEvent.change(sort, { target: { value: 'name' } });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(600);
  });
  expect(sort).toHaveValue('name');
  expect(f.page.mock.calls.at(-1)?.[1].sort).toBe('name');
});

it('opens the table a member is watching, asking about the table alone', async () => {
  await open();
  goLive();
  f.watchAccess.mockResolvedValueOnce({ can_watch: true, found: true });
  await act(async () => {
    fireEvent.click(
      screen.getByRole('button', { name: 'Watch Table, Watching NLH Classic \u00b7 1/2' })
    );
  });
  // The watcher is not seated there, so no seated member is named.
  expect(f.watchAccess).toHaveBeenCalledWith('table-9', '');
  expect(f.navigate).toHaveBeenCalledWith('/table/table-9?observer=1');
  f.watchAccess.mockResolvedValueOnce({ can_watch: false, found: false });
  await act(async () => {
    fireEvent.click(
      screen.getByRole('button', { name: 'Watch Table, Watching NLH Classic \u00b7 1/2' })
    );
  });
  expect(f.toast.error).toHaveBeenCalledWith('This Table Is No Longer Running.');
  expect(f.navigate).toHaveBeenCalledTimes(1);
});

it('shows nothing about where anyone is when the club hides locations', async () => {
  await open();
  goLive(false);
  expect(document.querySelector('.member-location')).toBeNull();
  expect(document.querySelector('.member-seen__parts')).toBeNull();
  // The empty-wallet tag reads a location, so it is gone too; Stuck is not.
  expect(
    [...document.querySelectorAll('.member-flags > .player-tag')].map((tag) => tag.textContent)
  ).toEqual(['Stuck']);
  expect(key('Needs Attention')).toHaveAccessibleName('Needs Attention, 1');
});

/* Page Not Reported (2027-01-01): online, off a table, no page on record. */
const fayOnline = () =>
  act(() => {
    f.presenceListener?.(
      new Map([
        ['u-dee', true],
        ['u-eve', true],
        ['u-fay', true],
      ])
    );
  });
const fayStrip = () =>
  [...document.querySelectorAll('[data-player-card]')]
    .find((card) => card.querySelector('.member-alias')?.textContent === 'Fay')
    ?.querySelector('.member-location');

it('says Page Not Reported Yet under a steel lamp for an online member with no page', async () => {
  await open();
  goLive();
  expect(fayStrip()).toBeNull();
  fayOnline();
  const strip = fayStrip();
  expect(strip).toHaveTextContent('Currently Viewing');
  expect(strip).toHaveTextContent('Page Not Reported Yet');
  expect(strip).toHaveAttribute('data-idle');
  expect(strip).toHaveAccessibleName('Currently Viewing Page Not Reported Yet');
  expect(strip?.tagName).toBe('SPAN');
});

it('never says Page Not Reported Yet when the club hides locations', async () => {
  await open();
  goLive(false);
  fayOnline();
  expect(document.querySelector('.member-location')).toBeNull();
});

it('never says Page Not Reported Yet to a viewer who is listed only a downline', async () => {
  f.summary.mockResolvedValue({
    viewer_role: 'agent',
    capabilities: {
      can_view_financials: true,
      can_export: false,
      can_manage_members: false,
      can_view_notes: false,
    },
    counts: { total: 6, online: 0, seated: 0, agents: 0, admins: 0 },
    data_version: null,
    page_size: 80,
  });
  await open();
  goLive();
  fayOnline();
  expect(fayStrip()).toBeNull();
});

/* Activity Trail (2027-01-01): a Trail key beside a location strip and after
   a Seen line that names a last page. */
const trailKeys = () =>
  screen
    .queryAllByRole('button', { name: /^Activity Trail, / })
    .map((key) => key.getAttribute('aria-label'));

it('puts a Trail key beside each location strip and opens that member\u2019s trail', async () => {
  await open();
  goLive();
  expect(trailKeys()).toEqual(['Activity Trail, Dee', 'Activity Trail, Eve']);
  const key = screen.getByRole('button', { name: 'Activity Trail, Eve' });
  expect(key).toHaveTextContent('Trail');
  expect(key.closest('.member-where')?.querySelector('.member-location')).not.toBeNull();
  await act(async () => {
    fireEvent.click(key);
  });
  expect(f.trail).toHaveBeenCalledWith('00000000-0000-0000-0000-000000000043', 'u-eve');
  expect(screen.getByRole('dialog', { name: 'Activity Trail, Eve' })).toHaveTextContent(
    'No Pages Recorded In The Last 24 Hours'
  );
  // The key opens the trail, never the member's record.
  expect(f.navigate).not.toHaveBeenCalled();
});

it('puts a small Trail key after a Seen line that names a last page', async () => {
  f.page.mockResolvedValue({
    items: [row('u-amy', 'Amy', { last_login: new Date(Date.now() - 5 * 60_000).toISOString() })],
    next_cursor: null,
    has_more: false,
    filtered_total: 1,
  });
  await open();
  expect(trailKeys()).toEqual([]);
  act(() => {
    f.whereListener?.(new Map([['u-amy', at('Cashier', { online: false })]]), true);
  });
  const key = screen.getByRole('button', { name: 'Activity Trail, Amy' });
  expect(key).toHaveClass('member-trail-key--inline');
  expect(key.closest('.member-seen-row')?.querySelector('.member-seen')).not.toBeNull();
});

it('shows no Trail key when the club hides locations', async () => {
  await open();
  goLive(false);
  expect(trailKeys()).toEqual([]);
  expect(document.querySelector('.member-where')).toBeNull();
});
