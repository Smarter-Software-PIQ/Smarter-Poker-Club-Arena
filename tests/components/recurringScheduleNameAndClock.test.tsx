/**
 * AN OWNER RENAMES A RECURRING TOURNAMENT, AND KEEPS IT ON HIS OWN CLOCK
 * (2026-12-31). Clubs and unions draw the same list, so both have both.
 */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { supabase } from '../../src/lib/supabase';

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
const inspect = vi.hoisted(() => vi.fn());
vi.mock('../../src/components/common/Toast', () => ({ useToast: () => toast }));
vi.mock('../../src/utils/clubIdResolver', () => ({ resolveClubUUID: async (id: string) => id }));
vi.mock('../../src/components/tournament/MttArtworkEditor', () => ({
  ScheduleArtwork: () => null,
}));
vi.mock('../../src/utils/mttScheduleReview', () => ({ inspectSchedule: inspect }));
vi.mock('../../src/utils/scheduleTimeZone', async (original) => ({
  ...(await original<typeof import('../../src/utils/scheduleTimeZone')>()),
  deviceTimeZone: () => 'America/Phoenix', // no daylight saving, so no season in this test
}));

import { RecurringSchedules } from '../../src/components/tournament/RecurringSchedules';

const weekly = {
  id: 's1',
  club_id: 'solo',
  union_id: null as string | null,
  name: 'Friday 25',
  active: false,
  days_of_week: [6],
  start_times_utc: ['01:00', '02:30'],
  interval_minutes: null,
  time_zone: null as string | null,
  config: { type: 'mtt', name: 'Friday 25', mttArtwork: { background: 'b' } } as object,
};
const show = (row: object = {}, kind: 'club' | 'union' = 'club') => {
  const settled = Promise.resolve({ data: [{ ...weekly, ...row }], error: null });
  const read: Record<string, unknown> = { then: settled.then.bind(settled) };
  for (const key of ['select', 'eq', 'in', 'is', 'order', 'abortSignal']) read[key] = () => read;
  vi.spyOn(supabase, 'from').mockImplementation((() => read) as never);
  render(<RecurringSchedules kind={kind} ownerId="solo" />);
};
const answers = (data: object) => {
  const rpc = vi.spyOn(supabase, 'rpc');
  rpc.mockReset().mockResolvedValue({ data, error: null } as never);
  return rpc;
};
const button = (name: string) => screen.findByRole('button', { name });

