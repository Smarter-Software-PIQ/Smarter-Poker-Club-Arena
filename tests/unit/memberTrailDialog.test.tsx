/**
 * The Activity Trail dialog (2027-01-01): one read when it opens, rows newest
 * first with the time, the page and how long the member stayed; the empty
 * state; "could not tell" with a Try Again; and a club that hides locations.
 * It wears the console on the shared modal and draws no chrome of its own.
 */
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ read: vi.fn(), report: vi.fn() }));
vi.mock('../../src/lib/memberLocationTrail', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/lib/memberLocationTrail')>()),
  readMemberLocationTrail: h.read,
}));
vi.mock('../../src/lib/supabase', () => ({ supabase: { rpc: vi.fn() } }));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: h.report }));

import MemberTrailDialog from '../../src/components/club/MemberTrailDialog';

const NOW = Date.now();
const trailRow = (page: string, minutesAgo: number, seconds: number | null, extra = {}) => ({
  area: 'Club Arena',
  page,
  detail: null,
  tableId: null,
  tableName: null,
  at: NOW - minutesAgo * 60_000,
  seconds,
  ...extra,
});

beforeEach(() => {
  h.read.mockReset();
  h.report.mockReset();
});
afterEach(cleanup);

async function open(online = true) {
  const onClose = vi.fn();
  render(
    <MemberTrailDialog
      clubId="club-1"
      userId="user-1"
      name="JoeMama"
      online={online}
      onClose={onClose}
    />
  );
  await act(async () => {});
  return onClose;
}

it('lists where the member has been, newest first, with how long they stayed', async () => {
  h.read.mockResolvedValue({
    showLocations: true,
    rows: [
      trailRow('Lobby', 1, null),
      trailRow('Cashier', 6, 300),
      trailRow('Watching A Table', 19, 780, { tableId: 't-2', tableName: 'PLO Madness' }),
    ],
  });
  await open();
  expect(h.read).toHaveBeenCalledTimes(1);
  expect(h.read).toHaveBeenCalledWith('club-1', 'user-1');
  const dialog = screen.getByRole('dialog', { name: 'Activity Trail, JoeMama' });
  const rows = within(
    within(dialog).getByRole('list', { name: 'Pages JoeMama Visited, Newest First' })
  ).getAllByRole('listitem');
  expect(rows.map((item) => item.querySelector('.member-trail__where')?.textContent)).toEqual([
    'Club Arena \u00b7 Lobby',
    'Club Arena \u00b7 Cashier',
    'Watching PLO Madness',
  ]);
  expect(rows.map((item) => item.querySelector('.member-trail__stay')?.textContent)).toEqual([
    'Here Now',
    '5m',
    '13m',
  ]);
  expect(rows[0].querySelector('time')).toHaveAttribute('datetime');
});

it("calls an offline member's newest row their last page", async () => {
  h.read.mockResolvedValue({ showLocations: true, rows: [trailRow('Lobby', 90, null)] });
  await open(false);
  expect(document.querySelector('.member-trail__stay')).toHaveTextContent('Last Page');
});

it('says so when nothing was recorded', async () => {
  h.read.mockResolvedValue({ showLocations: true, rows: [] });
  await open();
  expect(screen.getByRole('status')).toHaveTextContent('No Pages Recorded In The Last 24 Hours');
  expect(screen.queryByRole('list')).toBeNull();
});

it('never shows a failed read as an empty trail, and asks again on Try Again', async () => {
  h.read.mockRejectedValueOnce(new Error('timeout'));
  await open();
  expect(screen.getByRole('alert')).toHaveTextContent('The Trail Could Not Be Loaded');
  expect(screen.queryByText('No Pages Recorded In The Last 24 Hours')).toBeNull();
  expect(h.report).toHaveBeenCalledTimes(1);
  h.read.mockResolvedValue({ showLocations: true, rows: [trailRow('Lobby', 1, null)] });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Try Again' }));
  });
  expect(h.read).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole('alert')).toBeNull();
  expect(document.querySelector('.member-trail__where')).toHaveTextContent(
    'Club Arena \u00b7 Lobby'
  );
});

it('prints no rows for a club that hides locations', async () => {
  h.read.mockResolvedValue({ showLocations: false, rows: [trailRow('Lobby', 1, null)] });
  await open();
  expect(screen.getByRole('status')).toHaveTextContent('This Club Does Not Show Where Members Are');
  expect(screen.queryByRole('list')).toBeNull();
});

it('closes from the console X and from the Close plate', async () => {
  h.read.mockResolvedValue({ showLocations: true, rows: [] });
  const onClose = await open();
  // The console's X and the Close plate: both close, and neither does more.
  const closers = screen.getAllByRole('button', { name: 'Close' });
  expect(closers).toHaveLength(2);
  for (const closer of closers) fireEvent.click(closer);
  expect(onClose).toHaveBeenCalledTimes(2);
});

it('wears the console on the shared modal and never reads what kind of account it is', () => {
  const read = (path: string) => readFileSync(resolve(__dirname, '../..', path), 'utf8');
  const dialog = read('src/components/club/MemberTrailDialog.tsx');
  expect(dialog).toContain("import Modal from '../common/Modal';");
  expect(dialog).toContain("import { SpadeConsole } from '../console/SpadeConsole';");
  for (const file of [
    dialog,
    read('src/lib/memberLocationTrail.ts'),
    read('src/lib/memberTrailView.ts'),
    read('src/components/club/MemberTrailDialog.css'),
  ]) {
    expect(file).not.toMatch(/is_horse|isHorse/);
    expect(file).not.toMatch(/:hover/);
  }
});
