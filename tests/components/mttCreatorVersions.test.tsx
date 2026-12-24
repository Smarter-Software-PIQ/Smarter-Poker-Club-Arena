import * as downloads from '../../src/utils/downloadCsv';
import { inspectSchedule } from '../../src/utils/mttScheduleReview';
import { MttCreatorReview } from '../../src/components/tournament/MttCreatorReview';
import { artworkPreview } from '../../src/lib/mttArtworkDraft';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { localStartProblem, readCreatorVersion } from '../../src/lib/mttCreatorVersions';
import CreateTournamentModal from '../../src/components/club/CreateTournamentModal';
import { supabase } from '../../src/lib/supabase';
vi.mock('../../src/hooks/usePlatformCapability', () => ({
  usePlatformCapability: () => 'available',
}));
vi.mock('../../src/stores/useUserStore', () => ({
  useUserStore: (select: (state: unknown) => unknown) => select({ user: { id: 'owner' } }),
}));
vi.mock('../../src/components/common/Toast', () => ({
  useToast: () => ({ error: vi.fn(), success: vi.fn() }),
}));
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
it('refuses an impossible or ambiguous wall time without normalizing the intended event', () => {
  expect(localStartProblem('2026-03-08T02:30', 'America/Chicago')).toMatch(/Does Not Exist/);
  expect(localStartProblem('2026-11-01T01:30', 'America/Chicago')).toMatch(/Occurs Twice/);
  expect(localStartProblem('2026-11-01T02:30', 'America/Chicago')).toBeNull();
  expect(localStartProblem('2026-11-01T01:30', 'UTC')).toBeNull();
});
it('imports only versioned, scoped, structurally valid copies', () => {
  const draft = {
    name: 'Friday',
    buyIn: '20',
    startingChips: '2000',
    mttArtwork: { theme: 'nightly' },
    format: 'mtt_freezeout',
    levels: [{ level: 1, smallBlind: 5, bigBlind: 10, ante: 0, durationMinutes: 10 }],
    payoutPercent: 15,
    lateRegLevels: '0',
  };
  const raw = JSON.stringify({ version: 1, scope: 'test', draft });
  expect(readCreatorVersion(raw, 'test', draft)).toEqual(draft);
  expect(() => readCreatorVersion(raw, 'foreign', draft)).toThrow();
  for (const edit of [
    { club_id: 'foreign' },
    { format: 'spin' },
    { buyIn: '-1' },
    { mttArtwork: { buyIn: 100 } },
    { levels: [] },
    { payoutPercent: 25 },
    { lateRegLevels: '' },
    { lateRegLevels: '21' },
    { name: [] },
  ]) {
    expect(() =>
      readCreatorVersion(
        JSON.stringify({ version: 1, scope: 'test', draft: { ...draft, ...edit } }),
        'test',
        draft
      )
    ).toThrow();
  }
});
it('restores a local event copy without creating, registering or publishing anything', async () => {
  const write = vi.spyOn(supabase, 'rpc');
  render(
    <CreateTournamentModal
      clubId="11111111-1111-1111-1111-111111111111"
      onClose={vi.fn()}
      onSuccess={vi.fn()}
    />
  );
  const title = screen.getByPlaceholderText('E.G. Saturday Night Turbo');
  fireEvent.change(title, { target: { value: 'Evening Game' } });
  fireEvent.click(screen.getByRole('switch', { name: 'Multi-Day Tournament' }));
  fireEvent.change(screen.getByLabelText('Day 2 Starts At'), {
    target: { value: '2034-10-03T12:15' },
  });
  fireEvent.click(screen.getByText('Preview As Player And Template Versions'));
  fireEvent.click(await screen.findByRole('button', { name: 'Save Version' }));
  expect(screen.getByText('Version Saved On This Device.')).toBeInTheDocument();
  fireEvent.change(title, { target: { value: 'Changed Draft' } });
  fireEvent.change(screen.getByLabelText('Day 2 Starts At'), {
    target: { value: '2034-10-04T13:30' },
  });
  fireEvent.click(screen.getByRole('switch', { name: 'Multi-Day Tournament' }));
  fireEvent.click(screen.getByRole('button', { name: 'Review Version' }));
  expect(title).toHaveValue('Changed Draft');
  fireEvent.click(screen.getByRole('button', { name: 'Restore As Copy' }));
  expect(title).toHaveValue('Evening Game');
  expect(screen.getByRole('switch', { name: 'Multi-Day Tournament' })).toBeChecked();
  expect(screen.getByLabelText('Day 2 Starts At')).toHaveValue('2034-10-03T12:15');
  expect(write).not.toHaveBeenCalled();
});

