/**
 * Where Sessions End on the Club Data page (2027-01-01): two readouts and a
 * ledger of pages over 24 hours, 7 days or 30 days. It opens on 24 hours and
 * prints nothing unless that answer holds sessions or pages.
 */
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ read: vi.fn(), report: vi.fn() }));
vi.mock('../../src/lib/clubDropoffReport', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/lib/clubDropoffReport')>()),
  readClubDropoffReport: h.read,
}));
vi.mock('../../src/lib/supabase', () => ({ supabase: { rpc: vi.fn() } }));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: h.report }));

import ClubDropoffCase from '../../src/components/club/ClubDropoffCase';
import {
  DROPOFF_DAYS,
  countedSince,
  dropoffHasContent,
  sharePercent,
} from '../../src/lib/clubDropoffView';

const page = (name: string, visits: number, endedHere: number, share: number) => ({
  area: 'Club Arena',
  page: name,
  visits,
  endedHere,
  share,
});
const answer = (pages = [page('Lobby', 412, 66, 0.306), page('Cashier', 118, 41, 0.19)]) => ({
  showLocations: true,
  days: 1,
  historyHours: 720,
  since: null as string | null,
  sessions: 216,
  pages,
});

beforeEach(() => {
  h.read.mockReset();
  h.report.mockReset();
});
afterEach(cleanup);
const open = async () => {
  const view = render(<ClubDropoffCase clubId="club-1" />);
  await act(async () => {});
  return view;
};

it('prints the readouts and a ledger row per page, for the last 24 hours', async () => {
  h.read.mockResolvedValue(answer());
  await open();
  expect(h.read).toHaveBeenCalledTimes(1);
  expect(h.read).toHaveBeenCalledWith('club-1', 1);
  expect(DROPOFF_DAYS).toBe(1);
  const section = screen.getByRole('region', { name: 'Where Sessions End' });
  expect(within(section).getByRole('heading', { level: 2 })).toHaveTextContent(
    'Where Sessions EndLast 24 Hours'
  );
  const meters = [...section.querySelectorAll('.arena-meter')].map((tile) => tile.textContent);
  expect(meters).toEqual(['Sessions216', 'Pages Seen530']);
  const rows = within(
    within(section).getByRole('list', { name: 'Pages Where Sessions Ended' })
  ).getAllByRole('listitem');
  expect(rows.map((row) => row.textContent)).toEqual([
    'Club Arena \u00b7 LobbyVisits412Ended Here66Share30.6%',
    'Club Arena \u00b7 CashierVisits118Ended Here41Share19.0%',
  ]);
  for (const row of rows) expect(row).toHaveClass('arena-ledger-row');
  const windows = within(within(section).getByRole('group', { name: 'Sessions Window' }));
  expect(windows.getAllByRole('button').map((key) => key.textContent)).toEqual([
    '24 Hours',
    '7 Days',
    '30 Days',
  ]);
  expect(windows.getByRole('button', { name: '24 Hours' })).toHaveAttribute('aria-pressed', 'true');
});

it('asks for the window chosen, keeps the last figures until it answers, and survives a failure', async () => {
  h.read.mockResolvedValue(answer());
  await open();
  let settle!: (value: unknown) => void;
  h.read.mockReturnValue(new Promise((done) => (settle = done)));
  fireEvent.click(screen.getByRole('button', { name: '30 Days' }));
  expect(h.read).toHaveBeenLastCalledWith('club-1', 30);
  const section = screen.getByRole('region', { name: 'Where Sessions End' });
  expect(section).toHaveAttribute('aria-busy', 'true');
  // The title names the figures on screen, never the ones still on their way.
  expect(within(section).getByRole('heading', { level: 2 })).toHaveTextContent('Last 24 Hours');
  const began = new Date(Date.now() - 86_400_000).toISOString();
  await act(async () => settle({ ...answer([]), days: 30, since: began, sessions: 0 }));
  expect(within(section).getByText(/^Counted Since /)).toBeVisible();
  // An empty window keeps the section and its switch.
  expect(within(section).getByRole('heading', { level: 2 })).toHaveTextContent('Last 30 Days');
  expect(section).not.toHaveAttribute('aria-busy');
  h.read.mockRejectedValue(new Error('timeout'));
  fireEvent.click(screen.getByRole('button', { name: '7 Days' }));
  await act(async () => {});
  expect(screen.getByRole('alert')).toHaveTextContent('That Window Could Not Be Loaded');
  expect(within(section).getByRole('heading', { level: 2 })).toHaveTextContent('Last 30 Days');
});

