import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RETIRED_TOURNAMENT_IDS } from '../../src/lib/retiredTournamentVisibility';
import { SeriesPanel } from '../../src/components/tournament/details/SeriesPanel';
import {
  readSeries,
  seriesScope,
  summarizeSeries,
} from '../../src/components/tournament/details/readSeries';
import type { TournamentTabProps } from '../../src/components/tournament/details/types';

const from = vi.hoisted(() => vi.fn());
vi.mock('../../src/lib/supabase', () => ({
  supabase: { from },
  DEFAULT_SUPABASE_ORIGIN: 'https://example.invalid',
}));
const id = (n: number) => '11111111-1111-1111-1111-' + String(n).padStart(12, '0');
const tournament = {
  id: id(1),
  club_id: id(2),
  union_id: null,
  schedule_id: id(3),
  is_private: false,
  name: 'Wednesday Open',
  start_time: '2026-12-16T18:00:00Z',
  tournament_type: 'MTT',
  status: 'REGISTERING',
} as TournamentTabProps['tournament'];
const completed = {
  ...tournament,
  id: id(4),
  name: 'Last Open',
  buy_in_amount: 9,
  buy_in_fee: 1,
  arena: { asset: 'diamonds', is_platform: true, union_id: null },
  status: 'COMPLETED',
  start_time: '2026-12-09T18:00:00Z',
};
const win = { tournament_id: completed.id, user_id: id(6), username: 'Ace', position: 1 };
const linked = { ...tournament, id: id(7), satellite_target_id: tournament.id, name: 'Seat Event' };

function answer(data: unknown[], count = data.length) {
  const q: Record<string, ReturnType<typeof vi.fn>> = {};
  for (const method of ['select', 'eq', 'is', 'in', 'order', 'gte', 'lt', 'range', 'or', 'limit'])
    q[method] = vi.fn(() => q);
  q.abortSignal = vi.fn(() => Promise.resolve({ data, count, error: null }));
  return q;
}
beforeEach(() => from.mockReset());
afterEach(cleanup);

