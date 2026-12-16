import { cleanup, fireEvent, render, screen, within, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SeriesPanel } from '../../src/components/tournament/details/SeriesPanel';
import { MttFestivalStudio } from '../../src/components/tournament/MttFestivalStudio';
import {
  festivals,
  festivalScope,
  FestivalRefusal,
  saveFestival,
} from '../../src/services/mttFestivals';
import type { TournamentTabProps } from '../../src/components/tournament/details/types';
import { readSeries } from '../../src/components/tournament/details/readSeries';

const { from, rpc } = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn() }));
vi.mock('../../src/lib/supabase', () => ({
  supabase: { from, rpc },
  DEFAULT_SUPABASE_ORIGIN: 'https://example.invalid',
}));
const id = (n: number) => '11111111-1111-4111-8111-' + String(n).padStart(12, '0');
const host = { clubId: id(1), unionId: null };
const viewer = id(9);
const opening = {
  id: id(2),
  club_id: host.clubId,
  union_id: null,
  schedule_id: null,
  tournament_type: 'MTT',
  format_contract: 'mtt-v2',
  is_private: false,
  name: 'Opening Night',
  start_time: '2027-01-11T16:00:00Z',
  status: 'COMPLETED',
  mtt_artwork: { theme: 'nightly' },
};
const main = {
  ...opening,
  id: id(3),
  schedule_id: id(4),
  name: 'Main Event',
  start_time: '2027-02-04T16:00:00Z',
  mtt_artwork: { theme: 'major' },
};
const winner = { tournament_id: opening.id, user_id: viewer, username: 'Jack', position: 1 };
const series = {
  ...host,
  id: id(5),
  version: '1',
  published: true,
  title: 'Winter Festival',
  trophy: 'Winter Cup',
  rules: 'Club Members Only',
  art: { theme: 'champion' },
  unavailable: 0,
  events: [opening, main].map((row) => ({ id: row.id, name: row.name, start: row.start_time })),
};
const panelTournament = opening as unknown as TournamentTabProps['tournament'];
const scope = {
  club_id: host.clubId,
  union_id: null,
  schedule_id: null,
  festivalEvent: opening.id,
};
function answer(data: unknown, error: unknown = null) {
  const q: Record<string, ReturnType<typeof vi.fn>> = {};
  for (const method of ['select', 'eq', 'is', 'in', 'order', 'gte', 'lt', 'range', 'or', 'limit'])
    q[method] = vi.fn(() => q);
  q.abortSignal = vi.fn(async () => ({
    data,
    count: Array.isArray(data) ? data.length : null,
    error,
  }));
  return q;
}
beforeEach(() => {
  from.mockReset();
  rpc.mockReset();
});
afterEach(cleanup);
it('wires an owner draft, explicit numbering, studio branding, publication and withdrawal to checked versions', async () => {
  let savedId = '';
  rpc.mockImplementation((_name, { p_request: p }) => {
    if (p.action === 'list') return answer([]);
    savedId = p.id;
    return answer({
      id: p.id,
      version: String(Number(p.version) + 1),
      published: p.published ?? false,
    });
  });
  const picker = answer([
    opening,
    main,
    { ...opening, id: id(20), name: 'Private', is_private: true },
    { ...opening, id: id(21), name: 'Wrong Club', club_id: id(99) },
    { ...opening, id: id(22), name: 'Feeder', satellite_target: opening.id },
  ]);
  from.mockReturnValue(picker);
  render(<MttFestivalStudio scope={host} draft={{ theme: 'deep', feature: 28 }} />);
  expect(rpc).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('Tournament Festivals'));
  await screen.findByText('Opening Night');
  expect(screen.queryByText(/Wrong Club|Private|Feeder/)).toBeNull();
  expect(picker.is).toHaveBeenCalledWith('union_id', null);
  expect(picker.eq).toHaveBeenCalledWith('club_id', host.clubId);
  expect(screen.getByText('Publish Festival')).toBeDisabled();
  for (const [field, value] of [
    ['Series Name', series.title],
    ['Championship Trophy', series.trophy],
    ['Series Rules', series.rules],
  ])
    fireEvent.change(screen.getByLabelText(field), { target: { value } });
  fireEvent.click(screen.getByText('Use Studio Artwork And Logo'));
  fireEvent.click(screen.getAllByText('Add Event')[0]);
  fireEvent.click(screen.getByText('Add Event'));
  fireEvent.click(screen.getByLabelText('Move Event 2 Up'));
  expect(
    within(screen.getByLabelText('Festival Lineup')).getByText('#1 · Main Event')
  ).toBeVisible();
  fireEvent.click(screen.getByText('Save Draft'));
  await screen.findByText('Festival Draft Saved.');
  expect(rpc).toHaveBeenLastCalledWith('mtt_festivals', {
    p_club: host.clubId,
    p_union: null,
    p_request: {
      action: 'save',
      id: savedId,
      version: '0',
      published: false,
      title: series.title,
      trophy: series.trophy,
      rules: series.rules,
      art: { theme: 'deep', feature: 28 },
      events: [main.id, opening.id],
    },
  });
  const publish = screen.getByText('Publish Festival');
  fireEvent.click(publish);
  fireEvent.click(publish);
  await screen.findByText('Festival Published To Members.');
  expect(rpc).toHaveBeenCalledTimes(3);
  expect(rpc.mock.calls[2][1].p_request).toMatchObject({
    id: savedId,
    version: '1',
    published: true,
  });
  fireEvent.click(screen.getByText('Withdraw Festival'));
  await screen.findByText(/Festival Withdrawn/);
  expect(rpc.mock.calls[3][1].p_request).toEqual({ id: savedId, action: 'withdraw', version: '2' });
});
it('requires readback on a lost acknowledgement before a second operation', async () => {
  rpc
    .mockReturnValueOnce(answer([series]))
    .mockReturnValueOnce(answer({ id: id(99), version: '2', published: true }))
    .mockReturnValueOnce(answer([{ ...series, version: '2' }]));
  from.mockReturnValue(answer([]));
  render(<MttFestivalStudio scope={host} draft={{}} />);
  fireEvent.click(screen.getByText('Tournament Festivals'));
  fireEvent.change(await screen.findByLabelText('Saved Festivals'), {
    target: { value: series.id },
  });
  fireEvent.click(screen.getByText('Publish Changes'));
  await screen.findByText(/Save Unconfirmed/);
  expect(screen.getByText('Publish Changes')).toBeDisabled();
  expect(rpc).toHaveBeenCalledTimes(2);
  fireEvent.click(screen.getByText('Reload Festivals'));
  await screen.findByText(/Review The Latest Saved Version/);
  expect(screen.getByText('Publish Changes')).toBeEnabled();
  expect(rpc.mock.calls[2][1].p_request).toEqual({ action: 'list' });
});
it('refuses invalid scopes, obscured membership and stale edits before projecting cards', async () => {
  for (const patch of [
    { is_private: null },
    { is_private: true },
    { password_required: true },
    { union_id: id(15) },
    { id: id(3) + ',other' },
    { variant: 'sng' },
    { format_contract: 'unknown' },
    { format_contract: null },
    { satellite_target: main.id },
  ])
    expect(festivalScope({ ...opening, ...patch })).toBeNull();
  for (const patch of [
    { published: false },
    { clubId: id(99) },
    { unionId: id(88) },
    { events: [series.events[1]] },
    { events: [...series.events, series.events[0]] },
    { unavailable: 1 },
  ]) {
    rpc.mockReturnValueOnce(answer([{ ...series, ...patch }]));
    await expect(festivals(host, new AbortController().signal, opening.id)).rejects.toThrow();
  }
  rpc.mockReturnValueOnce(answer(null, { code: 'P0001' }));
  await expect(saveFestival(series, 'save')).rejects.toBeInstanceOf(FestivalRefusal);
  expect(from).not.toHaveBeenCalled();
});
it('keeps event cards, qualifiers and all-month standings with a real results archive and a tied trophy', async () => {
  const qualifier = { ...opening, name: 'Seat Qualifier', id: id(30), satellite_target: main.id };
  const cards = answer([main, opening]);
  rpc.mockReturnValue(answer([series]));
  from
    .mockReturnValueOnce(cards)
    .mockReturnValueOnce(
      answer([winner, { ...winner, user_id: id(32), username: 'Jill', tournament_id: main.id }])
    )
    .mockReturnValueOnce(answer([qualifier]));
  const navigate = vi.fn();
  const view = render(
    <SeriesPanel tournament={panelTournament} currentUserId={viewer} onOpenEvent={navigate} />
  );
  const toggle = await screen.findByText('Festival Schedule & Results');
  expect(from).not.toHaveBeenCalled();
  fireEvent.click(toggle);
  await screen.findByText('Club Members Only');
  expect(cards.in).toHaveBeenCalledWith('id', [opening.id, main.id]);
  expect(cards.eq).not.toHaveBeenCalledWith('schedule_id', expect.anything());
  expect(screen.queryByText('Next Month')).toBeNull();
  expect(screen.getByText('Series Champions · Jack · Jill')).toBeVisible();
  expect(screen.getByText('Results Archive')).toBeVisible();
  expect(screen.getByText(/Winter Cup/)).toBeVisible();
  expect(
    Array.from(view.container.querySelectorAll('[data-theme]')).map((e) =>
      e.getAttribute('data-theme')
    )
  ).toEqual(['champion', 'nightly', 'major']);
  expect(screen.getByRole('button', { name: /#1 · Opening Night/ })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: /#2 · Main Event/ }));
  fireEvent.click(screen.getByRole('button', { name: /Qualifier · Seat Qualifier/ }));
  fireEvent.click(screen.getByRole('button', { name: /Main Event · Jill/ }));
  expect(navigate.mock.calls).toEqual([[main.id], [qualifier.id], [main.id]]);
  view.rerender(<SeriesPanel tournament={panelTournament} currentUserId={undefined} />);
  expect(screen.queryByText(/Winter Cup/)).toBeNull();
});
it('rejects a later private row and rechecks a withdrawn festival before displaying results', async () => {
  const load = () => readSeries(scope, new Date(), new Date(), 0, new AbortController().signal);
  rpc
    .mockReturnValueOnce(answer([series]))
    .mockReturnValueOnce(answer([series]))
    .mockReturnValueOnce(answer([]));
  from.mockReturnValueOnce(answer([opening, { ...main, is_private: true }]));
  await expect(load()).rejects.toThrow('Festival Changed');
  expect(from).toHaveBeenCalledTimes(1);
  from
    .mockReturnValueOnce(answer([opening, main]))
    .mockReturnValueOnce(answer([winner]))
    .mockReturnValueOnce(answer([]));
  await expect(load()).rejects.toThrow('Festival Changed');
  expect(rpc).toHaveBeenCalledTimes(3);
});
it('preserves monthly access when no festival is published and never reads private membership', async () => {
  rpc.mockReturnValue(answer([]));
  const view = render(
    <SeriesPanel tournament={{ ...panelTournament, is_private: true }} currentUserId={viewer} />
  );
  expect(rpc).not.toHaveBeenCalled();
  view.rerender(
    <SeriesPanel
      tournament={main as unknown as TournamentTabProps['tournament']}
      currentUserId={viewer}
    />
  );
  await waitFor(() => expect(rpc).toHaveBeenCalledTimes(1));
  expect(screen.getByText('Series Schedule & Results')).toBeVisible();
  expect(screen.queryByText('Festival Schedule & Results')).toBeNull();
});

it('numbers a later page in publication order and keeps wins from all pages and months', async () => {
  const cards = Array.from({ length: 26 }, (_, i) => ({
    ...main,
    id: id(i + 100),
    name: 'Event ' + (i + 1),
    start_time: new Date(2027, i, 15).toISOString(),
  }));
  const all = {
    ...series,
    events: cards.map((e) => ({ id: e.id, name: e.name, start: e.start_time })),
  };
  const wins = cards.map((e) => ({ ...winner, tournament_id: e.id }));
  rpc.mockReturnValue(answer([all]));
  from
    .mockReturnValueOnce(answer(cards.slice(0, 24).reverse()))
    .mockReturnValueOnce(answer(cards.slice(24).reverse()))
    .mockReturnValueOnce(answer(wins.slice(0, 24)))
    .mockReturnValueOnce(answer([]))
    .mockReturnValueOnce(answer(wins.slice(24)));
  const page = await readSeries(
    { ...scope, festivalEvent: cards[24].id },
    new Date(),
    new Date(),
    1,
    new AbortController().signal
  );
  expect(page.events.map((e) => e.name)).toEqual(['Event 25', 'Event 26']);
  expect(page.results?.standings[0]).toEqual({ label: 'Jack', wins: 26, podiums: 26 });
  expect(page.more).toBe(false);
  expect(page.closed).toBe(true);
});
