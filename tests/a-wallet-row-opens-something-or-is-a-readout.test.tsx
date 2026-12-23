/**
 * 2026-12-22, two halves of one fault: a wallet control that lied.
 *  - DynamicWallet wrapped every optional handler in an arrow, so the Rake and
 *    Spins rows were buttons that did nothing on pages passing no handler.
 *  - UnionDashboardPage opened wallets with `value || 0`, and a 0 nobody read
 *    makes UnionWalletModal refuse every send.
 */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

const ID = '11111111-1111-4111-8111-111111111111';
const fx = vi.hoisted(() => ({ opened: [] as Array<Record<string, unknown>>, rake: 0 as unknown }));

vi.mock('../src/hooks/useAuthUser', () => ({ useAuthUser: () => ({ user: { id: ID } }) }));
vi.mock('../src/hooks/useSpinsWallet', () => ({
  useSpinsWallet: () => ({
    state: { is_active: true, balance: 5 },
    loading: false,
    active: true,
    balance: 5,
    reload: () => {},
  }),
}));
vi.mock('../src/utils/errorReporter', () => ({ reportError: vi.fn() }));
vi.mock('../src/hooks/useVisibilityRefresh', () => ({ useVisibilityRefresh: vi.fn() }));
vi.mock('../src/lib/bbjPoolFeed', () => ({ watchBbjPool: () => () => {} }));
vi.mock('../src/core/MasterBus', () => {
  const channel: Record<string, unknown> = {};
  channel.on = channel.subscribe = () => channel;
  return {
    masterBus: {
      subscribe: () => () => {},
      subscribeDebounced: () => () => {},
      getOrCreateChannel: () => channel,
      removeRegisteredChannel: () => {},
      emit: () => {},
    },
  };
});
vi.mock('../src/components/rewards/RewardsSurfaceHeader', () => ({ default: () => null }));
vi.mock('../src/components/union/UnionWalletModal', () => ({
  default: (props: Record<string, unknown>) => {
    fx.opened.push(props);
    return null;
  },
}));
vi.mock('../src/components/union/UnionTreasuryDetailModal', () => ({
  default: (props: { onSendFrom?: () => void }) => (
    <button onClick={props.onSendFrom}>Send From This Wallet</button>
  ),
}));
vi.mock('../src/components/club/SpinActivationPanel', () => ({ default: () => null }));
vi.mock('../src/components/common/TransactionLedgerView', () => ({ default: () => null }));
vi.mock('../src/components/union/UnionOpsPanel', () => ({ default: () => null }));
vi.mock('../src/components/union/UnionClubGovernance', () => ({ default: () => null }));
vi.mock('../src/lib/supabase', () => ({
  supabase: {
    from: (table: string) => {
      const q: any = {
        maybeSingle: async () => ({
          error: null,
          data:
            table === 'unions'
              ? { id: ID, name: 'Union', owner_id: ID, created_at: '2026-08-31T00:00:00Z' }
              : table === 'union_wallets'
                ? // An unread column arrives as null; a real zero is a zero.
                  { id: 'w', union_id: ID, chip_balance: null, rake_wallet: null, bbj_wallet: 0 }
                : null,
        }),
        then: (done: (value: unknown) => unknown) =>
          Promise.resolve({ data: [], error: null, count: 0 }).then(done),
      };
      for (const m of ['select', 'eq', 'in', 'or', 'order', 'limit', 'range', 'abortSignal'])
        q[m] = () => q;
      return q;
    },
    rpc: (name: string) => {
      const data =
        name === 'fn_is_union_operator'
          ? true
          : name === 'fn_club_money_panel'
            ? { authorized: true, scope: 'club', in_union: false, club_rake_treasury: 9, bbj: {} }
            : name === 'get_my_full_profile'
              ? { diamonds: 1 }
              : [];
      const q: any = Promise.resolve({ data, error: null });
      q.select = q.eq = q.order = q.range = q.abortSignal = q.maybeSingle = () => q;
      return q;
    },
  },
}));

import DynamicWallet from '../src/components/wallet/DynamicWallet';
import UnionDashboardPage from '../src/pages/UnionDashboardPage';

afterEach(() => {
  cleanup();
  localStorage.clear();
  fx.opened.length = 0;
});

describe('a wallet row opens something or is a plain readout', () => {
  const wallet = (props: Partial<React.ComponentProps<typeof DynamicWallet>>) =>
    render(<DynamicWallet userId={ID} clubId={ID} role="owner" {...props} />);
  const row = (c: HTMLElement, key: string) => c.querySelector(`[data-wallet-key="${key}"]`)!;

  it.each([
    ['club', ['rake_treasury', 'spins_wallet', 'backup_bbj', 'club_bank']],
    ['union', ['union_bank', 'union_rake', 'union_backup_bbj', 'union_promo', 'union_spins']],
  ] as const)('%s rows without a handler are not controls', async (variant, keys) => {
    const { container } = wallet({ variant });
    await screen.findByLabelText('Wallet Balances');
    for (const key of keys) {
      expect(row(container, key), key).not.toHaveAttribute('role');
      expect(row(container, key), key).not.toHaveAttribute('tabindex');
    }
  });

  it('a row with a handler still opens it', async () => {
    const onOpenClubRake = vi.fn();
    const { container } = wallet({ onOpenClubRake });
    await screen.findByLabelText('Wallet Balances');
    fireEvent.click(row(container, 'rake_treasury'));
    expect(onOpenClubRake).toHaveBeenCalledWith(9);
    expect(row(container, 'spins_wallet')).not.toHaveAttribute('role');
  });
});

describe('the union dashboard never opens a wallet on a balance it did not read', () => {
  const page = (tab: string) =>
    render(
      <MemoryRouter initialEntries={[`/unions/${ID}/operations?tab=${tab}`]}>
        <Routes>
          <Route path="/unions/:unionId/operations" element={<UnionDashboardPage />} />
        </Routes>
      </MemoryRouter>
    );
  const last = () => fx.opened.at(-1);

  it('passes null from every Wallet tile, and a real zero as zero', async () => {
    page('wallet');
    for (const name of ['Open Weekly Rake Wallet', 'Open Promo Wallet', 'Open Spin Reserve']) {
      fireEvent.click(await screen.findByRole('button', { name }));
      expect(last()?.balance, name).toBeNull();
    }
    fireEvent.click(screen.getByRole('button', { name: 'Open BBJ Reserve Wallet' }));
    expect(last()?.balance).toBe(0);
  });

  it('passes null from Overview, including through the treasury detail', async () => {
    page('overview');
    fireEvent.click(await screen.findByRole('button', { name: 'Open Chip Balance' }));
    expect(last()?.balance).toBeNull();
    for (const name of ['Open Spin Reserve', 'Open Spins Treasury']) {
      fireEvent.click(screen.getByRole('button', { name }));
      expect(last()?.balance, name).toBeNull();
    }
    for (const name of ['Open Rake Treasury', 'Open BBJ Pool']) {
      fireEvent.click(screen.getByRole('button', { name }));
      fireEvent.click(screen.getByRole('button', { name: 'Send From This Wallet' }));
      expect(last()?.balance, name).toBeNull();
    }
  });
});
