/** Fees remain primary; the owner's November 16 request adds the player
 * wallet above today's net in Simple mode, for players and agents alike.
 */
import '@testing-library/jest-dom/vitest';
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

vi.mock('../../src/hooks/useProfilePresence', () => ({
  useOnlineNow: (_id: string, loaded: boolean) => loaded,
}));

import { MemberRow } from '../../src/pages/ClubMembersPage';
import { addFigures, feeFigure } from '../../src/utils/format';
import { mapRosterRow } from '../../src/services/ClubRosterService';
import { defaultRosterWorkspace } from '../../src/lib/rosterWorkspace';

function simpleRow(overrides: Record<string, unknown>) {
  return (
    <MemberRow
      member={mapRosterRow({
        user_id: 'u-1',
        alias: 'King',
        username: 'king',
        player_number: '940017',
        role: 'player',
        can_view_financials: true,
        player_wallet: 274_600,
        agent_wallet: 0,
        total_fees: 12_345.67,
        downline_fees: 0,
        downline_total: 0,
        ...overrides,
      })}
      position={1}
      total={1}
      query=""
      onOpen={vi.fn()}
      selectable={false}
      selected={false}
      onSelect={vi.fn()}
      columns={new Set(defaultRosterWorkspace().columns)}
      winLoss={{ cash: -20, mtt: 5, net: -15, fees: 12_345.67, downline_fees: 2_500 }}
      feeLabel="Fees This Week"
      simpleMode
    />
  );
}

