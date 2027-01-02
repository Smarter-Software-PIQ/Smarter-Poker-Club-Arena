/**
 * A list that could not be read is not an empty list (2027-01-02). Friends, chip
 * distributions, the cashout setting history, union tables and the club's
 * tournaments each told the reader "none" when the read had failed.
 */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({ fail: true, rpc: vi.fn() }));
vi.mock('../src/lib/supabase', () => {
  const answer = () =>
    db.fail ? { data: null, error: { message: 'timeout' } } : { data: [], error: null };
  const query = (): unknown =>
    new Proxy(
      {},
      {
        get: (_t, key) =>
          key === 'then'
            ? (ok: (v: unknown) => unknown) => Promise.resolve(answer()).then(ok)
            : () => query(),
      }
    );
  return { supabase: { from: query, rpc: db.rpc }, getAuthUser: async () => ({ data: {} }) };
});
vi.mock('../src/utils/errorReporter', () => ({ reportError: vi.fn(), reportWarning: vi.fn() }));
vi.mock('../src/hooks/useAuthUser', () => ({ useAuthUser: () => ({ user: { id: 'me' } }) }));
vi.mock('../src/hooks/useMasterBusSubscription', () => ({ useMasterBusSubscription: vi.fn() }));
vi.mock('../src/hooks/useProfilePresence', () => ({ useProfilePresence: () => new Map() }));
vi.mock('../src/utils/clubIdResolver', async (real) => ({
  ...(await real<object>()),
  resolveClubUUID: async (id: string) => id,
}));
import FriendListPanel from '../src/components/social/FriendListPanel';
import DistributionHistory from '../src/components/agent/DistributionHistory';
import { fetchCashoutSettingsAudit } from '../src/lib/clubMinCashout';
import { tableService } from '../src/services/TableService';
import { tournamentService } from '../src/services/TournamentService';

describe('a list that could not be read is not none', () => {
  beforeEach(() => {
    db.fail = true;
  });
  afterEach(cleanup);

  it.each([
    ['friends', <FriendListPanel key="f" />, /Friends Could Not Be Loaded/, 'No Friends Yet'],
    [
      'chip distributions',
      <DistributionHistory key="d" userId="me" clubId="c" />,
      /History Could Not Be Loaded/,
      'No Distributions Found For This Period',
    ],
  ])('%s: says so, and Try Again reads again', async (_name, view, failed, none) => {
    render(<MemoryRouter>{view}</MemoryRouter>);
    expect(await screen.findByText(failed)).toBeTruthy();
    expect(screen.queryByText(none)).toBeNull();
    db.fail = false;
    fireEvent.click(screen.getByRole('button', { name: 'Try Again' }));
    expect(await screen.findByText(none)).toBeTruthy();
  });

  it('the cashout setting history answers null, and an empty history is empty', async () => {
    db.rpc.mockResolvedValueOnce({ data: null, error: { message: 'timeout' } });
    expect(await fetchCashoutSettingsAudit('club', 'c')).toBeNull();
    db.rpc.mockResolvedValueOnce({ data: { ok: true, entries: [] }, error: null });
    expect(await fetchCashoutSettingsAudit('club', 'c')).toEqual([]);
  });

  it('union tables and club tournaments refuse instead of answering none', async () => {
    await expect(tableService.getUnionTables('u')).rejects.toBeTruthy();
    await expect(
      tournamentService.getTournaments('c', { throwOnError: true })
    ).rejects.toBeTruthy();
  });
});
