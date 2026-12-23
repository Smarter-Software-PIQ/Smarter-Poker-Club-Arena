import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '..');
const MIGRATION_PATH = resolve(
  ROOT,
  'supabase/migrations/20261221200800_club_referral_rake_20pct_tracking_and_claim.sql'
);
const AUTO_MIGRATION_PATH = resolve(
  ROOT,
  'supabase/migrations/20261222191200_club_referral_rake_monday_auto_downline_rb_and_agent_goal.sql'
);
const V3_MIGRATION_PATH = resolve(
  ROOT,
  'supabase/migrations/20261223045000_club_referral_rake_v3_owner_approval_protection_and_parity.sql'
);
const sql = readFileSync(MIGRATION_PATH, 'utf8');
const autoSql = readFileSync(AUTO_MIGRATION_PATH, 'utf8');
const v3Sql = readFileSync(V3_MIGRATION_PATH, 'utf8');

describe('20% club referral rake tracking and claiming migration invariants', () => {
  it('registers fn_claim_club_referral_rake in ca_money_rpc_registry before creating it', () => {
    const regIdx = sql.indexOf('INSERT INTO public.ca_money_rpc_registry');
    const fnIdx = sql.indexOf('CREATE OR REPLACE FUNCTION public.fn_claim_club_referral_rake');
    expect(regIdx).toBeGreaterThan(-1);
    expect(fnIdx).toBeGreaterThan(regIdx);
    expect(sql).toMatch(/'fn_claim_club_referral_rake'/);
  });

  it('guards fn_claim_club_referral_rake with fn_caller_session_is_live() as its first statement', () => {
    const fnStart = sql.indexOf('CREATE OR REPLACE FUNCTION public.fn_claim_club_referral_rake');
    const bodyStart = sql.indexOf('\nBEGIN\n', fnStart);
    const firstEndIf = sql.indexOf('END IF;', bodyStart);
    expect(bodyStart).toBeGreaterThan(fnStart);
    expect(firstEndIf).toBeGreaterThan(bodyStart);
    const firstBlock = sql.slice(bodyStart, firstEndIf);
    expect(firstBlock).toContain('IF NOT public.fn_caller_session_is_live() THEN');
    expect(firstBlock).toContain("USING ERRCODE = '28000'");
  });

  it('tracks both cash rake and tournament fees at 20% and excludes active agents', () => {
    expect(sql).toContain('public.ca_club_rake_daily_user');
    expect(sql).toContain('public.accounting_tournament_fee_sources');
    expect(sql).toContain('* 0.20');
    expect(sql).toContain('FROM public.agents a');
    expect(sql).toContain("'agent_earns_commission'");
  });

  it('moves chips atomically from clubs.chip_treasury to club_members.chip_balance with ledger rows', () => {
    expect(sql).toContain('pg_advisory_xact_lock');
    expect(sql).toContain("set_config('app.ledger_autoskip_clubs', '1', true)");
    expect(sql).toContain("set_config('app.ledger_autoskip_club_members', '1', true)");
    expect(sql).toContain('INSERT INTO public.chip_ledger');
    expect(sql).toContain("'club_treasury'");
    expect(sql).toContain("'player_wallet'");
    expect(sql).toContain("'treasury_transfer'");
    expect(sql).toContain('INSERT INTO public.wallet_transactions');
    expect(sql).toContain('INSERT INTO public.club_referral_rake_claims');
  });

  it('takes no foreign-key locks on hot tables and declares @live-proof checks', () => {
    expect(sql).not.toMatch(
      /REFERENCES\s+public\.(clubs|profiles|chip_ledger|wallet_transactions)/i
    );
    expect(sql).toMatch(/^-- @live-proof:.*club_referral_rake_claims/m);
    expect(sql).toMatch(/^-- @live-proof:.*fn_claim_club_referral_rake/m);
    expect(sql).toMatch(/^-- @live-proof:.*fn_club_referral_rake_summary/m);
  });
});

