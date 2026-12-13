import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { unionWalletIntentRpc } from '../helpers/unionWalletIntentRpc';

const fx = vi.hoisted(() => ({
  rpc: vi.fn(),
  reportError: vi.fn(),
  unionOwner: '11111111-1111-4111-8111-111111111111',
}));

const durableIntents = unionWalletIntentRpc();

function pageable(value: unknown) {
  const p = Promise.resolve(value) as Promise<unknown> & {
    order: () => unknown;
    range: () => unknown;
  };
  p.order = () => p;
  p.range = () => p;
  return p;
}

const fromChain = (table?: string) => {
  const chain: Record<string, unknown> = {};
  chain.select = () => chain;
  for (const m of ['eq', 'in', 'order', 'limit', 'contains']) {
    chain[m] = () => chain;
  }
  chain.then = (resolve: (v: { data: unknown[]; error: null }) => void) => {
    resolve({
      data:
        table === 'unions'
          ? [{ owner_id: fx.unionOwner }]
          : table === 'union_clubs'
            ? [{ club_id: 'c-1', clubs: { name: 'Club One' } }]
            : [],
      error: null,
    });
  };
  return chain;
};

vi.mock('@/lib/supabase', () => ({
  supabase: {
    rpc: (name: string, args: Record<string, unknown>) =>
      durableIntents.call(name, args, () => fx.rpc(name, args)),
    from: (table: string) => fromChain(table),
  },
}));
vi.mock('@/utils/errorReporter', () => ({ reportError: fx.reportError }));
vi.mock('@/hooks/useAuthUser', () => ({
  useAuthUser: () => ({
    user: { id: '11111111-1111-4111-8111-111111111111' },
    isAuthenticated: true,
    isHydrating: false,
  }),
}));
vi.mock('@/services/UnionApiService', () => ({
  unionApi: {
    promoSend: vi.fn().mockResolvedValue({ success: true }),
    sendToClub: vi.fn().mockResolvedValue({ success: true }),
  },
}));

import OwnerWalletClaims from '@/components/wallet/OwnerWalletClaims';
import UnionWalletModal from '@/components/union/UnionWalletModal';

const CLAIM_ROW = {
  op_id: 'op-claim-1',
  holder_id: 'holder-1',
  holder_name: 'Donkey',
  source: 'player_wallet' as const,
  destination: 'agent_wallet' as const,
  requested_amount: 100,
  collected_amount: 0,
  outstanding_amount: 0,
  outstanding_amount_text: '100.00',
  cancelled_amount_text: '0.00',
  opened_at: '2026-12-12T01:00:00Z',
  status: 'queued',
  pending_reason: 'promo_restricted',
  promo_restricted_amount: '100.00',
};

beforeEach(() => {
  durableIntents.clear();
  localStorage.clear();
  fx.rpc.mockReset();
  fx.reportError.mockReset();
});

afterEach(() => {
  cleanup();
});

