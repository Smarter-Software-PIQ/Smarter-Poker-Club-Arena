// @vitest-environment happy-dom
import { spawnSync } from 'node:child_process';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

const CLUB = 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4';
const db = vi.hoisted(() => ({
  rows: { club_members: [{ role: 'owner' }] } as Record<string, unknown[]>,
  count: 3,
}));
vi.mock('../src/lib/supabase', () => {
  // Every filter returns the same query; awaiting it gives that table's rows.
  const query = (table: string): unknown => {
    const rows = () => db.rows[table] ?? [];
    const one = async () => ({ data: rows()[0] ?? null, error: null });
    const self: unknown = new Proxy(
      {},
      {
        get: (_target, key) => {
          if (key === 'then')
            return (ok: (v: unknown) => unknown) =>
              Promise.resolve({ data: rows(), count: db.count, error: null }).then(ok);
          return key === 'maybeSingle' || key === 'single' ? one : () => self;
        },
      }
    );
    return self;
  };
  const channel = { on: () => channel, subscribe: () => channel, unsubscribe: () => {} };
  const supabase = {
    from: query,
    rpc: async (name: string) =>
      name === 'ca_club_dashboard_stats'
        ? {
            data: {
              total_members: 533,
              seated_now: 6,
              raked_hands_week: 39119,
              daily_series: Array.from({ length: 14 }, (_, i) => ({
                d: `2026-12-${String(i + 12).padStart(2, '0')}`,
                rake: i < 7 ? 10 : 100,
                tournament_fees: 0,
              })),
            },
            error: null,
          }
        : { data: [], error: null },
    channel: () => channel,
    removeChannel: () => {},
    auth: {
      getUser: async () => ({ data: { user: { id: 'u' } }, error: null }),
      getSession: async () => ({ data: { session: null }, error: null }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
    },
  };
  return { supabase, default: supabase };
});
vi.mock('../src/hooks/useAuthUser', () => ({
  useAuthUser: () => ({ user: { id: 'u' }, loading: false }),
}));
vi.mock('../src/utils/clubIdResolver', async (real) => ({
  ...(await real<object>()),
  resolveClubUUID: async () => CLUB,
}));
import AdminDashboardPage from '../src/pages/AdminDashboardPage';

const Where = () => <output>{useLocation().pathname + useLocation().search}</output>;
const open = async (tab?: string) => {
  render(
    <MemoryRouter initialEntries={[`/admin?club=${CLUB}&clubId=${CLUB}`]}>
      <Routes>
        <Route path="/admin" element={<AdminDashboardPage />} />
        <Route path="*" element={<Where />} />
      </Routes>
    </MemoryRouter>
  );
  if (tab) fireEvent.click(await screen.findByRole('tab', { name: tab }));
};

describe('the Admin Dashboard on screen', () => {
  afterEach(cleanup);

  it('shows this week, the week before and the live tables', async () => {
    await open();
    expect(await screen.findByText(/^700 In 7 Days/)).toBeTruthy();
    expect(screen.getByText('The 7 Days Before').nextSibling?.textContent).toBe('70');
    expect(screen.getByText(/^3 Open Now/)).toBeTruthy();
    expect(screen.getByText('Live Tables (15%)')).toBeTruthy();
  });

  // The Settings and Branding tabs saved "Require KYC For Cashouts", GPS, IP and
  // emulator checks, observers, colours and a welcome text that nothing read.
  it('offers no switch that does nothing, and opens the settings that work', async () => {
    await open();
    await screen.findByText(/^700 In 7 Days/);
    expect(screen.queryByRole('tab', { name: /Branding|Settings/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Club Settings' }));
    expect((await screen.findByRole('status')).textContent).toBe(`/clubs/${CLUB}/settings`);
    const src = (key: string) =>
      spawnSync('grep', ['-rlw', key, 'src/pages', 'src/components'], { encoding: 'utf8' }).stdout;
    for (const key of ['require_kyc', 'gps_verification', 'emulator_detection', 'auto_cashout'])
      expect(src(key)).toBe('');
  });

  it('opens a saved tournament in its builder', async () => {
    db.rows.table_templates = [
      { id: 't1', name: 'Sunday', game_type: 'PLO4', game_mode: 'mtt', config: { maxPlayers: 8 } },
    ];
    await open('Templates');
    expect(await screen.findByText('PLO4 • MTT • 8 Seats')).toBeTruthy();
    fireEvent.click(screen.getByText('Open In Builder'));
    expect((await screen.findByRole('status')).textContent).toBe(
      `/clubs/${CLUB}/create-table/plo4?template=t1&mode=mtt`
    );
  });
});
