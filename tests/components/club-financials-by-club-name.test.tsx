/**
 * FINANCIALS OPENED BY CLUB NAME (2026-12-18). /clubs/deep-stack-society-11192/financials
 * handed the route slug to fn_club_monthly_pnl(uuid), so Postgres refused it
 * with 22P02 and the owner read "Monthly P&L Unavailable": 49 refusals in one
 * day, every one of them this call. The real section and the real club name
 * lookup run here against a database that refuses a name the same way.
 */
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const CLUB_ID = '11111111-1111-4111-8111-111111111111';
const CLUB_SLUG = 'deep-stack-society-11192';
const OWNER_ID = '22222222-2222-4222-8222-222222222222';

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

const m = vi.hoisted(() => ({
  rpc: vi.fn(),
  dashboardProps: vi.fn(),
  rakeProps: vi.fn(),
  navigate: vi.fn(),
  reportError: vi.fn(),
  isMounted: { current: true },
  clubOwnerId: '22222222-2222-4222-8222-222222222222',
  memberRole: 'owner',
}));

function weekRange() {
  const endDate = new Date();
  const end = endDate.toISOString().slice(0, 10);
  const startDate = new Date(endDate);
  startDate.setUTCDate(startDate.getUTCDate() - 6);
  return { start: startDate.toISOString().slice(0, 10), end };
}

function financialPayload() {
  const { start, end } = weekRange();
  const startMs = Date.parse(`${start}T00:00:00Z`);
  return {
    contract: 'ca_club_financials.v2',
    contract_version: 2,
    club_id: CLUB_ID,
    requested_start: start,
    requested_end: end,
    range: { start, end, days: 7, first_day: start, series_from: start },
    union_id: null,
    totals: {
      raked_hands: 70,
      gross_rake: 700,
      bbj_drop: 0,
      net_rake: 700,
      pot_volume: 7_000,
      tournament_fees: 0,
      rakeback_paid: 0,
      rakeback_rows: 0,
      agent_commissions: 0,
      union_fee: 0,
      union_statements: 0,
      union_squareup: 0,
      net_revenue: 700,
    },
    daily: Array.from({ length: 7 }, (_, index) => ({
      d: new Date(startMs + index * 86_400_000).toISOString().slice(0, 10),
      raked_hands: 10,
      gross_rake: 100,
      bbj_drop: 0,
      pot_volume: 1_000,
      tournament_fees: 0,
      rakeback_paid: 0,
      agent_commissions: 0,
      union_fee: 0,
    })),
    by_table: [],
    recent: [],
    data_updated_at: null,
    club_table_daily_updated_at: null,
    generated_at: new Date().toISOString(),
  };
}