describe('Player Management shows fees generated', () => {
  /* Dan, 2026-11-12: the rakeback percentage is off the roster summary; the
     row carries a second net instead ("I want to see today's +/- total").
     Rakeback still lives on the player record. */
  it.each([true, false])('carries no rakeback percentage in Simple=%s', (simpleMode) => {
    const row = simpleRow({ effective_rakeback_rate: '0.7000', upline_name: 'Danimal' });
    const { container } = render({ ...row, props: { ...row.props, simpleMode } });
    expect(screen.getByText('Danimal', { exact: false })).toBeVisible();
    expect(container.textContent).not.toContain('Rakeback');
    expect(container.textContent).not.toContain('70%');
  });

  it.each([true, false])(
    "prints today's net beside the chosen window's net in Simple=%s",
    (simpleMode) => {
      const row = simpleRow({});
      const { container } = render({
        ...row,
        props: {
          ...row.props,
          simpleMode,
          secondaryWinLoss: { cash: 400, mtt: 33, net: 433, fees: 1, downline_fees: 0 },
          secondaryWinLossLabel: 'Today',
        },
      });
      const today = screen.getByLabelText('Today W/L +433.00');
      expect(today).toBeVisible();
      expect(today.className).toContain('member-winloss--up');
      // The chosen window's figure is still there and still red.
      expect(container.textContent).toContain('-15');
    }
  );

  it('says "..." for the second net while it loads and "Unavailable" after a failed read', () => {
    const row = simpleRow({});
    const { rerender } = render(row);
    expect(screen.getByLabelText('Today W/L ...')).toBeInTheDocument();
    rerender({ ...row, props: { ...row.props, secondaryWinLossUnavailable: true } });
    expect(screen.getByLabelText('Today W/L Unavailable')).toBeInTheDocument();
  });

  it.each(['player', 'agent', 'super_agent', 'owner'])(
    'keeps fees and adds the player wallet above today for %s',
    (role) => {
      render(simpleRow({ role, agent_wallet: 999 }));
      expect(screen.getByText('Fees This Week')).toBeVisible();
      expect(screen.getByText('12,345.67')).toBeVisible();
      const wallet = screen.getByLabelText('Balance 274,600.00');
      expect(wallet).toHaveTextContent('274,600.00');
      expect(wallet.nextElementSibling).toHaveAttribute('aria-label', 'Today W/L ...');
      expect(screen.queryByText('999.00')).not.toBeInTheDocument();
    }
  );

  it('hides the wallet without financial permission and preserves restricted values', () => {
    const { rerender } = render(simpleRow({ can_view_financials: false }));
    expect(screen.queryByLabelText(/Balance/)).not.toBeInTheDocument();
    rerender(simpleRow({ player_wallet: null }));
    expect(screen.getByLabelText('Balance Restricted')).toBeVisible();
    rerender(simpleRow({ player_wallet: 0 }));
    expect(screen.getByLabelText('Balance 0.00')).toBeVisible();
  });

  it.each(['agent', 'super_agent', 'sub_agent'])(
    'shows own account fees and combined agency fees (own + downlines) for %s',
    (role) => {
      const row = simpleRow({ role, downline_total: 37, downline_fees: 79.99 });
      render({
        ...row,
        props: {
          ...row.props,
          winLoss: {
            cash: -70,
            mtt: 0,
            net: -70,
            fees: 7,
            fees_text: '7.00',
            downline_fees: 79.99,
            downline_fees_text: '79.99',
          },
        },
      });
      expect(screen.getByText('Fees This Week')).toBeVisible();
      expect(screen.getByText('7.00')).toBeVisible();
      expect(screen.getByText('Agency Fees 86.99')).toBeVisible();
    }
  );

  it('shows agency fees equal to own account fees for an agent with zero downlines', () => {
    const row = simpleRow({ role: 'agent', downline_total: 0, downline_fees: 0 });
    render({
      ...row,
      props: {
        ...row.props,
        winLoss: {
          cash: -98.04,
          mtt: 0,
          net: -98.04,
          fees: 11.03,
          fees_text: '11.03',
          downline_fees: 0,
          downline_fees_text: '0.00',
        },
      },
    });
    expect(screen.getByText('11.03')).toBeVisible();
    expect(screen.getByText('Agency Fees 11.03')).toBeVisible();
  });

  it('hides agency fees for a regular player with no downlines', () => {
    render(simpleRow({ role: 'player', downline_total: 0, downline_fees: 0 }));
    expect(screen.queryByText(/Agency Fees/)).not.toBeInTheDocument();
  });

  it('shows combined agency fees in Advanced mode for agents and super agents', () => {
    const row = simpleRow({ role: 'super_agent', downline_total: 37 });
    render({
      ...row,
      props: {
        ...row.props,
        simpleMode: false,
        winLoss: {
          cash: -70,
          mtt: 0,
          net: -70,
          fees: 7,
          fees_text: '7.00',
          downline_fees: 79.99,
          downline_fees_text: '79.99',
        },
      },
    });
    expect(screen.getByText('Fees This Week')).toBeVisible();
    expect(screen.getByText('7.00')).toBeVisible();
    expect(screen.getByText('Agency Fees')).toBeVisible();
    expect(screen.getByText('86.99')).toBeVisible();
  });

  it('adds decimal figures without floating-point precision loss', () => {
    expect(addFigures('7.00', '79.99')).toBe('86.99');
    expect(addFigures('14428679.67', '0.01')).toBe('14428679.68');
    expect(addFigures('0.005', '0.005')).toBe('0.01');
    expect(addFigures(undefined, '10')).toBeUndefined();
  });

  it.each([true, false])(
    'uses period fees rather than lifetime fees in Simple=%s',
    (simpleMode) => {
      const row = simpleRow({ total_fees: 987654, downline_total: 4, downline_fees: 999999 });
      render({
        ...row,
        props: {
          ...row.props,
          simpleMode,
          winLoss: { cash: -20, mtt: 5, net: -15, fees: 66.63, downline_fees: 155.09 },
        },
      });
      expect(screen.getByText('66.63')).toBeVisible();
      expect(screen.queryByText('987.6K')).not.toBeInTheDocument();
      expect(screen.queryByText('999.9K')).not.toBeInTheDocument();
    }
  );
  it.each([false, true])(
    'never falls back to lifetime fees while loading or failed (failed=%s)',
    (failed) => {
      const row = simpleRow({ total_fees: 987654 });
      render({ ...row, props: { ...row.props, winLoss: undefined, winLossUnavailable: failed } });
      expect(screen.queryByText('987.6K')).not.toBeInTheDocument();
      expect(screen.getAllByText(failed ? 'Unavailable' : '...').length).toBeGreaterThan(0);
    }
  );

  it('does not floor small fees to zero', () => {
    expect(feeFigure(0.5)).toBe('0.50');
    expect(feeFigure(999.25)).toBe('999.25');
    expect(feeFigure(1_200)).toBe('1,200.00');
    expect(feeFigure(3.5)).toBe('3.50');
    expect(feeFigure(31_400.25)).toBe('31,400.25');
    expect(feeFigure(null)).toBe('Restricted');
  });

  it('keeps wallets out of the default Advanced columns', () => {
    expect(defaultRosterWorkspace().columns).not.toContain('wallets');
    expect(defaultRosterWorkspace().columns[0]).toBe('fees');
  });

  it('reads fees from the fee ledgers, not hand statistics', () => {
    const sql = readFileSync(
      resolve(
        process.cwd(),
        'supabase/migrations/20261015092518_player_management_fees_come_from_the_fee_ledgers.sql'
      ),
      'utf8'
    );
    expect(sql).toContain('public.ca_club_member_fee_totals(p_club_id) lf');
    expect(sql).toContain('public.ca_club_rake_daily_user');
    expect(sql).toContain('AFTER INSERT ON public.accounting_tournament_fee_sources');
  });

  it('counts fees from the fixed week of 2026-10-12 onward, with no weekly reset', () => {
    const sql = readFileSync(
      resolve(
        process.cwd(),
        'supabase/migrations/20261015132358_player_management_fees_accumulate_from_the_week_of_october_t.sql'
      ),
      'utf8'
    );
    expect(sql).toContain("SELECT DATE '2026-10-12';");
    expect(sql).toContain('greatest(coalesce(p_from, public.fn_ca_fee_counting_start()),');
    expect(sql).toContain('d.day >= b.from_day');
    expect(sql).toContain('t.day >= b.from_day');
    const body = sql.slice(
      sql.indexOf('CREATE OR REPLACE FUNCTION public.ca_club_member_fee_totals')
    );
    expect(body.slice(0, body.indexOf('$function$;'))).not.toContain('fn_ca_fee_week_start');
    expect(sql).not.toMatch(/\b(DELETE|TRUNCATE|UPDATE)\b/);
  });

  it("counts fees from this week's Monday reset only, without touching the ledgers", () => {
    const sql = readFileSync(
      resolve(
        process.cwd(),
        'supabase/migrations/20261015121331_player_management_fees_count_from_this_weeks_reset.sql'
      ),
      'utf8'
    );
    expect(sql).toContain('public.fn_union_week_start(p_at)');
    expect(sql).toContain('d.day >= b.from_day');
    expect(sql).toContain('t.day >= b.from_day');
    expect(sql).not.toMatch(/\b(DELETE|TRUNCATE|UPDATE)\b/);
  });
});

it('carries no promo control or withdrawable balance on a roster row', () => {
  // Dan, 2026-11-17: promo progress is shown in the cashier when a player is
  // cashing out, never on Player Management.
  const row = simpleRow({});
  const view = render(row);
  expect(screen.queryByText(/Withdrawable Balance|Promo/)).toBeNull();
  view.rerender({
    ...row,
    props: { ...row.props, simpleMode: false, columns: new Set(['wallets']) },
  });
  expect(screen.queryByText(/Withdrawable Balance|Promo/)).toBeNull();
});