describe('OwnerWalletClaims & UnionWalletModal hardening (#13247)', () => {
  it('avoids double-fetching on mount when autoExpandKey > 0 and uses text amounts for release controls', async () => {
    fx.rpc.mockResolvedValue({ data: [CLAIM_ROW], error: null });

    render(
      <OwnerWalletClaims
        clubId="club-a"
        memberName={() => undefined}
        actionClassName="btn"
        autoExpandKey={1}
      />
    );

    expect(await screen.findByText('Donkey')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Release Remaining 100' })).toBeTruthy();
    expect(fx.rpc.mock.calls.filter(([fn]) => fn === 'fn_owner_wallet_claims')).toHaveLength(1);
  });

  it('prevents double-submit on Release via busyRef and reports + preserves errors on failure', async () => {
    let resolveCancel!: (value: unknown) => void;
    fx.rpc.mockImplementation((fn: string) => {
      if (fn === 'fn_owner_wallet_claims') {
        return Promise.resolve({ data: [CLAIM_ROW], error: null });
      }
      if (fn === 'fn_cancel_owner_wallet_claim') {
        return new Promise((resolve) => {
          resolveCancel = resolve;
        });
      }
      return Promise.resolve({ data: null, error: null });
    });

    render(
      <OwnerWalletClaims
        clubId="club-a"
        memberName={() => undefined}
        actionClassName="btn"
        autoExpandKey={1}
      />
    );

    const releaseBtn = await screen.findByRole('button', { name: 'Release Remaining 100' });
    fireEvent.click(releaseBtn);
    fireEvent.click(releaseBtn);

    expect(fx.rpc.mock.calls.filter(([fn]) => fn === 'fn_cancel_owner_wallet_claim')).toHaveLength(
      1
    );

    await act(async () => {
      resolveCancel({ data: { success: false }, error: new Error('RPC refused') });
    });

    expect(await screen.findByRole('alert')).toHaveTextContent(
      /The Release Could Not Be Verified/i
    );
    expect(fx.reportError).toHaveBeenCalledWith(expect.any(Error), 'OwnerWalletClaims.release');
  });

  it('discards stale loads when clubId changes and clears rows when clubId becomes null', async () => {
    let resolveClubA!: (value: unknown) => void;
    fx.rpc.mockImplementation((fn: string, args: Record<string, unknown>) => {
      if (fn === 'fn_owner_wallet_claims') {
        if (args.p_club_id === 'club-a') {
          return new Promise((resolve) => {
            resolveClubA = resolve;
          });
        }
        return Promise.resolve({
          data: [{ ...CLAIM_ROW, op_id: 'op-club-b', holder_name: 'ClubBHolder' }],
          error: null,
        });
      }
      return Promise.resolve({ data: null, error: null });
    });

    const { rerender } = render(
      <OwnerWalletClaims
        clubId="club-a"
        memberName={() => undefined}
        actionClassName="btn"
        autoExpandKey={1}
      />
    );

    // Switch to club-b before club-a resolves.
    rerender(
      <OwnerWalletClaims
        clubId="club-b"
        memberName={() => undefined}
        actionClassName="btn"
        autoExpandKey={1}
      />
    );
    expect(await screen.findByText('ClubBHolder')).toBeTruthy();

    // Now stale club-a response arrives -> must NOT overwrite club-b's rows!
    await act(async () => {
      resolveClubA({ data: [CLAIM_ROW], error: null });
    });
    expect(screen.getByText('ClubBHolder')).toBeTruthy();
    expect(screen.queryByText('Donkey')).toBeNull();

    // When clubId becomes null, previous club's rows are cleared immediately.
    rerender(
      <OwnerWalletClaims
        clubId={null}
        memberName={() => undefined}
        actionClassName="btn"
        autoExpandKey={1}
      />
    );
    expect(screen.queryByText('ClubBHolder')).toBeNull();
  });

  it('does not invoke onClose when UnionWalletModal unmounts while an owner claim RPC is in flight', async () => {
    let resolveClaim!: (value: unknown) => void;
    fx.rpc.mockImplementation((fn: string) => {
      if (fn === 'fn_union_player_directory') {
        return pageable({
          data: [
            {
              user_id: 'u-2',
              username: 'fish',
              display_name: 'Fish',
              avatar_url: null,
              club_id: 'c-1',
              club_name: 'Club One',
              member_role: 'member',
              member_status: 'active',
            },
          ],
          error: null,
        });
      }
      if (fn === 'fn_owner_wallet_claim_back') {
        return new Promise((resolve) => {
          resolveClaim = resolve;
        });
      }
      return Promise.resolve({ data: null, error: null });
    });

    const onClose = vi.fn();
    const { unmount } = render(
      <UnionWalletModal
        isOpen
        onClose={onClose}
        unionId="aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
        walletKey="chips"
        walletLabel="Union Bank"
        balance={5000}
      />
    );

    fireEvent.click(await screen.findByText(/^Fish$/i));
    fireEvent.click(await screen.findByRole('button', { name: /pull back from Fish/i }));
    fireEvent.change(screen.getByPlaceholderText('Amount'), { target: { value: '50' } });
    fireEvent.click(screen.getByRole('button', { name: /^pull from Fish$/i }));

    await waitFor(() =>
      expect(fx.rpc).toHaveBeenCalledWith('fn_owner_wallet_claim_back', expect.anything())
    );

    // Unmount modal while claim RPC is still in flight.
    unmount();

    await act(async () => {
      resolveClaim({
        data: { success: true, collected_amount: 50, outstanding_amount: 0 },
        error: null,
        status: 200,
      });
    });

    expect(onClose).not.toHaveBeenCalled();
  });

  it('surfaces maintenance freeze (55006), revoked session (28000), 2FA (P0428) and server refusals on Release Remaining', async () => {
    const cases: Array<{
      reply: { data: unknown; error: unknown };
      expected: RegExp;
    }> = [
      {
        reply: { data: null, error: { code: '55006', message: 'PLATFORM_FROZEN: maintenance' } },
        expected: /Short Maintenance Break/i,
      },
      {
        reply: { data: null, error: { code: '28000', message: 'SESSION_REVOKED: signed out' } },
        expected: /Session Has Signed Out/i,
      },
      {
        reply: { data: null, error: { code: 'P0428', message: 'SECOND_FACTOR_REQUIRED: aal2' } },
        expected: /Confirm Your Authenticator Code/i,
      },
      {
        reply: { data: { success: false, error: 'Claim Is Already Settled' }, error: null },
        expected: /Claim Is Already Settled/i,
      },
    ];

    for (const c of cases) {
      fx.rpc.mockReset();
      fx.rpc.mockImplementation((fn: string) => {
        if (fn === 'fn_owner_wallet_claims') {
          return Promise.resolve({ data: [CLAIM_ROW], error: null });
        }
        if (fn === 'fn_cancel_owner_wallet_claim') {
          return Promise.resolve(c.reply);
        }
        return Promise.resolve({ data: null, error: null });
      });

      const view = render(
        <OwnerWalletClaims
          clubId="club-a"
          memberName={() => undefined}
          actionClassName="btn"
          autoExpandKey={1}
        />
      );

      fireEvent.click(await screen.findByRole('button', { name: 'Release Remaining 100' }));
      expect(await screen.findByRole('alert')).toHaveTextContent(c.expected);
      view.unmount();
    }
  });

  it('CashierTradePage claimBack and claimToBank sanitize errors via safeErrorMessage', () => {
    const src = readFileSync(
      join(__dirname, '..', '..', 'src', 'pages', 'CashierTradePage.tsx'),
      'utf8'
    );
    expect(src).toContain("reportError(e, 'CashierTradePage.claimBack');");
    expect(src).toContain("reportError(e, 'CashierTradePage.claimToBank');");
    expect(src).not.toContain("toast?.error?.((e as Error).message || 'Claim Back Failed')");
    const matches = src.match(/safeErrorMessage\(e,\s*'Claim Back Failed'\)/g) ?? [];
    expect(matches.length).toBeGreaterThanOrEqual(2);
  });
});