describe('Monday automated referral rake, 50% downline split, 4-referral 40% agent goal & email+phone verification', () => {
  it('registers money helpers before CREATE and declares periodic-work + Monday/hourly cron schedules outside :50-:03', () => {
    const regIdx = autoSql.indexOf('INSERT INTO public.ca_money_rpc_registry');
    const settleIdx = autoSql.indexOf(
      'CREATE OR REPLACE FUNCTION smarter_private.settle_one_club_referrer_rake'
    );
    expect(regIdx).toBeGreaterThan(-1);
    expect(settleIdx).toBeGreaterThan(regIdx);
    expect(autoSql).toMatch(/^-- periodic-work: \S/m);
    expect(autoSql).toContain("'ca-club-referral-rake-monday-auto'");
    expect(autoSql).toContain("'20 10 * * 1'");
    expect(autoSql).toContain("'ca-referral-unverified-phone-notice-hourly'");
    expect(autoSql).toContain("'37 * * * *'");
  });

  it('enforces email+phone verification before paying any rakeback and notifies upline on unverified downline phone for both 20% and 10-chip bonus', () => {
    expect(autoSql).toContain('smarter_private.user_email_and_phone_verified');
    expect(autoSql).toContain('referrer_unverified');
    expect(autoSql).toContain('pending_downline_verification');
    expect(autoSql).toContain("Hasn''t Verified Their Phone Number Yet");
    expect(autoSql).toContain('midway_10chip_bonus');
    expect(autoSql).toContain('club_referral_rake');
  });

  it('caps downline rakeback split at 0..50% of the 20% share with conservation check and enforces 4-referral 40% agent goal', () => {
    expect(autoSql).toContain('rakeback_share_pct >= 0 AND rakeback_share_pct <= 50');
    expect(autoSql).toContain(
      'CHECK (round(referrer_amount + referee_amount, 2) = gross_20pct_amount)'
    );
    expect(autoSql).toContain('CHECK (referral_count_at_request >= 4)');
    expect(autoSql).toContain('CHECK (requested_commission_rate = 0.4000)');
  });

  it('guards all new browser write RPCs with fn_caller_session_is_live() and takes zero hot-table FK locks', () => {
    for (const fnName of [
      'public.fn_set_club_referral_downline_rakeback',
      'public.fn_request_club_agent_from_referrals',
      'public.fn_claim_club_referral_rake',
    ]) {
      const fnStart = autoSql.indexOf(`CREATE OR REPLACE FUNCTION ${fnName}`);
      const bodyStart = autoSql.indexOf('\nBEGIN\n', fnStart);
      const firstEndIf = autoSql.indexOf('END IF;', bodyStart);
      expect(fnStart).toBeGreaterThan(-1);
      expect(bodyStart).toBeGreaterThan(fnStart);
      const firstBlock = autoSql.slice(bodyStart, firstEndIf);
      expect(firstBlock).toContain('IF NOT public.fn_caller_session_is_live() THEN');
      expect(firstBlock).toContain("USING ERRCODE = '28000'");
    }
    expect(autoSql).not.toMatch(
      /REFERENCES\s+public\.(clubs|profiles|chip_ledger|wallet_transactions|club_members|agents)/i
    );
  });
});

describe('v3 hardened referral rakeback: owner 1-tap approval, anti-bait-and-switch, shared-phone guard & parity', () => {
  it('enforces verified-only 4-referral agent goal, shared-phone anti-self-referral, and pre-promotion settlement + fn_create_agent', () => {
    expect(v3Sql).toContain('smarter_private.users_share_verified_phone');
    expect(v3Sql).toContain('public.ca_signup_promo_verified_phones');
    expect(v3Sql).toContain("'pre_promotion'");
    expect(v3Sql).toContain('public.fn_create_agent(');
    expect(v3Sql).toContain('SET agent_id = v_agent_id');
  });

  it('prevents downline rakeback bait-and-switch by settling accrued rake at prior split before lowering', () => {
    expect(v3Sql).toContain('IF v_share < v_old_share THEN');
    expect(v3Sql).toContain("'split_reduction'");
    expect(v3Sql).toContain('referral_rakeback_split_updated');
    expect(v3Sql).toContain('public.club_referral_default_splits');
  });

  it('provides email-unverified parity, verified-unlock notice, Monday receipt alerts, treasury shortfall alerts, and 24h missed code grace window', () => {
    expect(v3Sql).toContain("Hasn''t Verified Their Email Yet");
    expect(v3Sql).toContain('referral_verified_unlocked');
    expect(v3Sql).toContain('referral_rakeback_paid');
    expect(v3Sql).toContain('referral_treasury_shortfall');
    expect(v3Sql).toContain('fn_nudge_club_referral_verification');
    expect(v3Sql).toContain('fn_attach_missed_club_referral_code');
    expect(v3Sql).toContain('fn_club_referral_my_downline_rakeback');
    expect(v3Sql).toContain('fn_club_referral_owner_overview');
  });

  it('guards every v3 browser write RPC with fn_caller_session_is_live() and takes zero hot-table FK locks', () => {
    for (const fnName of [
      'public.fn_set_club_referral_downline_rakeback',
      'public.fn_set_club_referral_default_downline_rakeback',
      'public.fn_request_club_agent_from_referrals',
      'public.fn_review_club_referral_agent_request',
      'public.fn_nudge_club_referral_verification',
      'public.fn_attach_missed_club_referral_code',
    ]) {
      const fnStart = v3Sql.indexOf(`CREATE OR REPLACE FUNCTION ${fnName}`);
      const bodyStart = v3Sql.indexOf('\nBEGIN\n', fnStart);
      const firstEndIf = v3Sql.indexOf('END IF;', bodyStart);
      expect(fnStart).toBeGreaterThan(-1);
      expect(bodyStart).toBeGreaterThan(fnStart);
      const firstBlock = v3Sql.slice(bodyStart, firstEndIf);
      expect(firstBlock).toContain('IF NOT public.fn_caller_session_is_live() THEN');
      expect(firstBlock).toContain("USING ERRCODE = '28000'");
    }
    expect(v3Sql).not.toMatch(
      /REFERENCES\s+public\.(clubs|profiles|chip_ledger|wallet_transactions|club_members|agents)/i
    );
  });
});
