/**
 * A STANDALONE OWNER RUNS HIS OWN RECURRING TOURNAMENTS (owner, 2026-12-31).
 * The union page could switch a schedule off; a standalone club had no control
 * at all, so its daily event came back however often it was cancelled.
 */
import { readFileSync } from 'node:fs';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { supabase } from '../../src/lib/supabase';
import { PLAYERS_REGISTERED_TEXT } from '../../src/services/GameManagementService';
import { eventsLeftBehind } from '../../src/utils/scheduleLeftovers';

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
const close = vi.hoisted(() => vi.fn());
vi.mock('../../src/services/GameManagementService', async (original) => ({
  ...(await original<typeof import('../../src/services/GameManagementService')>()),
  gameManagementService: { close },
}));
vi.mock('../../src/components/common/Toast', () => ({ useToast: () => toast }));
vi.mock('../../src/utils/clubIdResolver', () => ({
  resolveClubUUID: async (id: string) => `uuid-${id}`,
}));
vi.mock('../../src/components/tournament/MttArtworkEditor', () => ({
  ScheduleArtwork: () => null,
}));

import { RecurringSchedules } from '../../src/components/tournament/RecurringSchedules';

const daily = {
  id: 's1',
  club_id: 'uuid-solo',
  union_id: null,
  name: 'Daily 25',
  active: true,
  days_of_week: [0, 1, 2, 3, 4, 5, 6],
  start_times_utc: ['13:00'],
  interval_minutes: null,
  time_zone: 'America/Chicago',
  config: { type: 'mtt' },
};
let board: Record<string, ReturnType<typeof vi.fn>>;
let read: Record<string, ReturnType<typeof vi.fn>> & { then?: unknown };
/** What the page reads: the club's schedules, then the events on the board. */
let posted: unknown = { data: [], error: null };
const answer = (value: unknown) => {
  read = {
    select: vi.fn(),
    eq: vi.fn(),
    in: vi.fn(),
    is: vi.fn(),
    order: vi.fn(),
    abortSignal: vi.fn(),
  };
  for (const key of Object.keys(read))
    (read[key] as ReturnType<typeof vi.fn>).mockReturnValue(read);
  const settled = Promise.resolve(value);
  read.then = settled.then.bind(settled);
  vi.spyOn(supabase, 'from').mockImplementation(((table: string) => {
    if (table !== 'tournaments') return read;
    const rows = Promise.resolve(posted);
    board = { select: vi.fn(), eq: vi.fn(), in: vi.fn(), order: vi.fn(), abortSignal: vi.fn() };
    for (const key of Object.keys(board)) board[key].mockReturnValue(board);
    return Object.assign(board, { then: rows.then.bind(rows) });
  }) as never);
};
beforeEach(() => {
  toast.success.mockReset();
  toast.error.mockReset();
  close.mockReset();
  posted = { data: [], error: null };
  answer({ data: [daily], error: null });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it('lists only what the club runs for itself, and turns it off and on', async () => {
  const rpc = vi
    .spyOn(supabase, 'rpc')
    .mockResolvedValue({ data: { ok: true }, error: null } as never);
  const changed = vi.fn();
  render(<RecurringSchedules kind="club" ownerId="solo" onChanged={changed} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Turn Off Daily 25' }));
  expect(read.eq).toHaveBeenCalledWith('club_id', 'uuid-solo');
  expect(read.is).toHaveBeenCalledWith('union_id', null);
  const on = await screen.findByRole('button', { name: 'Turn On Daily 25' });
  expect(rpc).toHaveBeenLastCalledWith('fn_delete_tournament_schedule', { p_schedule_id: 's1' });
  expect(changed).toHaveBeenCalledWith('s1:false');
  fireEvent.click(on);
  await screen.findByRole('button', { name: 'Turn Off Daily 25' });
  expect(rpc).toHaveBeenLastCalledWith('fn_upsert_tournament_schedule', {
    p_schedule: { id: 's1', active: true },
  });
});

it('keeps showing On when the server refuses', async () => {
  vi.spyOn(supabase, 'rpc').mockResolvedValue({
    data: { error: 'not_authorised' },
    error: null,
  } as never);
  render(<RecurringSchedules kind="club" ownerId="solo" />);
  fireEvent.click(await screen.findByRole('button', { name: 'Turn Off Daily 25' }));
  await waitFor(() => expect(toast.error).toHaveBeenCalled());
  expect(screen.getByRole('button', { name: 'Turn Off Daily 25' })).toBeTruthy();
});

it('says so when the list cannot be read, and draws nothing when there are none', async () => {
  answer({ data: null, error: { message: 'x' } });
  const { unmount } = render(<RecurringSchedules kind="club" ownerId="solo" />);
  expect((await screen.findByRole('alert')).textContent).toBe(
    'Could Not Load Recurring Schedules.'
  );
  unmount();
  answer({ data: [], error: null });
  const { container } = render(<RecurringSchedules kind="club" ownerId="solo" />);
  await act(async () => {});
  await waitFor(() => expect(container.textContent).toBe(''));
});

it('is on the standalone Tournaments page for its managers', () => {
  const page = readFileSync('src/pages/TournamentPage.tsx', 'utf8');
  expect(page).toMatch(/isOwner && !isInUnion && clubId && \(\s*<RecurringSchedules/);
});

it("is the union page's list too, for every manager", () => {
  const page = readFileSync('src/pages/UnionDetailPage.tsx', 'utf8');
  expect(page).toMatch(/canManageUnion && unionId && \(\s*<RecurringSchedules/);
});

const saved = (rpc: { mock: { calls: unknown[][] } }) =>
  (rpc.mock.calls.at(-1)?.[1] as { p_schedule: Record<string, unknown> }).p_schedule;

it.each([true, false])('an edit keeps the schedule as it was (on: %s)', async (active) => {
  answer({ data: [{ ...daily, active }], error: null });
  const rpc = vi
    .spyOn(supabase, 'rpc')
    .mockResolvedValue({ data: { ok: true }, error: null } as never);
  render(<RecurringSchedules kind="club" ownerId="solo" />);
  fireEvent.click(await screen.findByRole('button', { name: 'Edit Daily 25' }));
  fireEvent.click(screen.getByRole('button', { name: 'Sunday' }));
  fireEvent.change(screen.getByRole('combobox', { name: /^Start Time 1/ }), {
    target: { value: '19:30' },
  });
  fireEvent.change(screen.getByRole('combobox', { name: 'Time Zone' }), { target: { value: '' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  // The server reads a missing `active` as on, so it must always be there; an
  // old copy of the settings, club or union must never be written back.
  await screen.findByText('Mon, Tue, Wed, Thu, Fri, Sat At 19:30 UTC');
  expect(saved(rpc)).toEqual({
    id: 's1',
    active,
    daysOfWeek: [1, 2, 3, 4, 5, 6],
    startTimesUtc: ['19:30'],
    intervalMinutes: null,
    timeZone: null,
  });
  expect(
    screen.getByRole('button', { name: `Turn ${active ? 'Off' : 'On'} Daily 25` })
  ).toBeTruthy();
});

it('keeps the form open and the old times when the server refuses an edit', async () => {
  vi.spyOn(supabase, 'rpc').mockResolvedValue({
    data: { error: 'tournament_start_outside_daily_hours' },
    error: null,
  } as never);
  render(<RecurringSchedules kind="club" ownerId="solo" />);
  fireEvent.click(await screen.findByRole('button', { name: 'Edit Daily 25' }));
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() =>
    expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/6:00 AM To 11:00 PM/))
  );
  expect(screen.getByRole('button', { name: 'Save' })).toBeTruthy();
  expect(screen.getByText(/Every Day At 13:00/)).toBeTruthy();
});

it('offers no edit or switch on the fixed daily board', async () => {
  answer({ data: [{ ...daily, config: { type: 'fixed_board' } }], error: null });
  render(<RecurringSchedules kind="union" ownerId="u1" />);
  expect(await screen.findByText('Fixed Daily Board')).toBeTruthy();
  expect(screen.queryAllByRole('button')).toHaveLength(0);
});

it('removes only empty events, only when asked, and an entry that came first wins', async () => {
  vi.spyOn(supabase, 'rpc').mockResolvedValue({ data: { ok: true }, error: null } as never);
  posted = {
    data: [
      { id: 't1', start_time: '2027-01-01T19:00:00Z' },
      { id: 't2', start_time: '2027-01-02T19:00:00Z' },
    ],
    error: null,
  };
  close.mockImplementation(async (_kind: string, id: string) => {
    if (id === 't2') throw new Error(PLAYERS_REGISTERED_TEXT);
  });
  const removed = vi.fn();
  render(<RecurringSchedules kind="club" ownerId="solo" onRemoved={removed} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Turn Off Daily 25' }));
  const remove = await screen.findByRole('button', { name: 'Remove' });
  expect(board.eq).toHaveBeenCalledWith('schedule_id', 's1');
  expect(board.eq).toHaveBeenCalledWith('current_players', 0);
  expect(board.in).toHaveBeenCalledWith('status', ['ANNOUNCED', 'REGISTERING', 'SCHEDULED']);
  expect(close).not.toHaveBeenCalled();
  fireEvent.click(remove);
  await waitFor(() => expect(removed).toHaveBeenCalledWith(['t1']));
  expect(close.mock.calls).toEqual([
    ['tournament', 't1'],
    ['tournament', 't2'],
  ]);
  expect(toast.success).toHaveBeenCalledWith('1 Event Stayed Because A Player Entered');
  expect(toast.error).not.toHaveBeenCalled();
});

it('leaves every event alone when the owner keeps them', async () => {
  vi.spyOn(supabase, 'rpc').mockResolvedValue({ data: { ok: true }, error: null } as never);
  posted = { data: [{ id: 't1', start_time: '2027-01-01T19:00:00Z' }], error: null };
  render(<RecurringSchedules kind="club" ownerId="solo" />);
  fireEvent.click(await screen.findByRole('button', { name: 'Turn Off Daily 25' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Keep Them' }));
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Remove' })).toBeNull());
  expect(close).not.toHaveBeenCalled();
});

describe('what an edit leaves behind', () => {
  const chicago = {
    days_of_week: [0, 1, 2, 3, 4, 5, 6],
    start_times_utc: ['13:00', '20:00'],
    interval_minutes: null,
    time_zone: 'America/Chicago',
  };
  // Friday, January 1, 2027, 8:00 PM in Chicago; already Saturday in UTC.
  const friday = { id: 't', start_time: '2027-01-02T02:00:00Z' };
  it.each([
    ['nothing changed', {}, false],
    ['its day was dropped', { days_of_week: [0, 1, 2, 3, 4, 6] }, true],
    ['another day was dropped', { days_of_week: [0, 1, 2, 3, 4, 5] }, false],
    ['its time was dropped', { start_times_utc: ['13:00'] }, true],
    [
      'its time was swapped, so the engine moves it',
      { start_times_utc: ['13:00', '21:00'] },
      false,
    ],
    ['the zone changed', { time_zone: null }, false],
    ['it repeats by the minute now', { start_times_utc: [], interval_minutes: 60 }, true],
  ])('%s', (_name, change, left) => {
    expect(eventsLeftBehind(chicago, { ...chicago, ...change })(friday)).toBe(left);
  });
});
