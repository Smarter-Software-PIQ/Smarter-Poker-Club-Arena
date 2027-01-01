/**
 * LAW: PROMO RULES DISCLOSURES, FREEROLL / FREE BUY NOTICES, AND UNIFIED
 * CASH-OUT ELIGIBILITY UX.
 *
 * - Published promo terms and /legal/promotions disclose that Freeroll / Free Buy
 *   winnings and promo-funded Leaderboard awards are credited as Promo Chips
 *   subject to 2x profit and 4x principal play-through.
 * - Tournament registration confirmation and details disclose freeroll Promo Chip
 *   rules and link to /legal/tos#promo-play-through.
 * - Free Buy Add-On dialog discloses Free Buy Promo Chip rules before acceptance.
 * - Promo Play-Through help panel shows hourly / cash-out refresh freshness and
 *   links directly to /legal/tos#promo-play-through while keeping the collapsed
 *   ring compact.
 * - CashoutRequestModal renders a unified pre-submit eligibility summary
 *   (Wallet Balance, Promo Locked, Available To Cash Out, Minimum Cash Out,
 *   exact shortfall, and rules link) and separates pending weekly rakeback.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { webcrypto } from 'node:crypto';

const mocks = vi.hoisted(() => ({
  readMyPromoPlayThrough: vi.fn(),
  getPlayerCashouts: vi.fn(),
  readPlayerBalance: vi.fn(),
  rpc: vi.fn(),
}));

vi.mock('../src/lib/supabase', () => ({
  supabase: {
    rpc: mocks.rpc,
    from: vi.fn(() => ({
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      order: vi.fn().mockReturnThis(),
      limit: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn().mockResolvedValue({ data: null, error: null }),
    })),
  },
}));

vi.mock('../src/services/PromoPlayThroughService', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/services/PromoPlayThroughService')>();
  return {
    ...actual,
    readMyPromoPlayThrough: (...args: unknown[]) => mocks.readMyPromoPlayThrough(...args),
  };
});

vi.mock('../src/services/CashoutService', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/services/CashoutService')>();
  return {
    ...actual,
    cashoutService: {
      ...actual.cashoutService,
      getPlayerCashouts: (...args: unknown[]) => mocks.getPlayerCashouts(...args),
    },
  };
});

vi.mock('../src/services/WalletService', () => ({
  WalletService: {
    readPlayerBalance: (...args: unknown[]) => mocks.readPlayerBalance(...args),
  },
}));

vi.mock('../src/hooks/useAuthUser', () => ({
  useAuthUser: () => ({ user: { id: '11111111-1111-4111-8111-111111111111' } }),
}));

vi.mock('../src/core/IdentityDNA', () => ({
  getIdentityDNAStatus: () => ({
    loaded: true,
    authenticated: true,
    userId: '11111111-1111-4111-8111-111111111111',
  }),
}));

vi.mock('../src/core/MasterBus', () => ({
  masterBus: {
    emit: vi.fn(),
    subscribe: vi.fn(() => () => {}),
    getOrCreateChannel: () => ({
      on() {
        return this;
      },
      subscribe: vi.fn(),
    }),
    subscribeDebounced: () => () => {},
    removeRegisteredChannel: vi.fn(),
  },
}));

vi.mock('../src/utils/clubIdResolver', () => ({
  isUUID: (v: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v),
  resolveClubUUID: async (id: string) => id,
}));

vi.mock('../src/utils/strictClubIdResolver', () => ({
  resolveClubUUIDStrict: async (id: string) => id,
}));

vi.mock('../src/utils/settlementLock', () => ({
  checkSettlementLock: async () => ({ locked: false }),
}));

vi.mock('../src/services/SoundService', () => ({
  haptic: { light: vi.fn(), medium: vi.fn(), heavy: vi.fn() },
  soundService: { playBuyInConfirm: vi.fn() },
}));

vi.mock('../src/utils/vibrationGate', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/utils/vibrationGate')>()),
  fireVibration: vi.fn(),
}));

import {
  PROMO_PLAY_THROUGH_SENDER_TERMS,
  PROMO_PLAY_THROUGH_TERMS,
} from '../src/components/legal/promoPlayThroughTerms';
import PromotionsPage from '../src/pages/legal/PromotionsPage';
import {
  FREE_BUY_ADDON_PROMO_DISCLOSURE,
  FREEROLL_PROMO_DISCLOSURE,
  PROMO_RULES_PATH,
  isFreerollTournamentLike,
} from '../src/lib/freerollPromoDisclosure';
import { PROMO_FEE_FRESHNESS_NOTE, formatPromoGrantSourceLabel } from '../src/lib/promoGrantLabels';
import { parsePromoPlayThrough } from '../src/services/PromoPlayThroughService';
import { PromoPlayThroughFigure } from '../src/components/wallet/PromoPlayThroughProgress';
import AddOnModal from '../src/components/table/AddOnModal';
import { SignUpHost, signUpDialog } from '../src/components/tournament/signUpDialog';
import CashoutRequestModal from '../src/components/wallet/CashoutRequestModal';

const ROOT = resolve(import.meta.dirname, '..');
const read = (p: string) => readFileSync(resolve(ROOT, p), 'utf8');

const PLAYER_ID = '11111111-1111-4111-8111-111111111111';
const CLUB_ID = '22222222-2222-4222-8222-222222222222';

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('crypto', webcrypto);
  mocks.getPlayerCashouts.mockResolvedValue([]);
  mocks.readPlayerBalance.mockResolvedValue({ balance: 100 });
  mocks.readMyPromoPlayThrough.mockResolvedValue(
    parsePromoPlayThrough({
      success: true,
      locked: 70,
      wallet_locked: 60,
      wallet_profit_locked: 10,
      open_grants: 1,
      fee_target: 240,
      fee_progress: 60,
      fee_remaining: 180,
      percent: 25,
      wallet: 100,
      cashable: 30,
      next_expiry_at: null,
    })
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('published promo rules copy and /legal/promotions disclosures', () => {
  it('keeps TOS promo terms intact without banned dashes and routes in-app rules links to the plain-words guide', () => {
    expect(PROMO_PLAY_THROUGH_TERMS.startsWith(PROMO_PLAY_THROUGH_SENDER_TERMS)).toBe(true);
    expect(PROMO_RULES_PATH).toBe('/legal/promo-chips');
    for (const copy of [
      PROMO_PLAY_THROUGH_SENDER_TERMS,
      PROMO_PLAY_THROUGH_TERMS,
      FREEROLL_PROMO_DISCLOSURE,
      FREE_BUY_ADDON_PROMO_DISCLOSURE,
      PROMO_FEE_FRESHNESS_NOTE,
    ]) {
      expect(copy).not.toMatch(/[–—]/);
    }
    // Owner request, December 22, 2026: players found the 2x/4x wording confusing.
    for (const copy of [FREEROLL_PROMO_DISCLOSURE, FREE_BUY_ADDON_PROMO_DISCLOSURE]) {
      expect(copy).toContain(
        'You Can Play With Them Right Away. Pay 4 Times Their Amount In Fees To Cash Them Out'
      );
      expect(copy).toContain('Then 2 Times What You Win With Them In Fees');
      expect(copy).toContain('Cashouts Open 14 Days After Signup.');
      expect(copy).not.toMatch(/Quarter|5%|Steps/);
      expect(copy).toContain(
        'Every Promo Credit Adds 4 Times Its Amount To The Total. Deposits Do Not Bypass This Rule'
      );
      expect(copy).toContain('You Cannot Request Any Cashout While Promo Chips Need Fees');
      expect(copy).toContain('Collect Approved Cashouts On The 15th Of Every Month.');
      expect(copy).not.toMatch(/[24]x|Principal|Play-Through/);
    }
  });

  it('/legal/promotions renders anchored #promo-chips-play-through section with freeroll, leaderboard, and 2x/4x rules plus TOS cross-link', () => {
    const { container } = render(
      <MemoryRouter initialEntries={['/legal/promotions']}>
        <PromotionsPage />
      </MemoryRouter>
    );
    const anchoredSection = container.querySelector('#promo-chips-play-through');
    expect(anchoredSection).not.toBeNull();
    expect(anchoredSection?.textContent).toContain('Promo Chips And Play-Through Requirements');
    expect(anchoredSection?.textContent).toContain(PROMO_PLAY_THROUGH_TERMS);
    expect(anchoredSection?.textContent).toContain(
      'All Freeroll And Free Buy Winnings (Prizes, Bounties, And Satellite Awards) And Promo-Funded Leaderboard Awards Are Issued As Promo Chips Under These Same Rules.'
    );
    const tosCrossLink = screen.getByRole('link', {
      name: 'Terms Of Service (Promo Play Through)',
    });
    expect(tosCrossLink).toHaveAttribute('href', '/legal/tos#promo-play-through');
    const tournamentLink = screen.getByRole('link', { name: 'Promo Play Through Rules' });
    expect(tournamentLink).toHaveAttribute('href', '/legal/tos#promo-play-through');
  });
});

describe('freeroll predicate and promo grant source labels', () => {
  it('isFreerollTournamentLike matches the exact DB predicate', () => {
    expect(isFreerollTournamentLike({ buy_in_amount: 0 })).toBe(true);
    expect(isFreerollTournamentLike({ buy_in_amount: -5 })).toBe(true);
    expect(isFreerollTournamentLike({ buy_in_amount: null })).toBe(true);
    expect(isFreerollTournamentLike({ buy_in_amount: 10, free_buy: true })).toBe(true);
    expect(isFreerollTournamentLike({ buy_in_amount: 10, tournament_type: 'FREEROLL' })).toBe(true);
    expect(isFreerollTournamentLike({ buy_in_amount: 10, tournament_type: 'freeroll' })).toBe(true);
    expect(
      isFreerollTournamentLike({ buy_in_amount: 10, free_buy: false, tournament_type: 'MTT' })
    ).toBe(false);
    expect(isFreerollTournamentLike(null)).toBe(false);
    expect(isFreerollTournamentLike(undefined)).toBe(false);
  });

  it('formatPromoGrantSourceLabel maps freeroll, leaderboard, and all promo grant kinds cleanly', () => {
    expect(formatPromoGrantSourceLabel('club_promo', 'freeroll_win:abc-123')).toBe(
      'Freeroll Winnings'
    );
    expect(formatPromoGrantSourceLabel('union_promo', 'leaderboard_win:week-12')).toBe(
      'Leaderboard Promo'
    );
    expect(formatPromoGrantSourceLabel('wheel_prize', null)).toBe('Wheel Prize');
    expect(formatPromoGrantSourceLabel('promo_ticket_prize', null)).toBe('Promo Ticket');
    expect(formatPromoGrantSourceLabel('promo_ticket_redeem', null)).toBe('Promo Ticket');
    expect(formatPromoGrantSourceLabel('union_promo', null)).toBe('Union Promo');
    expect(formatPromoGrantSourceLabel('club_promo', null)).toBe('Club Promo');
    expect(formatPromoGrantSourceLabel('agent_promo', null)).toBe('Agent Promo');
    expect(formatPromoGrantSourceLabel('unknown_kind', null)).toBe('Promo Chips');
    expect(formatPromoGrantSourceLabel(null, null)).toBe('Promo Chips');
  });
});

describe('freeroll registration and Free Buy add-on disclosures', () => {
  it('SignUpHost displays FREEROLL_PROMO_DISCLOSURE and Promo Rules link for freerolls and omits for paid events', async () => {
    render(
      <MemoryRouter>
        <SignUpHost />
      </MemoryRouter>
    );

    let freerollPromise!: Promise<boolean>;
    act(() => {
      freerollPromise = signUpDialog({
        name: 'Daily Free Buy',
        buyInAmount: 0,
        buyInFee: 0,
        unitCents: 1,
        userId: PLAYER_ID,
        clubId: CLUB_ID,
      });
    });

    const disclosure = await screen.findByTestId('signup-freeroll-promo-disclosure');
    expect(disclosure.textContent).toContain(FREEROLL_PROMO_DISCLOSURE);
    const rulesLink = screen.getByRole('link', { name: 'Promo Rules' });
    expect(rulesLink).toHaveAttribute('href', PROMO_RULES_PATH);

    fireEvent.click(screen.getByRole('button', { name: 'Cancel Sign Up' }));
    await act(async () => {
      await freerollPromise;
    });

    let paidPromise!: Promise<boolean>;
    act(() => {
      paidPromise = signUpDialog({
        name: 'Evening Deepstack',
        buyInAmount: 50,
        buyInFee: 5,
        unitCents: 1,
        userId: PLAYER_ID,
        clubId: CLUB_ID,
      });
    });

    await screen.findByRole('dialog');
    expect(screen.queryByTestId('signup-freeroll-promo-disclosure')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel Sign Up' }));
    await act(async () => {
      await paidPromise;
    });
  });

  it('AddOnModal renders FREE_BUY_ADDON_PROMO_DISCLOSURE when isFreeBuy is true and omits when false', () => {
    const baseProps = {
      isVisible: true,
      arenaAsset: 'chips' as const,
      addOnCost: 1,
      addOnFee: 0,
      addOnChips: 10000,
      walletBalance: 50,
      timeRemaining: 60,
      onAccept: vi.fn().mockResolvedValue(true),
      onDecline: vi.fn(),
    };

    const { rerender } = render(<AddOnModal {...baseProps} isFreeBuy />);
    const note = screen.getByTestId('addon-free-buy-promo-disclosure');
    expect(note.textContent).toBe(FREE_BUY_ADDON_PROMO_DISCLOSURE);

    rerender(<AddOnModal {...baseProps} isFreeBuy={false} />);
    expect(screen.queryByTestId('addon-free-buy-promo-disclosure')).toBeNull();
  });

  it('wires freeroll disclosure in DetailOverviewTab and isFreeBuy through TablePage and TableModalsLayer', () => {
    const detailTab = read('src/components/tournament/details/DetailOverviewTab.tsx');
    expect(detailTab).toContain('isFreerollTournamentLike(tournament)');
    expect(detailTab).toContain('FREEROLL_PROMO_DISCLOSURE');
    expect(detailTab).toContain('PromoRulesInlineLink');

    const tablePage = read('src/pages/TablePage.tsx');
    expect(tablePage).toContain('isFreerollTournamentLike');
    expect(tablePage).toContain('isFreeBuy: addonData.isFreeBuy === true');

    const modalsLayer = read('src/components/table/TableModalsLayer.tsx');
    expect(modalsLayer).toContain('isFreeBuy={addOnPeriod.isFreeBuy === true}');
  });
});

describe('promo play-through help panel freshness cue and rules link', () => {
  it('shows freshness cue and /legal/tos#promo-play-through link inside the ? help panel', async () => {
    const summary = parsePromoPlayThrough({
      success: true,
      locked: 50,
      wallet_locked: 50,
      open_grants: 1,
      fee_target: 200,
      fee_progress: 124,
      fee_remaining: 76,
      percent: 62,
      wallet: 80,
      cashable: 30,
      next_expiry_at: null,
    });

    const view = render(
      <MemoryRouter>
        <PromoPlayThroughFigure summary={summary} />
      </MemoryRouter>
    );

    const help = screen.getByLabelText('Promo Play Through Details');
    const details = help.closest('details')!;
    const panel = document.getElementById(help.getAttribute('aria-controls')!)!;

    // Collapsed ring remains compact.
    expect(
      Array.from(view.container.querySelector('section')!.children)
        .filter((el) => el.tagName !== 'DETAILS')
        .map((el) => el.textContent)
        .join('')
    ).toBe('62%');

    fireEvent.click(help);
    fireEvent(details, new Event('toggle'));
    await waitFor(() => expect(panel.hidden).toBe(false));

    expect(panel.textContent).toContain(PROMO_FEE_FRESHNESS_NOTE);
    const link = screen.getByRole('link', { name: 'How Promo Chips Work' });
    expect(panel.contains(link)).toBe(true);
    expect(link).toHaveAttribute('href', PROMO_RULES_PATH);
  });
});

describe('unified cash-out eligibility summary and pending rakeback separation', () => {
  it('renders wallet balance, promo locked, available cashable, minimum cash out, exact shortfall, rules link, and pending rakeback note', async () => {
    render(
      <MemoryRouter>
        <CashoutRequestModal
          isOpen
          onClose={vi.fn()}
          playerId={PLAYER_ID}
          clubId={CLUB_ID}
          currentBalance={100}
          minCashout={50}
          pendingRakeback={15.5}
        />
      </MemoryRouter>
    );

    await waitFor(() => expect(screen.getByTestId('cashout-promo-locked-row')).toBeInTheDocument());

    const summary = screen.getByTestId('cashout-eligibility-summary');
    expect(summary.textContent).toContain('Wallet Balance');
    expect(summary.textContent).toContain('100.00 Chips');
    expect(screen.getByTestId('cashout-promo-locked-row').textContent).toContain('70.00 Chips');
    expect(screen.getByTestId('cashout-available-row').textContent).toContain('30.00 Chips');
    expect(screen.getByTestId('cashout-min-row').textContent).toContain('50.00 Chips');
    expect(screen.getByTestId('cashout-shortfall-note').textContent).toBe(
      '20.00 More Cashable Chips Needed To Reach The 50.00 Minimum.'
    );

    const rulesLinks = screen.getAllByRole('link', { name: 'How Promo Chips Work' });
    expect(
      rulesLinks.some((el) => summary.contains(el) && el.getAttribute('href') === PROMO_RULES_PATH)
    ).toBe(true);

    expect(screen.getByTestId('cashout-pending-rakeback').textContent).toBe(
      'Pending Weekly Rakeback: 15.50 (Not Yet Credited To Wallet)'
    );
  });

  it('wires read-only pending rakeback separation in CashierPage without adding forbidden RPCs', () => {
    const cashier = read('src/pages/CashierPage.tsx');
    expect(cashier).toContain(".from('rakeback_periods')");
    expect(cashier).toContain(
      'pendingRakeback={pendingRakeback > 0 ? pendingRakeback : undefined}'
    );
  });
});
