import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const USER_A = 'fade0000-0000-4000-8000-000000000001';

const mocks = vi.hoisted(() => ({
  toast: {
    error: vi.fn(),
    success: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
  },
  confirmDialog: vi.fn(),
  emit: vi.fn(),
  checkoutProviderReadyForCurrentPlatform: vi.fn(),
  isNativeMarketplaceRuntime: vi.fn(),
  startCheckout: vi.fn(),
  storeFetch: vi.fn(),
}));

vi.mock('../../src/components/common/Toast', () => ({ useToast: () => mocks.toast }));
vi.mock('../../src/components/common/confirmDialog', () => ({
  confirmDialog: mocks.confirmDialog,
}));
vi.mock('../../src/core/MasterBus', () => ({ masterBus: { emit: mocks.emit } }));
vi.mock('../../src/pages/marketplace/marketplaceShared', async () => {
  const actual = await vi.importActual<
    typeof import('../../src/pages/marketplace/marketplaceShared')
  >('../../src/pages/marketplace/marketplaceShared');
  return {
    ...actual,
    checkoutProviderReadyForCurrentPlatform: mocks.checkoutProviderReadyForCurrentPlatform,
    isNativeMarketplaceRuntime: mocks.isNativeMarketplaceRuntime,
    startCheckout: mocks.startCheckout,
    storeFetch: mocks.storeFetch,
  };
});

import MembershipTab from '../../src/pages/marketplace/MembershipTab';
import { vipUsd } from '../../src/lib/arenaDisplay/vipUsd';
import {
  type StoreCatalog,
  type VipPlan,
  type WalletInfo,
} from '../../src/pages/marketplace/marketplaceShared';

/*
 * VIP IS BOUGHT WITH MONEY ONLY (Dan, 2026-12-22).
 *
 * This file used to hold seven tests of the "Pay N Diamonds" button: its
 * protected request, its replay and its refusals. The button and everything
 * behind it are gone, so those tests are gone with it. What is pinned now is
 * the absence: whatever the catalog says about Diamond checkout, whatever the
 * wallet holds and whatever an old tab left in sessionStorage, the tab offers
 * no Diamond payment for VIP and never calls the retired route.
 */

const plan = (overrides: Partial<VipPlan> = {}): VipPlan => ({
  id: 'vip-monthly',
  planKey: 'monthly',
  checkoutPlan: 'vip-monthly',
  name: 'VIP Monthly',
  period: 'Month',
  priceUsd: 20,
  priceDiamonds: 2000,
  features: ['Every VIP Feature'],
  cardCheckoutReady: true,
  diamondCheckoutReady: false,
  ...overrides,
});

const wallet = (overrides: Partial<WalletInfo> = {}): WalletInfo => ({
  diamonds: 500000,
  isVip: false,
  vipTier: null,
  vipExpiresAt: null,
  loaded: true,
  error: null,
  ...overrides,
});

function renderMembership(
  props: { plans?: VipPlan[]; wallet?: WalletInfo; catalogVerified?: boolean } = {}
) {
  const plans = props.plans ?? [plan()];
  const catalog: StoreCatalog = {
    diamondPackages: [],
    vipPlans: plans,
    shopCategories: [
      { name: 'Time Banks', grantType: 'time_bank', grantUnit: 'uses', secondsPerUse: 20 },
      { name: 'Throwables', grantType: 'throwable', grantUnit: 'throws' },
    ],
    fromServer: true,
  };
  return render(
    <MembershipTab
      clubId="club-1"
      userId={USER_A}
      wallet={props.wallet ?? wallet()}
      plans={plans}
      catalogVerified={props.catalogVerified ?? true}
      refreshCatalogForPurchase={vi.fn(async () => catalog)}
      onWalletChanged={vi.fn()}
    />
  );
}

const diamondPaymentControls = () =>
  screen
    .queryAllByRole('button')
    .filter((button) =>
      /diamond/i.test(`${button.textContent || ''} ${button.getAttribute('aria-label') || ''}`)
    );

