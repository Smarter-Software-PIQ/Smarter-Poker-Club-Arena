/**
 * Live Tournament Health (owner order, 2026-12-30): the owner's one screen for whether every
 * running tournament is dealing. The database function is a stand-in here (supabase.rpc is mocked
 * in tests/setup.ts); tests/the-owner-reads-live-tournament-health.law.test.ts proves the real one.
 */
import { readFileSync } from 'node:fs';
import { act, cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { supabase } from '../../src/lib/supabase';
import TournamentHealthPage from '../../src/pages/admin/TournamentHealthPage';
import {
  HEALTH_FUNCTION,
  HEALTH_REFRESH_MS,
  chicagoTime,
  minutesSince,
  readTournamentHealth,
} from '../../src/services/tournamentLiveHealthService';

const rpc = vi.mocked(supabase.rpc);
const originalRpc = rpc.getMockImplementation();

/** The Nightly 35K as it read at 21:00 Chicago on December 30, and a healthy satellite. */
const READ_AT = '2026-12-31T03:00:00Z';
const nightly = {
  tournament_id: '8dc7e413-de2f-40fe-be2b-8e819e709e5a',
  tournament_name: 'Nightly 35K (NLH)',
  club_name: 'Midway Union',
  tables_total: 89,
  tables_dealing: 0,
  last_hand_at: '2026-12-31T02:56:12Z',
  players_left: 620,
  current_level: 14,
  level_started_at: '2026-12-31T02:48:51Z',
  last_knockout_at: '2026-12-31T02:56:10Z',
  unranked_busted: 49,
  oldest_unranked_minutes: 12.4,
  health: 'frozen',
  health_reason: 'No Table Has Dealt A Hand For 3.8 Minutes',
  window_seconds: 90,
  read_at: READ_AT,
};
const satellite = {
  ...nightly,
  tournament_id: '0db6d1c2-0a3c-46b5-a641-a8e60844253c',
  tournament_name: 'Satellite Into Nightly 35K (NLH)',
  tables_total: 5,
  tables_dealing: 5,
  last_hand_at: '2026-12-31T02:59:58Z',
  players_left: 37,
  current_level: 1,
  last_knockout_at: null,
  unranked_busted: 0,
  oldest_unranked_minutes: null,
  health: 'healthy',
  health_reason: 'Dealing Normally',
};

let answers: Array<{ data: unknown; error: unknown } | Promise<{ data: unknown; error: unknown }>>;
const healthCalls = () => rpc.mock.calls.filter(([name]) => name === HEALTH_FUNCTION);
const open = async () => {
  render(
    <MemoryRouter>
      <TournamentHealthPage />
    </MemoryRouter>
  );
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
};
const pass = async (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

beforeEach(() => {
  vi.useFakeTimers();
  answers = [];
  rpc.mockClear();
  rpc.mockImplementation(((name: string, ...rest: unknown[]) => {
    if (name === HEALTH_FUNCTION) {
      return answers.length > 1 ? answers.shift() : answers[0];
    }
    return (originalRpc as (...args: unknown[]) => unknown)?.(name, ...rest);
  }) as never);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  if (originalRpc) rpc.mockImplementation(originalRpc);
  Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
});

describe('live tournament health', () => {
  it('shows a frozen event in red with its reason, and every figure the owner asked for', async () => {
    answers = [{ data: [nightly, satellite], error: null }];
    await open();
    const frozen = screen.getByTestId(`tournament-health-${nightly.tournament_id}`);
    expect(frozen.getAttribute('data-health')).toBe('frozen');
    const verdict = frozen.querySelector('.tournament-health__verdict') as HTMLElement;
    expect(verdict.getAttribute('role')).toBe('alert');
    expect(verdict.textContent).toBe('FrozenNo Table Has Dealt A Hand For 3.8 Minutes');
    const said = frozen.textContent ?? '';
    expect(said).toContain('Tables Dealing (90 Sec)0 Of 89');
    expect(said).toContain('Last Hand 8:56:12 PM');
    expect(said).toContain('Players Left620');
    // The stored level counts from zero; players read level 15.
    expect(said).toContain('Level15Since 8:48:51 PM');
    expect(said).toContain('Last Knockout3 Min Ago');
    expect(said).toContain('Busted, Not Ranked49Oldest 12 Min');
    expect(frozen.querySelector('[data-tone="danger"]')).not.toBeNull();

    const fine = screen.getByTestId(`tournament-health-${satellite.tournament_id}`);
    expect(fine.getAttribute('data-health')).toBe('healthy');
    expect(fine.querySelector('.tournament-health__verdict')?.getAttribute('role')).toBeNull();
    expect(fine.querySelector('[data-tone="danger"]')).toBeNull();
    expect(fine.textContent).toContain('Last KnockoutNone Yet');

    expect(screen.getByText('1 Tournament Looks Frozen')).toBeTruthy();
    expect(screen.getByTestId('tournament-health-read-at').textContent).toBe(
      'Read 9:00:00 PM Chicago Time'
    );
    expect(document.querySelector('.tournament-health')?.getAttribute('data-frozen')).toBe('true');
  });

  it('asks the database once per refresh, every 15 seconds, and never twice at once', async () => {
    answers = [{ data: [satellite], error: null }];
    await open();
    expect(HEALTH_REFRESH_MS).toBe(15_000);
    expect(healthCalls()).toHaveLength(1);
    // One call with no arguments: one read returns every event.
    expect(healthCalls()[0]).toEqual([HEALTH_FUNCTION]);
    await pass(HEALTH_REFRESH_MS - 1);
    expect(healthCalls()).toHaveLength(1);
    await pass(1);
    expect(healthCalls()).toHaveLength(2);

    // A read that has not answered is not joined by another.
    let answer: (value: { data: unknown; error: unknown }) => void = () => {};
    answers = [new Promise((resolve) => (answer = resolve))];
    await pass(HEALTH_REFRESH_MS);
    expect(healthCalls()).toHaveLength(3);
    await pass(HEALTH_REFRESH_MS * 3);
    expect(healthCalls()).toHaveLength(3);
    answers = [{ data: [satellite], error: null }];
    await act(async () => {
      answer({ data: [nightly], error: null });
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.getByTestId(`tournament-health-${nightly.tournament_id}`)).toBeTruthy();
    await pass(HEALTH_REFRESH_MS);
    expect(healthCalls()).toHaveLength(4);
  });

  it('does not read while the tab is hidden, and reads at once when it is shown again', async () => {
    answers = [{ data: [satellite], error: null }];
    await open();
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    await pass(HEALTH_REFRESH_MS * 4);
    expect(healthCalls()).toHaveLength(1);
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(healthCalls()).toHaveLength(2);
  });

  it('keeps the last reading and says it is old when a refresh fails', async () => {
    answers = [
      { data: [nightly], error: null },
      { data: null, error: { message: 'upstream timeout' } },
    ];
    await open();
    await pass(HEALTH_REFRESH_MS);
    expect(screen.getByTestId(`tournament-health-${nightly.tournament_id}`)).toBeTruthy();
    expect(document.querySelector('.tournament-health__stale')?.getAttribute('role')).toBe('alert');
    expect(document.querySelector('.tournament-health__stale')?.textContent).toBe(
      'The Health Read Did Not Answer. Trying Again. Showing The Reading From 9:00:00 PM.'
    );
    // The database's own error text is never printed.
    expect(document.body.textContent).not.toContain('upstream timeout');
  });

  it('says so when the first read fails, and when nothing is running', async () => {
    answers = [{ data: null, error: { message: 'boom' } }];
    await open();
    expect(screen.getByText('Could Not Read Tournament Health')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Try Again' })).toBeTruthy();
    cleanup();
    answers = [{ data: [], error: null }];
    await open();
    expect(screen.getAllByText('No Tournament Is Running').length).toBeGreaterThan(0);
    expect(
      screen.getByText('Running Tournaments In Clubs You Own Or Administer Appear Here.')
    ).toBeTruthy();
  });

  it('never prints an answer it cannot read as healthy', () => {
    expect(readTournamentHealth({ ...nightly, health: 'fine' }).health).toBe('frozen');
    expect(readTournamentHealth({}).health).toBe('frozen');
    expect(readTournamentHealth(satellite)).toMatchObject({ health: 'healthy', level: 2 });
    expect(chicagoTime('2026-12-31T03:08:51Z')).toBe('9:08:51 PM');
    expect(chicagoTime(null)).toBe('Not Yet');
    expect(minutesSince('2026-12-31T02:20:00Z', READ_AT)).toBe(40);
    expect(minutesSince(null, READ_AT)).toBeNull();
  });

  it('is routed behind sign-in, listed for staff and declared to the schema contract', () => {
    const app = readFileSync('src/App.tsx', 'utf8');
    const route = app.slice(
      app.indexOf('path="tournament-health"'),
      app.indexOf('path="rabbit-hunt-desk"')
    );
    expect(route).toMatch(
      /<AuthGuard>\s*<PageErrorBoundary pageName="Tournament Health">\s*<TournamentHealthPage \/>/
    );
    expect(readFileSync('src/config/clubArenaNavigation.ts', 'utf8')).toContain(
      "path: '/tournament-health',"
    );
    expect(
      JSON.parse(readFileSync('scripts/ci/schema-manifest.d/tournament-live-health.json', 'utf8'))
        .functions
    ).toEqual([HEALTH_FUNCTION]);
    const page = readFileSync('src/pages/admin/TournamentHealthPage.tsx', 'utf8');
    // The page has one door to the database and it writes nothing.
    expect(page.match(/fetchTournamentHealth\(/g)).toHaveLength(1);
    expect(page).not.toMatch(/supabase|\.from\(|\.rpc\(/);
    expect(page).not.toContain('\u2014');
  });
});
