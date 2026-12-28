/**
 * DEC 28, 2026 MONEY-INTEGRITY REGRESSION GUARDS
 * ═══════════════════════════════════════════════════════════════════════════
 * Pins two permanent root-cause fixes so neither can regress:
 *
 * 1. Lightning anchor seats never receive on-felt BBJ table_seats.stack
 *    updates (neither via FeeReconciler redrive nor via bbj_credit_one_recipient
 *    / fn_bbj_mini_payout / bbj_atomic_payout_v2). They credit the recipient's
 *    club wallet atomically instead, preventing LIGHTNING_HAND_IN_PROGRESS
 *    exhaustion (incident 80319638).
 *
 * 2. smarter_private.fn_accounting_party_is_certification_only inspects all
 *    recorded party identities including soft-deleted certification accounts
 *    (profiles.status = 'deleted') so PostDeploy cert clubs do not fail Monday
 *    weekly club accounting with accounting_invoice_recipient_missing, while
 *    still returning false for any real party (active or deleted).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = process.cwd();
const MIGRATION = join(
  ROOT,
  'supabase/migrations/20261228141801_bbj_lightning_anchor_wallet_credit_and_deleted_cert_party.sql'
);
const FEE_RECONCILER = join(ROOT, 'server/src/services/FeeReconciler.ts');

describe('BBJ Lightning anchor guard and deleted certification party recognition (2026-12-28)', () => {
  const sql = readFileSync(MIGRATION, 'utf8');
  const reconciler = readFileSync(FEE_RECONCILER, 'utf8');

  it('defines smarter_private.fn_bbj_seat_is_lightning_anchor with service_role-only grants', () => {
    expect(sql).toContain(
      'CREATE OR REPLACE FUNCTION smarter_private.fn_bbj_seat_is_lightning_anchor(p_table_id uuid, p_user_id uuid)'
    );
    expect(sql).toContain('ps.anchor_seat_id = s.id');
    expect(sql).toContain('ps.exited_at IS NULL');
    expect(sql).toContain(
      'REVOKE ALL ON FUNCTION smarter_private.fn_bbj_seat_is_lightning_anchor(uuid, uuid) FROM PUBLIC, anon, authenticated;'
    );
    expect(sql).toContain(
      'GRANT EXECUTE ON FUNCTION smarter_private.fn_bbj_seat_is_lightning_anchor(uuid, uuid) TO service_role;'
    );
  });

  it('guards bbj_credit_one_recipient, fn_bbj_mini_payout, and bbj_atomic_payout_v2 against Lightning anchor seats', () => {
    expect(sql).toContain(
      'v_is_lightning_anchor := smarter_private.fn_bbj_seat_is_lightning_anchor(p_table_id, p_user_id);'
    );
    expect(sql).toContain('IF p_seated AND NOT v_is_lightning_anchor THEN');
    const replayGuards = sql.match(
      /AND NOT smarter_private\.fn_bbj_seat_is_lightning_anchor\(p_table_id, v_pending\.user_id\)/g
    );
    expect(replayGuards?.length).toBe(2);
  });

  it('guards FeeReconciler.ts against promoting Lightning anchor seats or seatedUserIds: [] back onto table_seats', () => {
    expect(reconciler).toContain("from('lightning_pool_session')");
    expect(reconciler).toContain("select('anchor_seat_id')");
    expect(reconciler).toContain("is('exited_at', null)");
    expect(reconciler).toContain('originallySeated === null || originallySeated.length > 0');
  });

  it('updates smarter_private.fn_accounting_party_is_certification_only to include soft-deleted certification identities without admitting real parties', () => {
    const start = sql.indexOf(
      'CREATE OR REPLACE FUNCTION smarter_private.fn_accounting_party_is_certification_only'
    );
    expect(start).toBeGreaterThan(-1);
    const body = sql.slice(start);
    expect(body).toContain('WITH raw_all AS');
    expect(body).not.toContain("p.status IS DISTINCT FROM 'deleted'");
    expect(body).toContain(
      'AND NOT EXISTS (SELECT 1 FROM raw_all r WHERE NOT public.fn_ca_reserved_certification_identity(r.id))'
    );
  });
});
