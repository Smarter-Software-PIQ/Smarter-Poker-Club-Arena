import { act, cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

const KINGS = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const io = vi.hoisted(() => ({ user: { id: 'player-1' }, periodReads: 0 }));
const row = (club: string, earned: number) => ({
  id: club,
  user_id: 'player-1',
  club_id: club,
  period_start: '2026-12-14',
  period_end: '2026-12-20',
  rake_generated: earned * 10,
  rakeback_rate: 0.1,
  rakeback_earned: earned,
  status: 'paid',
});
vi.mock('../src/lib/supabase', () => ({
  supabase: {
    from: (table: string) => {
      const filters: ((r: Record<string, unknown>) => boolean)[] = [];
      const rows: Record<string, unknown>[] =
        table === 'clubs'
          ? [{ id: KINGS, slug: 'the-kings' }]
          : table === 'rakeback_periods'
            ? [row(KINGS, 20), row(OTHER, 500)]
            : [];
      const read = () => ({
        data: rows.filter((r) => filters.every((f) => f(r))),
        error: null,
      });
      const q: Record<string, unknown> = {};
      for (const name of ['select', 'order', 'gt', 'lt', 'not', 'abortSignal', 'is'])
        q[name] = () => q;
      q.eq = (column: string, value: unknown) => {
        filters.push((r) => r[column] === value);
        return q;
      };
      q.limit = async () => {
        if (table === 'rakeback_periods') io.periodReads += 1;
        return read();
      };
      q.maybeSingle = async () => ({ data: read().data[0] ?? null, error: null });
      return q;
    },
  },
}));
vi.mock('../src/hooks/useAuthUser', () => ({ useAuthUser: () => ({ user: io.user }) }));
vi.mock('../src/hooks/useVisibilityRefresh', () => ({ useVisibilityRefresh: () => undefined }));
vi.mock('../src/components/common/Toast', () => ({ useToast: () => ({ error: vi.fn() }) }));
vi.mock('../src/utils/errorReporter', () => ({ reportError: vi.fn() }));
vi.mock('../src/core/MasterBus', () => ({
  masterBus: { subscribeDebounced: () => () => undefined },
}));
vi.mock('recharts', () => {
  const none = () => null;
  return {
    ResponsiveContainer: none,
    BarChart: none,
    Bar: none,
    XAxis: none,
    YAxis: none,
    Tooltip: none,
    CartesianGrid: none,
  };
});

import RakebackPage from '../src/pages/RakebackPage';

const open = async (search: string) => {
  io.periodReads = 0;
  let view!: ReturnType<typeof render>;
  await act(async () => {
    view = render(
      <MemoryRouter initialEntries={['/rakeback' + search]}>
        <RakebackPage />
      </MemoryRouter>
    );
  });
  return view.container;
};
const total = (page: HTMLElement) => page.querySelector('.rb-feature strong')?.textContent;

afterEach(cleanup);

describe('rakeback opened from a club shows that club', () => {
  it.each([KINGS, 'the-kings'])('counts only the club named by %s', async (club) => {
    const page = await open('?club=' + club);
    expect(page.querySelectorAll('.period-row')).toHaveLength(1);
    expect(total(page)).toBe('20');
    expect(screen.getByText('This Club')).toBeVisible();
  });

  it('counts every club, and says so, when none is named', async () => {
    const page = await open('');
    expect(page.querySelectorAll('.period-row')).toHaveLength(2);
    expect(total(page)).toBe('520');
    expect(screen.getByText('All Clubs')).toBeVisible();
  });

  it('never widens to every club when the named one cannot be found', async () => {
    const page = await open('?club=no-such-club');
    expect(io.periodReads).toBe(0);
    expect(page.querySelectorAll('.period-row')).toHaveLength(0);
    expect(screen.getByText(/Rakeback Data Could Not Be Refreshed/)).toBeVisible();
  });
});
