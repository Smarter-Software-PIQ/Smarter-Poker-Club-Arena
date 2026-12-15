#!/usr/bin/env node
/**
 * Read-only PostgreSQL / Supabase performance health check.
 *
 * Prints live cache hit ratios, slow high-frequency user RPCs, temp-disk
 * spills, bloated/unvacuumed tables, and idle-in-transaction sessions.
 *
 * Usage:
 *   DATABASE_URL=postgres://... node scripts/ops/db-perf-health-check.mjs [--gate]
 *
 * With `--gate`, exits non-zero if:
 *   - heap_hit_pct < 95.0
 *   - any table > 100 MB has > 50% dead tuples (unbounded count, never truncated by LIMIT)
 *   - any session has been idle in transaction > 60s
 */
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

export const HEALTH_SQL = `
SET search_path = public, extensions;
SELECT json_build_object(
  'cache', (
    SELECT json_build_object(
      'heap_hit_pct', round(100.0 * sum(heap_blks_hit) / nullif(sum(heap_blks_hit + heap_blks_read), 0), 2),
      'idx_hit_pct', round(100.0 * sum(idx_blks_hit) / nullif(sum(idx_blks_hit + idx_blks_read), 0), 2)
    )
    FROM pg_statio_user_tables
  ),
  'severe_bloat_count', (
    SELECT count(*)::int
    FROM pg_stat_user_tables
    WHERE pg_total_relation_size(relid) > 100 * 1024 * 1024
      AND 100.0 * n_dead_tup / nullif(n_live_tup + n_dead_tup, 0) > 50
  ),
  'bloated_tables', COALESCE((
    SELECT json_agg(t) FROM (
      SELECT
        schemaname || '.' || relname AS table_name,
        pg_size_pretty(pg_total_relation_size(relid)) AS total_size,
        n_live_tup,
        n_dead_tup,
        round(100.0 * n_dead_tup / nullif(n_live_tup + n_dead_tup, 0), 1) AS dead_pct,
        last_autovacuum
      FROM pg_stat_user_tables
      WHERE pg_total_relation_size(relid) > 100 * 1024 * 1024
        AND (100.0 * n_dead_tup / nullif(n_live_tup + n_dead_tup, 0) > 50 OR last_autovacuum IS NULL)
      ORDER BY
        (100.0 * n_dead_tup / nullif(n_live_tup + n_dead_tup, 0) > 50) DESC NULLS LAST,
        100.0 * n_dead_tup / nullif(n_live_tup + n_dead_tup, 0) DESC NULLS LAST,
        pg_total_relation_size(relid) DESC
      LIMIT 10
    ) t
  ), '[]'::json),
  'temp_spills_mb', COALESCE((
    SELECT json_agg(s) FROM (
      SELECT
        calls,
        round(mean_exec_time::numeric, 1) AS mean_ms,
        round((temp_blks_written * 8192.0 / 1024 / 1024)::numeric, 1) AS temp_mb,
        left(regexp_replace(query, '\\s+', ' ', 'g'), 100) AS snippet
      FROM pg_stat_statements
      WHERE temp_blks_written * 8192.0 / 1024 / 1024 > 100
      ORDER BY temp_blks_written DESC
      LIMIT 10
    ) s
  ), '[]'::json),
  'idle_in_tx_over_60s', COALESCE((
    SELECT json_agg(a) FROM (
      SELECT pid, usename, state, extract(epoch FROM now() - xact_start)::int AS age_s,
             left(regexp_replace(query, '\\s+', ' ', 'g'), 100) AS snippet
      FROM pg_stat_activity
      WHERE state = 'idle in transaction'
        AND xact_start < now() - interval '60 seconds'
      ORDER BY xact_start ASC
      LIMIT 10
    ) a
  ), '[]'::json)
);
`;

export function evaluateHealthGate(report) {
  const failures = [];
  if (Number(report?.cache?.heap_hit_pct ?? 100) < 95.0) {
    failures.push(`heap_hit_pct=${report?.cache?.heap_hit_pct}% < 95.0%`);
  }
  const severeBloat = (report?.bloated_tables ?? []).filter((t) => Number(t.dead_pct ?? 0) > 50);
  const severeBloatCount = Number(report?.severe_bloat_count ?? severeBloat.length);
  if (severeBloatCount > 0) {
    const names = severeBloat.map((t) => t.table_name).join(', ');
    failures.push(
      `bloated tables >50% dead: ${severeBloatCount}${names ? ` (${names})` : ''}`
    );
  }
  if ((report?.idle_in_tx_over_60s ?? []).length > 0) {
    failures.push(`idle_in_transaction > 60s: ${report.idle_in_tx_over_60s.length} session(s)`);
  }
  return failures;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const gate = process.argv.includes('--gate');
  const dbUrl = process.env.DATABASE_URL || process.env.SUPABASE_DB_URL;

  if (!dbUrl) {
    console.error(
      'Set DATABASE_URL (read-only Postgres URI) before running db-perf-health-check.mjs.'
    );
    process.exit(2);
  }

  const raw = execFileSync('psql', [dbUrl, '-XqAt', '-v', 'ON_ERROR_STOP=1', '-c', HEALTH_SQL], {
    encoding: 'utf8',
  }).trim();

  const report = JSON.parse(raw);
  console.log(JSON.stringify(report, null, 2));

  if (gate) {
    const failures = evaluateHealthGate(report);
    if (failures.length > 0) {
      console.error('PERF GATE FAILED:', failures.join(' | '));
      process.exit(1);
    }
  }
}
