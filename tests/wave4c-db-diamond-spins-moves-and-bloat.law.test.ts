import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { findTournamentHotRowLockViolations } from '../scripts/ci/check-migration-hot-row-locks.mjs';
import { extractMigrationMd5Pins } from '../scripts/ci/check-migration-preimage-collisions.mjs';
import { declaredProofs, proofIsRunnable } from '../scripts/ci/check-migrations-are-live.mjs';
import { findBannedDashLines } from '../scripts/ci/check-new-migration-law-invariants.mjs';
import { migrationCostRisks } from '../scripts/ci/migration-cost-shape.mjs';
import { missingProbes } from '../scripts/ci/migration-function-probes.mjs';
import { lintMigration } from '../scripts/ci/migration-security-lint.mjs';
import { replacesMd5Pins } from '../scripts/ci/migration-stale-pins.mjs';
import { migrationTransactionShape } from '../scripts/ci/migration-transaction-shape.mjs';

const ROOT = join(__dirname, '..');
const MIGRATION_FILE =
  '20261216022100_wave4c_diamond_spins_session_move_chairs_and_bloat_hygiene.sql';
const MIGRATION_PATH = `supabase/migrations/${MIGRATION_FILE}`;

describe('Wave 4C database Diamond Spins session gate, late-reg move chair safety, and bloat hygiene', () => {
  const sql = readFileSync(join(ROOT, MIGRATION_PATH), 'utf8');

  it('satisfies transaction shape, timeouts, dash, cost-budget, hot-row-lock, security-lint, probe, and runnable live-proof gates', () => {
    expect(migrationTransactionShape(MIGRATION_FILE, sql)).toMatchObject({ ok: true });
    expect(sql).toContain("SET LOCAL lock_timeout = '1s';");
    expect(sql).toContain("SET LOCAL statement_timeout = '5s';");
    expect(findBannedDashLines(sql)).toEqual([]);
    expect(migrationCostRisks(MIGRATION_FILE, sql)).toEqual([]);
    expect(findTournamentHotRowLockViolations(sql, MIGRATION_PATH)).toEqual([]);
    expect(lintMigration(sql)).toEqual([]);
    expect(missingProbes(sql)).toEqual([]);

    const proofs = declaredProofs(sql);
    expect(proofs.length).toBeGreaterThanOrEqual(1);
    for (const proof of proofs) {
      expect(proofIsRunnable(proof), proof).toBe(true);
    }
  });

  it('pins exact pre-images, post-images, ACL checks, and live probes for fn_horse_diamond_spins and fn_seat_late_registrant_before_maintenance_gate', () => {
    expect(replacesMd5Pins(sql)).toEqual([
      {
        signature: 'public.fn_horse_diamond_spins(uuid,text,jsonb)',
        md5: '8f12c14072e848f1069b33e10ae5f072',
      },
      {
        signature: 'public.fn_seat_late_registrant_before_maintenance_gate(uuid,uuid)',
        md5: '69ff6b0accb043230f2af8602b34252b',
      },
    ]);

    const { preImages, postImages } = extractMigrationMd5Pins(sql);
    expect(
      preImages.map((p: { normalizedSig: string; md5: string }) => [p.normalizedSig, p.md5])
    ).toEqual(
      expect.arrayContaining([
        ['public.fn_horse_diamond_spins(uuid,text,jsonb)', '8f12c14072e848f1069b33e10ae5f072'],
        [
          'public.fn_seat_late_registrant_before_maintenance_gate(uuid,uuid)',
          '69ff6b0accb043230f2af8602b34252b',
        ],
      ])
    );
    expect(
      postImages.map((p: { normalizedSig: string; md5: string }) => [p.normalizedSig, p.md5])
    ).toEqual(
      expect.arrayContaining([
        ['public.fn_horse_diamond_spins(uuid,text,jsonb)', '1990b9ed604cf7779f53f8ccba2ee849'],
        [
          'public.fn_seat_late_registrant_before_maintenance_gate(uuid,uuid)',
          '61bad4e45f856ef983a4eb1693d4ec0c',
        ],
      ])
    );

    expect(sql).toContain("jsonb_build_object('sub', p_horse_id)::text, true);");
    expect(sql).toContain("PERFORM set_config('request.jwt.claim.role', '', true);");
    expect(sql).toContain('fn_horse_diamond_spins acl changed');
    expect(sql).toContain('fn_seat_late_registrant_before_maintenance_gate acl changed');
    expect(sql).toContain('-- @probe-for: public.fn_horse_diamond_spins');
    expect(sql).toContain('-- @probe-for: public.fn_seat_late_registrant_before_maintenance_gate');
  });

  it('excludes table_seats, tournament_players, and active f06_attempts in both v_table capacity and v_seat selection while preserving ORDER BY g.n LIMIT 1', () => {
    const editIdx = sql.indexOf('DO $edit_late_reg_seat_chooser$');
    const postIdx = sql.indexOf('DO $post$');
    expect(editIdx).toBeGreaterThan(0);
    expect(postIdx).toBeGreaterThan(editIdx);
    const editBlock = sql.slice(editIdx, postIdx);

    expect(editBlock).toContain("tp.status IN ('registered', 'playing')");
    expect(editBlock).toContain('tp.table_id = tb.id');
    expect(editBlock).toContain('tp.table_id = v_table');
    expect(editBlock).toContain('smarter_private.f06_attempts a');
    expect(editBlock).toContain('a.destination_table_id = tb.id');
    expect(editBlock).toContain('a.destination_table_id = v_table');
    expect(editBlock).toContain('a.destination_seat_number = g.n');
    expect(editBlock).toContain("a.state = 'active'");
    expect(editBlock).toContain('ORDER BY g.n LIMIT 1;');
  });

  it('configures non-blocking tighter autovacuum scale factors on all 5 high-churn tournament/promo tables without locking ca_hand_facts via DROP INDEX', () => {
    for (const tbl of [
      'tournament_rake_settlements',
      'tournament_payouts',
      'tournament_bounty_awards',
      'accounting_tournament_fee_recognitions',
      'ca_promo_profit_head_components',
    ]) {
      expect(sql).toContain(
        `ALTER TABLE public.${tbl}\n  SET (autovacuum_vacuum_scale_factor = 0.05, autovacuum_analyze_scale_factor = 0.02);`
      );
    }
    const codeOnly = sql.replace(/--[^\n]*/g, '');
    expect(codeOnly).not.toMatch(/\bDROP\s+INDEX\b/i);
  });
});
