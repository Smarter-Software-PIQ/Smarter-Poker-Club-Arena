/**
 * The multi-day stage panel on the tournament Overview (design section 7).
 *
 * The event-specific view keeps a sealed plan visible even after the registry
 * closes creation. It shows the plan schedule, the caller's OWN bag,
 * the post-bag chip leaders, and after the resume "Your Day 2 Seat" with an
 * Open Table button that navigates only when tapped (CLAUDE.md 10.6).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { supabase } from '../../src/lib/supabase';
import MultiDayStagePanel from '../../src/components/tournament/details/MultiDayStagePanel';
import { resetPlatformCapabilityCache } from '../../src/hooks/usePlatformCapability';

const navigateSpy = vi.fn();
vi.mock('react-router-dom', async (orig) => ({
  ...(await orig<typeof import('react-router-dom')>()),
  useNavigate: () => navigateSpy,
}));

const T = 'a1000000-0000-4000-8000-000000000001';

const capability = (readiness: string, available: boolean) => ({
  id: 'tournament.multi_day.single_flight',
  version: 'multi-day-v1',
  title: 'Multi-Day Tournaments',
  scope: 'tournament',
  variants: [],
  compatibility: {},
  readiness,
  available,
});

const stages = [
  {
    stage_no: 1,
    day_no: 1,
    end_after_level: 12,
    scheduled_start_utc: null,
    schedule_generation: 1,
    state: 'bagged',
  },
  {
    stage_no: 2,
    day_no: 2,
    end_after_level: null,
    scheduled_start_utc: '2026-10-03T17:00:00Z',
    schedule_generation: 1,
    state: 'scheduled',
  },
];

const baggedView = {
  ok: true,
  tournament_id: T,
  status: 'BAGGED',
  plan: { rule_version: 'multi-day-v1', time_zone: 'America/Chicago', stage_count: 2 },
  stages,
  current_stage: { stage_no: 1, day_no: 1, state: 'bagged' },
  next_start: {
    stage_no: 2,
    day_no: 2,
    scheduled_start_utc: '2026-10-03T17:00:00Z',
    time_zone: 'America/Chicago',
    schedule_generation: 1,
    state: 'scheduled',
  },
  bag: { stage_no: 1, day_no: 1, players: 6 },
  my_bag: { stage_no: 1, day_no: 1, stack: 12000, bounty_head: 100 },
  my_seat: null,
  chip_leaders: [
    { rank: 1, display_name: 'Lucky Seven', stack: 20000 },
    { rank: 2, display_name: 'Grinder', stack: 12000 },
  ],
};

const resumedView = {
  ...baggedView,
  status: 'RUNNING',
  stages: [
    { ...stages[0], state: 'closed' },
    { ...stages[1], state: 'running' },
  ],
  current_stage: { stage_no: 2, day_no: 2, state: 'running' },
  next_start: null,
  my_seat: {
    stage_no: 2,
    day_no: 2,
    table_id: 'd2000000-0000-4000-8000-000000000001',
    table_name: 'Table 4',
    seat_number: 7,
  },
};

function answer(caps: unknown, view: unknown) {
  vi.mocked(supabase.rpc).mockImplementation(((fn: string) => {
    if (fn === 'fn_platform_capabilities') return Promise.resolve({ data: caps, error: null });
    if (fn === 'fn_tournament_stage_view') {
      const result = Promise.resolve({ data: view, error: null });
      return Object.assign(result, { abortSignal: () => result });
    }
    return Promise.resolve({ data: null, error: null });
  }) as never);
}

function mount(status = 'BAGGED') {
  return render(
    <MemoryRouter>
      <MultiDayStagePanel tournamentId={T} status={status} />
    </MemoryRouter>
  );
}

beforeEach(() => {
  resetPlatformCapabilityCache();
  navigateSpy.mockReset();
  // 2026-10-01: the start is inside six days, so it prints as a weekday.
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-10-01T12:00:00Z') });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.mocked(supabase.rpc).mockReset();
  vi.mocked(supabase.rpc).mockImplementation((() =>
    Promise.resolve({ data: null, error: null })) as never);
});

const qualifierPage = (offset = 0) => ({
  ok: true,
  tournament_id: T,
  stage_no: 1,
  target_stage_no: 2,
  total: 51,
  offset,
  qualifiers: Array.from({ length: offset === 0 ? 50 : 1 }, (_, i) => ({
    display_name: 'Player ' + (offset + i + 1),
    is_self: offset + i === 50,
  })),
});
function withQualifiers(
  responses: unknown[],
  view: unknown = { ...baggedView, bag: { ...baggedView.bag, players: 51 } }
) {
  const reads = vi.fn(() => responses.shift());
  vi.mocked(supabase.rpc).mockImplementation(((fn: string) => {
    const result = Promise.resolve(fn === 'fn_tournament_stage_view' ? view : reads()).then(
      (data) => ({ data, error: null })
    );
    return Object.assign(result, { abortSignal: () => result });
  }) as never);
  return reads;
}

it('reads qualification by sealed source stage only on request and hides the old page on access loss', async () => {
  const reads = withQualifiers([
    qualifierPage(),
    qualifierPage(50),
    { ok: false, reason: 'tournament_not_found' },
  ]);
  mount();
  const heading = await screen.findByText('Day 2 Qualified Players');
  expect(reads).not.toHaveBeenCalled();
  fireEvent.click(heading);
  expect(await screen.findByText('Player 50')).toBeVisible();
  expect(supabase.rpc).toHaveBeenCalledWith('fn_tournament_stage_qualifiers', {
    p_tournament_id: T,
    p_stage_no: 1,
    p_offset: 0,
  });
  fireEvent.click(screen.getByRole('button', { name: 'Next Players' }));
  expect(await screen.findByText('Player 51')).toBeVisible();
  expect(screen.getByText('You')).toBeVisible();
  expect(screen.queryByText('Player 50')).toBeNull();
  expect(supabase.rpc).toHaveBeenCalledWith('fn_tournament_stage_qualifiers', {
    p_tournament_id: T,
    p_stage_no: 1,
    p_offset: 50,
  });
  fireEvent.click(screen.getByRole('button', { name: 'Previous Players' }));
  await screen.findByText('Available To Participants And Tournament Operators Only.');
  expect(screen.queryByText('Player 51')).toBeNull();
  expect(navigateSpy).not.toHaveBeenCalled();
});

it('keeps the last sealed qualification list available after seating, without disclosing other seat data', async () => {
  const six = { ...qualifierPage(), total: 6, qualifiers: qualifierPage().qualifiers.slice(0, 6) };
  withQualifiers([six], resumedView);
  mount('RUNNING');
  fireEvent.click(await screen.findByText('Day 2 Qualified Players'));
  await screen.findByText('Player 6');
  const list = screen.getByRole('list', { name: 'Qualified Players' });
  expect(list.textContent).not.toMatch(/seat|chips|table|bounty/i);
  expect(screen.queryByText('Day 3 Qualified Players')).toBeNull();
  expect(navigateSpy).not.toHaveBeenCalled();
});

it.each([
  { tournament_id: 'other' },
  { stage_no: 2 },
  { target_stage_no: 3 },
  { offset: 50 },
  { total: 52 },
  { qualifiers: [{ display_name: 'Player 1', is_self: false }] },
  { qualifiers: qualifierPage().qualifiers.map((item) => ({ ...item, is_self: true })) },
])('rejects an incomplete or mismatched page and permits a fresh read', async (patch) => {
  withQualifiers([{ ...qualifierPage(), ...patch }, qualifierPage()]);
  mount();
  fireEvent.click(await screen.findByText('Day 2 Qualified Players'));
  await screen.findByText('Qualified Players Unavailable.');
  expect(screen.queryByText('Player 1')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Retry List' }));
  expect(await screen.findByText('Player 1')).toBeVisible();
});

it('discards a delayed page when the disclosure is closed and access is later denied', async () => {
  let resolve!: (value: unknown) => void;
  const pending = new Promise((accept) => {
    resolve = accept;
  });
  withQualifiers([pending, { ok: false, reason: 'not_authenticated' }]);
  mount();
  const heading = await screen.findByText('Day 2 Qualified Players');
  fireEvent.click(heading);
  await screen.findByText('Checking Qualifications…');
  fireEvent.click(heading);
  await waitFor(() => expect(screen.queryByText('Checking Qualifications…')).toBeNull());
  fireEvent.click(heading);
  const restriction = await screen.findByText(
    'Available To Participants And Tournament Operators Only.'
  );
  await act(async () => {
    resolve(qualifierPage());
    await pending;
  });
  expect(restriction).toBeVisible();
  expect(screen.queryByText('Player 1')).toBeNull();
});

describe('accepted events are independent of new-plan readiness', () => {
  it.each(['planned', 'tested', 'unknown'])(
    'keeps the accepted bag visible with registry %s',
    async (state) => {
      answer(state === 'unknown' ? null : [capability(state, false)], baggedView);
      mount();
      expect(await screen.findByText('Your Bag')).toBeTruthy();
      expect(screen.getByText('Day 2 Starts Sat 12:00 PM CDT')).toBeTruthy();
      expect(vi.mocked(supabase.rpc)).toHaveBeenCalledWith('fn_tournament_stage_view', {
        p_tournament_id: T,
      });
      expect(vi.mocked(supabase.rpc)).not.toHaveBeenCalledWith(
        'fn_operator_seal_stage_plan',
        expect.anything()
      );
      expect(navigateSpy).not.toHaveBeenCalled();
    }
  );

  it('shows nothing for an event with no sealed plan, even with the capability on', async () => {
    answer([capability('deployed', true)], {
      ok: true,
      tournament_id: T,
      status: 'RUNNING',
      plan: null,
    });
    const { container } = mount('RUNNING');
    await waitFor(() =>
      expect(vi.mocked(supabase.rpc)).toHaveBeenCalledWith('fn_tournament_stage_view', {
        p_tournament_id: T,
      })
    );
    await Promise.resolve();
    expect(container.textContent).toBe('');
  });
});

describe('a bagged event', () => {
  it('prints the schedule in the plan zone, only the caller bag, and the leaders', async () => {
    answer([capability('deployed', true)], { ...baggedView, my_seat: resumedView.my_seat });
    mount();
    expect(await screen.findByText('Stage Schedule')).toBeTruthy();
    expect(screen.getByText('Day 1 Complete')).toBeTruthy();
    expect(screen.getByText('Day 2 Starts Sat 12:00 PM CDT')).toBeTruthy();
    expect(screen.getByText('Ends After Level 12')).toBeTruthy();
    expect(screen.getByText('6 Players Advanced')).toBeTruthy();
    expect(screen.getByText('Your Bag')).toBeTruthy();
    expect(screen.getByText(`${(12000).toLocaleString()} Chips`)).toBeTruthy();
    expect(screen.getByText('Bounty 100')).toBeTruthy();
    expect(screen.getByText('Lucky Seven')).toBeTruthy();
    expect(screen.getByText((20000).toLocaleString())).toBeTruthy();
    expect(screen.queryByText('Open Table')).toBeNull();
    expect(document.body.textContent).not.toContain(String.fromCharCode(0x2014));
  });
});

describe('the Day 2 seat never moves the player', () => {
  it('names the chair and navigates only when Open Table is tapped', async () => {
    answer([capability('production_verified', true)], resumedView);
    mount('RUNNING');
    expect(await screen.findByText('Your Day 2 Seat')).toBeTruthy();
    expect(screen.queryByText('Your Bag')).toBeNull();
    expect(screen.getByText('Table 4, Seat 7')).toBeTruthy();
    // Rendering, re-reading and waiting never navigate.
    await Promise.resolve();
    expect(navigateSpy).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Open Table' }));
    expect(navigateSpy).toHaveBeenCalledTimes(1);
    expect(navigateSpy).toHaveBeenCalledWith('/table/d2000000-0000-4000-8000-000000000001');
    // The leaders are a between-days list; once Day 2 runs they are gone.
    expect(screen.queryByText('Chip Leaders')).toBeNull();
  });
});

it('rejects a seat response for another tournament', async () => {
  answer([capability('deployed', true)], { ...resumedView, tournament_id: 'other' });
  const { readTournamentStageView } = await import('../../src/services/TournamentStageService');
  expect(await readTournamentStageView(T)).toEqual({
    status: 'unknown',
    reason: 'tournament_mismatch',
  });
});

it('keeps the assigned table available during final hands but rejects another day’s seat', async () => {
  answer([capability('deployed', true)], {
    ...resumedView,
    current_stage: { ...resumedView.current_stage, state: 'day_ending' },
  });
  mount('RUNNING');
  expect(await screen.findByText('Open Table')).toBeTruthy();
  cleanup();
  answer([capability('deployed', true)], {
    ...resumedView,
    my_seat: { ...resumedView.my_seat, stage_no: 1 },
  });
  mount('RUNNING');
  expect(await screen.findByText('Stage Schedule')).toBeTruthy();
  expect(screen.queryByText('Open Table')).toBeNull();
});
