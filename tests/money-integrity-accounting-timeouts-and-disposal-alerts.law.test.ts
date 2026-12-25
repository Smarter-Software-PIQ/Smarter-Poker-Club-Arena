/**
 * MONEY INTEGRITY, WEEKLY ACCOUNTING, CASHOUT TIMEOUTS & DISPOSAL ALERTS LAW (2026-12-16).
 *
 * Permanently hardens the six database root causes fixed in migration
 * 20261216170723_money_integrity_accounting_timeouts_and_disposal_alerts.sql:
 *   1. fn_process_weekly_accounting_scope per-club index-only cash lookup +
 *      loop-2 tournament floor clamp + accounting_rakeback_period_calculations index.
 *   2. ca_promo_profit_custody & ca_promo_integrity_custody covering partial
 *      indexes (zero prefix overlap) eliminating cash-hand/cashout full scans.
 *   3. All 8 sibling seat/departure/funding/cashout RPCs pinned to
 *      statement_timeout = '10s' (< Node's 15s DEFAULT_CLIENT_TIMEOUT_MS).
 *   4. detect_multi_account_v3 window_devices scoping + statement_timeout = '18s'.
 *   5. sp_prune_horse_hand_review_receipts bounded MATERIALIZED candidate window
 *      before NOT EXISTS + statement_timeout = '20s' on both review pruners.
 *   6. fn_resolve_settled_financial_alerts Class 4B (disposed zero-chip refused
 *      hand alerts + aged_out_unverified twin upgrades) & fn_ca_financial_alert_to_incident
 *      narrow 'warning' classification for rolled_back seat-generation cashout races.
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const ROOT = resolve(__dirname, '..');
const MIGRATIONS_DIR = join(ROOT, 'supabase', 'migrations');
const MIG_NAME = '20261216170723_money_integrity_accounting_timeouts_and_disposal_alerts.sql';
const SQL = readFileSync(join(MIGRATIONS_DIR, MIG_NAME), 'utf8');

const SIBLING_10S_RPCS = [
  'public.atomic_table_buyin(uuid, uuid, integer, numeric, boolean, uuid, uuid)',
  'public.atomic_table_rebuy(uuid, uuid, numeric, uuid)',
  'public.fn_cashout_operation_receipt_v2(uuid, uuid, text, uuid, numeric, uuid, text)',
  'public.fn_horse_fund_from_treasury(uuid, uuid, numeric, uuid)',
  'public.fn_lightning_request_room_departure(uuid, uuid, uuid, integer, uuid, boolean)',
  'public.fn_poker_diamond_cashout(uuid, uuid, integer)',
  'public.fn_request_admin_seat_departure(uuid, uuid, integer, uuid, uuid, uuid, text)',
  'public.fn_request_seat_departure(uuid, uuid, integer, uuid, text)',
];

const LATER_MIGRATIONS = readdirSync(MIGRATIONS_DIR)
  .filter((f) => f.endsWith('.sql') && f > MIG_NAME)
  .sort()
  .map((f) => ({ name: f, sql: readFileSync(join(MIGRATIONS_DIR, f), 'utf8') }));

describe('money-integrity accounting, timeouts, and disposal alerts migration law (20261216170723)', () => {
  it('places all three CREATE INDEX CONCURRENTLY statements before BEGIN and verifies indisvalid', () => {
    const beginIdx = SQL.indexOf('\nBEGIN;\n');
    expect(beginIdx).toBeGreaterThan(0);
    const preamble = SQL.slice(0, beginIdx);
    const body = SQL.slice(beginIdx);

    const expectedIndexes = [
      'idx_ca_promo_profit_custody_kind_entity_user_cover',
      'idx_ca_promo_integrity_custody_user_kind_entity_cover',
      'idx_accounting_rakeback_period_calcs_coord_window',
    ];
    for (const idx of expectedIndexes) {
      expect(preamble).toContain(`CREATE INDEX CONCURRENTLY IF NOT EXISTS ${idx}`);
      expect(body).toContain(`'${idx}'`);
      expect(SQL).toContain(
        `-- @live-proof: EXISTS (SELECT 1 FROM pg_class c JOIN pg_index i ON i.indexrelid = c.oid WHERE c.relname = '${idx}' AND i.indisvalid)`
      );
    }
    expect(body).not.toMatch(/CREATE\s+(?:UNIQUE\s+)?INDEX\s+CONCURRENTLY/i);
    expect(SQL.match(/^BEGIN;$/gm)).toHaveLength(1);
    expect(SQL.match(/^COMMIT;$/gm)).toHaveLength(1);
    expect(body).toContain("SET LOCAL lock_timeout = '4s';");
    expect(body).toContain("SET LOCAL statement_timeout = '10s';");
  });

  it('pins all 15 functions by pre-image and post-image MD5 and declares guard redefinition', () => {
    const preBlock = SQL.slice(SQL.indexOf('DO $preimage$'), SQL.indexOf('END $preimage$;'));
    const postBlock = SQL.slice(SQL.indexOf('DO $postimage$'), SQL.indexOf('END $postimage$;'));
    const prePairs = [...preBlock.matchAll(/\('([^']+)', '([0-9a-f]{32})'\)/g)];
    const postPairs = [...postBlock.matchAll(/\('([^']+)', '([0-9a-f]{32})'\)/g)];
    expect(prePairs).toHaveLength(15);
    expect(postPairs).toHaveLength(15);
    for (let i = 0; i < 15; i += 1) {
      expect(prePairs[i][1]).toBe(postPairs[i][1]);
      expect(prePairs[i][2]).not.toBe(postPairs[i][2]);
    }
    expect(SQL).toContain(
      "PERFORM public.fn_ca_declare_guard_redefinition(\n    'fn_ca_financial_alert_to_incident',"
    );
  });

  it('eliminates full standalone cash scans and loop-2 tournament materialization in fn_process_weekly_accounting_scope and keeps weekly_payout_eligible_scopes in lockstep', () => {
    expect(SQL).toContain('ORDER BY s.club_id ASC, s.coordinator_union_id ASC, s.earned_at ASC');
    expect(SQL).toContain('public.fn_club_settlement_floor_week(tc.id)');
    expect(SQL).toContain(
      'REVOKE ALL ON FUNCTION public.fn_process_weekly_accounting_scope(uuid, uuid)\n  FROM PUBLIC, anon, authenticated, service_role;'
    );
    expect(SQL).toContain('bde248beb85bc06e976176c87d4226b3');
    expect(SQL).toContain(
      'REVOKE ALL ON FUNCTION smarter_private.weekly_payout_eligible_scopes(timestamp with time zone, timestamp with time zone)\n  FROM PUBLIC, anon, authenticated, service_role;'
    );
  });

  it('aligns all 8 sibling seat/departure/funding/cashout RPCs to statement_timeout=10s and no later migration raises them above 10s', () => {
    for (const sig of SIBLING_10S_RPCS) {
      expect(SQL).toContain(`ALTER FUNCTION ${sig}\n  SET statement_timeout = '10s';`);
    }
    const fnNames = [
      'atomic_table_buyin',
      'atomic_table_rebuy',
      'fn_cashout_operation_receipt_v2',
      'fn_horse_fund_from_treasury',
      'fn_lightning_request_room_departure',
      'fn_poker_diamond_cashout',
      'fn_request_admin_seat_departure',
      'fn_request_seat_departure',
    ];
    for (const later of LATER_MIGRATIONS) {
      for (const fn of fnNames) {
        const re = new RegExp(
          `${fn}[\\s\\S]{0,400}statement_timeout\\s*(?:=|TO)\\s*'(\\d+)s'`,
          'i'
        );
        const m = re.exec(later.sql);
        if (m) {
          expect(
            Number(m[1]),
            `${later.name} raised ${fn} statement_timeout above 10s`
          ).toBeLessThanOrEqual(10);
        }
      }
    }
  });

  it('scopes detect_multi_account_v3 staff_devices to window_devices with 18s timeout and service_role-only ACL', () => {
    expect(SQL).toContain('window_devices AS MATERIALIZED');
    expect(SQL).toContain('device_users AS MATERIALIZED');
    expect(SQL).toContain('staff_users AS MATERIALIZED');
    expect(SQL).toContain("SET statement_timeout TO '18s'");
    expect(SQL).toContain(
      'REVOKE ALL ON FUNCTION public.detect_multi_account_v3(timestamp with time zone, timestamp with time zone)\n  FROM PUBLIC, anon, authenticated;'
    );
    expect(SQL).toContain(
      'GRANT EXECUTE ON FUNCTION public.detect_multi_account_v3(timestamp with time zone, timestamp with time zone)\n  TO service_role;'
    );
  });

  it('bounds sp_prune_horse_hand_review_receipts candidate scan before NOT EXISTS with 20s timeout on both pruners', () => {
    const start = SQL.indexOf(
      'CREATE OR REPLACE FUNCTION public.sp_prune_horse_hand_review_receipts()'
    );
    const end = SQL.indexOf('$function$;', start);
    const fn = SQL.slice(start, end);
    expect(fn).toContain("SET statement_timeout TO '20s'");
    expect(fn).toContain('WITH candidates AS MATERIALIZED');
    expect(fn).toContain('LIMIT 5000');
    expect(fn).toContain('LIMIT 2000');
    expect(fn.indexOf('LIMIT 5000')).toBeLessThan(fn.indexOf('NOT EXISTS'));
    expect(SQL).toContain(
      "ALTER FUNCTION public.sp_prune_horse_hand_reviews()\n  SET statement_timeout = '20s';"
    );
  });

  it('adds Class 4B zero-chip disposed-hand resolution and aged-out twin upgrade without weakening Class 4 or browser ACL', () => {
    expect(SQL).toContain("'exact_original_disposed_zero_chip'");
    expect(SQL).toContain("'request_can_never_apply'");
    expect(SQL).toContain("'refused_cashout_race_seat_generation_missing'");
    expect(SQL).toContain("'refused_retained_submission_seats_closed'");
    expect(SQL).toContain("SET closure_basis = 'verified_remeasured'");
    expect(SQL).toContain("AND i.closure_basis = 'aged_out_unverified'");
    expect(SQL).toContain(
      'REVOKE ALL ON FUNCTION public.fn_resolve_settled_financial_alerts(boolean, integer)\n  FROM PUBLIC, anon, authenticated;'
    );
    expect(SQL).toContain(
      "LIKE 'atomic hand commit refused (rolled_back): exact seat generation missing or replaced%'\n        THEN 'warning'"
    );
    expect(SQL).not.toMatch(/exact seat generation missing or replaced[\s\S]{0,200}THEN 'info'/);
  });
});
