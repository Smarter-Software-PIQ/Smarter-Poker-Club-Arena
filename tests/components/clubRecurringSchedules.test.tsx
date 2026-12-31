/**
 * A STANDALONE OWNER RUNS HIS OWN RECURRING TOURNAMENTS (owner, 2026-12-31).
 * The union page could switch a schedule off; a standalone club had no control
 * at all, so its daily event came back however often it was cancelled.
 */
import { readFileSync } from 'node:fs';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { supabase } from '../../src/lib/supabase';

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('../../src/components/common/Toast', () => ({ useToast: () => toast }));
vi.mock('../../src/utils/clubIdResolver', () => ({
  resolveClubUUID: async (id: string) => `uuid-${id}`,
}));
vi.mock('../../src/components/tournament/MttArtworkEditor', () => ({
  ScheduleArtwork: () => null,
}));

import { ClubRecurringSchedules } from '../../src/components/tournament/ClubRecurringSchedules';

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
let read: Record<string, ReturnType<typeof vi.fn>> & { then?: unknown };
const answer = (value: unknown) => {
  read = { select: vi.fn(), eq: vi.fn(), is: vi.fn(), order: vi.fn(), abortSignal: vi.fn() };
  for (const key of Object.keys(read))
    (read[key] as ReturnType<typeof vi.fn>).mockReturnValue(read);
  const settled = Promise.resolve(value);
  read.then = settled.then.bind(settled);
  vi.spyOn(supabase, 'from').mockReturnValue(read as never);
};
beforeEach(() => {
  toast.success.mockReset();
  toast.error.mockReset();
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
  render(<ClubRecurringSchedules clubId="solo" onChanged={changed} />);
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
  render(<ClubRecurringSchedules clubId="solo" />);
  fireEvent.click(await screen.findByRole('button', { name: 'Turn Off Daily 25' }));
  await waitFor(() => expect(toast.error).toHaveBeenCalled());
  expect(screen.getByRole('button', { name: 'Turn Off Daily 25' })).toBeTruthy();
});

it('says so when the list cannot be read, and draws nothing when there are none', async () => {
  answer({ data: null, error: { message: 'x' } });
  const { unmount } = render(<ClubRecurringSchedules clubId="solo" />);
  expect((await screen.findByRole('alert')).textContent).toBe(
    'Could Not Load Recurring Schedules.'
  );
  unmount();
  answer({ data: [], error: null });
  const { container } = render(<ClubRecurringSchedules clubId="solo" />);
  await act(async () => {});
  await waitFor(() => expect(container.textContent).toBe(''));
});

it('is on the standalone Tournaments page for its managers', () => {
  const page = readFileSync('src/pages/TournamentPage.tsx', 'utf8');
  expect(page).toMatch(/isOwner && !isInUnion && clubId && \(\s*<ClubRecurringSchedules/);
});