vi.mock('../../src/lib/supabase', () => {
  class Query {
    constructor(private table: string) {}
    select() {
      return this;
    }
    eq() {
      return this;
    }
    maybeSingle() {
      if (this.table === 'clubs') {
        return Promise.resolve({ data: { id: CLUB_ID, owner_id: m.clubOwnerId }, error: null });
      }
      return Promise.resolve({ data: { role: m.memberRole }, error: null });
    }
  }
  return {
    supabase: {
      from: (table: string) => new Query(table),
      rpc: (...args: unknown[]) => m.rpc(...args),
    },
  };
});
vi.mock('../../src/hooks/useAuthUser', () => ({
  useAuthUser: () => ({ user: { id: OWNER_ID } }),
}));
vi.mock('../../src/hooks/useIsMounted', () => ({ useIsMounted: () => m.isMounted }));
vi.mock('../../src/hooks/useVisibilityRefresh', () => ({ useVisibilityRefresh: vi.fn() }));
vi.mock('../../src/utils/errorReporter', () => ({
  reportError: (...args: unknown[]) => m.reportError(...args),
}));
vi.mock('../../src/core/MasterBus', () => ({
  masterBus: { subscribeDebounced: () => vi.fn() },
}));
vi.mock('../../src/components/common/Toast', () => ({
  useToast: () => ({ error: vi.fn(), success: vi.fn(), info: vi.fn() }),
}));
vi.mock('react-router-dom', async (original) => {
  const actual = await original<typeof import('react-router-dom')>();
  return {
    ...actual,
    useNavigate: () => m.navigate,
    useParams: () => ({ clubId: CLUB_SLUG }),
  };
});
vi.mock('../../src/components/layouts/StandardContentLayout', () => ({
  default: ({ children }: { children: ReactNode }) => <main>{children}</main>,
}));
vi.mock('../../src/components/console/SpadeConsole', () => ({
  SpadeConsole: ({ title, children }: { title: string; children: ReactNode }) => (
    <section aria-label={title}>{children}</section>
  ),
}));
// #SmarterDesign (2026-11-27): the page's consoles print through ClubPageSection's
// arena case; the same stand-in keeps this test about the snapshot, not the chrome.
vi.mock('../../src/components/club/ClubPageSection', () => ({
  ClubPageSection: ({ title, children }: { title: string; children: ReactNode }) => (
    <section aria-label={title}>{children}</section>
  ),
}));
vi.mock('../../src/components/dashboard/ClubFinancialDashboard', () => ({
  ClubFinancialDashboard: (props: unknown) => {
    m.dashboardProps(props);
    return <div>Dashboard Embed Ready</div>;
  },
}));
vi.mock('../../src/components/admin/RakeReports', () => ({
  default: (props: unknown) => {
    m.rakeProps(props);
    return <div>Rake Embed Ready</div>;
  },
}));
vi.mock('../../src/components/charts/FinancialChart', () => ({ default: () => null }));
vi.mock('../../src/components/common/TransactionLedgerView', () => ({ default: () => null }));
vi.mock('../../src/components/wallet/ChipStatement', () => ({ default: () => null }));
vi.mock('../../src/components/wallet/DynamicWallet', () => ({ default: () => null }));
vi.mock('../../src/components/wallet/WalletCashierModal', () => ({ default: () => null }));
vi.mock('../../src/components/wallet/PlayerWalletModal', () => ({ default: () => null }));

import ClubFinancialsPage from '../../src/pages/ClubFinancialsPage';

beforeEach(() => {
  vi.clearAllMocks();
  m.isMounted.current = true;
  m.rpc.mockImplementation(async (name: string, args: { p_club_id?: string }) => {
    // What Postgres answers when a uuid argument is handed a club name.
    if (!UUID.test(args?.p_club_id ?? ''))
      return {
        data: null,
        error: {
          code: '22P02',
          message: `invalid input syntax for type uuid: "${args?.p_club_id}"`,
        },
      };
    if (name === 'fn_club_monthly_pnl') return { data: { success: true, months: [] }, error: null };
    return { data: financialPayload(), error: null };
  });
  m.clubOwnerId = OWNER_ID;
  m.memberRole = 'owner';
});

afterEach(() => {
  m.isMounted.current = false;
  cleanup();
});

describe('Club Financials opened by club name', () => {
  it('asks for the monthly P&L with the club id, never the name in the address', async () => {
    render(<ClubFinancialsPage />);

    expect(await screen.findByText('No Monthly P&L Yet')).toBeInTheDocument();
    await waitFor(() =>
      expect(m.rpc).toHaveBeenCalledWith('ca_club_financials', expect.anything())
    );
    expect(screen.queryByText('Monthly P&L Unavailable')).not.toBeInTheDocument();
    expect(m.rpc).toHaveBeenCalledWith('fn_club_monthly_pnl', { p_club_id: CLUB_ID, p_months: 6 });
    for (const [name, args] of m.rpc.mock.calls)
      expect((args as { p_club_id: string }).p_club_id, String(name)).toBe(CLUB_ID);
    expect(m.reportError).not.toHaveBeenCalled();
  });
});
