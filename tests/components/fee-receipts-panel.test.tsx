import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

const { rpc, reportError } = vi.hoisted(() => ({ rpc: vi.fn(), reportError: vi.fn() }));
vi.mock('../../src/lib/supabase', () => ({ supabase: { rpc } }));
vi.mock('../../src/utils/errorReporter', () => ({ reportError }));

import FeeReceiptsPanel from '../../src/components/stats/FeeReceiptsPanel';

const receipt = (id: string, over = {}) => ({
  id,
  kind: 'cash',
  at: '2026-12-30T23:12:00Z',
  amount: 1.5,
  status: 'collected',
  club_name: 'Deep Stack Society',
  game_name: `Table ${id}`,
  hand_number: '4417',
  pot: 60,
  ...over,
});
const answers = (receipts: unknown[], more = false) => ({ data: { receipts, more }, error: null });

describe('fee receipts', () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(cleanup);

  it('lists each fee with its game, club and exact amount, and says when an event still holds it', async () => {
    rpc.mockResolvedValue(
      answers([
        receipt('a'),
        receipt('b', {
          kind: 'tournament',
          status: 'held',
          hand_number: null,
          game_name: 'Nightly',
        }),
        receipt('c', { kind: 'tournament', status: 'refunded', hand_number: null, amount: 0.05 }),
      ])
    );
    render(<FeeReceiptsPanel scope="chips" clubId="club-1" />);
    expect(await screen.findByText('Table a')).toBeTruthy();
    expect(screen.getByText(/^Hand #4417 · Deep Stack Society · Dec 30/)).toBeTruthy();
    expect(screen.getAllByText('1.50')).toHaveLength(2);
    expect(screen.getByText('0.05')).toBeTruthy();
    expect(screen.getByText(/^Tournament Fee .* Event Not Finished$/)).toBeTruthy();
    expect(screen.getByText(/^Tournament Fee .* Refunded$/)).toBeTruthy();
    expect(rpc).toHaveBeenCalledWith(
      'ca_my_fee_receipts',
      expect.objectContaining({ p_asset: 'chips', p_club_id: 'club-1', p_before: null })
    );
  });

  it('continues after the last fee shown', async () => {
    rpc
      .mockResolvedValueOnce(answers([receipt('a')], true))
      .mockResolvedValueOnce(answers([receipt('b')]));
    render(<FeeReceiptsPanel scope="chips" clubId={null} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Show More' }));
    expect(await screen.findByText('Table b')).toBeTruthy();
    expect(screen.getByText('Table a')).toBeTruthy();
    expect(rpc.mock.calls[1][1]).toMatchObject({
      p_before: '2026-12-30T23:12:00Z',
      p_before_id: 'a',
    });
    expect(screen.queryByRole('button', { name: 'Show More' })).toBeNull();
  });

  it('a failed read is not "no fees", and can be retried', async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'down' } });
    render(<FeeReceiptsPanel scope="chips" clubId={null} />);
    expect(await screen.findByRole('alert')).toBeTruthy();
    rpc.mockResolvedValueOnce(answers([receipt('a')]));
    fireEvent.click(screen.getByRole('button', { name: 'Try Again' }));
    expect(await screen.findByText('Table a')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('never shows the previous club fees after the club changes', async () => {
    let late: (v: unknown) => void = () => {};
    rpc.mockReturnValueOnce(new Promise((done) => (late = done)));
    const view = render(<FeeReceiptsPanel scope="chips" clubId="old" />);
    rpc.mockResolvedValueOnce(answers([receipt('new')]));
    view.rerender(<FeeReceiptsPanel scope="chips" clubId="new" />);
    expect(await screen.findByText('Table new')).toBeTruthy();
    late(answers([receipt('old')]));
    await Promise.resolve();
    expect(screen.queryByText('Table old')).toBeNull();
  });
});
