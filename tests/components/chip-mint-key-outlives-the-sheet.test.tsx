/**
 * THE MINT'S KEY OUTLIVES THE SHEET (2026-12-22). A mint whose answer was lost
 * may have burned the diamonds. The key was a ref inside the sheet, the toast
 * door silences connection errors, and Cancel forgot the key: reopening and
 * minting again burned them twice.
 */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const CLUB = '22222222-2222-4222-8222-222222222222';
const fx = vi.hoisted(() => ({ mint: vi.fn(), diamonds: 100, success: vi.fn() }));
vi.mock('../../src/hooks/useAuthUser', () => ({
  useAuthUser: () => ({ user: { id: '11111111-1111-4111-8111-111111111111' } }),
}));
vi.mock('../../src/components/common/Toast', () => ({
  useToast: () => ({ success: fx.success, error: vi.fn() }),
}));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: vi.fn() }));
vi.mock('../../src/hooks/useBridgeRate', () => ({
  useBridgeRate: () => ({ diamondsPerChip: 100, failed: false }),
}));
vi.mock('../../src/lib/ownProfile', () => ({
  ownProfile: () => ({
    select: () => ({
      maybeSingle: async () => ({ data: { diamonds: fx.diamonds }, error: null }),
    }),
  }),
}));
vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    rpc: async (name: string, args: unknown) => {
      if (name === 'fn_cashier_mint_scope') return { data: 'club', error: null };
      if (name === 'fn_club_money_panel')
        return {
          data: { authorized: true, scope: 'club', in_union: false, union_id: null },
          error: null,
        };
      return fx.mint(args);
    },
    from: () => {
      const q: any = { maybeSingle: async () => ({ data: { role: 'owner' }, error: null }) };
      q.select = q.eq = () => q;
      return q;
    },
  },
}));
import ChipMintModal from '../../src/components/wallet/ChipMintModal';

const LOST = { data: null, error: { message: 'TypeError: Failed to fetch', code: '' }, status: 0 };
const LANDED = {
  data: { success: true, scope: 'club', chips: 1, diamonds_after: 0, replayed: true },
  error: null,
  status: 200,
};
const keys = () => fx.mint.mock.calls.map(([args]) => args.p_op_id);
const plate = () => screen.getByRole('button', { name: /^Mint Chips$/ });
async function openAndMint(value = '100') {
  const view = render(<ChipMintModal isOpen onClose={() => {}} clubId={CLUB} />);
  fireEvent.change(await screen.findByLabelText('Diamonds To Convert'), { target: { value } });
  await waitFor(() => expect(plate()).toBeEnabled());
  const before = fx.mint.mock.calls.length;
  fireEvent.click(plate());
  await waitFor(() => expect(fx.mint.mock.calls.length).toBe(before + 1));
  return view;
}

beforeEach(() => {
  localStorage.clear();
  fx.diamonds = 100;
  fx.mint.mockReset();
  fx.success.mockReset();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('a mint whose answer was lost', () => {
  it('says so, re-reads the balance, and replays the same key after the sheet closes', async () => {
    fx.mint.mockImplementationOnce(async () => {
      fx.diamonds = 0; // It committed; only the answer was lost.
      return LOST;
    });
    const first = await openAndMint();
    expect(await screen.findByText(/Got No Answer And May Have Gone Through/)).toBeVisible();
    await waitFor(() =>
      expect(screen.getByText('Your Diamonds').nextElementSibling).toHaveTextContent('0')
    );
    first.unmount();

    // The balance is spent, and the receipt can still be asked for.
    fx.mint.mockResolvedValueOnce(LANDED);
    await openAndMint();
    expect(keys()[1]).toBe(keys()[0]);
    await waitFor(() =>
      expect(fx.success).toHaveBeenCalledWith(expect.stringMatching(/Had Already Gone Through/))
    );
  });

  it('starts a new key once the first one is settled', async () => {
    fx.mint.mockResolvedValue(LANDED);
    (await openAndMint()).unmount();
    await openAndMint();
    expect(keys()[1]).not.toBe(keys()[0]);
  });

  it('starts a new key after a plain refusal, but keeps one that was ever unanswered', async () => {
    const refused = { data: { success: false, error: 'Mint Is Unavailable' }, error: null };
    fx.mint.mockResolvedValue(refused);
    (await openAndMint()).unmount();
    fx.mint.mockResolvedValueOnce(LOST);
    (await openAndMint()).unmount();
    (await openAndMint()).unmount();
    await openAndMint();
    const [a, b, c, d] = keys();
    expect(b).not.toBe(a);
    expect([c, d]).toEqual([b, b]);
  });

  it('keeps the key for the tab when the browser refuses storage', async () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('denied');
    });
    fx.mint.mockResolvedValue(LOST);
    (await openAndMint('50')).unmount();
    await openAndMint('50');
    expect(keys()[1]).toBe(keys()[0]);
  });
});
