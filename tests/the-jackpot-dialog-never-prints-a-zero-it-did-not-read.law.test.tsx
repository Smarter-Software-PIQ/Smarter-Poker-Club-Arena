import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const CLUB = '11111111-1111-4111-8111-111111111111';
const io = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('../src/lib/supabase', () => ({
  supabase: {
    rpc: (...args: unknown[]) => io.rpc(...args),
    from: () => {
      const q = {
        select: () => q,
        eq: () => q,
        maybeSingle: async () => ({ data: { union_id: null }, error: null }),
      };
      return q;
    },
    channel: () => {
      const c = { on: () => c, subscribe: () => c };
      return c;
    },
    removeChannel: vi.fn(),
  },
}));
vi.mock('../src/utils/errorReporter', () => ({ reportError: vi.fn() }));
vi.mock('../src/lib/bbjMiniFeed', async (original) => ({
  ...(await original<object>()),
  watchBbjMini: () => () => undefined,
}));

import ClubBBJModal from '../src/components/bbj/ClubBBJModal';
import { __resetBbjPoolFeedForTests } from '../src/lib/bbjPoolFeed';

const title = () => screen.getByRole('dialog').querySelector('h2')?.textContent?.trim();
const open = async () => {
  await act(async () => {
    render(<ClubBBJModal isOpen onClose={() => undefined} clubId={CLUB} />);
  });
};

beforeEach(() => {
  io.rpc.mockReset();
  __resetBbjPoolFeedForTests();
});
afterEach(() => {
  cleanup();
  __resetBbjPoolFeedForTests();
});

describe('the jackpot dialog says what it knows about the pool', () => {
  it('says Reading while the pool is being read, never 0 and never No Jackpot Pool', async () => {
    io.rpc.mockReturnValue(new Promise(() => undefined));
    await open();
    expect(title()).toBe('Reading');
    expect(screen.queryByText(/No Jackpot Pool/)).toBeNull();
  });

  it('says Unavailable when the pool could not be read', async () => {
    io.rpc.mockResolvedValue({ data: null, error: new Error('refused') });
    await open();
    expect(title()).toBe('Unavailable');
    expect(screen.queryByText(/No Jackpot Pool/)).toBeNull();
    expect(screen.getByText('Could Not Load Recent Jackpots. Try Again Shortly.')).toBeVisible();
  });

  it('prints the pool to the cent once it is read', async () => {
    io.rpc.mockImplementation(async (name: string) => ({
      data: name === 'fn_bbj_pool_for_club' ? [{ pool_id: 'pool-1', main_balance: 15379.83 }] : [],
      error: null,
    }));
    await open();
    expect(title()).toBe('15,379.83');
  });
});
