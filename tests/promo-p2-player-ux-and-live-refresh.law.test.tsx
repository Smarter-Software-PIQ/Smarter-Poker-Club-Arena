/**
 * LAW: PHASE 2 TRACK C - PLAYER LIVE PROMO REFRESH, ONE-TAP MAX CASHABLE,
 * 5-POINT ELIGIBILITY CHECKLIST, SUPPORT SUMMARY COPY, CASHOUT TIMELINE,
 * AND DISMISSIBLE 48-HOUR PROMO EXPIRY BANNER.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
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
  localStorage.clear();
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

  it('says the time is unknown when the live refresh failed and the plain read answered', async () => {
    mocks.rpc.mockImplementation((fn: string) =>
      fn === 'fn_ca_my_promo_play_through_refresh'
        ? makeRpcQuery(null, { message: 'down' })
        : makeRpcQuery(makePromoPayload({ refreshed_live: undefined, computed_at: undefined }))
    );
    render(
      <MemoryRouter>
        <PromoPlayThroughProgress clubId={CLUB_ID} autoRefresh />
      </MemoryRouter>
    );
    await waitFor(() =>
      expect(screen.getByTestId('promo-live-refresh-status').textContent).toBe(
        'Update Time Unknown'
      )
    );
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
    await waitFor(() => expect(maxBtn.disabled).toBe(false));
    fireEvent.click(maxBtn);
    const input = screen.getByLabelText('Amount') as HTMLInputElement;
    expect(input.value).toBe('250');

    // 5-Point + 6th cap checklist assertions
    expect(screen.getByTestId('checklist-min-balance').textContent).toContain('Pass');
    expect(screen.getByTestId('checklist-cooldown').textContent).toContain('Blocked');
    expect(screen.getByTestId('checklist-pending').textContent).toContain('Pass');
    expect(screen.getByTestId('checklist-promo').textContent).toContain(
      'No Promo Fees Left To Pay'
    );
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
    expect(copiedText).toContain('Free Chips Not Cashable Yet: 0.00 Chips');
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

  it('lets a promo-only player cash out what he already paid for, inside his promo cashout limit', async () => {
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
        'Free Chips Need More Fees First. The Rest Can Be Cashed Out'
      )
    );
    expect(screen.getByTestId('checklist-promo').textContent).toContain('Pass');
    expect((screen.getByTestId('cashout-max-cashable-btn') as HTMLButtonElement).disabled).toBe(
      false
    );
    expect(screen.getByTestId('checklist-promo-cap').textContent).toContain('120.00 Chips Left');
  });

  it('tells a depositor what goes to his agent now, what waits for the owner, and when the promo cashout limit ends', async () => {
    mocks.rpc.mockImplementation((fn: string) => {
      if (fn === 'fn_ca_my_promo_play_through_refresh') return makeRpcQuery(makePromoPayload());
      if (fn === 'fn_ca_my_cashout_timeline')
        return makeRpcQuery(
          makeTimelinePayload({
            is_promo_only: false,
            promo_only_remaining_cap: 275,
            promo_cap_lifts_at_deposit: 100,
            own_cashable_now: 50,
            promo_part_opens_at: '2027-01-15T06:00:00Z',
          })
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
      expect(screen.getByTestId('cashout-payout-day-note').textContent).toContain(
        'Up To 50.00 Chips Go To Your Agent Now. A Larger Request Includes Promo Money: The Club Owner Approves It And It Is Paid From January 15'
      )
    );
    expect(screen.getByTestId('checklist-promo-cap').textContent).toContain(
      '275.00 Chips Left Of The 100x Promo Limit. It Ends Once You Have Deposited 100'
    );
    // The amount decides who approves it, so the line under the button follows it.
    const amount = screen.getByLabelText('Amount');
    fireEvent.change(amount, { target: { value: '50' } });
    expect(document.body.textContent).toContain('Held Until Your Agent Approves The Cashout. ');
    fireEvent.change(amount, { target: { value: '51' } });
    expect(document.body.textContent).toContain(
      'Held Until The Club Owner Approves The Cashout, From January 15. '
    );
  });

  it("never blocks a depositor's own chips over a promo that still owes fees", async () => {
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
        'The Rest Can Be Cashed Out'
      )
    );
    expect(screen.getByTestId('checklist-promo').textContent).not.toContain('Blocked');
    expect(screen.queryByTestId('checklist-promo-cap')).toBeNull();
    expect((screen.getByTestId('cashout-max-cashable-btn') as HTMLButtonElement).disabled).toBe(
      false
    );
  });

  const openCashout = (over: Record<string, unknown> = {}) =>
    render(
      <MemoryRouter>
        <CashoutRequestModal
          isOpen
          onClose={vi.fn()}
          playerId={PLAYER_ID}
          clubId={CLUB_ID}
          currentBalance={500}
          {...over}
        />
      </MemoryRouter>
    );
  const text = (id: string) => screen.getByTestId(id).textContent ?? '';
  const NO_PROMO = {
    locked: 0,
    wallet_locked: 0,
    open_grants: 0,
    fee_target: 0,
    fee_progress: 0,
    fee_remaining: 0,
    cashable: 500,
  };

  it('while the reads are out it says Checking, never a balance, a Pass or All Clear', async () => {
    const never = {
      setHeader: vi.fn().mockReturnThis(),
      abortSignal: () => new Promise<never>(() => {}),
    };
    mocks.rpc.mockReturnValue(never);
    openCashout({ minCashout: 50 });
    await act(async () => {});
    expect(text('cashout-checks')).toBe('Checking');
    expect(text('cashout-available-row')).toContain('Checking');
    expect(text('cashout-available-row')).not.toContain('500');
    for (const row of ['min-balance', 'cooldown', 'pending', 'promo'])
      expect(text(`checklist-${row}`)).toMatch(/^Checking/);
    expect(screen.queryByText('Ready')).toBeNull();
    fireEvent.click(screen.getByTestId('cashout-timeline-toggle'));
    expect(text('cashout-recent-timeline')).toBe('Reading Your Cash-Out History...');
  });

  it('a failed read says so, invents nothing, and Retry brings the answer', async () => {
    let down = true;
    mocks.rpc.mockImplementation((fn: string) => {
      if (down) return makeRpcQuery(null, { message: 'down' });
      return fn === 'fn_ca_my_cashout_timeline'
        ? makeRpcQuery(makeTimelinePayload({ items: [] }))
        : makeRpcQuery(makePromoPayload(NO_PROMO));
    });
    openCashout();
    await waitFor(() => expect(text('checklist-cooldown')).toMatch(/^Not Checked/));
    await waitFor(() => expect(text('checklist-promo')).toMatch(/^Not Checked/));
    expect(text('cashout-checks')).toBe('Not Checked');
    expect(text('checklist-pending')).toMatch(/^Not Checked/);
    expect(text('checklist-min-balance')).toBe('Not CheckedCashable Balance: Unavailable');
    fireEvent.click(screen.getByTestId('cashout-timeline-toggle'));
    expect(text('cashout-recent-timeline')).toContain('Could Not Be Read');
    expect(document.body.textContent).not.toMatch(
      /All Clear|No Recent Cash-Out|No Club Minimum|No Promo Fees Left|Ready/
    );

    down = false;
    for (const retry of [
      screen.getByTestId('checklist-cooldown').querySelector('button'),
      screen.getByRole('region', { name: 'Promo Play Through' }).querySelector('button'),
    ])
      fireEvent.click(retry!);
    await waitFor(() => expect(text('cashout-checks')).toBe('All Clear'));
    expect(text('cashout-recent-timeline')).toBe('No Recent Cash-Out Requests In This Club.');
    expect(text('cashout-available-row')).toContain('500.00 Chips');
    expect(screen.getByText('Ready')).toBeInTheDocument();
  });

  it('a timeline that fails after it answered is not shown as today, nor All Clear', async () => {
    mocks.rpc.mockImplementation((fn: string) =>
      fn === 'fn_ca_my_cashout_timeline'
        ? makeRpcQuery(null, { message: 'down' })
        : makeRpcQuery(makePromoPayload(NO_PROMO))
    );
    openCashout({ minCashout: 50 });
    await waitFor(() => expect(text('checklist-min-balance')).toMatch(/^Pass/));
    await waitFor(() => expect(text('cashout-checks')).toBe('Not Checked'));
  });

  it.each([
    ['the cooldown', { cooldown_next_eligible_at: '2099-01-01T00:00:00Z' }, {}],
    ['the promo cashout limit', { is_promo_only: true, promo_only_remaining_cap: 0 }, {}],
    ['the daily limit', { used_24h: 400 }, {}],
    ['the minimum', {}, { cashable: 10 }],
  ])('never says Ready while %s blocks it', async (_name, timeline, promo) => {
    mocks.rpc.mockImplementation((fn: string) =>
      fn === 'fn_ca_my_cashout_timeline'
        ? makeRpcQuery(makeTimelinePayload(timeline))
        : makeRpcQuery(makePromoPayload({ ...NO_PROMO, ...promo }))
    );
    openCashout({ minCashout: 50 });
    await waitFor(() => expect(text('cashout-checks')).toBe('1 Blocked'));
    await waitFor(() => expect(screen.getByText('Not Eligible Yet')).toBeInTheDocument());
    expect(screen.queryByText('Ready')).toBeNull();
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

describe('PromoExpiryBanner 48-hour warning, Smarter.Poker palette, and permanent dismissal', () => {
  it('uses Smarter.Poker colors (no yellow/brown/uppercase) in PromoExpiryBanner.css', () => {
    const css = read('src/components/promo/PromoExpiryBanner.css');
    expect(css).not.toMatch(/#d49635|#17120a|#f3e5c7|#f6b94c|#100c05|246\s*185\s*76/i);
    expect(css).not.toMatch(/text-transform\s*:\s*uppercase/i);
    expect(css).toContain('--sd-ice');
    expect(css).toContain('--sd-cobalt-top');
    expect(css).toContain('--sd-white');
    expect(css).toContain('--sd-silver');
  });

  it('renders when expiring_soon_48h.has_expiring is true, navigates on Play Now, and hides that warning for good after Dismiss', async () => {
    let expiresAt = new Date(Date.now() + 20 * 3_600_000).toISOString();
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

    // A new browser session: the same warning never comes back.
    sessionStorage.clear();
    view.unmount();
    const again = render(
      <MemoryRouter>
        <PromoExpiryBanner clubId={CLUB_ID} />
      </MemoryRouter>
    );
    await waitFor(() => expect(mocks.rpc).toHaveBeenCalledTimes(2));
    await act(async () => {});
    expect(screen.queryByTestId('promo-expiry-banner')).toBeNull();
    again.unmount();

    // Another club, or a later promo here, is another warning.
    const other = render(
      <MemoryRouter>
        <PromoExpiryBanner clubId="33333333-3333-4333-8333-333333333333" />
      </MemoryRouter>
    );
    expect(await screen.findByTestId('promo-expiry-banner')).toBeInTheDocument();
    other.unmount();
    expiresAt = new Date(Date.now() + 20 * 3_600_000 + 7 * 86_400_000).toISOString();
    render(
      <MemoryRouter>
        <PromoExpiryBanner clubId={CLUB_ID} />
      </MemoryRouter>
    );
    expect(await screen.findByTestId('promo-expiry-banner')).toBeInTheDocument();
  });

  it('with several promos it names no figure and links to the wallet', async () => {
    mocks.rpc.mockImplementation(() =>
      makeRpcQuery(
        makePromoPayload({
          open_grants: 2,
          fee_remaining: 140,
          expiring_soon_48h: {
            has_expiring: true,
            amount: 5,
            earliest_expires_at: new Date(Date.now() + 20 * 3_600_000).toISOString(),
            hours_remaining: 20,
            grant_count: 1,
          },
        })
      )
    );
    render(
      <MemoryRouter>
        <PromoExpiryBanner clubId={CLUB_ID} />
      </MemoryRouter>
    );
    const banner = await screen.findByTestId('promo-expiry-banner');
    expect(banner.textContent).toContain('5.00 Promo Chips Expire Soon.');
    expect(banner.textContent).not.toMatch(/140|Fees/);
    expect(screen.getByRole('link', { name: 'See What Is Left In Your Wallet' })).toHaveAttribute(
      'href',
      `/wallet?club=${CLUB_ID}`
    );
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

  it('hides immediately when another tab dismisses the same expiry warning via storage event', async () => {
    const expiresAt = new Date(Date.now() + 18 * 3_600_000).toISOString();
    mocks.rpc.mockImplementation(() =>
      makeRpcQuery(
        makePromoPayload({
          open_grants: 1,
          fee_remaining: 40,
          expiring_soon_48h: {
            has_expiring: true,
            amount: 10,
            earliest_expires_at: expiresAt,
            hours_remaining: 18,
            grant_count: 1,
          },
        })
      )
    );
    render(
      <MemoryRouter>
        <PromoExpiryBanner clubId={CLUB_ID} />
      </MemoryRouter>
    );
    await screen.findByTestId('promo-expiry-banner');
    const key = `ca:promo-expiry-dismissed:11111111-1111-4111-8111-111111111111:${CLUB_ID}:${expiresAt.slice(0, 10)}`;
    window.dispatchEvent(new StorageEvent('storage', { key, newValue: '1' }));
    await waitFor(() => expect(screen.queryByTestId('promo-expiry-banner')).toBeNull());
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

    const hardeningManifest = JSON.parse(read('scripts/ci/schema-manifest.d/promo-hardening.json'));
    expect(hardeningManifest.tables).toContain('promo_notice_expiry_48h');
  });

  it('adds a strictly non-engine 48-hour promo expiry push notification migration', async () => {
    const { isNonEngineMigration } = await import('../scripts/ci/non-engine-migration.mjs');
    const sql = read('supabase/migrations/20261225171714_promo_expiry_48h_push_notification.sql');
    expect(isNonEngineMigration(sql)).toBe(true);
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS public.promo_notice_expiry_48h');
    expect(sql).toContain('ALTER TABLE public.promo_notice_expiry_48h ENABLE ROW LEVEL SECURITY');
    expect(sql).toContain('Promo Chips Expiring Within 48 Hours');
    expect(sql).toContain("'expiry_48h'");
    expect(sql).toContain('INSERT INTO public.notifications');
  });
});
