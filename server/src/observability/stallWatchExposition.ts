/**
 * WHAT THE DATABASE STALL WATCH READS (2026-12-31).
 *
 * `fn_ca_table_stall_watch_tick` runs every ten seconds in Postgres and asks
 * the engine which tables have stopped. It used to download all of /metrics,
 * 331 KB built on the authoritative event loop, for the eleven families below.
 *
 * The first six are what `fn_ca_table_stall_watch_ingest` parses, the last
 * five what `fn_ca_safety_net_counters_ingest` parses. Adding a family to one
 * of those functions means adding it here first, and shipping the engine first:
 * tests/the-stall-watch-reads-a-small-page.law.test.ts compares the two.
 */
export const STALL_WATCH_FAMILIES: ReadonlySet<string> = new Set([
  'poker_active_tables',
  'poker_uptime_seconds',
  'poker_maintenance_break_active',
  'poker_fleet_tables_stalled',
  'poker_table_ms_since_progress',
  'poker_engine_info',
  'poker_event_db_bulkhead_self_heals_total',
  'poker_event_db_bulkhead_disbelieved_slow_labels_total',
  'poker_event_db_bulkhead_park_timeouts_total',
  'poker_event_db_bulkhead_lane_starved_oldest_seconds',
  'poker_tournament_watchdog_handoffs_total',
]);

/**
 * Sample lines of those families only. Both readers anchor every sample on the
 * newline before it, so the text always opens with a comment line.
 */
export function stallWatchExposition(lines: readonly string[]): string {
  const kept = lines.filter(
    (line) => !line.startsWith('#') && STALL_WATCH_FAMILIES.has(line.split(/[{ ]/, 1)[0] ?? '')
  );
  return [
    '# The families the database stall watch reads. The full scrape is /metrics.',
    ...kept,
    '',
  ].join('\n');
}
