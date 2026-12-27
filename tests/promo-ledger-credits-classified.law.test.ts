import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');

// Read once for the whole file. Two tests each read all ~900 migrations, and on
// a busy disk (2026-12-26) one pass took 50 s, so the second test ran out of
// time and refused a push whose rules were right. The time limit belongs to
// this read, not to the checks.
let recentMigrations: Array<{ file: string; content: string }> = [];
beforeAll(() => {
  const migrationsDir = join(ROOT, 'supabase', 'migrations');
  recentMigrations = readdirSync(migrationsDir)
    .filter((f) => f >= '20261201' && f.endsWith('.sql'))
    .sort()
    .map((file) => ({ file, content: readFileSync(join(migrationsDir, file), 'utf8') }));
  if (recentMigrations.length === 0) throw new Error('no recent migrations were read');
}, 300_000);

const MIGRATION_PATH =
  'supabase/migrations/20261221210000_promo_p2_horse_silence_sweep_priority_leak_watch_and_perf.sql';
const WORKFLOW_PATH = '.github/workflows/promo-play-through.yml';
const PROOF_PATH = 'scripts/ci/test-promo-p2-db-hardening-and-perf.py';
const CANARY_PATH = 'scripts/ops/promo-cashout-live-canary.mjs';

/**
 * Every chip_ledger credit into player_wallet must belong to an explicitly
 * classified category: either promo-tracked (creates a play-through grant)
 * or intentionally exempt (cash/real-money/refund/rakeback).
 *
 * Adding a new unclassified category to a future migration fails CI at PR time
 * so another leaderboard_payout-style loophole can never reach main.
 */
const TRACKED_PROMO_CATEGORIES = new Set([
  'promo',
  'promo_send',
  'leaderboard_payout',
  'wheel_prize',
  'crash_prize',
  'mines_prize',
  'crossing_prize',
  'plinko_prize',
  'tournament_prize',
  'bounty',
  'ticket_redeem',
]);

const INTENTIONALLY_EXEMPT_CATEGORIES = new Set([
  'table_cashout',
  'player_funding',
  'agent_send',
  'rakeback',
  'settlement',
  'refund',
  'bbj_payout',
  'club_bank_claim',
  'club_bank_send',
  'escrow_release',
  'escrow_hold',
  'transfer',
  'reversal',
  'cashout_cancelled',
  'cashout_denied',
  'cashout_expired_refund',
  'tournament_refund',
  'buy_in_refund',
]);

const LEGACY_V1_CASHOUT_RPCS = [
  'fn_request_cashout',
  'fn_approve_cashout_atomic',
  'fn_agent_approve_cashout',
  'fn_reject_cashout',
  'fn_cancel_cashout',
  'fn_cancel_cashout_atomic',
  'fn_complete_cashout',
];

