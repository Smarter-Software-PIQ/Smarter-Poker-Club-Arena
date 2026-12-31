import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * A table waiting on other tables is paused or brief, and a rebuilt table
 * keeps its silence.
 *
 * On 2026-12-30 the Nightly 35K (8dc7e413) froze for 40 minutes and the
 * ten-second table watch raised nothing. fn_ca_table_stall_decide excused any
 * tournament table for ten minutes while one other table of the event was not
 * on the engine's silent list (a list the engine cuts at 40 tables, in an
 * event of 83), and the engine's reading of a table's silence started again
 * at each of the eight rebuilds, so ten minutes were never reached. Migration
 * 20261231164024 holds an unpaused table to four minutes, keeps the ten for a
 * table a pause authority holds, and remembers when a table went silent across
 * a rebuild. tests/unit/aRebuiltTableKeepsItsSilence.pg.test.ts replays Table 8
 * of that night on PostgreSQL. A later full redefinition of either function
 * that drops the rule is refused here.
 *
 * Registry: docs/laws.d/tests-a-rebuilt-table-keeps-its-silence.md
 */
const dir = resolve(__dirname, '..', 'supabase/migrations');
const VERSION = '20261231164024';
const files = readdirSync(dir)
  .filter((f) => f.endsWith('.sql'))
  .sort();
const file = files.find((f) => f.startsWith(VERSION));
const sql = file ? readFileSync(resolve(dir, file), 'utf8') : '';
const later = files
  .filter((f) => f.slice(0, 14) > VERSION)
  .map((f) => [f, readFileSync(resolve(dir, f), 'utf8')] as const);

describe('a rebuilt table keeps its silence', () => {
  it('is one transaction, pinned to the bodies it patches, with live proofs', () => {
    expect(file).toBeDefined();
    expect(sql.match(/^BEGIN;$/gm)).toHaveLength(1);
    expect(sql.match(/^COMMIT;$/gm)).toHaveLength(1);
    expect(sql.trim().endsWith('COMMIT;')).toBe(true);
    expect(sql).toMatch(
      /^-- @replaces-md5: public\.fn_ca_table_stall_decide\(jsonb,bigint,timestamptz,boolean,boolean\)=02447145ca5c8ca74431585ab56a8ab3$/m
    );
    expect(sql).toMatch(
      /^-- @replaces-md5: public\.fn_ca_table_stall_watch_ingest\(text,timestamptz,bigint\)=9a62c16d38f401b157b211083fdbae64$/m
    );
    expect(sql.match(/^-- @live-proof: /gm)!.length).toBeGreaterThanOrEqual(6);
    expect(sql.match(/anchor found % times, expected once/g)).toHaveLength(2);
    expect(sql).toMatch(/post-image mismatch on %/);
    expect(sql).not.toMatch(/POST_(DECIDE|INGEST)/);
    expect(sql).not.toMatch(/[\u2013\u2014]/);
  });

  it('excuses an unpaused table for four minutes and a paused one for ten', () => {
    expect(sql).toContain('c_unpaused_wait_bound CONSTANT bigint := 240000;');
    expect(sql).toContain(
      'AND p_ms < (CASE WHEN COALESCE(p_engine_paused, false) THEN c_pause_bound ELSE c_unpaused_wait_bound END)'
    );
    // The incident's own reading, as a live proof: 82 siblings, none silent, four minutes.
    expect(sql).toMatch(
      /^-- @live-proof: public\.fn_ca_table_stall_decide\('\{[^']*"sibling_tables":82,"sibling_tables_silent":0\}'::jsonb, 240000, [^\n]*, false, false\) IS NULL$/m
    );
    expect(sql).toMatch(
      /^-- @live-proof: public\.fn_ca_table_stall_decide\([^\n]*, 240000, [^\n]*, false, true\) = 'waiting_on_other_tables'$/m
    );
  });

  it('counts silence from when the watch first saw it, unless a later hand started', () => {
    expect(sql).toContain('A_REBUILT_TABLE_KEEPS_ITS_SILENCE_20261230');
    expect(sql).toContain(
      'LEFT JOIN smarter_private.ca_table_stall_memory m ON m.table_id = x.table_id'
    );
    expect(sql).toContain('AND h.started_at > m.silent_since)');
    // A designed pause forgets the table, and so do fifteen unseen minutes.
    expect(sql).toContain("IF v_reason IS NULL OR v_reason = 'waiting_on_other_tables' THEN");
    expect(sql).toContain(
      'DELETE FROM smarter_private.ca_table_stall_memory WHERE table_id = r.table_id;'
    );
    expect(sql).toContain(
      "DELETE FROM smarter_private.ca_table_stall_memory WHERE last_seen_at < p_now - interval '15 minutes';"
    );
    // The same silence is one alert: an open one is adopted, not raised again.
    expect(sql).toContain('IF v_reason IS NULL AND v_alert_id IS NULL AND r.ms > r.engine_ms THEN');
  });

  it('keeps the memory private', () => {
    expect(sql).toContain(
      'ALTER TABLE smarter_private.ca_table_stall_memory ENABLE ROW LEVEL SECURITY;'
    );
    expect(sql).toContain(
      'REVOKE ALL ON TABLE smarter_private.ca_table_stall_memory FROM PUBLIC, anon, authenticated;'
    );
  });

  it('proves itself before it commits and unwinds what the proof wrote', () => {
    expect(sql).toContain('-- @probe-for: public.fn_ca_table_stall_decide');
    expect(sql).toContain('-- @probe-for: public.fn_ca_table_stall_watch_ingest');
    expect(sql).toContain("RAISE EXCEPTION 'probe-unwind';");
  });

  it('is not dropped by a later full redefinition', () => {
    for (const [name, text] of later) {
      if (/CREATE OR REPLACE FUNCTION public\.fn_ca_table_stall_decide\(/.test(text))
        expect(text, name).toContain('c_unpaused_wait_bound');
      if (/CREATE OR REPLACE FUNCTION public\.fn_ca_table_stall_watch_ingest\(/.test(text))
        expect(text, name).toContain('ca_table_stall_memory');
    }
  });
});
