import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PromoGrantImpact } from '../../src/components/promo/PromoGrantImpact';
import { ClubPromoDashboard } from '../../src/components/promo/ClubPromoDashboard';
import { useRosterPromos } from '../../src/components/promo/useRosterPromos';
import { readPromoDirectory } from '../../src/services/PromoDirectoryService';

const state = vi.hoisted(() => ({ rpc: vi.fn(), header: vi.fn(), send: vi.fn(), read: vi.fn() }));
vi.mock('../../src/lib/supabase', () => ({ supabase: { rpc: state.rpc } }));
vi.mock('../../src/services/PromoStatusService', () => ({ readPromoStatus: state.read }));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: vi.fn() }));

const id = (i: number) => '00000000-0000-4000-8000-' + String(i).padStart(12, '0');
const club = id(30);
const agent = id(31);
const row = (i: number) => ({
  id: id(i),
  verified: true,
  active: true,
  fees: true,
  near: i === 1,
  review: false,
  expiring: false,
  eligible: false,
  agent_id: agent,
  agent_name: 'Sam',
  issued: 60.01,
  locked: 60,
  unlocked: 0,
  returned: 0,
  qualifying: 220,
  remaining: 20,
});
const page = (rows: unknown[], next: string | null = null) => ({
  data: { success: true, computed_at: '2026-12-29T10:00:00Z', next, rows },
});
beforeEach(() => {
  vi.resetAllMocks();
  state.rpc.mockReturnValue({ setHeader: state.header });
  state.header.mockReturnValue({ abortSignal: state.send });
});
afterEach(cleanup);

function Roster({ viewer }: { viewer: string }) {
  const promo = useRosterPromos(
    club,
    viewer,
    [1, 2, 3].map((i) => ({ user_id: id(i), can_view_financials: i !== 3 })),
    false,
    vi.fn()
  );
  return (
    <>
      {promo.controls}
      {promo.rows.map((row) => (
        <span key={row.user_id}>{promo.label(row.user_id)}</span>
      ))}
    </>
  );
}

it('asks for visible financial rows only on request and drops badges and filters on account change', async () => {
  state.send.mockResolvedValue(page([row(1), row(2)]));
  const view = render(<Roster viewer="A" />);
  expect(state.rpc).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('Check Promo Filters'));
  await screen.findByText('Near');
  expect(state.rpc).toHaveBeenCalledWith('fn_ca_promo_status_directory', {
    p_club_id: club,
    p_user_ids: [id(1), id(2)],
    p_after: null,
  });
  expect(state.header).toHaveBeenCalledWith('x-ca-promo-request', 'explicit');
  expect(screen.getByText('Fees')).toBeTruthy();
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'near' } });
  expect(screen.queryByText('Fees')).toBeNull();
  expect(screen.getByText('Near')).toBeTruthy();
  view.rerender(<Roster viewer="B" />);
  expect(screen.queryByText('Near')).toBeNull();
  expect(screen.queryByRole('combobox')).toBeNull();
  expect(state.rpc).toHaveBeenCalledTimes(1);
});
it('pages the dashboard on demand, groups by current agent and rejects partial refreshes', async () => {
  state.send
    .mockResolvedValueOnce(
      page(
        Array.from({ length: 20 }, (_, i) => row(i + 1)),
        id(20)
      )
    )
    .mockResolvedValueOnce(page([{ ...row(21), agent_id: null, agent_name: null }]))
    .mockResolvedValueOnce(page([{ id: id(1), verified: false }]));
  render(<ClubPromoDashboard clubId={club} />);
  expect(state.rpc).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('Club Promo Overview'));
  expect(await screen.findByText(/Sam · 20/)).toBeTruthy();
  expect(screen.getByText(/Unassigned · 1/)).toBeTruthy();
  expect(screen.getByText(/1,260.21/)).toBeTruthy();
  expect(state.rpc).toHaveBeenLastCalledWith('fn_ca_promo_status_directory', {
    p_club_id: club,
    p_user_ids: null,
    p_after: id(20),
  });
  fireEvent.click(screen.getByText('Refresh Club Promo Overview'));
  await screen.findByRole('alert');
  expect(screen.queryByText(/Sam · 20/)).toBeNull();
});
it('rejects duplicate, foreign, nonnumeric, and truncated results', async () => {
  for (const [response, ids] of [
    [page([row(1), row(1)]), null],
    [page([row(2)]), [id(1)]],
    [page([{ ...row(1), locked: null }]), null],
    [page([row(1)], id(1)), null],
  ] as const) {
    state.send.mockResolvedValueOnce(response);
    await expect(
      readPromoDirectory(club, ids ? [...ids] : null, new AbortController().signal)
    ).rejects.toThrow('Verification Required');
  }
});
it('projects a grant against uncapped credit and forgets the estimate on recipient change', async () => {
  state.read.mockResolvedValue({
    verified: true,
    promo_received: 60,
    fee_target: 240,
    fee_remaining: 0,
    principal_fee_credit: 250,
    fee_times: 4,
  });
  const preview = (userId: string, amount: number) => (
    <PromoGrantImpact clubId={club} viewerId={agent} recipients={[{ userId, amount }]} />
  );
  const view = render(preview(id(1), 10));
  expect(state.read).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('Preview Promo Impact'));
  await waitFor(() => expect(screen.getByText(/→ 30\.00/)).toBeTruthy());
  view.rerender(preview(id(1), 20));
  expect(screen.getByText(/→ 70\.00/)).toBeTruthy();
  expect(state.read).toHaveBeenCalledTimes(1);
  view.rerender(preview(id(2), 20));
  expect(screen.queryByText(/Estimated Impact/)).toBeNull();
});