it('warns about a matching union event and recurrence without changing the schedule', async () => {
  const start = '2032-06-01T18:00';
  const query = {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    in: vi.fn().mockReturnThis(),
    limit: vi.fn().mockReturnThis(),
    abortSignal: vi
      .fn()
      .mockResolvedValueOnce({
        count: 1,
        data: [{ name: ' EVENING GAME ', start_time: new Date(start).toISOString() }],
      })
      .mockResolvedValueOnce({
        count: 1,
        data: [
          {
            id: 'schedule',
            name: 'Evening Game',
            days_of_week: [0, 1, 2, 3, 4, 5, 6],
            start_times_utc: [new Date(start).toISOString().slice(11, 16)],
            time_zone: null,
          },
        ],
      }),
  };
  const read = vi.spyOn(supabase, 'from').mockReturnValue(query as never);
  // restoreAllMocks does not empty the shared client double, and the event form
  // above checks its schedule 350 ms after it opens: on a slow runner those two
  // reads were counted here and stopped a publish (run 51639523017, 2026-12-24).
  read.mockClear();
  const club = '11111111-1111-1111-1111-111111111111';
  const draft = { name: 'Evening Game', buyIn: 10, startingChips: 2000, mttArtwork: {} };
  render(
    <MttCreatorReview
      draft={draft}
      club={club}
      union="union"
      start={start}
      surface="modal"
      recurring
      busy={false}
      preview={artworkPreview(draft, club)}
      restore={vi.fn()}
      levels={3}
      entryWindow={1}
      fee={1}
    />
  );
  expect(
    await screen.findByText(/A Tournament With This Name Already Has This Start Time/)
  ).toHaveTextContent(/An Active Schedule Uses This Name/);
  expect(read.mock.calls.map(([table]) => table)).toEqual(['tournaments', 'tournament_schedules']);
  expect(query.select).toHaveBeenCalledWith('name,start_time,schedule_id', { count: 'exact' });
  expect(screen.getByText(/An Active Schedule Repeats This Name And Start Time/)).toBeVisible();
  expect(
    query.eq.mock.calls.filter(([field, value]) => field === 'union_id' && value === 'union')
  ).toHaveLength(2);
});

it('shares a scoped JSON template and reports unavailable or canceled handoffs without false success', async () => {
  const handoff = vi
    .spyOn(downloads, 'downloadBlob')
    .mockReturnValueOnce(false)
    .mockRejectedValueOnce(new Error('Share canceled'));
  const club = '11111111-1111-1111-1111-111111111111';
  const draft = { name: 'Evening Game', buyIn: 10, startingChips: 2000, mttArtwork: {} };
  render(
    <MttCreatorReview
      draft={draft}
      club={club}
      start=""
      surface="modal"
      recurring={false}
      busy={false}
      preview={artworkPreview(draft, club)}
      restore={vi.fn()}
      levels={3}
      entryWindow={1}
      fee={1}
    />
  );
  fireEvent.click(screen.getByText('Preview As Player And Template Versions'));
  const button = await screen.findByRole('button', { name: 'Export Template' });
  fireEvent.click(button);
  await screen.findByText('File Export Unavailable. Try Again.');
  const [name, blob, guard] = handoff.mock.calls[0];
  expect(name).toBe('tournament-template.json');
  expect(blob.type).toBe('application/json');
  expect(JSON.parse(await blob.text())).toMatchObject({ version: 1, draft });
  expect(guard()).toBe(true);
  fireEvent.click(button);
  await screen.findByText('Export Canceled.');
  expect(screen.queryByText('Template Download Requested.')).toBeNull();
});

it('keeps checking exact starts on a truncated club board and reports a failed recurring read independently', async () => {
  const club = '11111111-1111-1111-1111-111111111111';
  const start = '2032-06-01T18:00';
  const query = {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    is: vi.fn().mockReturnThis(),
    in: vi.fn().mockReturnThis(),
    limit: vi.fn().mockReturnThis(),
    abortSignal: vi
      .fn()
      .mockResolvedValueOnce({ data: [], count: 501 })
      .mockRejectedValueOnce(new Error('schedule offline'))
      .mockResolvedValueOnce({
        count: 1,
        data: [{ name: 'Late Major', start_time: new Date(start).toISOString() }],
      }),
  };
  vi.spyOn(supabase, 'from').mockReturnValue(query as never);
  const note = await inspectSchedule(club, undefined, { name: 'Late Major', start });
  expect(note).toContain('Already Has This Start Time');
  expect(note).toContain('Schedule Check Incomplete');
  expect(query.eq).toHaveBeenCalledWith('start_time', new Date(start).toISOString());
  expect(query.eq.mock.calls.filter(([key, id]) => key === 'club_id' && id === club)).toHaveLength(
    3
  );
  expect(query.is.mock.calls.filter(([key, id]) => key === 'union_id' && id === null)).toHaveLength(
    3
  );
});
