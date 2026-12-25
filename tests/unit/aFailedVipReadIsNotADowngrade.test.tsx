/**
 * A FAILED VIP READ IS NOT A DOWNGRADE (2026-09-05)
 *
 * `vipService.checkVIPStatus` throws rather than answering "not VIP" when the
 * query errors, and its header explains why at length, citing the two times
 * this repo has already ruled against turning a failed read into a zero
 * (`WalletService.getPlayerBalance`, `useWalletStore.loadDiamonds`).
 *
 * `useVIPStatus` then caught that throw and wrote `false`. So one blip
 * stripped a paying member of every VIP-gated perk for the rest of the
 * session - silently, with no retry, and with no way for them to know. The
 * VIP all-in squeeze reads this hook, which is how it was found.
 *
 * Both pins below fail on the pre-fix hook.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';

const authState = vi.hoisted(() => ({ user: { id: 'u1' } }));

vi.mock('../../src/services/VIPService', () => ({
  FEATURE_PRICING: {},
  featureCost: () => 0,
  vipService: {},
}));
const read = vi.hoisted(() => vi.fn());
vi.mock('../../src/lib/supabase', () => ({ supabase: { rpc: read } }));
vi.mock('../../src/hooks/useAuthUser', () => ({
  useAuthUser: () => ({ user: authState.user }),
}));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: vi.fn() }));
/* The bus handler is captured so a test can fire the REAL re-check path.
   `rerender()` alone does not: the effect's deps are [user?.id], so it never
   runs check() again and the downgrade branch is never reached. */
const busHandlers: Array<(e: { payload: { userId: string; category: string } }) => void> = [];
vi.mock('../../src/core/MasterBus', () => ({
  masterBus: {
    subscribe: (
      _evt: string,
      h: (e: { payload: { userId: string; category: string } }) => void
    ) => {
      busHandlers.push(h);
      return () => {};
    },
    emit: vi.fn(),
  },
}));

import { useVIPStatus } from '../../src/hooks/useVIP';
import { __resetVipEntitlement } from '../../src/services/vipEntitlement';

/** One server answer about `userId`. */
const answer = (userId: string, state: string, endsAt: number | null = null) => ({
  data: {
    user_id: userId,
    state,
    is_vip: state === 'vip' || state === 'lifetime',
    ends_at: endsAt === null ? null : new Date(endsAt).toISOString(),
    features: { all_in_squeeze: state !== 'none' },
    allowances: {},
  },
  error: null,
});
const failed = { data: null, error: { message: 'network' } };

beforeEach(() => {
  authState.user = { id: 'u1' };
  read.mockReset();
  __resetVipEntitlement();
});
afterEach(() => {
  vi.clearAllMocks();
});

describe('useVIPStatus', () => {
  it('retries once before believing a failure', async () => {
    read.mockResolvedValueOnce(failed).mockResolvedValue(answer('u1', 'vip'));
    const { result } = renderHook(() => useVIPStatus());
    await waitFor(() => expect(result.current.isVIP).toBe(true), { timeout: 3000 });
    expect(read, 'the first answer never arrived, so ask again').toHaveBeenCalledTimes(2);
  });

  it('a member confirmed VIP is NOT un-confirmed by a later failed read', async () => {
    busHandlers.length = 0;
    read.mockResolvedValue(answer('u1', 'vip'));
    const { result } = renderHook(() => useVIPStatus());
    await waitFor(() => expect(result.current.isVIP).toBe(true), { timeout: 3000 });

    // Every later read fails, and the re-check runs down the REAL path an
    // entitlement change takes.
    read.mockResolvedValue(failed);
    expect(busHandlers.length, 'the hook subscribes for re-checks').toBeGreaterThan(0);
    for (const h of busHandlers) h({ payload: { userId: 'u1', category: 'vip' } });
    await new Promise((r) => setTimeout(r, 1400));
    expect(result.current.isVIP, 'a dropped packet is not a cancelled membership').toBe(true);
  });

  it('still grants nothing when the very first read never succeeds', async () => {
    read.mockResolvedValue(failed);
    const { result } = renderHook(() => useVIPStatus());
    await waitFor(() => expect(result.current.isLoading).toBe(false), { timeout: 3000 });
    expect(result.current.isVIP, 'fail CLOSED on a perk never confirmed').toBe(false);
    expect(result.current.known, 'and it is unknown, not a no: nothing may be sold on it').toBe(
      false
    );
  });

  it('masks the old account immediately and ignores its late VIP result', async () => {
    let resolveFirst!: (value: unknown) => void;
    let resolveSecond!: (value: unknown) => void;
    read
      .mockReturnValueOnce(new Promise((resolve) => (resolveFirst = resolve)))
      .mockReturnValueOnce(new Promise((resolve) => (resolveSecond = resolve)));

    const { result, rerender } = renderHook(() => useVIPStatus());
    await waitFor(() => expect(read).toHaveBeenCalledTimes(1));

    authState.user = { id: 'u2' };
    rerender();
    expect(result.current).toMatchObject({ isVIP: false, known: false, isLoading: true });
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2));

    await act(async () => resolveFirst(answer('u1', 'vip')));
    expect(result.current).toMatchObject({ isVIP: false, known: false, isLoading: true });

    await act(async () => resolveSecond(answer('u2', 'vip')));
    await waitFor(() =>
      expect(result.current).toMatchObject({ isVIP: true, known: true, isLoading: false })
    );
  });

  it('the free week and a pass open the table and are not membership', async () => {
    read.mockResolvedValue(answer('u1', 'trial'));
    const { result } = renderHook(() => useVIPStatus());
    await waitFor(() => expect(result.current.known).toBe(true));
    expect(result.current).toMatchObject({ isVIP: true, isMember: false });
  });

  it('ends at its own end time with the page open, and asks what comes next', async () => {
    read
      .mockResolvedValueOnce(answer('u1', 'vip', Date.now() + 300))
      .mockResolvedValue(answer('u1', 'none'));
    const { result } = renderHook(() => useVIPStatus());
    await waitFor(() => expect(result.current.isVIP).toBe(true));
    await waitFor(() => expect(result.current.isVIP).toBe(false), { timeout: 2000 });
    expect(result.current.known).toBe(true);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('asks nothing while it is switched off', async () => {
    const { result } = renderHook(() => useVIPStatus(false));
    await new Promise((r) => setTimeout(r, 20));
    expect(read).not.toHaveBeenCalled();
    expect(result.current).toMatchObject({ isVIP: false, known: false, isLoading: false });
  });
});
