/**
 * SIGNUP OFFER SINGLE SOURCE OF TRUTH, VERIFIED BONUS RECONCILIATION,
 * AUTH-TO-PROFILE EMAIL SYNC, SHADOW ANTI-ABUSE TELEMETRY, DAILY DIGEST OTP
 * BLOCK SPIKE VISIBILITY, AND ONE-CALL SUPPORT DIAGNOSTICS (2026-12-31).
 *
 * Registry: docs/laws.d/tests-signup-offer-truth-sync-digest-and-diagnostics.md
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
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

const ROOT = resolve(__dirname, '..');
const MIG_FILE = '20270101010500_signup_offer_single_truth_sync_digest_and_diagnostics.sql';
const MIG_REL = `supabase/migrations/${MIG_FILE}`;
const MIG_SQL = readFileSync(resolve(ROOT, MIG_REL), 'utf8');
const ROSTER_TSV = readFileSync(resolve(ROOT, 'docs/attestation/cron-roster.tsv'), 'utf8');

describe('signup offer single truth, bonus reconciliation, email sync, shadow telemetry, digest OTP spike, and diagnostics', () => {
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
    expect(MIG_SQL.match(/^-- @live-proof: .+/gm)?.length).toBeGreaterThanOrEqual(2);
    expect(ROSTER_TSV).toContain('ca-verified-signup-bonus-settle-30m\t11,41 * * * *');
  });

  it('1. defines smarter_private.fn_player_signup_offer_state and delegates smarter_private.owed_signup_chips to it', () => {
    expect(MIG_SQL).toContain(
      'CREATE OR REPLACE FUNCTION smarter_private.fn_player_signup_offer_state(p_user_id uuid)'
    );
    for (const key of [
      'is_real_human',
      'offer_kind',
      'phone_verified',
      'email_verified',
      'payout_status',
      'awarded_at',
      'ticket_id',
      'transaction_id',
      'denial_reason',
    ]) {
      expect(MIG_SQL).toContain(`'${key}'`);
    }
    for (const kind of ['ticket35', 'chips25', 'vip_promo', 'outside_window', 'ineligible']) {
      expect(MIG_SQL).toContain(`'${kind}'`);
    }
    for (const status of [
      'awarded',
      'denied',
      'awaiting_phone',
      'awaiting_device_sighting',
      'owed_ready',
      'not_applicable',
    ]) {
      expect(MIG_SQL).toContain(`'${status}'`);
    }
    expect(MIG_SQL).toContain(
      "(smarter_private.fn_player_signup_offer_state(p.id) ->> 'offer_kind') = 'chips25'"
    );
    expect(MIG_SQL).toContain(
      "(smarter_private.fn_player_signup_offer_state(p.id) ->> 'payout_status') IN ('owed_ready', 'awaiting_device_sighting')"
    );
  });

  it('2. reconciles verified chips25 signups from verified browser auth.sessions + device keys without bypassing fn_ca_signup_bonus', () => {
    expect(MIG_SQL).toContain(
      'CREATE OR REPLACE FUNCTION smarter_private.fn_reconcile_verified_signup_bonuses(p_limit integer DEFAULT 25)'
    );
    expect(MIG_SQL).toContain("lower(btrim(ss.user_agent)) <> 'node'");
    expect(MIG_SQL).toContain("ss.user_agent NOT ILIKE '%bot%'");
    expect(MIG_SQL).toContain('INSERT INTO public.anti_cheat_device_sightings');
    expect(MIG_SQL).toContain("md5('account-sign-in-device:' || v_signin_key)::uuid::text");
    expect(MIG_SQL).toContain('v_res := public.fn_ca_signup_bonus(v_cand.user_id);');
    // Reconciliation never mints or disburses directly; it always goes through fn_ca_signup_bonus.
    const reconcileStart = MIG_SQL.indexOf(
      'CREATE OR REPLACE FUNCTION smarter_private.fn_reconcile_verified_signup_bonuses'
    );
    const reconcileEnd = MIG_SQL.indexOf(
      'REVOKE ALL ON FUNCTION smarter_private.fn_reconcile_verified_signup_bonuses',
      reconcileStart
    );
    const reconcileBody = MIG_SQL.slice(reconcileStart, reconcileEnd);
    expect(reconcileBody).not.toContain('fn_promo_disburse');
  });

  it('3. syncs auth.users.email_confirmed_at -> public.profiles.email_verified via trigger and bounded backfill helper', () => {
    expect(MIG_SQL).toContain(
      'CREATE OR REPLACE FUNCTION public.fn_sync_profile_email_verified_from_auth()'
    );
    expect(MIG_SQL).toContain('CREATE TRIGGER trg_sync_profile_email_verified');
    expect(MIG_SQL).toContain('AFTER INSERT OR UPDATE OF email_confirmed_at ON auth.users');
    expect(MIG_SQL).toContain('WHEN (NEW.email_confirmed_at IS NOT NULL)');
    expect(MIG_SQL).toContain(
      'CREATE OR REPLACE FUNCTION smarter_private.fn_backfill_confirmed_profile_emails(p_limit integer DEFAULT 2000)'
    );
    expect(MIG_SQL).toContain('FOR NO KEY UPDATE OF p SKIP LOCKED');
  });

  it('4. creates append-only shadow anti-abuse table, compound hw_fp + /24 shadow hit, and bounded shadow_* OTP outcomes', () => {
    expect(MIG_SQL).toContain(
      'CREATE TABLE IF NOT EXISTS smarter_private.ca_anti_abuse_shadow_hits'
    );
    expect(MIG_SQL).toContain(
      'ALTER TABLE smarter_private.ca_anti_abuse_shadow_hits ENABLE ROW LEVEL SECURITY;'
    );
    expect(MIG_SQL).toContain(
      'REVOKE ALL ON TABLE smarter_private.ca_anti_abuse_shadow_hits FROM PUBLIC, anon, authenticated, service_role;'
    );
    expect(MIG_SQL).toContain(
      'CREATE OR REPLACE FUNCTION smarter_private.fn_record_anti_abuse_shadow_hit('
    );
    expect(MIG_SQL).toContain("'hw_fp_plus_subnet24_shadow'");
    expect(MIG_SQL).not.toMatch(/v_reason\s*:=\s*'duplicate_hardware_fingerprint'/);
    expect(MIG_SQL).toContain("OR (outcome LIKE 'shadow_%' AND length(outcome) BETWEEN 8 AND 64)");
    expect(MIG_SQL).toContain('VALIDATE CONSTRAINT sms_otp_send_log_outcome_check;');
  });

  it('5. adds OTP block breakdown to fn_sp_daily_metrics_compute and otp_non_voip_block_spike to fn_sp_digest_attention', () => {
    expect(MIG_SQL).toContain("'otp_blocked_total'");
    expect(MIG_SQL).toContain("'otp_blocks_by_outcome'");
    expect(MIG_SQL).toContain("'rule', 'otp_non_voip_block_spike'");
    expect(MIG_SQL).toContain("outcome NOT IN ('sent', 'voip_blocked')");
    expect(MIG_SQL).toContain("outcome NOT LIKE 'shadow_%'");
    expect(MIG_SQL).toContain('COALESCE(v_otp_non_voip_blocks, 0) >= 5');
    expect(MIG_SQL).toContain('(v_otp_non_voip_blocks / v_otp_total) > 0.20');
    expect(MIG_SQL).toContain("'DailyDigest.otp_non_voip_block_spike'");
    expect(MIG_SQL).toContain("public.fn_sp_digest_attention('2020-01-07'::date, '{}'::jsonb)");
    expect(MIG_SQL).not.toContain("public.fn_sp_digest_attention('2020-01-06'::date");
  });

  it('6. provides service_role-only one-call support diagnostic RPC smarter_private.fn_diagnose_player_signup', () => {
    expect(MIG_SQL).toContain(
      'CREATE OR REPLACE FUNCTION smarter_private.fn_diagnose_player_signup(p_query text)'
    );
    for (const section of [
      'profile_and_auth',
      'offer_state',
      'clubs_and_balances',
      'anti_abuse_trail',
      'linked_accounts',
      'shared_signals',
    ]) {
      expect(MIG_SQL).toContain(`'${section}'`);
    }
    expect(MIG_SQL).toContain(
      'REVOKE ALL ON FUNCTION smarter_private.fn_diagnose_player_signup(text) FROM PUBLIC, anon, authenticated;'
    );
    expect(MIG_SQL).toContain(
      'GRANT EXECUTE ON FUNCTION smarter_private.fn_diagnose_player_signup(text) TO service_role;'
    );
  });

  it('7. allows distinct physical devices + verifiable non-VoIP carrier numbers on shared household Wi-Fi without 1-per-IP blocks', () => {
    const ringStart = MIG_SQL.indexOf(
      'CREATE OR REPLACE FUNCTION smarter_private.fn_ca_find_linked_accounts_2hop(p_user_id uuid)'
    );
    const ringEnd = MIG_SQL.indexOf(
      'REVOKE ALL ON FUNCTION smarter_private.fn_ca_find_linked_accounts_2hop(uuid)',
      ringStart
    );
    expect(ringStart).toBeGreaterThan(-1);
    const ringBody = MIG_SQL.slice(ringStart, ringEnd);
    expect(ringBody).not.toContain('s2.ip = s1.ip');
    expect(ringBody).not.toContain('hw_fp');
    expect(ringBody).toContain("c1.identity_kind IN ('phone', 'email', 'device')");

    const breakerStart = MIG_SQL.indexOf(
      'CREATE OR REPLACE FUNCTION smarter_private.fn_ca_free_bonus_circuit_breaker(p_user_id uuid)'
    );
    const breakerEnd = MIG_SQL.indexOf(
      'REVOKE ALL ON FUNCTION smarter_private.fn_ca_free_bonus_circuit_breaker(uuid)',
      breakerStart
    );
    expect(breakerStart).toBeGreaterThan(-1);
    const breakerBody = MIG_SQL.slice(breakerStart, breakerEnd);
    expect(breakerBody).toContain('IF v_subnet_24h >= 8 THEN');
    expect(breakerBody).not.toContain('IF v_subnet_24h >= 3 THEN');

    const denyStart = MIG_SQL.indexOf(
      'CREATE OR REPLACE FUNCTION smarter_private.fn_ca_free_signup_bonus_auto_deny(p_user_id uuid)'
    );
    const denyEnd = MIG_SQL.indexOf(
      'REVOKE ALL ON FUNCTION smarter_private.fn_ca_free_signup_bonus_auto_deny(uuid)',
      denyStart
    );
    expect(denyStart).toBeGreaterThan(-1);
    const denyBody = MIG_SQL.slice(denyStart, denyEnd);

    // Keeps strict unique-device, unique-phone, and non-VoIP carrier checks (including phone_line_type_cache)
    expect(denyBody).toContain('FROM public.phone_line_type_cache lc');
    expect(denyBody).toContain("'phone_line_type_cache_voip'");
    expect(denyBody).toContain("'same_phone_as_existing_account'");
    expect(denyBody).toContain("'same_device_as_existing_account'");
    expect(denyBody).toContain("'device_sighting_required'");

    // Removes 1-bonus-per-IP blocks (Rule 5 IP-only self-referral & Rule 8a exact_ip_collision_30d)
    // and raises /24 subnet farm threshold to >= 8
    expect(denyBody).not.toContain('same_ip_as_existing_account');
    expect(denyBody).not.toContain('exact_ip_collision_30d');
    expect(denyBody).not.toContain('rd.ip = ANY(v_ips)');
    expect(denyBody).toContain('IF COALESCE(cardinality(v_matched), 0) >= 8 THEN');
    expect(denyBody).not.toContain(
      "v_reason := 'subnet_24_bonus_farm';\n      v_detail := jsonb_build_object('rule', 'subnet_24_velocity_14d', 'prior_count', 2)"
    );
  });
});