it('says when counting began only while that is later than the window', () => {
  const now = Date.parse('2027-01-05T18:00:00Z');
  const since = '2027-01-01T16:00:00+00:00';
  expect(countedSince({ ...answer(), days: 7, since }, now)).toBe('Counted Since Jan 1, 2027');
  expect(countedSince({ ...answer(), days: 1, since: '2027-01-04T18:00:00Z' }, now)).toBeNull();
  expect(countedSince({ ...answer(), days: 1, since: null }, now)).toBeNull();
});

it('prints nothing for a club that hides locations, an empty answer or a failed read', async () => {
  for (const empty of [
    { ...answer(), showLocations: false },
    { ...answer([]), sessions: 0 },
  ]) {
    h.read.mockResolvedValue(empty);
    const view = await open();
    expect(view.container).toBeEmptyDOMElement();
    view.unmount();
  }
  h.read.mockRejectedValue(new Error('timeout'));
  const view = await open();
  expect(view.container).toBeEmptyDOMElement();
  expect(h.report).toHaveBeenCalledTimes(1);
});

it('lists eight pages and opens the rest from one key', async () => {
  h.read.mockResolvedValue(
    answer(Array.from({ length: 11 }, (_, i) => page(`Page ${i + 1}`, 20 - i, 11 - i, 0.05)))
  );
  await open();
  expect(screen.getAllByRole('listitem')).toHaveLength(8);
  const more = screen.getByRole('button', { name: 'Show All 11 Pages' });
  expect(more).toHaveAttribute('aria-expanded', 'false');
  fireEvent.click(more);
  expect(screen.getAllByRole('listitem')).toHaveLength(11);
  expect(screen.getByRole('button', { name: 'Show Fewer Pages' })).toHaveAttribute(
    'aria-expanded',
    'true'
  );
});

it('prints a share to one decimal and knows an answer with nothing in it', () => {
  expect(sharePercent(0.184)).toBe('18.4%');
  expect(sharePercent(1)).toBe('100.0%');
  expect(sharePercent(0)).toBe('0.0%');
  expect(dropoffHasContent(answer())).toBe(true);
  expect(dropoffHasContent({ ...answer([]), sessions: 0 })).toBe(false);
  expect(dropoffHasContent({ ...answer(), showLocations: false })).toBe(false);
});

it('is asked only in the whole-club view, and dressed only inside the arena workspace', () => {
  const read = (path: string) => readFileSync(resolve(__dirname, '../..', path), 'utf8');
  const dataPage = read('src/pages/club/ClubDataSimplePage.tsx');
  expect(dataPage).toMatch(
    /setDropoffClub\(\s*visibleSnapshot\.scope === 'club' && visibleSnapshot\.reporting_scope !== 'union'\s*\? clubUuid\s*: null\s*\)/
  );
  expect(dataPage).toMatch(
    /\{dropoffClub && dropoffClub === clubUuid && userId && \(\s*<ClubDropoffCase clubId=\{dropoffClub\} \/>\s*\)\}/
  );
  const sheet = read('src/components/club/ClubDropoffCase.css');
  const selectors = sheet
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('}')
    .map((rule) => rule.split('{')[0].trim())
    .filter((selector) => selector && !selector.startsWith('@'));
  expect(selectors.length).toBeGreaterThan(8);
  for (const selector of selectors)
    for (const part of selector.split(',')) expect(part.trim()).toMatch(/^\.arena-workspace /);
  expect(sheet).not.toMatch(/:hover|SpadeConsole|sc-plate/);
  const component = read('src/components/club/ClubDropoffCase.tsx');
  expect(component).not.toMatch(/is_horse|isHorse|SpadeConsole/);
});

describe('sharePercent', () => {
  it('prints the share the database answered, never one tenth lower', async () => {
    const { sharePercent } = await import('../../src/lib/clubDropoffView');
    expect(sharePercent(0.306)).toBe('30.6%');
    expect(sharePercent(0.429)).toBe('42.9%');
    expect(sharePercent(0.07)).toBe('7.0%');
    expect(sharePercent(1)).toBe('100.0%');
    expect(sharePercent(0)).toBe('0.0%');
  });
});
