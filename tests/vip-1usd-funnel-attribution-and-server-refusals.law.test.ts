/**
 * LAW: CLUB ARENA $1 VIP MESSENGER FOLLOW-UP & RECOVERY CARDS, STOREFRONT
 * ENTRY ATTRIBUTION, DAILY DIGEST FUNNEL CONVERSION & PAYMENT INSTRUMENT MIX,
 * AND SERVER-SIDE CHECKOUT REFUSAL ALERTING (2027-01-01).
 *
 * Registry: docs/laws.d/tests-vip-1usd-funnel-attribution-and-server-refusals.md
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createElement } from 'react';
import { cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { postgresBin } from './helpers/postgresBin';
import {
  SCRATCH_POSTGRES_PORT,
  scratchPostgresListenOptions,
  scratchPostgresSocket,
  showServerLogWhenStartFails,
} from './helpers/scratchPostgres';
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

import VipOfferCard from '../src/components/messenger/dock/VipOfferCard';
import {
  VIP_OFFER_WELCOME_KINDS,
  isVipOfferMessage,
  vipOfferEntryForMessage,
  vipOfferHref,
} from '../src/components/messenger/dock/vipOfferMessage';
import {
  VIP_ENTRY_STORAGE_KEY,
  VIP_SIGNUP_ENTRIES,
  readVipSignupEntry,
} from '../src/lib/vipMenuOffer';
import { supabase } from '../src/lib/supabase';
import {
  diamondCheckoutOfferConfirmation,
  startCheckout,
  subscriptionCheckoutOfferConfirmation,
  type DiamondPackage,
  type VipPlan,
} from '../src/pages/marketplace/marketplaceShared';

const ROOT = resolve(__dirname, '..');
const PRIOR_MIG_REL =
  'supabase/migrations/20270101043000_vip_checkout_diagnostics_claim_hygiene_and_digest_alert.sql';
const MIG_FILE = '20270101065000_vip_digest_funnel_attribution_and_server_refusals.sql';
const MIG_REL = `supabase/migrations/${MIG_FILE}`;
const MIG_SQL = readFileSync(resolve(ROOT, MIG_REL), 'utf8');
const MESSENGER_CHAT_SRC = readFileSync(
  resolve(ROOT, 'src/components/messenger/dock/MessengerChat.jsx'),
  'utf8'
);

const USER_ID = '11111111-1111-4111-8111-111111111111';
const REQ_ID = '22222222-2222-4222-8222-222222222222';
const NEW_SESSION_ID = 'cs_live_FunnelAttributionSession789';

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

const smallDiamondPkg: DiamondPackage = {
  id: 'small',
  diamonds: 500,
  priceUsd: 5,
  priceCents: 500,
  bonus: 0,
  name: 'Small',
  cardCheckoutReady: true,
  diamondCheckoutReady: false,
};

function jsonResponse(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as unknown as Response;
}

describe('1. Messenger dock VIP offer cards & entry attribution (20m, 48h, abandoned-checkout recovery)', () => {
  afterEach(() => {
    cleanup();
  });

  it('recognizes vip_signup_20m, vip_signup_48h, and vip_checkout_abandoned (never deleted or unrelated kinds)', () => {
    expect(VIP_OFFER_WELCOME_KINDS).toEqual([
      'vip_signup_20m',
      'vip_signup_48h',
      'vip_checkout_abandoned',
    ]);

    for (const kind of VIP_OFFER_WELCOME_KINDS) {
      expect(isVipOfferMessage({ media_metadata: { welcome_kind: kind } })).toBe(true);
      expect(isVipOfferMessage({ metadata: { welcome_kind: kind } })).toBe(true);
      expect(isVipOfferMessage({ media_metadata: {}, metadata: { welcome_kind: kind } })).toBe(
        true
      );
      expect(isVipOfferMessage({ media_metadata: { welcome_kind: kind }, is_deleted: true })).toBe(
        false
      );
    }
    expect(isVipOfferMessage({ media_metadata: { welcome_kind: 'downline' } })).toBe(false);
    expect(isVipOfferMessage(null)).toBe(false);
    expect(isVipOfferMessage(undefined)).toBe(false);
  });

  it('maps each welcome_kind to its exact entry channel and renders VipOfferCard links accordingly', () => {
    expect(VIP_SIGNUP_ENTRIES).toEqual(
      expect.arrayContaining([
        'vip_nudge_message',
        'vip_nudge_48h_message',
        'vip_nudge_48h_push',
        'vip_nudge_48h_email',
        'vip_checkout_recovery',
        'club_arena_storefront',
      ])
    );

    const cases = [
      {
        msg: undefined,
        expectedEntry: 'vip_nudge_message',
      },
      {
        msg: { media_metadata: { welcome_kind: 'vip_signup_20m' } },
        expectedEntry: 'vip_nudge_message',
      },
      {
        msg: { media_metadata: { welcome_kind: 'vip_signup_48h' } },
        expectedEntry: 'vip_nudge_48h_message',
      },
      {
        msg: { metadata: { welcome_kind: 'vip_checkout_abandoned' } },
        expectedEntry: 'vip_checkout_recovery',
      },
    ] as const;

    for (const { msg, expectedEntry } of cases) {
      expect(vipOfferEntryForMessage(msg)).toBe(expectedEntry);
      const expectedHref = `https://smarter.poker/hub/vip-membership/monthly?entry=${expectedEntry}&next=%2Fhub%2Fclub-arena`;
      expect(vipOfferHref(msg)).toBe(expectedHref);

      const view = render(createElement(VipOfferCard, msg ? { message: msg } : {}));
      const anchor = view.container.querySelector('a');
      expect(anchor?.getAttribute('href')).toBe(expectedHref);
      view.unmount();
    }

    expect(MESSENGER_CHAT_SRC).toMatch(
      /isVipOfferMessage\(message\)\s*\?\s*\(\s*<VipOfferCard message=\{message\} \/>/
    );
  });
});

describe('2. Club Arena storefront VIP checkout entry attribution (marketplaceShared.ts)', () => {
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

  it('defaults subscription store_checkout_started entry to club_arena_storefront and honors sp-vip-entry when stored', async () => {
    expect(VIP_ENTRY_STORAGE_KEY).toBe('sp-vip-entry');
    expect(readVipSignupEntry('  vip_nudge_48h_email  ')).toBe('vip_nudge_48h_email');
    expect(readVipSignupEntry('')).toBeNull();
    expect(readVipSignupEntry('bad value/<script>')).toBeNull();

    const offer = subscriptionCheckoutOfferConfirmation(USER_ID, monthlyPlan, true)!;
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

    // 1) No sp-vip-entry in sessionStorage -> club_arena_storefront
    await startCheckout('subscription', [{ plan: 'vip-monthly' }], 'club=c1&tab=membership', {
      requestId: REQ_ID,
      expectedUserId: USER_ID,
      offerConfirmation: offer,
    });

    const firstStarted = funnelEvents.find((e) => e.eventName === 'store_checkout_started');
    expect(firstStarted).toBeDefined();
    expect(firstStarted?.properties).toMatchObject({
      type: 'subscription',
      product: 'vip-monthly',
      source: 'club_arena',
      entry: 'club_arena_storefront',
    });

    // 2) sp-vip-entry present in sessionStorage -> preserves exact entry attribution
    funnelEvents.length = 0;
    window.sessionStorage.setItem(VIP_ENTRY_STORAGE_KEY, 'vip_checkout_recovery');

    await startCheckout('subscription', [{ plan: 'vip-monthly' }], 'club=c1&tab=membership', {
      requestId: REQ_ID,
      expectedUserId: USER_ID,
      offerConfirmation: offer,
    });

    const recoveredStarted = funnelEvents.find((e) => e.eventName === 'store_checkout_started');
    expect(recoveredStarted).toBeDefined();
    expect(recoveredStarted?.properties).toMatchObject({
      type: 'subscription',
      product: 'vip-monthly',
      source: 'club_arena',
      entry: 'vip_checkout_recovery',
    });

    // 3) Diamond package checkout does not attach VIP subscription entry
    funnelEvents.length = 0;
    const diamondOffer = diamondCheckoutOfferConfirmation(USER_ID, smallDiamondPkg, 1)!;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === '/api/store/analytics-events') {
          funnelEvents.push(JSON.parse(String(init?.body || '{}')));
          return jsonResponse(202, { success: true });
        }
        if (url === '/api/store/create-checkout-session') {
          return jsonResponse(200, {
            success: true,
            duplicate: false,
            data: {
              session_id: NEW_SESSION_ID,
              request_id: REQ_ID,
              url: `https://checkout.stripe.com/c/pay/${NEW_SESSION_ID}`,
              offer: diamondOffer,
            },
          });
        }
        throw new Error(`Unexpected fetch URL: ${url}`);
      })
    );

    await startCheckout('diamonds', [{ packageId: 'small', quantity: 1 }], 'club=c1&tab=diamonds', {
      requestId: REQ_ID,
      expectedUserId: USER_ID,
      offerConfirmation: diamondOffer,
    });

    const diamondStarted = funnelEvents.find((e) => e.eventName === 'store_checkout_started');
    expect(diamondStarted).toBeDefined();
    expect((diamondStarted?.properties as Record<string, unknown>)?.entry).toBeUndefined();
  });
});

describe('3. Non-engine migration 20270101065000 & isolated PostgreSQL 17 behavioural proof', () => {
  it('passes non-engine classification, slug length, transaction, cost, probe, band-aid, and dash laws', () => {
    const slug = MIG_FILE.replace(/^\d{14}_/, '').replace(/\.sql$/, '');
    expect(slug.length).toBeLessThanOrEqual(60);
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
  });

  it('executes 20270101043000 -> 20270101065000, live-proofs, vip_funnel rollup, payment_instruments parsing, and server-only refusal alerting on isolated PostgreSQL 17', async () => {
    const pgBin = postgresBin();
    if (!pgBin) return;

    const socketDir = scratchPostgresSocket();
    const workDir = mkdtempSync(join(tmpdir(), 'vip-funnel-pg17-'));
    const dataDir = join(workDir, 'data');
    const logFile = join(workDir, 'pg.log');
    let started = false;

    const run = (bin: string, args: string[]) =>
      execFileSync(join(pgBin, bin), args, {
        cwd: ROOT,
        encoding: 'utf8',
        env: { ...process.env, LC_ALL: 'C', LANG: 'C' },
      });

    try {
      run('initdb', ['-D', dataDir, '-U', 'postgres', '-A', 'trust', '--no-locale', '-E', 'UTF8']);
      showServerLogWhenStartFails(logFile, () =>
        run('pg_ctl', [
          '-D',
          dataDir,
          '-l',
          logFile,
          '-o',
          `${scratchPostgresListenOptions(socketDir)} -c fsync=off -c full_page_writes=off`,
          'start',
        ])
      );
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
          reversed_at timestamptz,
          diamonds integer NOT NULL DEFAULT 500,
          diamonds_status text NOT NULL DEFAULT 'granted',
          chips_status text NOT NULL DEFAULT 'granted',
          created_at timestamptz NOT NULL DEFAULT now(),
          updated_at timestamptz NOT NULL DEFAULT now()
        );
        CREATE TABLE public.vip_intro_card_fingerprints (
          fingerprint text PRIMARY KEY,
          first_user_id uuid NOT NULL,
          first_subscription_id text NOT NULL,
          created_at timestamptz NOT NULL DEFAULT now()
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
        socketDir,
        '-p',
        SCRATCH_POSTGRES_PORT,
        '-U',
        'postgres',
        '-d',
        'postgres',
        '-v',
        'ON_ERROR_STOP=1',
        '-f',
        seedFile,
      ]);

      // Apply 20270101043000 first, then 20270101065000 (also testing idempotent re-run!)
      for (const rel of [PRIOR_MIG_REL, MIG_REL, MIG_REL]) {
        run('psql', [
          '-h',
          socketDir,
          '-p',
          SCRATCH_POSTGRES_PORT,
          '-U',
          'postgres',
          '-d',
          'postgres',
          '-v',
          'ON_ERROR_STOP=1',
          '-f',
          resolve(ROOT, rel),
        ]);
      }

      // Evaluate all @live-proof expressions from 20270101065000
      const proofs = [...MIG_SQL.matchAll(/^-- @live-proof:\s*(.+)$/gm)].map((m) => m[1].trim());
      expect(proofs.length).toBe(3);
      for (const expr of proofs) {
        const res = run('psql', [
          '-h',
          socketDir,
          '-p',
          SCRATCH_POSTGRES_PORT,
          '-U',
          'postgres',
          '-d',
          'postgres',
          '-tAc',
          `SELECT (${expr})::boolean;`,
        ]).trim();
        expect(res, `live-proof failed: ${expr}`).toBe('t');
      }

      // Behavioural verification of vip_funnel, payment_instruments, server refusals, and browser-loss-resilient spike alert
      const verifyFile = join(workDir, 'verify.sql');
      writeFileSync(
        verifyFile,
        `
        DO $$
        DECLARE
          u1 uuid := '10000000-0000-4000-8000-000000000101'::uuid;
          u2 uuid := '10000000-0000-4000-8000-000000000102'::uuid;
          u3 uuid := '10000000-0000-4000-8000-000000000103'::uuid;
          u4 uuid := '10000000-0000-4000-8000-000000000104'::uuid;
          v_metrics jsonb;
          v_funnel jsonb;
          v_att jsonb;
        BEGIN
          -- Seed 2026-12-30 (Tuesday) funnel events:
          --   offer_seen = 10
          --   row_tapped = 7
          --   checkout_started = 6 (2 vip_nudge_48h_message, 2 vip_checkout_recovery, 1 club_arena_storefront, 1 blank -> direct)
          --   sessions_created = 4
          --   checkout_complete = 3
          --   server_refused = 6 (4 EMAIL_NOT_VERIFIED, 2 SUBSCRIPTION_CHECKOUT_EXISTS), ZERO client store_checkout_failed!
          INSERT INTO public.marketplace_funnel_events (event_id, session_id, event_name, route, properties, created_at)
          SELECT
            gen_random_uuid(),
            gen_random_uuid(),
            ev.event_name,
            ev.route,
            ev.props,
            '2026-12-30 18:00:00+00'::timestamptz
          FROM (VALUES
            ('store_vip_offer_seen', 'vip', '{}'::jsonb),
            ('store_vip_offer_seen', 'vip', '{}'::jsonb),
            ('store_vip_offer_seen', 'vip', '{}'::jsonb),
            ('store_vip_offer_seen', 'vip', '{}'::jsonb),
            ('store_vip_offer_seen', 'vip', '{}'::jsonb),
            ('store_vip_offer_seen', 'vip', '{}'::jsonb),
            ('store_vip_offer_seen', 'vip', '{}'::jsonb),
            ('store_vip_offer_seen', 'vip', '{}'::jsonb),
            ('store_vip_offer_seen', 'vip', '{}'::jsonb),
            ('store_vip_offer_seen', 'vip', '{}'::jsonb),
            ('store_vip_signup_row_tapped', 'vip', '{"entry":"ca_menu"}'::jsonb),
            ('store_vip_signup_row_tapped', 'vip', '{"entry":"ca_menu"}'::jsonb),
            ('store_vip_signup_row_tapped', 'vip', '{"entry":"wh_menu"}'::jsonb),
            ('store_vip_signup_row_tapped', 'vip', '{"entry":"wh_menu"}'::jsonb),
            ('store_vip_signup_row_tapped', 'vip', '{"entry":"vip_nudge_48h_message"}'::jsonb),
            ('store_vip_signup_row_tapped', 'vip', '{"entry":"vip_nudge_48h_message"}'::jsonb),
            ('store_vip_signup_row_tapped', 'vip', '{"entry":"vip_checkout_recovery"}'::jsonb),
            ('store_checkout_started', 'vip', '{"type":"subscription","entry":"vip_nudge_48h_message"}'::jsonb),
            ('store_checkout_started', 'vip', '{"type":"subscription","entry":"vip_nudge_48h_message"}'::jsonb),
            ('store_checkout_started', 'vip', '{"type":"subscription","entry":"vip_checkout_recovery"}'::jsonb),
            ('store_checkout_started', 'vip', '{"type":"subscription","entry":"vip_checkout_recovery"}'::jsonb),
            ('store_checkout_started', 'vip', '{"type":"subscription","entry":"club_arena_storefront"}'::jsonb),
            ('store_checkout_started', 'vip', '{"type":"subscription","entry":"   "}'::jsonb),
            ('store_checkout_started', 'diamonds', '{"type":"diamonds","entry":"ignored"}'::jsonb),
            ('store_checkout_session_created', 'vip', '{"type":"subscription"}'::jsonb),
            ('store_checkout_session_created', 'vip', '{"type":"subscription"}'::jsonb),
            ('store_checkout_session_created', 'vip', '{"type":"subscription"}'::jsonb),
            ('store_checkout_session_created', 'vip', '{"type":"subscription"}'::jsonb),
            ('store_checkout_complete', 'vip', '{"type":"subscription"}'::jsonb),
            ('store_checkout_complete', 'vip', '{"type":"subscription"}'::jsonb),
            ('store_checkout_complete', 'vip', '{"type":"subscription"}'::jsonb),
            ('store_checkout_server_refused', 'vip', '{"type":"subscription","stage":"refusal","reason":"EMAIL_NOT_VERIFIED"}'::jsonb),
            ('store_checkout_server_refused', 'vip', '{"type":"subscription","stage":"refusal","reason":"EMAIL_NOT_VERIFIED"}'::jsonb),
            ('store_checkout_server_refused', 'vip', '{"type":"subscription","stage":"refusal","reason":"EMAIL_NOT_VERIFIED"}'::jsonb),
            ('store_checkout_server_refused', 'vip', '{"type":"subscription","stage":"refusal","reason":"EMAIL_NOT_VERIFIED"}'::jsonb),
            ('store_checkout_server_refused', 'vip', '{"type":"subscription","stage":"refusal","reason":"SUBSCRIPTION_CHECKOUT_EXISTS"}'::jsonb),
            ('store_checkout_server_refused', 'vip', '{"type":"subscription","stage":"refusal","reason":"SUBSCRIPTION_CHECKOUT_EXISTS"}'::jsonb),
            ('store_checkout_server_refused', 'vip', '{"type":"subscription","stage":"advisory","reason":"IGNORED_STAGE"}'::jsonb)
          ) AS ev(event_name, route, props);

          -- Seed paid $1 VIP promo awards: 3 active $1 awards + 1 reversed $1 award (excluded)
          INSERT INTO public.vip_signup_promo_awards (
            user_id, stripe_subscription_id, stripe_invoice_id, amount_paid_cents, paid_at, reversed_at
          )
          VALUES
            (u1, 'sub_f1', 'in_f1', 100, '2026-12-30 19:00:00+00'::timestamptz, NULL),
            (u2, 'sub_f2', 'in_f2', 100, '2026-12-30 19:05:00+00'::timestamptz, NULL),
            (u3, 'sub_f3', 'in_f3', 100, '2026-12-30 19:10:00+00'::timestamptz, NULL),
            (u4, 'sub_f4', 'in_f4', 100, '2026-12-30 19:15:00+00'::timestamptz, '2026-12-30 20:00:00+00'::timestamptz);

          -- Seed payment instrument fingerprints: 2 bare card fingerprints, 1 link:abc, 1 cashapp:xyz
          INSERT INTO public.vip_intro_card_fingerprints (fingerprint, first_user_id, first_subscription_id, created_at)
          VALUES
            ('fp_card_raw_001', u1, 'sub_f1', '2026-12-30 19:00:00+00'::timestamptz),
            ('fp_card_raw_002', u2, 'sub_f2', '2026-12-30 19:05:00+00'::timestamptz),
            ('link:abc123def', u3, 'sub_f3', '2026-12-30 19:10:00+00'::timestamptz),
            ('cashapp:xyz987', u4, 'sub_f4', '2026-12-30 19:15:00+00'::timestamptz);

          v_metrics := public.fn_sp_daily_metrics_compute('2026-12-30'::date);
          IF (v_metrics->>'vip_checkout_failed')::int <> 0
             OR (v_metrics->>'vip_checkout_server_refused')::int <> 6
             OR (v_metrics->>'vip_checkout_server_top_reason') <> 'EMAIL_NOT_VERIFIED' THEN
            RAISE EXCEPTION 'unexpected server refusal metrics: %', v_metrics;
          END IF;

          v_funnel := v_metrics->'vip_funnel';
          IF v_funnel IS NULL
             OR (v_funnel->>'offer_seen')::int <> 10
             OR (v_funnel->>'row_tapped')::int <> 7
             OR (v_funnel->>'checkout_started')::int <> 6
             OR (v_funnel->>'sessions_created')::int <> 4
             OR (v_funnel->>'checkout_complete')::int <> 3
             OR (v_funnel->>'paid_1usd_awards')::int <> 3
             OR (v_funnel->>'seen_to_paid_rate')::numeric <> 0.3000 THEN
            RAISE EXCEPTION 'unexpected vip_funnel counts/rate: %', v_funnel;
          END IF;

          IF (v_funnel->'by_entry') <> jsonb_build_object(
            'vip_nudge_48h_message', 2,
            'vip_checkout_recovery', 2,
            'club_arena_storefront', 1,
            'direct', 1
          ) THEN
            RAISE EXCEPTION 'unexpected vip_funnel.by_entry: %', v_funnel->'by_entry';
          END IF;

          IF (v_funnel->'payment_instruments') <> jsonb_build_object(
            'card', 2,
            'link', 1,
            'cashapp', 1
          ) THEN
            RAISE EXCEPTION 'unexpected vip_funnel.payment_instruments: %', v_funnel->'payment_instruments';
          END IF;

          -- Prove fn_sp_digest_attention fires vip_checkout_failure_spike when client vip_checkout_failed = 0
          -- (and even if client vip_checkout_started = 0!)
          v_att := public.fn_sp_digest_attention(
            '2026-12-30'::date,
            v_metrics || jsonb_build_object('vip_checkout_started', 0)
          );
          IF NOT EXISTS (
            SELECT 1
              FROM jsonb_array_elements(v_att) item
             WHERE item->>'rule' = 'vip_checkout_failure_spike'
               AND (item#>>'{detail,vip_checkout_failed}')::int = 0
               AND (item#>>'{detail,vip_checkout_server_refused}')::int = 6
               AND (item#>>'{detail,server_top_failure_reason}') = 'EMAIL_NOT_VERIFIED'
               AND (item#>>'{detail,failure_ratio}')::numeric = 1.0000
          ) THEN
            RAISE EXCEPTION 'expected server-only vip_checkout_failure_spike alert, got: %', v_att;
          END IF;
        END;
        $$;
        `
      );
      run('psql', [
        '-h',
        socketDir,
        '-p',
        SCRATCH_POSTGRES_PORT,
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
      rmSync(socketDir, { recursive: true, force: true });
      rmSync(workDir, { recursive: true, force: true });
    }
  }, 60_000);
});
