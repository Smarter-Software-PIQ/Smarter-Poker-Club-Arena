import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');

const MIGRATION_PATH =
  'supabase/migrations/20261221130000_promo_leaderboard_bounty_consolidation_and_expiry_reminders.sql';
const WORKFLOW_PATH = '.github/workflows/promo-play-through.yml';
const PROOF_PATH = 'scripts/ci/test-promo-leaderboard-bounty-and-expiry-hardening.py';

describe('promo play-through hardening: leaderboard coverage, PKO bounty consolidation, horse silence, expiry reminders, and zero-leak check', () => {
  const sql = read(MIGRATION_PATH);

  it('closes the promo-funded leaderboard_payout loophole at the ledger choke point without scanning fee history', () => {
    expect(sql).toContain(
      'CREATE OR REPLACE FUNCTION public.fn_ca_promo_record_leaderboard_winnings_grant('
    );
    const lbBody = sql
      .split('CREATE OR REPLACE FUNCTION public.fn_ca_promo_record_leaderboard_winnings_grant(')[1]
      .split('REVOKE ALL ON FUNCTION public.fn_ca_promo_record_leaderboard_winnings_grant(')[0];
    expect(lbBody).toContain("v_ledger.from_type <> 'leaderboard_round'");
    expect(lbBody).toContain("v_ledger.category <> 'leaderboard_payout'");
    expect(lbBody).toContain("'leaderboard_win:' || v_ledger.id::text");
    expect(lbBody).not.toMatch(/fn_ca_promo_play_through_settle\s*\(/);
    expect(lbBody).not.toMatch(/fn_ca_promo_shared_fee_state/);

    const custodyBody = sql
      .split('CREATE OR REPLACE FUNCTION public.fn_ca_promo_custody_on_ledger()')[1]
      .split('REVOKE ALL ON FUNCTION public.fn_ca_promo_custody_on_ledger()')[0];
    expect(custodyBody).toContain("NEW.from_type='leaderboard_round'");
    expect(custodyBody).toContain("NEW.category='leaderboard_payout'");
    expect(custodyBody).toContain('public.fn_ca_promo_record_leaderboard_winnings_grant(');
    expect(custodyBody).toContain('20261119175941');
    expect(custodyBody).toContain('20261119175942');
  });

  it('consolidates multiple PKO freeroll wallet payouts from the same tournament into one open grant with idempotent receipts', () => {
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS public.ca_promo_freeroll_payout_receipts');
    expect(sql).toContain(
      'ALTER TABLE public.ca_promo_freeroll_payout_receipts ENABLE ROW LEVEL SECURITY'
    );
    const frBody = sql
      .split('CREATE OR REPLACE FUNCTION public.fn_ca_promo_record_freeroll_winnings_grant(')[1]
      .split('REVOKE ALL ON FUNCTION public.fn_ca_promo_record_freeroll_winnings_grant(')[0];
    expect(frBody).toContain('ca_promo_freeroll_payout_receipts');
    expect(frBody).toContain('SET amount = amount + v_grant_amount');
    expect(frBody).toContain('remaining = remaining + v_grant_amount');
    expect(frBody).not.toMatch(/fn_ca_promo_play_through_settle\s*\(/);
    expect(frBody).not.toMatch(/fn_ca_promo_shared_fee_state/);
  });

  it('suppresses unread AI Horse notification spam while preserving accounting milestones', () => {
    const emitBody = sql
      .split('CREATE OR REPLACE FUNCTION public.fn_ca_promo_emit_notice(')[1]
      .split('REVOKE ALL ON FUNCTION public.fn_ca_promo_emit_notice(')[0];
    expect(emitBody).toContain("COALESCE((to_jsonb(p)->>'is_horse')::boolean, false)=false");
    expect(emitBody).toContain('INSERT INTO public.ca_promo_notice_milestones');
  });

  it('sends idempotent 7-day and 24-hour expiry reminders for human players inside the existing expiry sweep', () => {
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS public.ca_promo_expiry_reminders');
    expect(sql).toContain("CHECK (window_kind IN ('7d', '24h'))");
    expect(sql).toContain('CREATE OR REPLACE FUNCTION public.fn_ca_promo_send_expiry_reminders(');
    expect(sql).toContain('Promo Chips Expiring Within 24 Hours');
    expect(sql).toContain('Promo Chips Expiring Within 7 Days');
    const expireBody = sql
      .split('CREATE OR REPLACE FUNCTION public.fn_ca_promo_expire_principal(')[1]
      .split('REVOKE ALL ON FUNCTION public.fn_ca_promo_expire_principal(')[0];
    expect(expireBody).toContain('public.fn_ca_promo_send_expiry_reminders(');
  });

  it('installs the permanent zero-untracked-promo-leak watchdog and runs the native PG17 proof in CI', () => {
    expect(sql).toContain('CREATE OR REPLACE FUNCTION public.fn_ca_promo_untracked_leak_check(');
    expect(sql).toContain("'leaderboard_payout'");
    expect(sql).toContain("'freeroll_winnings'");
    expect(sql).toContain("'direct_promo_wallet'");
    const workflow = read(WORKFLOW_PATH);
    expect(workflow).toContain(PROOF_PATH);
    const proof = read(PROOF_PATH);
    expect(proof).toContain('fn_ca_promo_untracked_leak_check');
  });
});