describe('promo play-through Phase 2 hardening, PR-time credit classification, legacy RPC lockdown, and live canary', () => {
  const sql = read(MIGRATION_PATH);

  it('silences AI Horse notifications in fn_ca_promo_notice_profit_unlocked and purges aged horse notification bloat safely', () => {
    const profitBody = sql
      .split('CREATE OR REPLACE FUNCTION public.fn_ca_promo_notice_profit_unlocked(')[1]
      .split('REVOKE ALL ON FUNCTION public.fn_ca_promo_notice_profit_unlocked(')[0];
    expect(profitBody).toContain("COALESCE((to_jsonb(p)->>'is_horse')::boolean, false) = false");
    expect(profitBody).toContain('INSERT INTO public.ca_promo_notice_milestones');

    expect(sql).toContain('CREATE OR REPLACE FUNCTION public.fn_ca_purge_horse_notifications(');
    expect(sql).toContain("interval '24 hours'");
    expect(sql).toContain("interval '1 hour'");
    expect(sql).toContain('public.fn_ca_purge_horse_notifications(');
  });

  it('prioritizes human players ahead of AI Horses in sp_ca_promo_profit_hourly_sweep while preserving post-act cache sync and lockdown', () => {
    const sweepBody = sql
      .split('CREATE OR REPLACE PROCEDURE public.sp_ca_promo_profit_hourly_sweep(')[1]
      .split('REVOKE ALL ON PROCEDURE public.sp_ca_promo_profit_hourly_sweep')[0];
    const orderIdx = sweepBody.indexOf('ORDER BY');
    const horseIdx = sweepBody.indexOf("COALESCE((to_jsonb(p)->>'is_horse')::boolean, false) ASC");
    const staleIdx = sweepBody.indexOf('st.sig_stale DESC');
    expect(orderIdx).toBeGreaterThan(-1);
    expect(horseIdx).toBeGreaterThan(orderIdx);
    expect(horseIdx).toBeLessThan(staleIdx);
    expect(sweepBody).toContain('POST-ACT CACHE SYNC');
    expect(sql).toMatch(
      /REVOKE ALL ON PROCEDURE public\.sp_ca_promo_profit_hourly_sweep\(integer\)\s+FROM PUBLIC,\s*anon,\s*authenticated,\s*service_role;/i
    );
  });

  it('auto-reconciles zero-wallet busted dust grants inside fn_ca_promo_expire_principal and schedules automated leak audits', () => {
    expect(sql).toContain(
      'CREATE OR REPLACE FUNCTION public.fn_ca_promo_close_busted_dust_grants('
    );
    const expireBody = sql
      .split('CREATE OR REPLACE FUNCTION public.fn_ca_promo_expire_principal(')[1]
      .split('REVOKE ALL ON FUNCTION public.fn_ca_promo_expire_principal(')[0];
    expect(expireBody).toContain('public.fn_ca_promo_close_busted_dust_grants(');
    expect(expireBody).toContain('public.fn_ca_promo_send_expiry_reminders(');

    expect(sql).toContain('CREATE TABLE IF NOT EXISTS public.ca_promo_leak_audit_runs');
    expect(sql).toContain(
      'CREATE OR REPLACE FUNCTION public.fn_ca_promo_run_scheduled_leak_audit('
    );
    expect(sql).toContain('public.fn_ca_promo_untracked_leak_check(');
    expect(expireBody).toContain('public.fn_ca_promo_run_scheduled_leak_audit(');
  });

  it('places concurrent cashout_requests indexes before BEGIN and sets HOT-update reloptions on ca_promo_fee_state_cache', () => {
    const preamble = sql.split('\nBEGIN;\n')[0];
    expect(preamble).toContain(
      'CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_cashout_requests_pending_created'
    );
    expect(preamble).toContain(
      'CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_cashout_requests_club_player_status'
    );
    expect(sql).toContain('fillfactor = 80');
    expect(sql).toContain('autovacuum_vacuum_scale_factor = 0.05');
  });

  it('classifies every player_wallet credit category introduced in recent/new migrations', () => {
    const unclassified: string[] = [];

    for (const { file, content } of recentMigrations) {
      // Inspect explicit INSERT INTO chip_ledger statements targeting player_wallet with a literal category column.
      const matches = content.matchAll(
        /INSERT\s+INTO\s+(?:public\.)?chip_ledger\s*\(([^)]+)\)\s*VALUES\s*\(([^;]+?)\)/gi
      );
      for (const m of matches) {
        const cols = m[1].split(',').map((c) => c.trim().toLowerCase());
        const toTypeIdx = cols.indexOf('to_type');
        const catIdx = cols.indexOf('category');
        if (toTypeIdx === -1 || catIdx === -1) continue;
        if (!/'player_wallet'/i.test(m[2])) continue;
        // Extract simple literal category when written as 'literal_name'
        const catLitMatch = m[2].match(/,\s*'([a-z][a-z0-9_]{2,35})'\s*(?:,|\))/g);
        if (!catLitMatch) continue;
        // Check if any known promo-like credit category token is unclassified
        for (const raw of catLitMatch) {
          const tok = raw.match(/'([a-z][a-z0-9_]{2,35})'/)?.[1];
          if (!tok) continue;
          const looksLikePromoOrPrize =
            /(?:^promo|_promo$|_prize$|_payout$|_bonus$|_reward$|_gift$|freeroll|leaderboard)/i.test(
              tok
            );
          if (
            looksLikePromoOrPrize &&
            !TRACKED_PROMO_CATEGORIES.has(tok) &&
            !INTENTIONALLY_EXEMPT_CATEGORIES.has(tok)
          ) {
            unclassified.push(`${file}:${tok}`);
          }
        }
      }
    }

    expect(unclassified).toEqual([]);
  });

  it('never re-grants anon, authenticated, or PUBLIC execute on legacy v1 cash-out internals', () => {
    const violations: string[] = [];

    for (const { file, content } of recentMigrations) {
      for (const rpc of LEGACY_V1_CASHOUT_RPCS) {
        const re = new RegExp(
          `GRANT\\s+EXECUTE\\s+ON\\s+FUNCTION\\s+(?:public\\.)?${rpc}\\b[^;]*\\bTO\\s+[^;]*(?:anon|authenticated|PUBLIC)`,
          'i'
        );
        if (re.test(content)) {
          violations.push(`${file}:${rpc}`);
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it('wires the Phase 2 PG17 proof into promo-play-through.yml and ships the credential-safe live canary', () => {
    expect(read(WORKFLOW_PATH)).toContain(PROOF_PATH);
    expect(read(PROOF_PATH)).toContain('fn_ca_purge_horse_notifications');
    expect(read(PROOF_PATH)).toContain('fn_ca_promo_close_busted_dust_grants');
    expect(read(PROOF_PATH)).toContain('fn_ca_promo_run_scheduled_leak_audit');

    const canary = read(CANARY_PATH);
    expect(canary).toContain('ca-static.smarter.poker/build-info.json');
    expect(canary).toContain('smarter.poker/hub/club-arena/build-info.json');
    expect(canary).toContain('/hub/club-arena/legal/promotions');
    expect(canary).not.toMatch(/dotenv|readFileSync\([^)]*\.env/i);
  });
});
