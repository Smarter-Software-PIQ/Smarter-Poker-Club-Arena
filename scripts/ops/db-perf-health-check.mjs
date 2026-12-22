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
 *   - any active table has a stranded retained hand submission > 10m old
 *   - any active cash table with >= 2 seated players has dealt 0 hands in > 15m
 *   - any live PGRST200 relationship error occurred in client_error_events in the last 15m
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
  'slow_hot_rpcs', COALESCE((
    SELECT json_agg(r) FROM (
      SELECT
        calls,
        round(mean_exec_time::numeric, 1) AS mean_ms,
        round(total_exec_time::numeric, 1) AS total_ms,
        left(regexp_replace(query, '\\s+', ' ', 'g'), 120) AS snippet
      FROM pg_stat_statements
      WHERE calls >= 20
        AND mean_exec_time >= 50
        AND query NOT ILIKE '%pg_stat_statements%'
      ORDER BY total_exec_time DESC
      LIMIT 10
    ) r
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
  ), '[]'::json),
  'stranded_retained_hands', COALESCE((
    SELECT json_agg(h) FROM (
      SELECT
        hs.submission_id,
        hs.table_id,
        t.name AS table_name,
        hs.hand_number,
        extract(epoch FROM now() - hs.retained_at)::int AS age_s
      FROM smarter_private.hand_submissions hs
      JOIN public.tables t ON t.id = hs.table_id
      WHERE t.status IN ('active', 'running')
        AND COALESCE(t.is_deleted, false) = false
        AND hs.retained_at < now() - interval '10 minutes'
        AND NOT EXISTS (
          SELECT 1 FROM public.hand_history hh
          WHERE hh.table_id = hs.table_id
            AND hh.hand_number = hs.hand_number
        )
        AND NOT EXISTS (
          SELECT 1 FROM smarter_private.hand_submission_disposals d
          WHERE d.table_id = hs.table_id
            AND d.hand_number = hs.hand_number
            AND d.submission_id = hs.submission_id
        )
        AND NOT EXISTS (
          SELECT 1 FROM smarter_private.hand_submission_handoff_results hr
          WHERE hr.submission_id = hs.submission_id
            AND hr.result->>'success' = 'true'
        )
      ORDER BY hs.retained_at ASC
      LIMIT 10
    ) h
  ), '[]'::json),
  'frozen_seated_tables', COALESCE((
    SELECT json_agg(ft) FROM (
      SELECT
        t.id AS table_id,
        t.name,
        t.current_players,
        extract(epoch FROM now() - COALESCE(
          (SELECT max(hh.created_at) FROM public.hand_history hh WHERE hh.table_id = t.id),
          t.updated_at,
          t.created_at
        ))::int AS idle_s
      FROM public.tables t
      WHERE t.status IN ('active', 'running', 'waiting')
        AND COALESCE(t.is_deleted, false) = false
        AND t.tournament_id IS NULL
        AND COALESCE(t.updated_at, t.created_at) < now() - interval '15 minutes'
        AND (
          SELECT count(*)
          FROM public.table_seats s
          WHERE s.table_id = t.id
            AND s.left_at IS NULL
            AND COALESCE(s.is_sitting_out, false) = false
            AND s.stack > 0
        ) >= 2
        AND NOT EXISTS (
          SELECT 1 FROM public.hand_history hh
          WHERE hh.table_id = t.id
            AND hh.created_at > now() - interval '15 minutes'
        )
      ORDER BY t.updated_at ASC NULLS FIRST
      LIMIT 10
    ) ft
  ), '[]'::json),
  'pgrst200_count_15m', (
    SELECT count(*)::int
    FROM public.client_error_events
    WHERE received_at > now() - interval '15 minutes'
      AND COALESCE(automated, false) = false
      AND (
        message ILIKE '%Could not find a relationship%'
        OR message ILIKE '%PGRST200%'
      )
  ),
  'slow_load_warnings_1h', (
    SELECT count(*)::int
    FROM public.client_error_events
    WHERE received_at > now() - interval '1 hour'
      AND COALESCE(automated, false) = false
      AND (
        source ILIKE '%.slow_load'
        OR code = 'SLOW_LOAD'
      )
  ),
  'slow_load_by_surface_24h', COALESCE((
    SELECT json_agg(sl) FROM (
      SELECT
        source,
        sum(occurrences)::int AS total_hits,
        count(DISTINCT user_id)::int AS users
      FROM public.client_error_events
      WHERE received_at > now() - interval '24 hours'
        AND COALESCE(automated, false) = false
        AND (
          source ILIKE '%.slow_load'
          OR code = 'SLOW_LOAD'
        )
      GROUP BY source
      ORDER BY sum(occurrences) DESC
      LIMIT 10
    ) sl
  ), '[]'::json),
  'unused_large_indexes', COALESCE((
    SELECT json_agg(ui) FROM (
      SELECT
        s.relname AS table_name,
        s.indexrelname AS index_name,
        round(pg_relation_size(s.indexrelid) / (1024.0 * 1024.0), 1) AS size_mb
      FROM pg_stat_user_indexes s
      JOIN pg_index i ON i.indexrelid = s.indexrelid
      WHERE s.schemaname = 'public'
        AND s.idx_scan = 0
        AND i.indisunique = false
        AND i.indisprimary = false
        AND pg_relation_size(s.indexrelid) > 100 * 1024 * 1024
      ORDER BY pg_relation_size(s.indexrelid) DESC
      LIMIT 10
    ) ui
  ), '[]'::json),
  'db_stats', (
    SELECT json_build_object(
      'cache_hit_pct', round(100.0 * blks_hit / NULLIF(blks_hit + blks_read, 0), 2),
      'temp_bytes_mb', round(temp_bytes / (1024.0 * 1024.0), 1),
      'rollback_pct', round(100.0 * xact_rollback / NULLIF(xact_commit + xact_rollback, 0), 2),
      'numbackends', numbackends
    )
    FROM pg_stat_database
    WHERE datname = current_database()
  ),
  'recent_client_errors_15m', COALESCE((
    SELECT json_agg(ce) FROM (
      SELECT
        source,
        error_name,
        left(message, 120) AS snippet,
        sum(occurrences)::int AS total_hits,
        count(DISTINCT user_id)::int AS users
      FROM public.client_error_events
      WHERE received_at > now() - interval '15 minutes'
        AND COALESCE(automated, false) = false
      GROUP BY source, error_name, left(message, 120)
      ORDER BY sum(occurrences) DESC
      LIMIT 10
    ) ce
  ), '[]'::json)
);
`;

export const SLOW_HOT_RPC_MIN_CALLS = 20;
export const SLOW_HOT_RPC_WARN_MEAN_MS = 50;

export function evaluateHealthWarnings(report) {
  const warnings = [];
  const slowHotRpcs = (report?.slow_hot_rpcs ?? []).filter(
    (r) =>
      Number(r?.calls ?? 0) >= SLOW_HOT_RPC_MIN_CALLS &&
      Number(r?.mean_ms ?? 0) >= SLOW_HOT_RPC_WARN_MEAN_MS
  );
  if (slowHotRpcs.length > 0) {
    const worst = slowHotRpcs[0];
    warnings.push(
      `slow_hot_rpcs (>=${SLOW_HOT_RPC_WARN_MEAN_MS}ms mean, >=${SLOW_HOT_RPC_MIN_CALLS} calls): ${slowHotRpcs.length} query(s), worst ${worst.mean_ms}ms x ${worst.calls} (${worst.snippet ?? 'unknown'})`
    );
  }
  return warnings;
}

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
  const strandedHands = report?.stranded_retained_hands ?? [];
  if (strandedHands.length > 0) {
    const tables = strandedHands.map((h) => h.table_name || h.table_id).join(', ');
    failures.push(`stranded_retained_hands > 10m: ${strandedHands.length} (${tables})`);
  }
  const frozenTables = report?.frozen_seated_tables ?? [];
  if (frozenTables.length > 0) {
    const tables = frozenTables.map((t) => t.name || t.table_id).join(', ');
    failures.push(`frozen_seated_tables > 15m: ${frozenTables.length} (${tables})`);
  }
  const pgrst200Count = Number(report?.pgrst200_count_15m ?? 0);
  if (pgrst200Count > 0) {
    failures.push(`pgrst200_count_15m: ${pgrst200Count} live PostgREST relationship error(s)`);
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

  const warnings = evaluateHealthWarnings(report);
  if (warnings.length > 0) {
    console.error('PERF WARNINGS:', warnings.join(' | '));
  }

  if (gate) {
    const failures = evaluateHealthGate(report);
    if (failures.length > 0) {
      console.error('PERF GATE FAILED:', failures.join(' | '));
      process.exit(1);
    }
  }
}
