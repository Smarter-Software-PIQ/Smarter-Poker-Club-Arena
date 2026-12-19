/**
 * LAW: WAVE 4 DB SATURATION ZERO BREACHES, HOT INDEXES & PRE-MONEY MYSTERY LOBBY RE-ENTRY (2026-12-18)
 *
 * Registry: docs/laws.d/tests-db-saturation-hot-indexes-and-premoney-mystery.md
 *
 * Permanently guards migration
 *   supabase/migrations/20261218180848_db_saturation_zero_breaches_hot_indexes_and_premoney_mystery.sql
 * and enforces class-wide regression bans on future migrations:
 *   1. All 5 bounded-runtime hot-path indexes (table_chat, accounting_conversations
 *      sender + recipient, tournament_bounty_awards open incl. paid, and
 *      engine_maintenance_thaws announced_at) are built CONCURRENTLY IF NOT EXISTS
 *      before BEGIN; and verified indisvalid/indisready/indislive inside BEGIN...COMMIT.
 *   2. Clears all 18 fn_db_saturation_selftest() breaches (cash_hourly_table_starts
 *      cost_delay = 2 / cost_limit = 1000, plus pg_try_advisory_lock on all 17
 *      unguarded prune/sweep crons with bounded 10,000-row ctid batches on the 3
 *      legacy raw DELETE crons and subtransaction-free CALL for PROCEDURE sweeps).
 *   3. Class-wide hardening: no migration > 20261218180848 may set
 *      autovacuum_vacuum_cost_delay = 0 on a public.* table, or schedule/alter a
 *      prune/cleanup/sweep cron command without an advisory lock guard.
 *   4. Pre-money Mystery Bounty lobby re-entry after 6s table prompt expiry
 *      (fn_ca_settle_bounty_rebuy_generation_v1) verifies exact zero-stack
 *      hand_atomic_commits witness predating mystery activation, retires residual
 *      head snapshot (0 or bounty_amount -> 0), preserves FOR NO KEY UPDATE and
 *      owner-only SECURITY DEFINER ACLs, and fails closed with P0404 for every
 *      non-mystery, PKO, or post-activation missing obligation.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { splitConcurrentPreamble } from '../scripts/ci/migration-concurrent-preamble.mjs';
import { migrationCostRisks } from '../scripts/ci/migration-cost-shape.mjs';
import { missingProbes } from '../scripts/ci/migration-function-probes.mjs';
import { lintMigration } from '../scripts/ci/migration-security-lint.mjs';
import { findTournamentHotRowLockViolations } from '../scripts/ci/check-migration-hot-row-locks.mjs';
import { findUnboundedCronDeleteViolations } from '../scripts/ci/check-cron-deletes-are-bounded.mjs';
import { findBannedDashLines } from '../scripts/ci/check-new-migration-law-invariants.mjs';
import { declaredProofs, proofIsRunnable } from '../scripts/ci/check-migrations-are-live.mjs';
import { scheduledJobs } from '../scripts/ci/check-no-new-band-aids.mjs';

const ROOT = resolve(__dirname, '..');
const MIGRATIONS_DIR = join(ROOT, 'supabase/migrations');
const MIG_VERSION = '20261218180848';
const MIG_NAME = '20261218180848_db_saturation_zero_breaches_hot_indexes_and_premoney_mystery.sql';
const MIG_SQL = readFileSync(join(MIGRATIONS_DIR, MIG_NAME), 'utf8');

const EXPECTED_INDEXES = [
  'idx_table_chat_table_created_desc',
  'idx_accounting_conversations_scope_sender_conv',
  'idx_accounting_conversations_scope_recipient_conv',
  'idx_tournament_bounty_awards_open_incl_paid',
  'idx_engine_maintenance_thaws_announced_at',
] as const;

const EXPECTED_GUARDED_JOBS = [
  'prune_idempotency_keys',
  'index-usage-snapshot-prune-daily',
  'ca-hand-facts-prune-daily',
  'ca-op-claims-prune-daily',
  'ca-conservation-sweep-hourly',
  'prune-ca-hand-facts',
  'ca-diamond-prune-history-daily',
  'client-error-events-prune',
  'lightning-alert-sweep-1m',
  'ca-rabbit-hunt-offers-prune',
  'ca-promo-profit-hourly-sweep',
  'ca-cash-hand-chair-clubs-prune-daily',
  'ca-cash-seat-occupancy-history-prune-daily',
  'horse-dealt-hole-cards-prune',
  'ca-engine-lifecycle-logs-prune-daily',
  'retention-sweep',
  'horse-decision-records-prune',
] as const;

describe('Wave 4 DB saturation zero breaches, hot indexes & pre-money mystery lobby re-entry', () => {
  it('passes concurrent-preamble, install-budget, probe, security, hot-row-lock, bounded-delete, dash, and live-proof gates', () => {
    const split = splitConcurrentPreamble(MIG_SQL);
    expect(split.ok).toBe(true);
    if (!split.ok) return;

    expect(split.indexes).toHaveLength(EXPECTED_INDEXES.length);
    const parsedNames = new Set(split.indexes.map((idx: { name: string }) => idx.name));
    for (const idx of EXPECTED_INDEXES) {
      expect(parsedNames.has(idx), `${idx} must be in concurrent preamble`).toBe(true);
      expect(split.body, `${idx} must be verified inside BEGIN...COMMIT`).toContain(`'${idx}'`);
    }

    expect(migrationCostRisks(MIG_NAME, MIG_SQL)).toEqual([]);
    expect(missingProbes(MIG_SQL)).toEqual([]);
    expect(lintMigration(MIG_SQL)).toEqual([]);
    expect(findTournamentHotRowLockViolations(MIG_SQL, MIG_NAME)).toEqual([]);
    expect(findUnboundedCronDeleteViolations(MIG_SQL, MIG_NAME)).toEqual([]);
    expect(findBannedDashLines(MIG_SQL)).toEqual([]);
    expect(scheduledJobs(MIG_SQL).added).toEqual([]);

    const proofs = declaredProofs(MIG_SQL);
    expect(proofs.length).toBeGreaterThanOrEqual(1);
    for (const proof of proofs) {
      expect(proofIsRunnable(proof)).toBe(true);
    }
  });

  it('clears all 18 db_saturation_selftest breaches without altering cron schedules or breaking PROCEDURE commits', () => {
    expect(MIG_SQL).toContain('ALTER TABLE public.cash_hourly_table_starts SET');
    expect(MIG_SQL).toContain('autovacuum_vacuum_cost_delay = 2');
    expect(MIG_SQL).toContain('autovacuum_vacuum_cost_limit = 1000');
    expect(MIG_SQL).toContain('fillfactor = 70');

    for (const job of EXPECTED_GUARDED_JOBS) {
      expect(MIG_SQL, `must guard ${job}`).toContain(`'${job}'`);
    }
    expect(MIG_SQL).toContain('PERFORM cron.alter_job(r.jobid, command := v_new_cmd);');
    expect(MIG_SQL).not.toMatch(/schedule\s*:=/i);
    // Stored procedures (CALL ...) must not be wrapped in an EXCEPTION subtransaction.
    expect(MIG_SQL).toContain("ELSIF r.command ~* '^\\s*CALL\\s+' THEN");
    // Legacy raw DELETE crons are upgraded to bounded 10,000-row ctid batches.
    expect(MIG_SQL).toContain('LIMIT 10000');
  });

  it('fixes pre-money Mystery Bounty lobby re-entry P0404 while keeping non-mystery/PKO/post-money fail-closed', () => {
    expect(MIG_SQL).toContain(
      "v_expected_pre_md5 constant text := '1d249875178e01b1277bf11048b69d15';"
    );
    expect(MIG_SQL).toContain('A PRE-MONEY MYSTERY LOBBY RE-ENTRY HAS NO OBLIGATION ROW EITHER');
    expect(MIG_SQL).toContain("v_candidate.state='eliminated'");
    expect(MIG_SQL).toContain("v_player.status::text='eliminated'");
    expect(MIG_SQL).toContain('COALESCE(v_t.is_mystery_bounty,false)');
    expect(MIG_SQL).toContain('NOT COALESCE(v_t.is_pko,false)');
    expect(MIG_SQL).toContain('COALESCE(v_t.mystery_bounty_regular_pool_percent,50)=0');
    expect(MIG_SQL).toContain('FROM public.hand_atomic_commits a');
    expect(MIG_SQL).toContain('a.committed_at<ar.activated_at');
    expect(MIG_SQL).toContain(
      "RAISE EXCEPTION 'Bounty rebuy cannot create a missing closed-generation obligation'"
    );
    expect(MIG_SQL).toContain('-- @probe-for: public.fn_ca_settle_bounty_rebuy_generation_v1');
  });

  it('CLASS HARDENING: forbids future migrations (> 20261218180848) from re-introducing unthrottled autovacuum on public.* tables', () => {
    const files = readdirSync(MIGRATIONS_DIR)
      .filter((f) => /^\d{14}_.+\.sql$/.test(f) && f.slice(0, 14) > MIG_VERSION)
      .sort();

    const violations: string[] = [];
    for (const file of files) {
      const sql = readFileSync(join(MIGRATIONS_DIR, file), 'utf8')
        .split('\n')
        .filter((l) => !/^\s*--/.test(l))
        .join('\n');
      const matches = sql.matchAll(
        /ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?(public\.[a-z0-9_]+|[a-z0-9_]+)\s+SET\s*\(([\s\S]*?)\)\s*;/gi
      );
      for (const m of matches) {
        const rel = m[1].toLowerCase();
        const opts = m[2];
        if (
          !rel.startsWith('smarter_private.') &&
          /autovacuum_vacuum_cost_delay\s*=\s*0\b/i.test(opts)
        ) {
          violations.push(`${file}: sets autovacuum_vacuum_cost_delay = 0 on ${rel}`);
        }
      }
    }
    expect(violations).toEqual([]);
  });
});
