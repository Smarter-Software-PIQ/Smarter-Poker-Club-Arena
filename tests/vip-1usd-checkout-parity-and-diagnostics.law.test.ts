/**
 * LAW: CLUB ARENA $1 VIP STOREFRONT PARITY, MESSENGER RETURN ROUTING,
 * EXPIRED CHECKOUT CLAIM HYGIENE, DAILY DIGEST FAILURE ALERTING, AND
 * ONE-CALL SUPPORT VIP CHECKOUT DIAGNOSTICS (2027-01-01).
 *
 * Registry: docs/laws.d/tests-vip-1usd-checkout-parity-and-diagnostics.md
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { namingProblems } from '../scripts/ci/check-new-migration-version-collisions.mjs';
import { migrationTransactionShape } from '../scripts/ci/migration-transaction-shape.mjs';
import { migrationCostRisks } from '../scripts/ci/migration-cost-shape.mjs';
import { missingProbes } from '../scripts/ci/migration-function-probes.mjs';
import {
  findBannedDashLines,
  findCronJobDirectDmlViolations,
  findProcedureSetSearchPathViolations,
  findSmarterPrivateFunctionPublicExecViolations,
  findSmarterPrivateSchemaRevokeViolations,
} from '../scripts/ci/check-new-migration-law-invariants.mjs';
import { engineObjectsChanged, isNonEngineMigration } from '../scripts/ci/non-engine-migration.mjs';
import { offenders, unjustifiedPeriodicWork } from '../scripts/ci/check-no-new-band-aids.mjs';

const navMocks = vi.hoisted(() => ({
  leaveForHub: vi.fn(),
  capture: vi.fn(),
}));

vi.mock('../src/lib/openExternal', async () => {
  const actual =
    await vi.importActual<typeof import('../src/lib/openExternal')>('../src/lib/openExternal');
  return {
    ...actual,
    leaveForHub: navMocks.leaveForHub,
  };
});

vi.mock('../src/lib/analytics', () => ({
  capture: navMocks.capture,
  default: { capture: navMocks.capture },
}));

import { supabase } from '../src/lib/supabase';
import {
  VIP_MONTHLY_TERMS_VERSION,
  isVerifiedCheckoutPrecommitRefusal,
  normalizeMarketplaceCheckoutErrorCode,
  startCheckout,
  storeFetch,
  subscriptionCheckoutOfferConfirmation,
  type VipPlan,
} from '../src/pages/marketplace/marketplaceShared';

const ROOT = resolve(__dirname, '..');
const MIG_FILE = '20270101043000_vip_checkout_diagnostics_claim_hygiene_and_digest_alert.sql';
const MIG_REL = `supabase/migrations/${MIG_FILE}`;
const MIG_SQL = readFileSync(resolve(ROOT, MIG_REL), 'utf8');
const ROSTER_TSV = readFileSync(resolve(ROOT, 'docs/attestation/cron-roster.tsv'), 'utf8');
const SHARED_SRC = readFileSync(
  resolve(ROOT, 'src/pages/marketplace/marketplaceShared.ts'),
  'utf8'
);
const MEMBERSHIP_SRC = readFileSync(
  resolve(ROOT, 'src/pages/marketplace/MembershipTab.tsx'),
  'utf8'
);
const VIP_OFFER_CARD_SRC = readFileSync(
  resolve(ROOT, 'src/components/messenger/dock/VipOfferCard.tsx'),
  'utf8'
);

const USER_ID = '11111111-1111-4111-8111-111111111111';
const REQ_ID = '22222222-2222-4222-8222-222222222222';
const OPEN_SESSION_ID = 'cs_live_OpenVipCheckoutSession123456';
const NEW_SESSION_ID = 'cs_live_CreatedVipCheckoutSession789';

const monthlyPlan: VipPlan = {
  id: 'vip-monthly',
  planKey: 'monthly',
  checkoutPlan: 'vip-monthly',
  cardCheckoutReady: true,
  diamondCheckoutReady: false,
  name: 'Monthly VIP',
  period: 'Per Month',
  priceUsd: 20,
  priceDiamonds: 2000,
  features: ['All VIP Features, All Month'],
};

const yearlyPlan: VipPlan = {
  id: 'vip-yearly',
  planKey: 'yearly',
  checkoutPlan: 'vip-yearly',
  cardCheckoutReady: true,
  diamondCheckoutReady: false,
  name: 'Yearly VIP',
  period: 'Per Year',
  priceUsd: 200,
  priceDiamonds: 20000,
  features: ['Everything In Monthly'],
};

function jsonResponse(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as unknown as Response;
}

describe('1. Club Arena storefront $1 VIP checkout parity (marketplaceShared.ts & MembershipTab.tsx)', () => {
  let sessionSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    navMocks.leaveForHub.mockReset();
    navMocks.capture.mockReset();
    window.sessionStorage.clear();
    sessionSpy = vi.spyOn(supabase.auth, 'getSession').mockResolvedValue({
      data: {
        session: {
          access_token: 'verified-jwt-token',
          user: { id: USER_ID },
        },
      },
      error: null,
    } as never);
  });

  afterEach(() => {
    sessionSpy.mockRestore();
    vi.unstubAllGlobals();
    window.sessionStorage.clear();
  });

  it('sends X-VIP-Terms: monthly-usd-1-20-v1 and X-VIP-Allow-Same-Intent-Resume: 1 on monthly $1 VIP checkouts', async () => {
    expect(VIP_MONTHLY_TERMS_VERSION).toBe('monthly-usd-1-20-v1');
    const offer = subscriptionCheckoutOfferConfirmation(USER_ID, monthlyPlan, true)!;
    expect(offer).toMatchObject({
      plan: 'monthly',
      interval: 'month',
      introCents: 100,
      totalCents: 100,
    });

    const checkoutHeaders: Array<Record<string, string>> = [];
    const funnelEvents: Array<Record<string, unknown>> = [];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === '/api/store/analytics-events') {
          funnelEvents.push(JSON.parse(String(init?.body || '{}')));
          return jsonResponse(202, { success: true });
        }
        if (url === '/api/store/create-checkout-session') {
          checkoutHeaders.push((init?.headers || {}) as Record<string, string>);
          return jsonResponse(200, {
            success: true,
            duplicate: false,
            data: {
              session_id: NEW_SESSION_ID,
              request_id: REQ_ID,
              url: `https://checkout.stripe.com/c/pay/${NEW_SESSION_ID}`,
              offer,
            },
          });
        }
        throw new Error(`Unexpected fetch URL: ${url}`);
      })
    );

    await startCheckout('subscription', [{ plan: 'vip-monthly' }], 'club=c1&tab=membership', {
      requestId: REQ_ID,
      expectedUserId: USER_ID,
      offerConfirmation: offer,
    });

    expect(checkoutHeaders).toHaveLength(1);
    expect(checkoutHeaders[0]).toMatchObject({
      Authorization: 'Bearer verified-jwt-token',
      'X-Idempotency-Key': REQ_ID,
      'X-VIP-Terms': 'monthly-usd-1-20-v1',
      'X-VIP-Allow-Same-Intent-Resume': '1',
    });
    expect(checkoutHeaders[0]['X-VIP-Resume-Session']).toBeUndefined();
    expect(navMocks.leaveForHub).toHaveBeenCalledWith(
      `https://checkout.stripe.com/c/pay/${NEW_SESSION_ID}`
    );
    expect(funnelEvents.map((e) => e.eventName)).toEqual([
      'store_checkout_started',
      'store_checkout_session_created',
    ]);
  });

  it('sends X-VIP-Allow-Same-Intent-Resume: 1 without X-VIP-Terms on yearly VIP checkouts', async () => {
    const offer = subscriptionCheckoutOfferConfirmation(USER_ID, yearlyPlan, false)!;
    const checkoutHeaders: Array<Record<string, string>> = [];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === '/api/store/analytics-events') return jsonResponse(202, { success: true });
        if (url === '/api/store/create-checkout-session') {
          checkoutHeaders.push((init?.headers || {}) as Record<string, string>);
          return jsonResponse(200, {
            success: true,
            data: {
              session_id: NEW_SESSION_ID,
              request_id: REQ_ID,
              url: `https://checkout.stripe.com/c/pay/${NEW_SESSION_ID}`,
              offer,
            },
          });
        }
        throw new Error(`Unexpected fetch URL: ${url}`);
      })
    );

    await startCheckout('subscription', [{ plan: 'vip-yearly' }], 'club=c1&tab=membership', {
      requestId: REQ_ID,
      expectedUserId: USER_ID,
      offerConfirmation: offer,
    });

    expect(checkoutHeaders).toHaveLength(1);
    expect(checkoutHeaders[0]['X-VIP-Allow-Same-Intent-Resume']).toBe('1');
    expect(checkoutHeaders[0]['X-VIP-Terms']).toBeUndefined();
  });

  it('auto-resumes SUBSCRIPTION_CHECKOUT_EXISTS via /api/store/checkout-status?latest_vip=1 + X-VIP-Resume-Session without recording a failure', async () => {
    const offer = subscriptionCheckoutOfferConfirmation(USER_ID, monthlyPlan, true)!;
    const hubCreatedRequestId = 'vip-99999999-9999-4999-8999-999999999999';
    const calls: Array<{ url: string; headers: Record<string, string> }> = [];
    const funnelEvents: Array<Record<string, unknown>> = [];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const headers = (init?.headers || {}) as Record<string, string>;
        if (url === '/api/store/analytics-events') {
          funnelEvents.push(JSON.parse(String(init?.body || '{}')));
          return jsonResponse(202, { success: true });
        }
        calls.push({ url, headers });

        if (url === '/api/store/create-checkout-session' && !headers['X-VIP-Resume-Session']) {
          return jsonResponse(409, {
            success: false,
            error: {
              code: 'SUBSCRIPTION_CHECKOUT_EXISTS',
              message: 'A VIP subscription checkout is already open for this account.',
            },
          });
        }
        if (url === '/api/store/checkout-status?latest_vip=1') {
          return jsonResponse(200, {
            success: true,
            accountId: USER_ID,
            result: {
              state: 'open',
              sessionId: OPEN_SESSION_ID,
              requestId: hubCreatedRequestId,
              plan: 'monthly',
              due: 100,
            },
          });
        }
        if (
          url === '/api/store/create-checkout-session' &&
          headers['X-VIP-Resume-Session'] === OPEN_SESSION_ID
        ) {
          return jsonResponse(200, {
            success: true,
            duplicate: true,
            data: {
              session_id: OPEN_SESSION_ID,
              request_id: hubCreatedRequestId,
              url: `https://checkout.stripe.com/c/pay/${OPEN_SESSION_ID}`,
              offer,
            },
          });
        }
        throw new Error(`Unexpected fetch call: ${url}`);
      })
    );

    await startCheckout('subscription', [{ plan: 'vip-monthly' }], 'club=c1&tab=membership', {
      requestId: REQ_ID,
      expectedUserId: USER_ID,
      offerConfirmation: offer,
    });

    expect(calls.map((c) => c.url)).toEqual([
      '/api/store/create-checkout-session',
      '/api/store/checkout-status?latest_vip=1',
      '/api/store/create-checkout-session',
    ]);
    expect(calls[1].headers.Authorization).toBe('Bearer verified-jwt-token');
    expect(calls[2].headers).toMatchObject({
      Authorization: 'Bearer verified-jwt-token',
      'X-Idempotency-Key': hubCreatedRequestId,
      'X-VIP-Terms': 'monthly-usd-1-20-v1',
      'X-VIP-Resume-Session': OPEN_SESSION_ID,
    });
    expect(calls[2].headers['X-VIP-Allow-Same-Intent-Resume']).toBeUndefined();
    expect(navMocks.leaveForHub).toHaveBeenCalledWith(
      `https://checkout.stripe.com/c/pay/${OPEN_SESSION_ID}`
    );
    expect(funnelEvents.map((e) => e.eventName)).toEqual([
      'store_checkout_started',
      'store_checkout_session_created',
    ]);
    expect((funnelEvents[1].properties as Record<string, unknown>).method).toBe('resume');
  });

  it('requires explicit user confirmation for VIP_INTRO_CHANGE_PAYMENT and BANKROLL_CHALLENGE_VIP_CONFIRMATION_REQUIRED before sending confirmation headers', async () => {
    const offer = subscriptionCheckoutOfferConfirmation(USER_ID, monthlyPlan, true)!;
    const confirmChangeCard = vi.fn(async () => true);
    const confirmBankrollChallenge1500 = vi.fn(async () => true);
    const onIntroOfferChanged = vi.fn();
    const attempts: Array<Record<string, string>> = [];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === '/api/store/analytics-events') return jsonResponse(202, { success: true });
        const headers = (init?.headers || {}) as Record<string, string>;
        attempts.push(headers);

        if (!headers['X-VIP-Change-Card']) {
          return jsonResponse(409, {
            success: false,
            error: {
              code: 'VIP_INTRO_CHANGE_PAYMENT',
              message: 'A Saved Card Has Already Received The Offer. Choose A Different Card.',
            },
          });
        }
        if (!headers['X-VIP-Bankroll-Challenge-1500']) {
          return jsonResponse(409, {
            success: false,
            error: {
              code: 'BANKROLL_CHALLENGE_VIP_CONFIRMATION_REQUIRED',
              message: 'Confirm The 1,500 Target Before Continuing.',
            },
          });
        }
        return jsonResponse(200, {
          success: true,
          data: {
            session_id: NEW_SESSION_ID,
            request_id: REQ_ID,
            url: `https://checkout.stripe.com/c/pay/${NEW_SESSION_ID}`,
            offer,
          },
        });
      })
    );

    await startCheckout('subscription', [{ plan: 'vip-monthly' }], 'club=c1&tab=membership', {
      requestId: REQ_ID,
      expectedUserId: USER_ID,
      offerConfirmation: offer,
      confirmChangeCard,
      confirmBankrollChallenge1500,
      onIntroOfferChanged,
    });

    expect(confirmChangeCard).toHaveBeenCalledTimes(1);
    expect(confirmBankrollChallenge1500).toHaveBeenCalledTimes(1);
    expect(onIntroOfferChanged).toHaveBeenCalledTimes(1);
    expect(attempts).toHaveLength(3);
    expect(attempts[0]['X-VIP-Change-Card']).toBeUndefined();
    expect(attempts[0]['X-VIP-Bankroll-Challenge-1500']).toBeUndefined();
    expect(attempts[1]['X-VIP-Change-Card']).toBe(REQ_ID);
    expect(attempts[1]['X-VIP-Bankroll-Challenge-1500']).toBeUndefined();
    expect(attempts[2]['X-VIP-Change-Card']).toBe(REQ_ID);
    expect(attempts[2]['X-VIP-Bankroll-Challenge-1500']).toBe(REQ_ID);
    expect(navMocks.leaveForHub).toHaveBeenCalledWith(
      `https://checkout.stripe.com/c/pay/${NEW_SESSION_ID}`
    );

    // MembershipTab wires both explicit confirmDialog callbacks and intro refresh
    expect(MEMBERSHIP_SRC).toContain('confirmChangeCard:');
    expect(MEMBERSHIP_SRC).toContain('confirmBankrollChallenge1500:');
    expect(MEMBERSHIP_SRC).toContain('onIntroOfferChanged:');
  });

  it('refreshes intro eligibility and retires precommit intent on VIP_INTRO_OFFER_AVAILABLE', async () => {
    const regularOffer = subscriptionCheckoutOfferConfirmation(USER_ID, monthlyPlan, false)!;
    const onIntroOfferChanged = vi.fn();
    const funnelEvents: Array<Record<string, unknown>> = [];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === '/api/store/analytics-events') {
          funnelEvents.push(JSON.parse(String(init?.body || '{}')));
          return jsonResponse(202, { success: true });
        }
        return jsonResponse(409, {
          success: false,
          error: {
            code: 'VIP_INTRO_OFFER_AVAILABLE',
            message: 'Your First VIP Month Is $1, Then $20/Month.',
          },
        });
      })
    );

    let caught: unknown;
    try {
      await startCheckout('subscription', [{ plan: 'vip-monthly' }], 'club=c1&tab=membership', {
        requestId: REQ_ID,
        expectedUserId: USER_ID,
        offerConfirmation: regularOffer,
        onIntroOfferChanged,
      });
    } catch (err) {
      caught = err;
    }

    expect(onIntroOfferChanged).toHaveBeenCalledTimes(1);
    expect(isVerifiedCheckoutPrecommitRefusal(caught)).toBe(true);
    const failedEvent = funnelEvents.find((e) => e.eventName === 'store_checkout_failed');
    expect(failedEvent).toBeDefined();
    expect((failedEvent!.properties as Record<string, unknown>).reason).toBe(
      'VIP_INTRO_OFFER_AVAILABLE'
    );
  });

  it('normalizes flat email_not_verified (403), rate-limit (429), auth (401), and client failure codes into explicit uppercase reasons', async () => {
    expect(
      normalizeMarketplaceCheckoutErrorCode(
        {
          success: false,
          error: 'Email verification required',
          code: 'email_not_verified',
          message: 'Please verify your email address to complete this action.',
        },
        403
      )
    ).toBe('EMAIL_NOT_VERIFIED');
    expect(normalizeMarketplaceCheckoutErrorCode({ error: 'Too many requests' }, 429)).toBe(
      'RATE_LIMITED'
    );
    expect(
      normalizeMarketplaceCheckoutErrorCode({ success: false, error: 'Not authenticated' }, 401)
    ).toBe('AUTH_REQUIRED');
    expect(normalizeMarketplaceCheckoutErrorCode({ name: 'AbortError', message: 'Aborted' })).toBe(
      'CLIENT_TIMEOUT'
    );
    expect(
      normalizeMarketplaceCheckoutErrorCode(
        new Error('Checkout Session Returned An Unverified Redirect. No Navigation Was Started.')
      )
    ).toBe('CLIENT_UNVERIFIED_REDIRECT');
    expect(normalizeMarketplaceCheckoutErrorCode({ code: 'unknown' })).toBe(
      'CLIENT_CHECKOUT_ERROR'
    );
    expect(normalizeMarketplaceCheckoutErrorCode({})).toBe('CLIENT_CHECKOUT_ERROR');

    // Verify storeFetch surfaces actionable email-verification message and records EMAIL_NOT_VERIFIED
    const funnelEvents: Array<Record<string, unknown>> = [];
    const offer = subscriptionCheckoutOfferConfirmation(USER_ID, monthlyPlan, true)!;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === '/api/store/analytics-events') {
          funnelEvents.push(JSON.parse(String(init?.body || '{}')));
          return jsonResponse(202, { success: true });
        }
        return jsonResponse(403, {
          success: false,
          error: 'Email verification required',
          code: 'email_not_verified',
          message:
            'Please verify your email address to complete this action. Check your inbox for the confirmation link we sent when you signed up, or request a new one from your account settings.',
        });
      })
    );

    await expect(
      startCheckout('subscription', [{ plan: 'vip-monthly' }], 'club=c1&tab=membership', {
        requestId: REQ_ID,
        expectedUserId: USER_ID,
        offerConfirmation: offer,
      })
    ).rejects.toMatchObject({
      code: 'EMAIL_NOT_VERIFIED',
      message: expect.stringMatching(/verify your email address/i),
    });

    const failedEvent = funnelEvents.find((e) => e.eventName === 'store_checkout_failed');
    expect(failedEvent).toBeDefined();
    expect((failedEvent!.properties as Record<string, unknown>).reason).toBe('EMAIL_NOT_VERIFIED');

    // Verify 429 flat response records RATE_LIMITED (never unknown)
    funnelEvents.length = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === '/api/store/analytics-events') {
          funnelEvents.push(JSON.parse(String(init?.body || '{}')));
          return jsonResponse(202, { success: true });
        }
        return jsonResponse(429, { error: 'Too many requests' });
      })
    );
    await expect(
      storeFetch('/api/store/create-checkout-session', {
        body: { type: 'subscription' },
        expectedUserId: USER_ID,
      })
    ).rejects.toMatchObject({ code: 'RATE_LIMITED', status: 429 });
  });
});

describe('2. Messenger dock VipOfferCard return-to-Arena routing', () => {
  it('routes Join VIP For $1 to World Hub with entry=vip_nudge_message and next=%2Fhub%2Fclub-arena', () => {
    expect(VIP_OFFER_CARD_SRC).toContain(
      'const VIP_OFFER_URL = `${SITE}/hub/vip-membership/monthly?entry=vip_nudge_message&next=%2Fhub%2Fclub-arena`;'
    );
    expect(SHARED_SRC).toContain("export const VIP_MONTHLY_TERMS_VERSION = 'monthly-usd-1-20-v1'");
  });
});

describe('3. Non-engine migration 20270101043000 & isolated PostgreSQL 17 behavioural proof', () => {
  it('passes non-engine classification, transaction, cost, probe, band-aid, cron-roster, and dash laws', () => {
    expect(namingProblems(MIG_FILE)).toEqual([]);
    expect(engineObjectsChanged(MIG_SQL)).toEqual([]);
    expect(isNonEngineMigration(MIG_SQL)).toBe(true);
    expect(migrationTransactionShape(MIG_FILE, MIG_SQL).ok).toBe(true);
    expect(migrationCostRisks(MIG_FILE, MIG_SQL)).toEqual([]);
    expect(missingProbes(MIG_SQL, { rejectConditionalOnly: true })).toEqual([]);
    expect(offenders(MIG_SQL)).toEqual([]);
    expect(unjustifiedPeriodicWork(MIG_REL, MIG_SQL)).toBeNull();
    expect(findBannedDashLines(MIG_SQL)).toEqual([]);
    expect(findCronJobDirectDmlViolations(MIG_SQL)).toEqual([]);
    expect(findProcedureSetSearchPathViolations(MIG_SQL)).toEqual([]);
    expect(findSmarterPrivateSchemaRevokeViolations(MIG_SQL)).toEqual([]);
    expect(findSmarterPrivateFunctionPublicExecViolations(MIG_SQL)).toEqual([]);
    expect(MIG_SQL).toContain("SET LOCAL lock_timeout = '3s';");
    expect(MIG_SQL).toContain("SET LOCAL statement_timeout = '10s';");
    expect(MIG_SQL.match(/^-- @live-proof: .+/gm)?.length).toBe(3);
    expect(ROSTER_TSV).toContain('ca-vip-checkout-claims-cleanup-30m\t13,43 * * * *');
  });

  it('defines claim cleanup (never deleting admitting), daily digest VIP checkout failure metrics + alert, and vip_checkout_state diagnostics', () => {
    expect(MIG_SQL).toContain(
      'CREATE OR REPLACE FUNCTION smarter_private.fn_cleanup_expired_vip_checkout_claims()'
    );
    expect(MIG_SQL).toContain("WHERE c.state IN ('open', 'initializing')");
    expect(MIG_SQL).toContain("c.expires_at < pg_catalog.now() - interval '6 hours'");
    expect(MIG_SQL).toContain("c.expires_at < pg_catalog.now() - interval '10 minutes'");
    expect(MIG_SQL).toContain('AND p.stripe_customer_id IS NOT NULL');

    for (const metricKey of [
      'vip_checkout_started',
      'vip_checkout_sessions_created',
      'vip_checkout_failed',
      'vip_checkout_untyped_failures',
      'vip_checkout_top_failure_reason',
    ]) {
      expect(MIG_SQL).toContain(`'${metricKey}'`);
    }
    expect(MIG_SQL).toContain("'rule', 'vip_checkout_failure_spike'");
    expect(MIG_SQL).toContain('fn_sp_digest_tournament_scorecard');
    expect(MIG_SQL).toContain("'DailyDigest.vip_checkout_failure_spike'");

    for (const diagKey of [
      'profile_and_auth',
      'offer_state',
      'vip_checkout_state',
      'stripe_customer_id',
      'vip_subscriptions',
      'checkout_claim',
      'is_expired',
      'promo_awards',
      'clubs_and_balances',
      'anti_abuse_trail',
      'linked_accounts',
    ]) {
      expect(MIG_SQL).toContain(`'${diagKey}'`);
    }
  });

  it('executes migration, live-proofs, claim cleanup retention, digest spike alerting, and player diagnostics on isolated PostgreSQL 17', async () => {
    const pgBin = [
      process.env.PG_BIN || '',
      '/opt/homebrew/opt/postgresql@17/bin',
      '/opt/homebrew/bin',
      '/usr/lib/postgresql/17/bin',
    ].find((dir) => dir && existsSync(join(dir, 'initdb')) && existsSync(join(dir, 'psql')));
    if (!pgBin) return;

    const port = await new Promise<number>((resolvePort, rejectPort) => {
      const srv = createServer();
      srv.on('error', rejectPort);
      srv.listen(0, '127.0.0.1', () => {
        const addr = srv.address();
        const chosen = typeof addr === 'object' && addr ? addr.port : 0;
        srv.close((err) => (err ? rejectPort(err) : resolvePort(chosen)));
      });
    });

    const workDir = mkdtempSync(join(tmpdir(), 'vip-1usd-pg17-'));
    const dataDir = join(workDir, 'data');
    let started = false;

    const run = (bin: string, args: string[]) =>
      execFileSync(join(pgBin, bin), args, {
        cwd: ROOT,
        encoding: 'utf8',
        env: { ...process.env, LC_ALL: 'C', LANG: 'C' },
      });

    try {
      run('initdb', ['-D', dataDir, '-U', 'postgres', '-A', 'trust', '--no-locale', '-E', 'UTF8']);
      run('pg_ctl', [
        '-D',
        dataDir,
        '-l',
        join(workDir, 'pg.log'),
        '-o',
        `-c unix_socket_directories= -p ${port} -h 127.0.0.1 -c fsync=off -c full_page_writes=off`,
        'start',
      ]);
      started = true;

      const seedSql = `
        CREATE ROLE anon NOLOGIN;
        CREATE ROLE authenticated NOLOGIN;
        CREATE ROLE service_role NOLOGIN;
        CREATE SCHEMA auth;
        CREATE SCHEMA smarter_private;
        CREATE SCHEMA cron;
        GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
        GRANT USAGE ON SCHEMA smarter_private TO service_role;

        CREATE TABLE auth.users (
          id uuid PRIMARY KEY,
          email text,
          email_confirmed_at timestamptz,
          created_at timestamptz DEFAULT now(),
          is_anonymous boolean DEFAULT false,
          raw_user_meta_data jsonb DEFAULT '{}'::jsonb,
          raw_app_meta_data jsonb DEFAULT '{}'::jsonb
        );
        CREATE TABLE auth.sessions (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          user_id uuid,
          ip inet,
          user_agent text,
          created_at timestamptz DEFAULT now(),
          updated_at timestamptz DEFAULT now()
        );

        CREATE TABLE cron.job (
          jobid bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
          schedule text NOT NULL,
          command text NOT NULL,
          jobname text NOT NULL,
          active boolean NOT NULL DEFAULT true
        );
        CREATE FUNCTION cron.schedule(p_name text, p_sched text, p_cmd text) RETURNS bigint
        LANGUAGE plpgsql AS $$
        DECLARE v_id bigint;
        BEGIN
          INSERT INTO cron.job (jobname, schedule, command, active)
          VALUES (p_name, p_sched, p_cmd, true)
          RETURNING jobid INTO v_id;
          RETURN v_id;
        END;
        $$;
        CREATE FUNCTION cron.unschedule(p_id bigint) RETURNS boolean
        LANGUAGE plpgsql AS $$
        BEGIN
          DELETE FROM cron.job WHERE jobid = p_id;
          RETURN FOUND;
        END;
        $$;

        CREATE FUNCTION public.fn_caller_is_engine() RETURNS boolean
        LANGUAGE sql STABLE AS $$ SELECT true; $$;

        CREATE TABLE public.profiles (
          id uuid PRIMARY KEY,
          username text,
          full_name text,
          email text,
          email_verified boolean DEFAULT false,
          phone text,
          phone_verified boolean DEFAULT false,
          status text DEFAULT 'active',
          is_horse boolean DEFAULT false,
          diamonds integer DEFAULT 0,
          stripe_customer_id text,
          is_vip boolean DEFAULT false,
          vip_tier text,
          vip_expires_at timestamptz,
          created_at timestamptz DEFAULT now(),
          last_seen timestamptz DEFAULT now()
        );
        CREATE TABLE smarter_private.sp_real_humans (id uuid PRIMARY KEY);
        CREATE TABLE public.clubs (id uuid PRIMARY KEY, name text);
        CREATE TABLE public.club_members (
          club_id uuid,
          user_id uuid,
          role text DEFAULT 'player',
          status text DEFAULT 'active',
          membership_lifecycle_status text DEFAULT 'active',
          chip_balance numeric DEFAULT 0,
          promo_balance numeric DEFAULT 0,
          joined_at timestamptz DEFAULT now(),
          created_at timestamptz DEFAULT now()
        );
        CREATE TABLE public.ca_signup_promo_verified_phones (user_id uuid, phone_hash text);
        CREATE TABLE public.anti_cheat_device_sightings (user_id uuid, device_id text, ip text);
        CREATE TABLE public.club_invite_attributions (user_id uuid, device_id text);
        CREATE TABLE public.account_sign_in_devices (user_id uuid, device_key text);
        CREATE TABLE public.ca_signup_bonus_reviews (user_id uuid PRIMARY KEY, decision text);
        CREATE TABLE smarter_private.ca_bonus_auto_denials (user_id uuid, reason_code text, denied_at timestamptz DEFAULT now());
        CREATE TABLE smarter_private.ca_anti_abuse_shadow_hits (user_id uuid, rule_name text, created_at timestamptz DEFAULT now());

        CREATE TABLE public.vip_subscription_checkout_claims (
          user_id uuid PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
          request_id text NOT NULL,
          intent_hash text NOT NULL,
          state text NOT NULL CHECK (state IN ('initializing', 'open', 'admitting')),
          session_id text,
          session_url text,
          expires_at timestamptz NOT NULL,
          updated_at timestamptz NOT NULL DEFAULT now()
        );
        CREATE TABLE public.vip_subscriptions (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          user_id uuid REFERENCES public.profiles(id) ON DELETE CASCADE,
          stripe_subscription_id text,
          stripe_customer_id text,
          plan text DEFAULT 'vip-monthly',
          tier text DEFAULT 'monthly',
          status text DEFAULT 'active',
          price_usd numeric(10,2) DEFAULT 20,
          current_period_end timestamptz,
          created_at timestamptz DEFAULT now()
        );
        CREATE TABLE public.vip_signup_promo_awards (
          user_id uuid PRIMARY KEY,
          stripe_subscription_id text NOT NULL,
          stripe_invoice_id text NOT NULL,
          amount_paid_cents integer NOT NULL,
          paid_at timestamptz NOT NULL,
          diamonds integer NOT NULL DEFAULT 500,
          diamonds_status text NOT NULL DEFAULT 'granted',
          chips_status text NOT NULL DEFAULT 'granted',
          created_at timestamptz NOT NULL DEFAULT now(),
          updated_at timestamptz NOT NULL DEFAULT now()
        );
        CREATE TABLE public.marketplace_funnel_events (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          event_id uuid NOT NULL UNIQUE,
          session_id uuid NOT NULL,
          event_name text NOT NULL,
          route text NOT NULL,
          properties jsonb NOT NULL DEFAULT '{}'::jsonb,
          created_at timestamptz NOT NULL DEFAULT now()
        );
        CREATE TABLE public.sms_otp_send_log (
          id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
          purpose text,
          outcome text,
          created_at timestamptz DEFAULT now()
        );
        CREATE TABLE smarter_private.reliability_alert_classes (
          id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
          priority integer,
          source_pattern text,
          alertname_pattern text,
          severity_pattern text,
          incident_class text,
          default_severity text,
          escalate_immediately boolean,
          is_incident boolean,
          quiet_window_seconds integer,
          job_pattern text,
          note text
        );

        CREATE FUNCTION smarter_private.fn_player_signup_offer_state(p_user_id uuid)
        RETURNS jsonb LANGUAGE sql STABLE AS $$
          SELECT jsonb_build_object('offer_kind', 'chips25', 'payout_status', 'awarded');
        $$;

        CREATE FUNCTION public.fn_sp_digest_tournament_scorecard(p_day date)
        RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT '[]'::jsonb; $$;

        CREATE FUNCTION public.fn_sp_daily_metrics_compute(p_day date)
        RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER AS $fn$
        DECLARE
          s timestamptz := (p_day::timestamp AT TIME ZONE 'America/Chicago');
          e timestamptz := ((p_day + 1)::timestamp AT TIME ZONE 'America/Chicago');
          -- preserve invariant tokens checked by post-update assertion
          v_keep text := 'otp_blocks_by_outcome max_degraded_run diamond_spin_days vip_active_breakdown';
        BEGIN
          RETURN jsonb_build_object(
            'day', p_day,
            'keep', v_keep,
            'computed_at', clock_timestamp());
        END;
        $fn$;

        CREATE FUNCTION public.fn_sp_digest_attention(p_day date, p_metrics jsonb)
        RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER AS $fn$
DECLARE
  a jsonb := '[]'::jsonb;
  s timestamptz := (p_day::timestamp AT TIME ZONE 'America/Chicago');
  e timestamptz := ((p_day + 1)::timestamp AT TIME ZONE 'America/Chicago');
  v_markers text := 'drift_incident:|financial_alerts: max_degraded_run ONE_PERSON_ONE_FAULT_20261225 TOURNAMENT_DAY_HELD_20261225';
BEGIN
  PERFORM length(v_markers);
  IF extract(isodow FROM p_day) = 1 THEN
    a := a || public.fn_sp_digest_tournament_scorecard(p_day);
  END IF;
  -- Exact post-20270101010500 indentation for otp_non_voip_block_spike:
  DECLARE
    v_otp_total numeric := 0;
    v_otp_non_voip_blocks numeric := 0;
    v_otp_by_outcome jsonb := '{}'::jsonb;
  BEGIN
    IF COALESCE(v_otp_non_voip_blocks, 0) >= 5
       AND COALESCE(v_otp_total, 0) > 0
       AND (v_otp_non_voip_blocks / v_otp_total) > 0.20 THEN
      a := a || jsonb_build_object(
        'rule', 'otp_non_voip_block_spike',
        'severity', 'warning',
        'title', 'probe',
        'detail', jsonb_build_object(
          'non_voip_blocked', v_otp_non_voip_blocks,
          'total_attempts', v_otp_total,
          'blocked_ratio', round(v_otp_non_voip_blocks / v_otp_total, 4),
          'by_outcome', v_otp_by_outcome
        )
      );
    END IF;
  END;
  RETURN a;
END;
$fn$;
      `;

      const seedFile = join(workDir, 'seed.sql');
      writeFileSync(seedFile, seedSql);
      run('psql', [
        '-h',
        '127.0.0.1',
        '-p',
        String(port),
        '-U',
        'postgres',
        '-d',
        'postgres',
        '-v',
        'ON_ERROR_STOP=1',
        '-f',
        seedFile,
      ]);

      // Apply the real migration file verbatim
      run('psql', [
        '-h',
        '127.0.0.1',
        '-p',
        String(port),
        '-U',
        'postgres',
        '-d',
        'postgres',
        '-v',
        'ON_ERROR_STOP=1',
        '-f',
        resolve(ROOT, MIG_REL),
      ]);

      // Evaluate all @live-proof expressions from the migration header
      const proofs = [...MIG_SQL.matchAll(/^-- @live-proof:\s*(.+)$/gm)].map((m) => m[1].trim());
      expect(proofs.length).toBe(3);
      for (const expr of proofs) {
        const res = run('psql', [
          '-h',
          '127.0.0.1',
          '-p',
          String(port),
          '-U',
          'postgres',
          '-d',
          'postgres',
          '-tAc',
          `SELECT (${expr})::boolean;`,
        ]).trim();
        expect(res, `live-proof failed: ${expr}`).toBe('t');
      }

      // Behavioural verification of all 3 capabilities
      const verifyFile = join(workDir, 'verify.sql');
      writeFileSync(
        verifyFile,
        `
        DO $$
        DECLARE
          u_no_cus uuid := '10000000-0000-4000-8000-000000000001'::uuid;
          u_cus_recent uuid := '10000000-0000-4000-8000-000000000002'::uuid;
          u_cus_old uuid := '10000000-0000-4000-8000-000000000003'::uuid;
          u_admitting uuid := '10000000-0000-4000-8000-000000000004'::uuid;
          v_clean jsonb;
          v_metrics jsonb;
          v_att jsonb;
          v_diag jsonb;
        BEGIN
          INSERT INTO public.profiles (id, username, email, stripe_customer_id, is_vip, vip_tier)
          VALUES
            (u_no_cus, 'NoStripePlayer', 'nostripe@example.com', NULL, false, NULL),
            (u_cus_recent, 'RecentStripePlayer', 'recent@example.com', 'cus_recent123', false, NULL),
            (u_cus_old, 'OldStripePlayer', 'old@example.com', 'cus_old456', true, 'monthly'),
            (u_admitting, 'AdmittingPlayer', 'admit@example.com', NULL, false, NULL);

          INSERT INTO public.vip_subscription_checkout_claims (user_id, request_id, intent_hash, state, session_id, expires_at)
          VALUES
            -- No stripe_customer_id + expired 15m ago -> MUST DELETE (>10m)
            (u_no_cus, 'req-1', 'h1', 'open', 'cs_live_111111', now() - interval '15 minutes'),
            -- Has stripe_customer_id + expired 2h ago -> MUST RETAIN (<6h for Stripe sweeper)
            (u_cus_recent, 'req-2', 'h2', 'initializing', NULL, now() - interval '2 hours'),
            -- Has stripe_customer_id + expired 7h ago -> MUST DELETE (>6h)
            (u_cus_old, 'req-3', 'h3', 'open', 'cs_live_333333', now() - interval '7 hours'),
            -- Admitting state + expired 48h ago -> MUST NEVER DELETE
            (u_admitting, 'req-4', 'h4', 'admitting', 'cs_live_444444', now() - interval '48 hours');

          v_clean := smarter_private.fn_cleanup_expired_vip_checkout_claims();
          IF (v_clean->>'deleted_claims')::int <> 2 THEN
            RAISE EXCEPTION 'expected 2 deleted claims, got %', v_clean;
          END IF;
          IF EXISTS (SELECT 1 FROM public.vip_subscription_checkout_claims WHERE user_id IN (u_no_cus, u_cus_old)) THEN
            RAISE EXCEPTION 'expired eligible claims were not deleted';
          END IF;
          IF NOT EXISTS (SELECT 1 FROM public.vip_subscription_checkout_claims WHERE user_id = u_cus_recent) THEN
            RAISE EXCEPTION '2h-expired claim with stripe_customer_id was deleted before 6h window';
          END IF;
          IF NOT EXISTS (SELECT 1 FROM public.vip_subscription_checkout_claims WHERE user_id = u_admitting AND state = 'admitting') THEN
            RAISE EXCEPTION 'admitting claim was deleted';
          END IF;

          -- Test daily metrics rollup + digest spike warning on 2026-12-30 (Tuesday)
          INSERT INTO public.marketplace_funnel_events (event_id, session_id, event_name, route, properties, created_at)
          SELECT
            gen_random_uuid(),
            gen_random_uuid(),
            ev.event_name,
            'vip',
            ev.props,
            '2026-12-30 18:00:00+00'::timestamptz
          FROM (VALUES
            ('store_checkout_started', '{"type":"subscription"}'::jsonb),
            ('store_checkout_started', '{"type":"subscription"}'::jsonb),
            ('store_checkout_started', '{"type":"subscription"}'::jsonb),
            ('store_checkout_started', '{"type":"subscription"}'::jsonb),
            ('store_checkout_started', '{"type":"subscription"}'::jsonb),
            ('store_checkout_started', '{"type":"subscription"}'::jsonb),
            ('store_checkout_started', '{"type":"subscription"}'::jsonb),
            ('store_checkout_started', '{"type":"subscription"}'::jsonb),
            ('store_checkout_sessions_ignored', '{"type":"vip_lifetime"}'::jsonb),
            ('store_checkout_session_created', '{"type":"subscription"}'::jsonb),
            ('store_checkout_session_created', '{"type":"subscription"}'::jsonb),
            ('store_checkout_session_created', '{"type":"subscription"}'::jsonb),
            ('store_checkout_failed', '{"type":"subscription","reason":"OFFER_CONFIRMATION_MISMATCH"}'::jsonb),
            ('store_checkout_failed', '{"type":"subscription","reason":"OFFER_CONFIRMATION_MISMATCH"}'::jsonb),
            ('store_checkout_failed', '{"type":"subscription","reason":"OFFER_CONFIRMATION_MISMATCH"}'::jsonb),
            ('store_checkout_failed', '{"type":"subscription","reason":"EMAIL_NOT_VERIFIED"}'::jsonb),
            ('store_checkout_failed', '{"type":"subscription","reason":"unknown"}'::jsonb)
          ) AS ev(event_name, props);

          v_metrics := public.fn_sp_daily_metrics_compute('2026-12-30'::date);
          IF (v_metrics->>'vip_checkout_started')::int <> 8
             OR (v_metrics->>'vip_checkout_sessions_created')::int <> 3
             OR (v_metrics->>'vip_checkout_failed')::int <> 5
             OR (v_metrics->>'vip_checkout_untyped_failures')::int <> 1
             OR (v_metrics->>'vip_checkout_top_failure_reason') <> 'OFFER_CONFIRMATION_MISMATCH' THEN
            RAISE EXCEPTION 'unexpected VIP checkout metrics: %', v_metrics;
          END IF;

          v_att := public.fn_sp_digest_attention('2026-12-30'::date, v_metrics);
          IF NOT EXISTS (
            SELECT 1 FROM jsonb_array_elements(v_att) item
             WHERE item->>'rule' = 'vip_checkout_failure_spike'
               AND (item#>>'{detail,vip_checkout_failed}')::int = 5
               AND (item#>>'{detail,vip_checkout_started}')::int = 8
          ) THEN
            RAISE EXCEPTION 'vip_checkout_failure_spike missing from attention: %', v_att;
          END IF;

          -- Test fn_diagnose_player_signup vip_checkout_state
          INSERT INTO public.vip_subscriptions (user_id, stripe_subscription_id, stripe_customer_id, tier, status, price_usd)
          VALUES (u_cus_recent, 'sub_test123', 'cus_recent123', 'monthly', 'incomplete', 20.00);

          INSERT INTO public.vip_signup_promo_awards (user_id, stripe_subscription_id, stripe_invoice_id, amount_paid_cents, paid_at)
          VALUES (u_cus_recent, 'sub_test123', 'in_test123', 100, now());

          v_diag := smarter_private.fn_diagnose_player_signup('RecentStripePlayer');
          IF (v_diag->>'match_count')::int <> 1
             OR (v_diag#>>'{accounts,0,vip_checkout_state,stripe_customer_id}') <> 'cus_recent123'
             OR jsonb_array_length(v_diag#>'{accounts,0,vip_checkout_state,vip_subscriptions}') <> 1
             OR (v_diag#>>'{accounts,0,vip_checkout_state,checkout_claim,request_id}') <> 'req-2'
             OR (v_diag#>>'{accounts,0,vip_checkout_state,checkout_claim,is_expired}')::boolean IS NOT TRUE
             OR jsonb_array_length(v_diag#>'{accounts,0,vip_checkout_state,promo_awards}') <> 1
             OR (v_diag#>'{accounts,0,offer_state}') IS NULL
             OR (v_diag#>'{accounts,0,profile_and_auth}') IS NULL THEN
            RAISE EXCEPTION 'unexpected fn_diagnose_player_signup payload: %', v_diag;
          END IF;
        END;
        $$;
        `
      );
      run('psql', [
        '-h',
        '127.0.0.1',
        '-p',
        String(port),
        '-U',
        'postgres',
        '-d',
        'postgres',
        '-v',
        'ON_ERROR_STOP=1',
        '-f',
        verifyFile,
      ]);
    } finally {
      if (started) {
        try {
          run('pg_ctl', ['-D', dataDir, '-m', 'immediate', 'stop']);
        } catch {
          /* ignore shutdown race */
        }
      }
      rmSync(workDir, { recursive: true, force: true });
    }
  }, 60_000);
});
