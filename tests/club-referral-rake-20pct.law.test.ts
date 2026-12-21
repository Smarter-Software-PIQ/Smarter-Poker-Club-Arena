import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '..');
const MIGRATION_PATH = resolve(
  ROOT,
  'supabase/migrations/20261221200800_club_referral_rake_20pct_tracking_and_claim.sql'
);
const sql = readFileSync(MIGRATION_PATH, 'utf8');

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
