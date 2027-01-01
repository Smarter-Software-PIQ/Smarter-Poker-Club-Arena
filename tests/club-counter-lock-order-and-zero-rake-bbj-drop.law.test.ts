/**
 * LAW: TOURNAMENT ADD-ON BATCHES DEFER ca_club_data_game_ct TO END-OF-BATCH CLUB ORDER,
 * AND ZERO-RAKE HANDS WITH BANKED BBJ DROPS NEVER TRIGGER UNBANKED RAKE ALERTS (2027-01-01).
 *
 * Second-pass hardening for 2026-12-31 Daily Digest critical rising alerts:
 * 1. `DatabaseDeadlocksElevated` (alerts 466877, 466981):
 *    Concurrent add-on batches deadlocked on `public.ca_club_data_game_ct` when
 *    two batches encountered players from two clubs in opposite orders inside
 *    `fn_ca_club_data_fact_put_pre_pacific`. The newest definition must collect
 *    `game:<day>:<club_id>:*` accumulators via `fn_ca_addon_pass_collect` and
 *    flush `ca_club_data_game_ct` once at the end of
 *    `fn_process_tournament_horse_addons_batch` in deterministic club order.
 * 2. `fn_rake_bbj_audit` (alerts 466408, 466432, 466463):
 *    Micro-stakes hands (`0.01/0.02`, pots `0.04-0.08`) rounded `4%` rake to
 *    `0.00` (so no `rake_records` row is created) while banking a `0.01` BBJ
 *    drop into `bbj_contributions`. The newest `fn_rake_bbj_invariants` I7
 *    clause must exempt `COALESCE(hh.rake_amount, 0) = 0` hands only when
 *    `bbj_contributions` holds the exact `hh.bbj_amount` in the table's own
 *    club/union pool with `main_portion + backup_portion + promo_portion = amount`.
 *
 * Registry: docs/laws.d/tests-club-counter-lock-order-and-zero-rake-bbj-drop.md
 */
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '..');
const MIGRATIONS_DIR = resolve(ROOT, 'supabase/migrations');

function newestMigrationMatching(pattern: RegExp): { file: string; text: string } {
  const files = readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql') && f >= '20261201')
    .sort()
    .reverse();
  for (const file of files) {
    const text = readFileSync(resolve(MIGRATIONS_DIR, file), 'utf8');
    if (pattern.test(text)) return { file, text };
  }
  throw new Error(`No migration matched ${pattern}`);
}

describe('add-on batch club-counter lock ordering and zero-rake banked BBJ drop invariant', () => {
  it('newest fn_ca_club_data_fact_put_pre_pacific and fn_process_tournament_horse_addons_batch defer ca_club_data_game_ct writes into club-ordered end-of-batch flush', () => {
    const factWriter = newestMigrationMatching(
      /CREATE(?:\s+OR\s+REPLACE)?\s+FUNCTION\s+public\.fn_ca_club_data_fact_put_pre_pacific\b/i
    );
    expect(factWriter.text).toContain('public.fn_ca_addon_pass_collect(');
    expect(factWriter.text).toContain('INSERT INTO public.ca_club_data_game_ct');

    const batchWriter = newestMigrationMatching(
      /CREATE(?:\s+OR\s+REPLACE)?\s+FUNCTION\s+public\.fn_process_tournament_horse_addons_batch\b/i
    );
    expect(batchWriter.text).toContain('ca_club_data_game_ct');
    expect(batchWriter.text).toMatch(/ORDER BY[^;]*club/i);
  });

  it('newest fn_rake_bbj_invariants verifies zero-rake hands against exact banked bbj_contributions in the owning pool', () => {
    const rakeAudit = newestMigrationMatching(/fn_rake_bbj_invariants\(integer\)/i);
    expect(rakeAudit.text).toContain('COALESCE(hh.rake_amount, 0) = 0 AND EXISTS');
    expect(rakeAudit.text).toContain('FROM bbj_contributions b');
    expect(rakeAudit.text).toContain('HAVING sum(b.amount) = hh.bbj_amount');
    expect(rakeAudit.text).toContain('COALESCE(b.main_portion, 0) + COALESCE(b.backup_portion, 0)');
  });
});