beforeEach(() => {
  toast.success.mockReset();
  toast.error.mockReset();
  inspect.mockReset().mockResolvedValue('');
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it.each(['club', 'union'] as const)('one tap keeps a %s schedule at its times', async (kind) => {
  const rpc = answers({ ok: true });
  show(kind === 'union' ? { union_id: 'u1' } : {}, kind);
  const keep = await button('Keep Friday 25 On My Clock');
  // The owner reads what it will be before he taps, and nothing moves until he does.
  expect(screen.getByText(/Keep It Fri At 18:00, 19:30 America\/Phoenix\?/)).toBeTruthy();
  expect(rpc).not.toHaveBeenCalled();
  fireEvent.click(keep);
  await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Schedule Saved'));
  // Off stays off, and no settings, club or union are sent.
  expect(rpc.mock.calls).toEqual([
    [
      'fn_upsert_tournament_schedule',
      {
        p_schedule: {
          id: 's1',
          active: false,
          daysOfWeek: [5],
          startTimesUtc: ['18:00', '19:30'],
          intervalMinutes: null,
          timeZone: 'America/Phoenix',
        },
      },
    ],
  ]);
  expect(screen.getByText('Fri At 18:00, 19:30 America/Phoenix')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Keep Friday 25 On My Clock' })).toBeNull();
});

it('refuses in words when the times fall on different days, and points to Edit', async () => {
  const rpc = answers({ ok: true });
  show({ start_times_utc: ['01:00', '20:00'] });
  expect(
    await screen.findByText(/Cannot Be Moved In One Tap. Use Edit Days And Times/)
  ).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Keep Friday 25 On My Clock' })).toBeNull();
  expect(await button('Edit Friday 25')).toBeTruthy();
  expect(rpc).not.toHaveBeenCalled();
});

it('shows the hours rule when the server refuses the move, and changes nothing', async () => {
  answers({ error: 'tournament_start_outside_daily_hours' });
  show();
  fireEvent.click(await button('Keep Friday 25 On My Clock'));
  await waitFor(() =>
    expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/6:00 AM To 11:00 PM/))
  );
  expect(screen.getByText('Sat At 01:00, 02:30 UTC')).toBeTruthy();
});

it('offers neither on a schedule with a zone of its own, or on the fixed board', async () => {
  show({ time_zone: 'America/Chicago' });
  await button('Rename Friday 25');
  expect(screen.queryByRole('button', { name: /On My Clock/ })).toBeNull();
  cleanup();
  show({ config: { type: 'fixed_board' } }, 'union');
  await screen.findByText('Fixed Daily Board');
  expect(screen.queryAllByRole('button')).toHaveLength(0);
});

const typeName = async (name: string) => {
  fireEvent.click(await button('Rename Friday 25'));
  fireEvent.change(screen.getByRole('textbox', { name: 'Tournament Name' }), {
    target: { value: name },
  });
};

it('renames with the name alone, and says what happens to posted events', async () => {
  const rpc = answers({ ok: true, name: 'Friday Night' });
  show();
  await typeName('  Friday   Night ');
  expect(screen.getByText(/Already On The Board Keep The Name/)).toBeTruthy();
  fireEvent.click(await button('Save'));
  await button('Rename Friday Night');
  // Never the settings: a newer artwork change would be undone.
  expect(rpc.mock.calls).toEqual([
    ['fn_rename_tournament_schedule', { p_schedule_id: 's1', p_name: 'Friday Night' }],
  ]);
  expect(inspect.mock.calls[0][2]).toMatchObject({
    name: 'Friday Night',
    schedule: { id: 's1', days_of_week: [6], start_times_utc: ['01:00', '02:30'] },
  });
});

it('warns once about a name already in use, and asks again when the name changes', async () => {
  const rpc = answers({ ok: true, name: 'Taken' });
  inspect.mockResolvedValue(
    'Other Tournaments Start At This Time. An Active Schedule Repeats This Name And Start Time.'
  );
  show();
  await typeName('Taken');
  fireEvent.click(await button('Save'));
  // Its times are not changing, so only the name's own warning is shown.
  expect((await screen.findByRole('alert')).textContent).toBe(
    'An Active Schedule Repeats This Name And Start Time.'
  );
  expect(rpc).not.toHaveBeenCalled();
  const input = screen.getByRole('textbox', { name: 'Tournament Name' });
  fireEvent.change(input, { target: { value: 'Taken Too' } });
  expect(screen.queryByRole('alert')).toBeNull();
  fireEvent.change(input, { target: { value: 'Taken' } });
  fireEvent.click(await button('Rename Anyway'));
  await waitFor(() => expect(rpc).toHaveBeenCalledTimes(1));
});

it('refuses an empty name, and keeps the form and the old name when the server refuses', async () => {
  const rpc = answers({ error: 'schedule_feeds_the_fixed_board' });
  show();
  await typeName('   ');
  fireEvent.click(await button('Save'));
  expect(toast.error).toHaveBeenCalledWith('Give The Tournament A Name.');
  expect(rpc).not.toHaveBeenCalled();
  fireEvent.change(screen.getByRole('textbox', { name: 'Tournament Name' }), {
    target: { value: 'New' },
  });
  fireEvent.click(await button('Save'));
  await waitFor(() =>
    expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/Keeps Its Name/))
  );
  expect(screen.getByText('Friday 25')).toBeTruthy();
  expect(await button('Save')).toBeTruthy();
});
