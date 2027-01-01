import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * The safety net counters are read every week.
 *
 * The fixes for the Nightly 35K freeze of 2026-12-30 added safety nets that
 * cure a fault quietly and count their own use (a database lane that frees
 * itself, a false slow-database reading not believed, the stall watchdog's
 * hand-offs and its budget, queue timeouts, the knockout backlog page). A net
 * used more every week is a fault growing under it. Migration 20261231081824
 * keeps a daily total of each from the engine reading the table watch already
 * fetches, and adds ONE line to the owner's Monday email when a counter is up
 * on the week before, and nothing otherwise.
 * tests/unit/safetyNetCountersAreReadEveryWeek.pg.test.ts runs it on
 * PostgreSQL against the production images. A later full redefinition that
 * drops the hand-over or the line is refused here.
 *
 * Registry: docs/laws.d/tests-safety-net-counters-are-read-every-week.md
 */
const dir = resolve(__dirname, '..', 'supabase/migrations');
const VERSION = '20261231081824';
const files = readdirSync(dir)
  .filter((f) => f.endsWith('.sql'))
  .sort();
const file = files.find((f) => f.startsWith(VERSION));
const sql = file ? readFileSync(resolve(dir, file), 'utf8') : '';
const later = files
  .filter((f) => f.slice(0, 14) > VERSION)
  .map((f) => [f, readFileSync(resolve(dir, f), 'utf8')] as const);

describe('the safety net counters are read every week', () => {
  it('is one transaction, pinned to the bodies it patches, with live proofs and no new job', () => {
    expect(file).toBeDefined();
    expect(sql.match(/^BEGIN;$/gm)).toHaveLength(1);
    expect(sql.match(/^COMMIT;$/gm)).toHaveLength(1);
    expect(sql.trim().endsWith('COMMIT;')).toBe(true);
    expect(sql).toMatch(
      /^-- @replaces-md5: public\.fn_ca_table_stall_watch_tick\(bigint\)=fb7edc505b876522e3c3d348076f19b2$/m
    );
    expect(sql).toMatch(
      /^-- @replaces-md5: public\.fn_sp_digest_attention\(date,jsonb\)=1df5e94e3c7ab0451074bebd7202e7a1$/m
    );
    expect(sql.match(/^-- @live-proof: /gm)!.length).toBeGreaterThanOrEqual(6);
    expect(sql.match(/anchor found % times, expected once/g)).toHaveLength(2);
    expect(sql).not.toMatch(/POST_(TICK|ATTENTION)/);
    // The reading rides the table watch: no scheduled job and no HTTP call of its own.
    expect(sql).not.toMatch(/cron\.schedule\(/);
    expect(sql).not.toMatch(/http_get\(|net\.http_/);
    expect(sql).not.toMatch(/[\u2013\u2014]/);
  });

  it('reads the five engine counters and the two the database records', () => {
    for (const metric of [
      'poker_event_db_bulkhead_self_heals_total',
      'poker_event_db_bulkhead_disbelieved_slow_labels_total',
      'poker_tournament_watchdog_handoffs_total',
      'poker_event_db_bulkhead_park_timeouts_total',
      'poker_event_db_bulkhead_lane_starved_oldest_seconds',
    ])
      expect(sql).toContain(`\\n${metric}`);
    expect(sql).toContain("('knockout_backlog_pages', ARRAY['fn_ca_bust_backlog_page'])");
    expect(sql).toContain("'GameServer.stuck_tournament_handoff_budget_exhausted'");
    expect(sql).toContain("'GameServer.stalled_elimination_handoff_budget_exhausted'");
    // The engine still exposes every counter this reads.
    const engine = [
      'server/src/services/supabase/eventDatabaseBulkhead.ts',
      'server/src/observability/tournamentFreezeSignals.ts',
      'server/src/GameServer.ts',
    ]
      .map((f) => readFileSync(resolve(__dirname, '..', f), 'utf8'))
      .join('\n');
    for (const name of [
      'poker_event_db_bulkhead_self_heals_total',
      'poker_event_db_bulkhead_disbelieved_slow_labels_total',
      'poker_tournament_watchdog_handoffs_total',
      'poker_event_db_bulkhead_park_timeouts_total',
      'poker_event_db_bulkhead_lane_starved_oldest_seconds',
      'GameServer.stuck_tournament_handoff_budget_exhausted',
      'GameServer.stalled_elimination_handoff_budget_exhausted',
    ])
      expect(engine, name).toContain(name);
  });

  it('adds only what is new, and starts again when the engine restarts', () => {
    expect(sql).toContain('WHEN NOT FOUND THEN 0');
    expect(sql).toContain(
      'WHEN v_last.instance IS NOT DISTINCT FROM v_instance AND r.value >= v_last.value THEN r.value - v_last.value'
    );
    expect(sql).toContain('ELSE r.value END;');
  });

  it('never stops the table watch, and reads once in five minutes', () => {
    expect(sql).toContain(
      "WHERE l.counter = '_reading' AND l.sampled_at > v_now - interval '5 minutes'"
    );
    expect(sql).toContain("RAISE WARNING 'safety net counters were not read: %', SQLERRM;");
    for (const [name, text] of later)
      if (/CREATE OR REPLACE FUNCTION public\.fn_ca_table_stall_watch_tick\(/.test(text))
        expect(text, name).toContain('fn_ca_safety_net_counters_ingest');
  });

  it('says one line on the Monday email only when a counter is rising', () => {
    expect(sql).toContain('IF p_day IS NULL OR extract(isodow FROM p_day) <> 7 THEN');
    expect(sql).toContain('c.comparable AND c.cur - c.prev >= GREATEST(1, ceil(c.prev * 0.2))');
    expect(sql).toContain('c_min_days CONSTANT integer := 5;');
    expect(sql).toContain("'rule', 'safety_net_counters_rising'");
    expect(sql).toContain("'severity', 'warning'");
    expect(sql).toContain('a := a || public.fn_sp_digest_safety_net_counters(p_day);');
    // The daily email never fails for this line.
    expect(sql).toContain(
      "RAISE WARNING 'fn_sp_digest_safety_net_counters failed for %: %', p_day, SQLERRM;"
    );
    for (const [name, text] of later)
      if (/CREATE OR REPLACE FUNCTION public\.fn_sp_digest_attention\(/.test(text))
        expect(text, name).toContain('fn_sp_digest_safety_net_counters(p_day)');
  });

  it('pages nobody and stays private', () => {
    expect(sql).not.toMatch(/fn_raise_notification|fn_send_message_once|operational_alert_events/);
    for (const table of ['ca_safety_net_counter_days', 'ca_safety_net_counter_last']) {
      expect(sql).toContain(`ALTER TABLE smarter_private.${table} ENABLE ROW LEVEL SECURITY;`);
      expect(sql).toContain(
        `REVOKE ALL ON TABLE smarter_private.${table} FROM PUBLIC, anon, authenticated;`
      );
    }
    expect(sql).toContain("RAISE EXCEPTION 'probe-unwind';");
  });
});
