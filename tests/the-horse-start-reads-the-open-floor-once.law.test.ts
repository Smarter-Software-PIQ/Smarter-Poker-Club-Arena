/**
 * LAW - THE HORSE START READS THE OPEN FLOOR ONCE (2026-12-18).
 *
 * Dan 2026-12-18 11:01 Chicago: "When a game is "first started" it can be
 * created with up to 15 horses, the 2-4 minute rule is only in place when a
 * human starts a game". 20261218170931 installed that rule with the fleet's
 * admissions read asking it once per open table, each ask scanning every
 * table the game ever had for the departure dwell: about +550 ms on a 588 ms
 * read on production. Its first install also timed out because a probe
 * walked 1,125,958 tournament tables. 20261218212220 reads the open floor
 * once. This law refuses a per-table ask in the admissions read, a dwell read
 * from the game's whole history, a probe over tournament history, and a
 * probe that aborts on wall-clock time.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { migrationCorpus } from './helpers/migrationCorpus';

const ROOT = join(__dirname, '..');
const NAME = '20261218212220_horse_start_reads_the_open_floor_in_one_pass.sql';
const MIGRATION = readFileSync(join(ROOT, 'supabase/migrations', NAME), 'utf8');
const CODE = MIGRATION.replace(/--[^\n]*/g, '');

describe('the Horse start reads the open floor once', () => {
  it('the admissions read joins the whole-floor answer, never a per-table ask', () => {
    expect(MIGRATION).toContain(
      'LEFT JOIN (SELECT u.table_id, true AS unpaced FROM public.fn_cash_horse_start_unpaced_tables() u) hs ON hs.table_id=t.id'
    );
    expect(MIGRATION).toMatch(
      /@live-proof:.*position\('fn_cash_horse_start_unpaced\(t\.id\)' IN pg_get_functiondef\('public\.fn_cash_hourly_table_admissions\(\)'::regprocedure\)\) = 0/
    );
    for (const m of migrationCorpus().filter((x) => x.name > NAME)) {
      if (/FUNCTION public\.fn_cash_hourly_table_admissions\(/.test(m.sql)) {
        expect(m.sql, m.name).not.toContain('fn_cash_horse_start_unpaced(t.id)');
      }
    }
  });

  it('the rule reads the dwell from the open floor, not the game history', () => {
    const one = CODE.slice(CODE.indexOf('FUNCTION public.fn_cash_horse_start_unpaced(p_table_id'));
    expect(one).not.toContain('fn_cash_cluster_human_demand');
    expect(CODE).toMatch(
      /AND t\.status IN \('waiting', 'running', 'active'\)\),\s+seated AS MATERIALIZED/
    );
    expect(CODE).toContain("AND g.status IN ('waiting', 'running', 'active'))");
  });

  it('the one-table and whole-floor answers are proved to agree', () => {
    expect(MIGRATION).toContain("RAISE EXCEPTION 'probe_table_and_floor_answers_differ:%'");
  });

  it('every probe stays on the open floor and never aborts on wall-clock time', () => {
    const probes = MIGRATION.slice(MIGRATION.indexOf('DO $probe$'));
    expect(probes).toContain('WHERE t.tournament_id IS NOT NULL LIMIT 1');
    expect(probes).not.toMatch(/clock_timestamp\(\)\s*-\s*v_t0/);
    expect(probes).not.toMatch(
      /FROM public\.tables t WHERE t\.tournament_id IS NOT NULL\s+AND public\.fn_cash_horse_start_unpaced/
    );
  });

  it('the probe reads the whole floor once before the open-table loop (#13715)', () => {
    // Calling fn_cash_horse_start_unpaced_tables() inside FOR r IN ... LOOP ran one
    // full-floor pass per open table (45 ms x 113 tables = 5-8 s of the 8 s timeout).
    const probeCode = CODE.slice(CODE.indexOf('DO $probe$'));
    const loopStart = probeCode.indexOf('FOR r IN');
    const loopEnd = probeCode.indexOf('END LOOP;', loopStart);
    expect(loopStart).toBeGreaterThan(0);
    expect(loopEnd).toBeGreaterThan(loopStart);
    const beforeLoop = probeCode.slice(0, loopStart);
    const insideLoop = probeCode.slice(loopStart, loopEnd);
    expect(beforeLoop).toContain('fn_cash_horse_start_unpaced_tables()');
    expect(insideLoop).not.toContain('fn_cash_horse_start_unpaced_tables()');
  });
});
