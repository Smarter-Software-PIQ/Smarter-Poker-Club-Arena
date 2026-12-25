/**
 * LAW: THE PROMO CARD SHOWS WHAT A PROMO COST AND WHAT IS DUE, AND NEVER INVENTS
 * A FIGURE (2026-12-25). It renders with and without the database fields.
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('../src/lib/supabase', () => ({ supabase: { rpc } }));
vi.mock('../src/components/agent/AgentCashoutPanel', () => ({
  default: ({ clubId }: { clubId: string }) => <div data-testid="queue">{clubId}</div>,
}));
import OperatorPromoHealthCard from '../src/components/promo/OperatorPromoHealthCard';

const CLUB = '22222222-2222-4222-8222-222222222222';

describe('the card', () => {
  let roi: Record<string, unknown>;
  let due: unknown;
  beforeEach(() => {
    roi = {
      ok: true,
      scope_type: 'club',
      scope_id: CLUB,
      days: 30,
      buckets: [],
      total_granted: 500,
      total_cashouts_approved: 50,
      net_cashout_ratio: 0.1,
    };
    due = null;
    rpc.mockReset();
    rpc.mockImplementation(async (name: string) => {
      if (name === 'fn_ca_promo_operator_health_summary')
        return {
          data: { ok: true, scope_type: 'club', scope_id: CLUB, human_open_grants: 1 },
          error: null,
        };
      if (name === 'fn_ca_promo_roi_summary') return { data: roi, error: null };
      if (name === 'fn_ca_promo_cashouts_due')
        return due ? { data: due, error: null } : { data: null, error: { message: 'missing' } };
      return { data: null, error: null };
    });
  });

  it('works before the migration: no due list, no invented outcome figures', async () => {
    render(<OperatorPromoHealthCard scopeType="club" scopeId={CLUB} />);
    fireEvent.click(await screen.findByTestId('operator-promo-roi-toggle'));
    await waitFor(() => expect(screen.getByText('500.00')).toBeInTheDocument());
    expect(screen.queryByTestId('promo-report-fees-paid')).toBeNull();
    expect(screen.queryByTestId('promo-cashouts-due')).toBeNull();
  });

  it('shows the outcome, and 7 or 30 days on request', async () => {
    Object.assign(roi, {
      promo_players: 4,
      fees_paid: 123.45,
      returned_to_fund: 20,
      promo_cashed_out: 60,
      became_depositors: 2,
    });
    render(<OperatorPromoHealthCard scopeType="club" scopeId={CLUB} />);
    fireEvent.click(await screen.findByTestId('operator-promo-roi-toggle'));
    expect((await screen.findByTestId('promo-report-fees-paid')).textContent).toContain('123.45');
    expect(screen.getByTestId('promo-report-depositors').textContent).toContain('2');
    fireEvent.click(screen.getByTestId('promo-report-7d'));
    await waitFor(() =>
      expect(rpc).toHaveBeenLastCalledWith(
        'fn_ca_promo_roi_summary',
        expect.objectContaining({ p_days: 7 })
      )
    );
    expect(screen.getByTestId('promo-report-7d')).toHaveAttribute('aria-pressed', 'true');
  });

  it.each(['club', 'union'] as const)('never says Human on the %s card', async (scopeType) => {
    Object.assign(roi, {
      promo_players: 1,
      fees_paid: 1,
      returned_to_fund: 1,
      promo_cashed_out: 1,
      became_depositors: 1,
    });
    roi.buckets = [{ bucket: 'freeroll', granted: 5, human_players: 1 }];
    due = { ok: true, count: 0, total: 0, requests: [] };
    const { container } = render(<OperatorPromoHealthCard scopeType={scopeType} scopeId={CLUB} />);
    const says = () => {
      const labels = [...container.querySelectorAll('[aria-label],[title]')].map(
        (el) => `${el.getAttribute('aria-label')} ${el.getAttribute('title')}`
      );
      return `${container.textContent} ${labels.join(' ')}`;
    };
    fireEvent.click(await screen.findByTestId('operator-promo-roi-toggle'));
    expect(says()).not.toMatch(/human|horse/i);
    fireEvent.click(screen.getByTestId('health-human-expiring-7d'));
    expect(says()).not.toMatch(/human|horse/i);
    await screen.findByTestId('promo-report-fees-paid');
    await screen.findByText('No Promo Chips Expire Within 7 Days.');
    expect(says()).toContain('Promo Chips Locked');
    expect(says()).toContain('Promo Winnings Locked');
    expect(says()).not.toMatch(/human|horse/i);
  });

  it('lists what is due, flags linked accounts but not a shared address, and opens the queue', async () => {
    const row = (id: string, signals: string[]) => ({
      cashout_id: id,
      player_id: id,
      player_name: `Player ${id}`,
      amount: 60,
      payout_opens_at: '2027-01-15T06:00:00Z',
      linked_signals: signals,
    });
    due = {
      ok: true,
      count: 2,
      total: 120,
      requests: [row('a', ['shared_device']), row('b', ['shared_claim_ip'])],
    };
    render(<OperatorPromoHealthCard scopeType="club" scopeId={CLUB} />);
    const list = await screen.findByTestId('promo-cashouts-due');
    expect(list.textContent).toContain('120.00 Chips Owed');
    const first = screen.getByTestId('promo-cashout-due-a');
    expect(first.textContent).toContain('Payout Opens January 15, 2027');
    expect(first.textContent).toContain('Linked Accounts');
    expect(screen.getByTestId('promo-cashout-due-b').textContent).not.toContain('Linked Accounts');
    expect(screen.queryByTestId('queue')).toBeNull();
    fireEvent.click(screen.getByTestId('promo-cashouts-open-queue'));
    expect((await screen.findByTestId('queue')).textContent).toBe(CLUB);
  });
});
