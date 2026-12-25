/**
 * LAW: PHASE 2 TRACK C - PLAYER LIVE PROMO REFRESH, ONE-TAP MAX CASHABLE,
 * 5-POINT ELIGIBILITY CHECKLIST, SUPPORT SUMMARY COPY, CASHOUT TIMELINE,
 * AND DISMISSIBLE 48-HOUR PROMO EXPIRY BANNER.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { webcrypto } from 'node:crypto';

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  getPlayerCashouts: vi.fn(),
  navigate: vi.fn(),
}));

vi.mock('react-router-dom', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-router-dom')>();
  return {
    ...actual,
    useNavigate: () => mocks.navigate,
  };
});

vi.mock('../src/lib/supabase', () => ({
  supabase: {
    rpc: (...args: unknown[]) => mocks.rpc(...args),
  },
}));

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

vi.mock('../src/utils/vibrationGate', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/utils/vibrationGate')>()),
  fireVibration: vi.fn(),
}));

import {
  refreshMyPromoPlayThrough,
  readMyCashoutTimeline,
  triggerPostSessionPromoRefresh,
  resetPostSessionPromoRefreshThrottle,
} from '../src/services/PromoPlayThroughService';
import { PromoPlayThroughProgress } from '../src/components/wallet/PromoPlayThroughProgress';
import CashoutRequestModal from '../src/components/wallet/CashoutRequestModal';
import { PromoExpiryBanner } from '../src/components/promo/PromoExpiryBanner';
import { PROMO_RULES_PATH } from '../src/lib/freerollPromoDisclosure';

const ROOT = resolve(import.meta.dirname, '..');
const read = (p: string) => readFileSync(resolve(ROOT, p), 'utf8');

const PLAYER_ID = '11111111-1111-4111-8111-111111111111';
const CLUB_ID = '22222222-2222-4222-8222-222222222222';

function makeRpcQuery(payload: unknown, error: unknown = null) {
  return {
    setHeader: vi.fn().mockReturnThis(),
    abortSignal: vi.fn().mockResolvedValue({ data: payload, error }),
  };
}

function makePromoPayload(overrides: Record<string, unknown> = {}) {
  return {
    success: true,
    refreshed_live: true,
    computed_at: new Date().toISOString(),
    expiring_soon_48h: {
      has_expiring: false,
      amount: 0,
      earliest_expires_at: null,
      hours_remaining: null,
      grant_count: 0,
    },
    locked: 50,
    wallet_locked: 50,
    wallet_profit_locked: 0,
    open_grants: 1,
    fee_target: 200,
    fee_progress: 80,
    fee_remaining: 120,
    percent: 40,
    wallet: 500,
    cashable: 450,
    next_expiry_at: null,
    ...overrides,
  };
}

function makeTimelinePayload(overrides: Record<string, unknown> = {}) {
  return {
    success: true,
    club_id: CLUB_ID,
    min_cashout: 50,
    cooldown_hours: 12,
    cooldown_next_eligible_at: null,
    last_approved_at: null,
    max_cashout_per_request: 300,
    max_daily_cashout: 400,
    used_24h: 150,
    pending_count: 0,
    has_pending_request: false,
    items: [
      {
        id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        amount: 150,
        status: 'approved',
        player_note: 'please pay',
        agent_note: 'Paid via transfer',
        created_at: '2026-12-20T18:00:00Z',
        acknowledged_at: '2026-12-20T18:15:00Z',
        completed_at: '2026-12-20T18:20:00Z',
        cancelled_at: null,
        updated_at: '2026-12-20T18:20:00Z',
      },
      {
        id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        amount: 75,
        status: 'rejected',
        player_note: null,
        agent_note: 'Verify handle first',
        created_at: '2026-12-19T12:00:00Z',
        acknowledged_at: '2026-12-19T12:10:00Z',
        completed_at: null,
        cancelled_at: '2026-12-19T12:10:00Z',
        updated_at: '2026-12-19T12:10:00Z',
      },
    ],
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  sessionStorage.clear();
  resetPostSessionPromoRefreshThrottle();
  vi.stubGlobal('crypto', webcrypto);
  mocks.getPlayerCashouts.mockResolvedValue([]);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('PromoPlayThroughService live refresh, timeline, and post-session throttle', () => {
  it('calls fn_ca_my_promo_play_through_refresh with explicit header and parses expiring_soon_48h', async () => {
    const earliest = new Date(Date.now() + 18 * 3_600_000).toISOString();
    const q = makeRpcQuery(
      makePromoPayload({
        expiring_soon_48h: {
          has_expiring: true,
          amount: 45,
          earliest_expires_at: earliest,
          hours_remaining: 18,
          grant_count: 2,
        },
      })
    );
    mocks.rpc.mockReturnValueOnce(q);

    const result = await refreshMyPromoPlayThrough(CLUB_ID);
    expect(mocks.rpc).toHaveBeenCalledWith('fn_ca_my_promo_play_through_refresh', {
      p_club_id: CLUB_ID,
    });
    expect(q.setHeader).toHaveBeenCalledWith('x-ca-promo-request', 'explicit');
    expect(result.refreshed_live).toBe(true);
    expect(result.expiring_soon_48h).toEqual({
      hasExpiring: true,
      amount: 45,
      earliestExpiresAt: earliest,
      hoursRemaining: 18,
      grantCount: 2,
    });
  });

  it('falls back cleanly to fn_ca_my_promo_play_through when refresh RPC fails', async () => {
    mocks.rpc
      .mockReturnValueOnce(makeRpcQuery(null, { message: 'function not found' }))
      .mockReturnValueOnce(makeRpcQuery(makePromoPayload({ refreshed_live: undefined })));

    const result = await refreshMyPromoPlayThrough(CLUB_ID);
    expect(mocks.rpc.mock.calls[0][0]).toBe('fn_ca_my_promo_play_through_refresh');
    expect(mocks.rpc.mock.calls[1][0]).toBe('fn_ca_my_promo_play_through');
    expect(result.cashable).toBe(450);
  });

  it('reads and clamps fn_ca_my_cashout_timeline', async () => {
    mocks.rpc.mockReturnValueOnce(makeRpcQuery(makeTimelinePayload()));
    const tl = await readMyCashoutTimeline(CLUB_ID, 99);
    expect(mocks.rpc).toHaveBeenCalledWith('fn_ca_my_cashout_timeline', {
      p_club_id: CLUB_ID,
      p_limit: 25,
    });
    expect(tl.minCashout).toBe(50);
    expect(tl.maxCashoutPerRequest).toBe(300);
    expect(tl.maxDailyCashout).toBe(400);
    expect(tl.used24h).toBe(150);
    expect(tl.items).toHaveLength(2);
    expect(tl.items[0].agentNote).toBe('Paid via transfer');
  });

  it('throttles triggerPostSessionPromoRefresh to once per 30s per club', async () => {
    mocks.rpc.mockImplementation(() => makeRpcQuery(makePromoPayload()));
    triggerPostSessionPromoRefresh(CLUB_ID);
    triggerPostSessionPromoRefresh(CLUB_ID);
    await waitFor(() => expect(mocks.rpc).toHaveBeenCalledTimes(1));
  });
});

describe('PromoPlayThroughProgress live refresh and freshness controls', () => {
  it('auto-refreshes when autoRefresh is set and displays Updated Just Now alongside Refresh', async () => {
    mocks.rpc.mockImplementation(() => makeRpcQuery(makePromoPayload()));
    render(
      <MemoryRouter>
        <PromoPlayThroughProgress clubId={CLUB_ID} autoRefresh />
      </MemoryRouter>
    );
    await waitFor(() =>
      expect(screen.getByTestId('promo-live-refresh-status').textContent).toBe('Updated Just Now')
    );
    expect(screen.getByRole('button', { name: 'Refresh Promo Progress' })).toBeInTheDocument();
  });
});

describe('CashoutRequestModal Track C UX', () => {
  it('fills Max Cashable capped by daily remaining / per-request cap, renders 6-point checklist, copies sanitized support summary, and expands recent timeline', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });

    const futureCooldown = new Date(Date.now() + 3 * 3_600_000).toISOString();
    mocks.rpc.mockImplementation((fn: string) => {
      if (fn === 'fn_ca_my_promo_play_through_refresh')
        return makeRpcQuery(
          makePromoPayload({
            locked: 0,
            wallet_locked: 0,
            open_grants: 0,
            fee_remaining: 0,
            cashable: 450,
          })
        );
      if (fn === 'fn_ca_my_cashout_timeline')
        return makeRpcQuery(makeTimelinePayload({ cooldown_next_eligible_at: futureCooldown }));
      return makeRpcQuery({ success: true });
    });

    render(
      <MemoryRouter>
        <CashoutRequestModal
          isOpen
          onClose={vi.fn()}
          playerId={PLAYER_ID}
          clubId={CLUB_ID}
          currentBalance={500}
          minCashout={50}
          pendingRakeback={22.5}
        />
      </MemoryRouter>
    );

    // Wait for both promo and timeline reads to land
    await waitFor(() => expect(screen.getByTestId('checklist-caps')).toBeInTheDocument());

    // Cashable is 450, per-request cap is 300, daily remaining is 400 - 150 = 250 -> Max Cashable fills 250
    const maxBtn = screen.getByTestId('cashout-max-cashable-btn') as HTMLButtonElement;
    expect(maxBtn.disabled).toBe(false);
    fireEvent.click(maxBtn);
    const input = screen.getByLabelText('Amount') as HTMLInputElement;
    expect(input.value).toBe('250');

    // 5-Point + 6th cap checklist assertions
    expect(screen.getByTestId('checklist-min-balance').textContent).toContain('Pass');
    expect(screen.getByTestId('checklist-cooldown').textContent).toContain('Blocked');
    expect(screen.getByTestId('checklist-pending').textContent).toContain('Pass');
    expect(screen.getByTestId('checklist-promo').textContent).toContain('No Active Promo Lock');
    expect(screen.getByTestId('checklist-rakeback').textContent).toContain('22.50 Weekly Rakeback');
    expect(screen.getByTestId('checklist-caps').textContent).toContain(
      '24h Remaining: 250.00 Of 400.00'
    );

    // Copy Support Summary
    const copyBtn = screen.getByTestId('cashout-copy-support-btn');
    fireEvent.click(copyBtn);
    await waitFor(() => expect(copyBtn.textContent).toBe('Copied!'));
    expect(writeText).toHaveBeenCalledOnce();
    const copiedText = writeText.mock.calls[0][0] as string;
    expect(copiedText).toContain(`Club: ${CLUB_ID}`);
    expect(copiedText).toContain('Cashable Balance: 450.00 Chips');
    expect(copiedText).toContain('Promo Locked: 0.00 Chips');
    expect(copiedText).not.toMatch(/Bearer|token|secret|password/i);

    // Collapsible Recent Cash-Out Timeline
    expect(screen.queryByTestId('cashout-recent-timeline')).toBeNull();
    fireEvent.click(screen.getByTestId('cashout-timeline-toggle'));
    const timelinePanel = screen.getByTestId('cashout-recent-timeline');
    expect(timelinePanel.textContent).toContain('Requested -> Under Review -> Paid');
    expect(timelinePanel.textContent).toContain('Agent Note: Paid via transfer');
    expect(timelinePanel.textContent).toContain('Requested -> Under Review -> Returned (Declined)');
    expect(timelinePanel.textContent).toContain('Agent Note: Verify handle first');
  });

  it('blocks every cashout for a promo-only player until promo play-through is 100% met', async () => {
    mocks.rpc.mockImplementation((fn: string) => {
      if (fn === 'fn_ca_my_promo_play_through_refresh') return makeRpcQuery(makePromoPayload());
      if (fn === 'fn_ca_my_cashout_timeline')
        return makeRpcQuery(
          makeTimelinePayload({ is_promo_only: true, promo_only_remaining_cap: 120 })
        );
      return makeRpcQuery({ success: true });
    });

    render(
      <MemoryRouter>
        <CashoutRequestModal
          isOpen
          onClose={vi.fn()}
          playerId={PLAYER_ID}
          clubId={CLUB_ID}
          currentBalance={500}
          minCashout={50}
        />
      </MemoryRouter>
    );

    await waitFor(() =>
      expect(screen.getByTestId('checklist-promo').textContent).toContain(
        'Cashouts Locked Until 100% Met'
      )
    );
    expect(screen.getByTestId('checklist-promo').textContent).toContain('Blocked');
    expect((screen.getByTestId('cashout-max-cashable-btn') as HTMLButtonElement).disabled).toBe(
      true
    );
    expect(
      (screen.getByRole('button', { name: 'Check Or Request Cashout' }) as HTMLButtonElement)
        .disabled
    ).toBe(true);
    expect(screen.getByTestId('checklist-promo-cap').textContent).toContain('120.00 Chips Left');
  });

  it('tells a limited depositor about the 15th without calling him promo-only', async () => {
    mocks.rpc.mockImplementation((fn: string) => {
      if (fn === 'fn_ca_my_promo_play_through_refresh') return makeRpcQuery(makePromoPayload());
      if (fn === 'fn_ca_my_cashout_timeline')
        return makeRpcQuery(makeTimelinePayload({ is_promo_limited: true, own_deposits_left: 40 }));
      return makeRpcQuery({ success: true });
    });
    render(
      <MemoryRouter>
        <CashoutRequestModal
          isOpen
          onClose={vi.fn()}
          playerId={PLAYER_ID}
          clubId={CLUB_ID}
          currentBalance={500}
          minCashout={50}
        />
      </MemoryRouter>
    );
    await waitFor(() =>
      expect(screen.getByTestId('cashout-payout-day-note').textContent).toContain(
        'Paid On The 15th Of Every Month'
      )
    );
    const note = screen.getByTestId('cashout-payout-day-note').textContent ?? '';
    expect(note).toContain('40.00 Chips Of Your Own Deposits Do Not Wait For The 15th');
    expect(note).not.toContain('Never Deposited');
  });

  it('reads the promo limit fields and never invents them', async () => {
    mocks.rpc.mockReturnValueOnce(makeRpcQuery(makeTimelinePayload({ own_deposits_left: 'x' })));
    const missing = await readMyCashoutTimeline(CLUB_ID);
    expect(missing.isPromoLimited).toBe(false);
    expect(missing.ownDepositsLeft).toBeNull();
    mocks.rpc.mockReturnValueOnce(makeRpcQuery(makeTimelinePayload({ is_promo_only: true })));
    expect((await readMyCashoutTimeline(CLUB_ID)).isPromoLimited).toBe(true);
  });

  it("never blocks a depositor's own chips over a promo that is still locked", async () => {
    mocks.rpc.mockImplementation((fn: string) => {
      if (fn === 'fn_ca_my_promo_play_through_refresh') return makeRpcQuery(makePromoPayload());
      if (fn === 'fn_ca_my_cashout_timeline') return makeRpcQuery(makeTimelinePayload());
      return makeRpcQuery({ success: true });
    });

    render(
      <MemoryRouter>
        <CashoutRequestModal
          isOpen
          onClose={vi.fn()}
          playerId={PLAYER_ID}
          clubId={CLUB_ID}
          currentBalance={500}
          minCashout={50}
        />
      </MemoryRouter>
    );

    await waitFor(() =>
      expect(screen.getByTestId('checklist-promo').textContent).toContain(
        'Your Own Chips Can Be Cashed Out'
      )
    );
    expect(screen.getByTestId('checklist-promo').textContent).not.toContain('Blocked');
    expect(screen.queryByTestId('checklist-promo-cap')).toBeNull();
    expect((screen.getByTestId('cashout-max-cashable-btn') as HTMLButtonElement).disabled).toBe(
      false
    );
  });

  it('disables Max Cashable with tooltip when available cashable is below club minimum', async () => {
    mocks.rpc.mockImplementation((fn: string) => {
      if (fn === 'fn_ca_my_promo_play_through_refresh')
        return makeRpcQuery(
          makePromoPayload({ wallet: 100, locked: 70, wallet_locked: 70, cashable: 30 })
        );
      if (fn === 'fn_ca_my_cashout_timeline')
        return makeRpcQuery(
          makeTimelinePayload({ max_cashout_per_request: null, max_daily_cashout: null, items: [] })
        );
      return makeRpcQuery({ success: true });
    });

    render(
      <MemoryRouter>
        <CashoutRequestModal
          isOpen
          onClose={vi.fn()}
          playerId={PLAYER_ID}
          clubId={CLUB_ID}
          currentBalance={100}
          minCashout={50}
        />
      </MemoryRouter>
    );

    await waitFor(() => expect(screen.getByTestId('cashout-shortfall-note')).toBeInTheDocument());
    const maxBtn = screen.getByTestId('cashout-max-cashable-btn') as HTMLButtonElement;
    expect(maxBtn.disabled).toBe(true);
    expect(maxBtn.title).toContain('Below The 50.00 Minimum');
    expect(screen.queryByTestId('checklist-caps')).toBeNull();
  });
});

describe('PromoExpiryBanner 48-hour warning and session dismissal', () => {
  it('renders when expiring_soon_48h.has_expiring is true, navigates on Play Now, and persists dismissal in sessionStorage', async () => {
    const expiresAt = new Date(Date.now() + 20 * 3_600_000).toISOString();
    mocks.rpc.mockImplementation(() =>
      makeRpcQuery(
        makePromoPayload({
          fee_remaining: 140,
          expiring_soon_48h: {
            has_expiring: true,
            amount: 55,
            earliest_expires_at: expiresAt,
            hours_remaining: 20,
            grant_count: 1,
          },
        })
      )
    );

    const view = render(
      <MemoryRouter>
        <PromoExpiryBanner clubId={CLUB_ID} />
      </MemoryRouter>
    );

    const banner = await screen.findByTestId('promo-expiry-banner');
    expect(banner.textContent).toContain('Promo Expiring In 20h');
    expect(banner.textContent).toContain('55.00 Promo Chips');
    expect(banner.textContent).toContain('Pay 140.00 More In Fees To Cash Them Out.');
    const rulesLink = screen.getByRole('link', { name: 'Promo Rules' });
    expect(rulesLink).toHaveAttribute('href', PROMO_RULES_PATH);

    fireEvent.click(screen.getByTestId('promo-expiry-play-now'));
    expect(mocks.navigate).toHaveBeenCalledWith(`/clubs/${CLUB_ID}`);

    fireEvent.click(screen.getByTestId('promo-expiry-dismiss'));
    expect(screen.queryByTestId('promo-expiry-banner')).toBeNull();

    // Remounting in same session stays dismissed for the same grant expiry window
    view.unmount();
    render(
      <MemoryRouter>
        <PromoExpiryBanner clubId={CLUB_ID} />
      </MemoryRouter>
    );
    await waitFor(() => expect(mocks.rpc).toHaveBeenCalledTimes(2));
    expect(screen.queryByTestId('promo-expiry-banner')).toBeNull();
  });

  it('stays hidden when no promo chips expire within 48 hours', async () => {
    mocks.rpc.mockImplementation(() => makeRpcQuery(makePromoPayload()));
    render(
      <MemoryRouter>
        <PromoExpiryBanner clubId={CLUB_ID} />
      </MemoryRouter>
    );
    await waitFor(() => expect(mocks.rpc).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId('promo-expiry-banner')).toBeNull();
  });
});

describe('Track C wiring and schema manifest integrity', () => {
  it('wires PromoExpiryBanner lazily into CashierPage and ClubHomePage, post-session refresh in TablePage, and registers RPCs in schema-manifest.d', () => {
    expect(read('src/pages/CashierPage.tsx')).toContain('LazyPromoExpiryBanner');
    expect(read('src/pages/ClubHomePage.tsx')).toContain('LazyPromoExpiryBanner');
    expect(read('src/pages/TablePage.tsx')).toContain('triggerPostSessionPromoRefresh');

    const manifest = JSON.parse(read('scripts/ci/schema-manifest.d/promo-p2-player-ux.json'));
    expect(manifest.functions).toEqual([
      'fn_ca_my_promo_play_through_refresh',
      'fn_ca_my_cashout_timeline',
    ]);
  });
});