describe('recurring event series', () => {
  it('never guesses a series from a title or reveals private and retired events', () => {
    for (const patch of [
      { is_private: true },
      { is_private: null },
      { schedule_id: null },
      { union_id: undefined },
      { id: RETIRED_TOURNAMENT_IDS[0] },
      { satellite_target: tournament.id },
      { tournament_type: 'SNG' },
    ]) {
      expect(seriesScope({ ...tournament, ...patch })).toBeNull();
    }
    render(<SeriesPanel tournament={{ ...tournament, is_private: true }} />);
    expect(screen.queryByText(/Series Schedule/)).toBeNull();
    expect(from).not.toHaveBeenCalled();
  });
  it('keeps only complete UUID values in both qualifier target lists', async () => {
    const badIds = [id(5) + '),is_private.eq.true', id(6) + ',' + id(7), id(8) + '*', [id(9)]];
    const events = answer([
      tournament,
      ...badIds.map((value) => ({ ...tournament, id: value })),
      { ...tournament, id: id(10) },
    ]);
    const qualifiers = answer([linked, { ...linked, satellite_target_id: id(8) }]);
    from.mockReturnValueOnce(events).mockReturnValueOnce(qualifiers);
    const result = await readSeries(
      seriesScope(tournament)!,
      new Date('2026-12-01T00:00:00Z'),
      new Date('2027-01-01T00:00:00Z'),
      0,
      new AbortController().signal
    );
    expect(result.events.map((row) => row.id)).toEqual([id(1), id(10)]);
    expect(qualifiers.or).toHaveBeenCalledWith(
      `satellite_target_id.in.(${id(1)},${id(10)}),satellite_target.in.(${id(1)},${id(10)})`
    );
    expect(result.qualifiers?.rows).toEqual([linked]);
  });
  it('loads only when expanded, keeps club and schedule scope, and opens both event and qualifier links', async () => {
    const open = vi.fn();
    const q = answer([
      completed,
      tournament,
      ...[
        { is_private: true },
        { union_id: id(9) },
        { club_id: id(9) },
        { schedule_id: id(9) },
        { id: RETIRED_TOURNAMENT_IDS[0] },
      ].map((v) => ({ ...completed, name: 'Hidden', ...v })),
    ]);
    const podium = answer([win]);
    const qualifier = answer([
      linked,
      { ...linked, name: 'Hidden', is_private: true },
      { ...linked, name: 'Hidden', satellite_target_id: id(9) },
    ]);
    from.mockReturnValueOnce(q).mockReturnValueOnce(podium).mockReturnValueOnce(qualifier);
    const { rerender } = render(
      <SeriesPanel tournament={tournament} onOpenEvent={open} currentUserId="first" />
    );
    expect(from).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText(/Series Schedule/));
    expect(await screen.findByText('1 Win · 1 Top Three')).toBeVisible();
    expect(screen.getByText('10 Diamonds · 9 + 1')).toBeVisible();
    expect(q.select).toHaveBeenCalledWith(expect.stringContaining('buy_in_amount,buy_in_fee'));
    expect(q.select).toHaveBeenCalledWith(
      expect.stringContaining(
        'arena:clubs!tournaments_club_id_fkey(id, asset, is_platform, union_id)'
      )
    );
    expect(q.eq).toHaveBeenCalledWith('is_private', false);
    expect(q.eq).toHaveBeenCalledWith('club_id', tournament.club_id);
    expect(q.eq).toHaveBeenCalledWith('schedule_id', tournament.schedule_id);
    expect(q.is).toHaveBeenCalledWith('union_id', null);
    expect(q.range).toHaveBeenCalledWith(0, 24);
    expect(q.gte).toHaveBeenCalledWith('start_time', new Date(2026, 11, 1).toISOString());
    expect(podium.in).toHaveBeenCalledWith('tournament_id', [completed.id]);
    expect(from).toHaveBeenCalledWith('tournament_players_public');
    expect(qualifier.or).toHaveBeenCalledWith(expect.stringContaining(tournament.id));
    expect(screen.queryByText(/Hidden/)).toBeNull();
    expect(document.querySelectorAll('.mtt-series .mtt-scene')).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: /Last Open/ }));
    fireEvent.click(screen.getByRole('button', { name: /Seat Event/ }));
    expect(open.mock.calls).toEqual([[completed.id], [linked.id]]);
    expect(screen.getByRole('button', { name: /Wednesday Open/ })).toBeDisabled();
    rerender(<SeriesPanel tournament={tournament} currentUserId="second" />);
    expect(screen.queryByText(/1 Win/)).toBeNull();
  });
  it('counts tied winners once per person per event without counting missing or ongoing results', () => {
    const { champions, standings } = summarizeSeries(
      [completed.id, id(8)],
      [
        win,
        win,
        { ...win, position: 3 },
        { ...win, user_id: id(10), username: 'Two' },
        { ...win, tournament_id: tournament.id },
        { ...win, tournament_id: id(8), position: 2 },
      ]
    );
    expect(champions.size).toBe(1);
    expect(standings).toEqual([
      { label: 'Ace', wins: 1, podiums: 1 },
      { label: 'Two', wins: 1, podiums: 1 },
    ]);
  });
  it('distinguishes failures from empty months and suppresses truncated standings', async () => {
    const offline = answer([]);
    offline.abortSignal.mockRejectedValueOnce(new Error('Offline'));
    from
      .mockReturnValueOnce(offline)
      .mockReturnValueOnce(answer([completed]))
      .mockReturnValueOnce(answer([win], 2))
      .mockReturnValueOnce(answer([]))
      .mockReturnValueOnce(answer([]));
    render(<SeriesPanel tournament={tournament} />);
    fireEvent.click(screen.getByText(/Series Schedule/));
    await screen.findByText(/Series Unavailable/);
    fireEvent.click(screen.getByText('Refresh Series'));
    await screen.findByText('Standings Unavailable.');
    expect(screen.queryByText('Ace')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Next Month' }));
    await waitFor(() => expect(screen.getByText(/No Public Events/)).toBeVisible());
  });
});

it('keeps standings across page boundaries without ranking an incomplete month', async () => {
  const events = Array.from({ length: 25 }, (_, i) => ({ ...completed, id: id(100 + i) }));
  const winners = events.map((e) => ({ ...win, tournament_id: e.id }));
  const month = answer(events);
  from
    .mockReturnValueOnce(answer(events))
    .mockReturnValueOnce(month)
    .mockReturnValueOnce(answer([]))
    .mockReturnValueOnce(answer(winners.slice(0, 24)))
    .mockReturnValueOnce(answer(winners.slice(24)))
    .mockReturnValueOnce(answer(events.slice(24)))
    .mockReturnValueOnce(answer(events, 26))
    .mockReturnValueOnce(answer([]));
  render(<SeriesPanel tournament={tournament} />);
  fireEvent.click(screen.getByText(/Series Schedule/));
  expect(await screen.findByText('25 Wins · 25 Top Three')).toBeVisible();
  expect(month.eq).toHaveBeenCalledWith('schedule_id', tournament.schedule_id);
  expect(month.eq).toHaveBeenCalledWith('is_private', false);
  expect(month.is).toHaveBeenCalledWith('union_id', null);
  fireEvent.click(screen.getByText('More Events'));
  expect(await screen.findByText('Standings Unavailable.')).toBeVisible();
  expect(screen.queryByText(/25 Wins/)).toBeNull();
});
