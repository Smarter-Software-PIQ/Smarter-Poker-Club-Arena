/**
 * The database disk wait names its cause (2026-12-17).
 *
 * After the 2026-12-13 4XL -> 2XL move the disk was the bottleneck for four
 * days (CPU waiting on disk over 20% in 27-94 five-minute intervals a day,
 * reads pinned at the 150 MiB/s cap) and nothing said so: the counters were in
 * smarter_private.infra_metric_samples and nobody read them live. The watch
 * reads every new sample, raises one operations alert after ten minutes over
 * the limits, names the statements that read the disk, and resolves itself.
 *
 * Pinned: the limits (iowait 20%, 85% of provisioned throughput and IOPS, two
 * consecutive 5 minute intervals); the alert stays a 'warning' that never
 * routes to the owner page (Dan, Dec 10 2026: only money-integrity problems
 * reach him); statement counters are read without their text except when
 * raising; the sample writer can never lose a sample to the watch; and the
 * native proof runs in the required accounting job.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = process.cwd();
const MIG_DIR = join(ROOT, 'supabase/migrations');
const NAME = '20261217184427_the_database_disk_wait_names_its_cause.sql';
const sql = readFileSync(join(MIG_DIR, NAME), 'utf8');
const watchBody = sql.slice(
  sql.indexOf('CREATE OR REPLACE FUNCTION smarter_private.fn_db_disk_wait_watch('),
  sql.indexOf('REVOKE ALL ON FUNCTION smarter_private.fn_db_disk_wait_watch')
);
const writerBody = sql.slice(
  sql.indexOf('CREATE OR REPLACE FUNCTION smarter_private.record_infra_metrics_sample('),
  sql.indexOf('REVOKE ALL ON FUNCTION smarter_private.record_infra_metrics_sample')
);

describe('the database disk wait names its cause', () => {
  it('judges the disk on the agreed limits, sustained for ten minutes', () => {
    expect(watchBody).toMatch(/c_iowait_pct\s+constant numeric\s+:= 20;/);
    expect(watchBody).toMatch(/c_share\s+constant numeric\s+:= 0\.85;/);
    expect(watchBody).toContain("v_causes := v_causes || 'iowait'::text");
    expect(watchBody).toContain("v_causes := v_causes || 'read_throughput'::text");
    expect(watchBody).toContain("v_causes := v_causes || 'iops'::text");
    expect(watchBody).toContain('v_sustained := v_breach AND COALESCE(v_prev_breach, false);');
    // Provisioned from the samples, never a hard-coded disk size.
    expect(watchBody).toContain("s.sample->'disk_provisioned'");
    expect(watchBody).not.toMatch(/\b(150|300|4000|6000)\s*\*?\s*c_share/);
  });

  it('names the top readers by shared_blks_read delta, reading statement text only when raising', () => {
    expect(watchBody).toContain('extensions.pg_stat_statements(false)');
    expect(watchBody).toContain('n.blks - o.shared_blks_read');
    expect(watchBody).toMatch(/ORDER BY t\.blks_d DESC/);
    const textReads = watchBody.split('pg_stat_statements(true)').length - 1;
    expect(textReads).toBe(1);
    const raise = watchBody.indexOf('IF v_sustained AND v_open IS NULL THEN');
    expect(raise).toBeGreaterThan(-1);
    expect(watchBody.indexOf('pg_stat_statements(true)')).toBeGreaterThan(raise);
  });

  it('pages operations, never the owner', () => {
    expect(watchBody).toContain("c_source      constant text     := 'fn_ca_db_disk_wait_watch';");
    expect(watchBody).toMatch(
      /INSERT INTO public\.financial_alerts[^;]*VALUES \('warning', c_source/s
    );
    expect(watchBody).not.toMatch(/'critical'/);
    expect(watchBody).not.toMatch(/fn_raise_notification|notifications\b|push_|send_dm|sms/i);
    // No migration may give this source an owner page route.
    const files = readdirSync(MIG_DIR)
      .filter((f) => f.endsWith('.sql'))
      .sort();
    for (const f of files) {
      const text = readFileSync(join(MIG_DIR, f), 'utf8');
      const at = text.search(
        /CREATE\s+OR\s+REPLACE\s+FUNCTION\s+public\.fn_ca_owner_page_kind\s*\(/i
      );
      if (at < 0) continue;
      expect(text.slice(at), f).not.toContain('fn_ca_db_disk_wait_watch');
    }
  });

  it('the sample writer runs the watch once per new sample and never loses the sample', () => {
    expect(writerBody).toMatch(
      /IF v_inserted = 1 THEN\s+BEGIN\s+v_watch := smarter_private\.fn_db_disk_wait_watch\(v_at\);\s+EXCEPTION WHEN OTHERS THEN/
    );
    // The sample insert stays before the watch.
    expect(writerBody.indexOf('INSERT INTO smarter_private.infra_metric_samples')).toBeLessThan(
      writerBody.indexOf('fn_db_disk_wait_watch(v_at)')
    );
    expect(sql).toMatch(
      /REVOKE ALL ON FUNCTION smarter_private\.fn_db_disk_wait_watch\(timestamptz\) FROM PUBLIC, anon, authenticated, service_role;/
    );
  });

  it('carries its native proof in the required accounting job', () => {
    const proof = readFileSync(join(ROOT, 'scripts/ci/test-disk-wait-watch-postgres.py'), 'utf8');
    expect(proof).toContain(NAME);
    expect(proof).toContain('shared_preload_libraries=pg_stat_statements');
    expect(proof).toContain("assert w['sustained'] and w['opened'] == 0 and alerts() == '1'");
    expect(readFileSync(join(ROOT, 'scripts/ci/test-digest-original-alerts.py'), 'utf8')).toContain(
      "str(root/'scripts/ci/test-disk-wait-watch-postgres.py')"
    );
  });
});