describe('MembershipTab never sells VIP for Diamonds', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sessionStorage.clear();
    mocks.checkoutProviderReadyForCurrentPlatform.mockReturnValue(true);
    mocks.isNativeMarketplaceRuntime.mockReturnValue(false);
    mocks.confirmDialog.mockResolvedValue(true);
    mocks.startCheckout.mockResolvedValue(undefined);
    // The first-month eligibility read; nothing else may reach the store API.
    mocks.storeFetch.mockResolvedValue({ success: true, eligible: false });
  });

  afterEach(() => {
    cleanup();
    sessionStorage.clear();
  });

  it('shows no Diamond payment on any term, even when the catalog still says Diamond checkout is ready', async () => {
    renderMembership({
      plans: [
        plan({ diamondCheckoutReady: true }),
        plan({
          id: 'vip-yearly',
          planKey: 'yearly',
          checkoutPlan: 'vip-yearly',
          name: 'VIP Yearly',
          period: 'Year',
          priceUsd: 200,
          priceDiamonds: 20000,
          diamondCheckoutReady: true,
        }),
        plan({
          id: 'vip-lifetime',
          planKey: 'lifetime',
          checkoutPlan: 'vip-lifetime',
          name: 'VIP Lifetime',
          period: 'One Payment',
          priceUsd: 500,
          priceDiamonds: 50000,
          diamondCheckoutReady: true,
        }),
      ],
    });
    await waitFor(() => expect(screen.getAllByRole('button').length).toBeGreaterThan(0));
    expect(diamondPaymentControls()).toEqual([]);
    expect(screen.queryByText(/Pay [\d,]+ Diamonds/)).toBeNull();
    expect(screen.queryByText(/Diamond-Paid/)).toBeNull();
    // The price on every card is dollars, never a Diamond figure.
    expect(screen.queryByText(/^[\d,]+ Diamonds$/)).toBeNull();
  });

  it('offers a disabled notice, not a Diamond button, when Card checkout is not available', async () => {
    mocks.checkoutProviderReadyForCurrentPlatform.mockReturnValue(false);
    renderMembership({ plans: [plan({ cardCheckoutReady: false, diamondCheckoutReady: true })] });
    const notice = await screen.findByRole('button', { name: 'Card Checkout Unavailable' });
    await waitFor(() => expect(notice).toBeDisabled());
    expect(diamondPaymentControls()).toEqual([]);
    expect(screen.getByText(vipUsd(20))).toBeTruthy();
  });

  it('ignores a pending Diamond purchase an older tab left behind and never calls the retired route', async () => {
    sessionStorage.setItem(
      `marketplace-purchase:${USER_A}:vip-diamonds:monthly`,
      JSON.stringify({ requestId: 'fade0000-0000-4000-8000-00000000abcd', payloadKey: 'old' })
    );
    renderMembership();
    await waitFor(() => expect(screen.getAllByRole('button').length).toBeGreaterThan(0));
    expect(screen.queryByRole('button', { name: /Verify/ })).toBeNull();
    for (const button of screen.getAllByRole('button')) {
      if (!(button as HTMLButtonElement).disabled) {
        await act(async () => {
          fireEvent.click(button);
        });
      }
    }
    const paths = mocks.storeFetch.mock.calls.map((call) => String(call[0]));
    expect(paths.filter((path) => path.includes('purchase-vip-with-diamonds'))).toEqual([]);
    expect(mocks.confirmDialog).not.toHaveBeenCalled();
  });

  it('shows a Lifetime member the plan as included, with nothing to buy', async () => {
    renderMembership({ wallet: wallet({ isVip: true, vipTier: 'lifetime' }) });
    const included = await screen.findByRole('button', { name: 'Included With Lifetime VIP' });
    await waitFor(() => expect(included).toBeDisabled());
    expect(diamondPaymentControls()).toEqual([]);
  });
});
