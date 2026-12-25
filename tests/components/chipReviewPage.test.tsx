import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    rpc: (name: string, args: unknown) => ({ abortSignal: () => Promise.resolve(rpc(name, args)) }),
  },
}));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: vi.fn() }));
import ChipReviewPage from '../../src/pages/ChipReviewPage';

const CASE = 'ab1db8c4-7ba8-4b56-b1cf-e1b02c4ade6e';
let status = 'pending';
const row = () => ({
  ...{ success: true, case_id: CASE, club_id: CASE, club_name: 'Kings Club', table_name: 'PLO5' },
  ...{ loser_id: 'a', loser: 'Shawn954', winner_id: 'b', winner: 'hbre3zy', amount: 22.69 },
  ...{ promo_before: 23, held: 1.5, created_at: '2026-12-25T08:58:06Z', status, decided_at: null },
  between_them: [{ case_id: 'c', created_at: '2026-12-25T08:50:44Z', loser_id: 'b', amount: 4.62 }],
});
const open = () =>
  render(
    <MemoryRouter initialEntries={[`/chip-review/${CASE}`]}>
      <Routes>
        <Route path="/chip-review/:caseId" element={<ChipReviewPage />} />
      </Routes>
    </MemoryRouter>
  );
const calls = (name: string) => rpc.mock.calls.filter(([n]) => n === name);

beforeEach(() => {
  status = 'pending';
  rpc.mockReset();
  rpc.mockImplementation((name: string) => {
    if (name === 'fn_ca_chip_dump_review') return { data: row(), error: null };
    status = name === 'fn_ca_chip_dump_confirm' ? 'confirmed' : 'released';
    return { data: { success: true, case_id: CASE }, error: null };
  });
});

describe('the chip dump review', () => {
  it('says who lost what to whom, and shows their other hands', async () => {
    open();
    expect(await screen.findByText(/Shawn954 Lost/)).toHaveTextContent(
      'Shawn954 Lost 22.69 Promo Chips To hbre3zy'
    );
    expect(screen.getByText(/hbre3zy Lost 4.62/)).toBeInTheDocument();
  });

  it('confirms in one tap and can still be released', async () => {
    open();
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm The Dump' }));
    expect(await screen.findByText(/Confirmed As A Chip Dump/)).toBeInTheDocument();
    expect(calls('fn_ca_chip_dump_confirm')).toEqual([
      ['fn_ca_chip_dump_confirm', { p_case: CASE }],
    ]);
    expect(screen.getByRole('button', { name: 'Release The Chips' })).toBeEnabled();
  });

  it('releases only on the second tap', async () => {
    open();
    fireEvent.click(await screen.findByRole('button', { name: 'Release The Chips' }));
    expect(calls('fn_ca_promo_integrity_release')).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Tap Again To Release' }));
    expect(await screen.findByText(/The Chips Were Released/)).toBeInTheDocument();
    expect(calls('fn_ca_promo_integrity_release')).toHaveLength(1);
    expect(screen.queryByRole('button', { name: /Release|Confirm/ })).toBeNull();
  });

  it('shows a refusal and no buttons to someone who may not decide', async () => {
    rpc.mockImplementation(() => ({
      data: { success: false, error: 'This Review Is Not Available To You' },
      error: null,
    }));
    open();
    expect(await screen.findByText('This Review Is Not Available To You')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('button', { name: /Confirm/ })).toBeNull());
  });
});
