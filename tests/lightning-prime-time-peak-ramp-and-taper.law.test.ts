/**
 * LAW - LIGHTNING PRIME TIME: PEAK, RAMP AND TAPER (20261219005135).
 *
 * Owner ruling (Dan 2026-12-17 20:49 Chicago): "LIGHTNING GAMES FOR HOLDEM AND
 * PLO NEED TO BE RUNNING WITH 15+ PLAYERS FROM 5PM CST UNTIL 11PM CST EVERY
 * SINGLE DAY ... WITH MULTIPLE TABLES RUNNING FOR BOTH GAMES."
 *
 * WHAT BROKE, AND HOW (production, 2026-12-18 CST):
 *   - waits over the 5 s alert ceiling 24-52 minutes an hour with the pool
 *     at 15-18: one pool size all evening, whatever the traffic;
 *   - a 90-minute ramp from 15:30 spent an hour of Horses before anyone came,
 *     and the ramp alert was a second constant ("30 minutes before the
 *     window") that a shorter ramp would have tripped in its first minute;
 *   - at 23:00 the game left prime time in one step: its tables went back
 *     under the Horse-only cap, every held exit was let go in the same minute
 *     and the pool target fell 18 -> 12.
 *
 * THE LAW. Every number lives on public.cash_lightning_prime_time and only
 * fn_lightning_prime_time_state reads it into an answer; the fleet's list,
 * the seat doors' target, the cap exemption and the check all read that
 * answer. The peak never passes the thin-pool line (24). The ramp alert is
 * derived from ramp_minutes. The taper lists the game with a target that steps
 * down to two rings and keeps its tables off the cap, and is never 'active'.
 * docs/changelog/2026-12-18-lightning-prime-time-peak-ramp-and-taper.md
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { migrationCorpus } from './helpers/migrationCorpus';

const ROOT = join(__dirname, '..');
const NAME = '20261219005135_lightning_prime_time_peak_ramp_and_taper.sql';
const MIGRATION = readFileSync(join(ROOT, 'supabase/migrations', NAME), 'utf8');

/** The body of the newest migration's definition of `fn` (comments removed). */
function newestBody(fn: string): { name: string; body: string } {
  // a definition, not a grant line naming the function
  const marker = `CREATE OR REPLACE FUNCTION public.${fn}(`;
  const all = migrationCorpus().filter((m) => m.sql.includes(marker));
  const m = all[all.length - 1];
  const start = m.sql.lastIndexOf(marker);
  const end = m.sql.indexOf('$function$;', start);
  return { name: m.name, body: m.sql.slice(start, end).replace(/--[^\n]*/g, '') };
}

describe('the evening has one source of truth', () => {
  it('the ruled rows: ramp 30 (16:30), peak 22 from 19:00 to 22:00, taper 30', () => {
    expect(MIGRATION).toContain('SET ramp_minutes = 30,');
    expect(MIGRATION).toContain(
      "peak_starts_local = '19:00', peak_ends_local = '22:00', peak_target_players = 22,"
    );
    expect(MIGRATION).toContain('taper_minutes = 30');
    expect(MIGRATION).toMatch(
      /563279fc-c09a-48a6-b487-c4f34f289095'::uuid,\s+'705270cd-03c2-40d9-8749-038f741a295c'::uuid/
    );
  });

  it('a peak only raises the pool and never past the thin-pool line', () => {
    expect(MIGRATION).toContain(
      'AND peak_target_players >= target_players AND peak_target_players <= 24'
    );
    // the line the cap protects: the matcher drops four-handed tables above 24
    expect(
      migrationCorpus().some((m) =>
        m.sql.includes(
          'IF jsonb_array_length(v_rows) > 24 THEN v_sizes := array_remove(v_sizes, 4); END IF;'
        )
      )
    ).toBe(true);
  });

  it('only the state function reads the row into targets; every reader reads the state', () => {
    const state = newestBody('fn_lightning_prime_time_state');
    expect(state.body).toContain('WHEN w.in_peak THEN r.peak_target_players');
    expect(state.body).toContain('WHEN w.tapering THEN w.taper_target');
    const targets = newestBody('fn_lightning_prime_time_targets');
    expect(targets.body).toContain("(x.s ->> 'target_players')::integer");
    expect(targets.body).not.toMatch(/SELECT r\.game_id, r\.target_players/);
    expect(targets.body).toContain("(x.s ->> 'tapering')::boolean");
    const target = newestBody('fn_lightning_prime_time_target');
    expect(target.body).toContain("(x.s ->> 'tapering')::boolean");
    expect(target.body).toContain("(x.s ->> 'target_players')::integer");
    const table = newestBody('fn_lightning_prime_time_table');
    expect(table.body).toContain("(x.s ->> 'tapering')::boolean");
  });

  it('the taper is not active: demand, the ON line and the floor check end at ends_local', () => {
    const state = newestBody('fn_lightning_prime_time_state');
    // 20261219193500 generalizes the clock to modular seconds-since-start,
    // 20261221174229 anchors taper elapsed seconds to real UTC epoch (ts.taper_s),
    // and 20261222061318 unifies active/ramp/tapering onto the same DST-safe UTC
    // instants (d.start_ts, d.end_ts, d.next_start_ts) so active and tapering stay
    // strictly disjoint even on DST Fall-Back Saturday with weekend_ends_local.
    expect(state.body).toMatch(
      /\(p_at >= d\.start_ts AND p_at < d\.end_ts\)[\s\S]*?ts\.to_next_start_s <= c\.ramp_sec\)\) AS active/
    );
    expect(state.body).toMatch(
      /r\.taper_minutes > 0\s+AND p_at >= d\.end_ts\s+AND ts\.taper_s >= 0\.0\s+AND ts\.taper_s < c\.taper_sec[\s\S]*?AS tapering/
    );
  });
});

describe('the ramp alert follows the ramp', () => {
  it('patches fn_lightning_prime_time_check in place to derive the ramp alert from ramp_minutes while preserving bomb-pot checks', () => {
    const patchStart = MIGRATION.indexOf('DO $check_ramp$');
    expect(patchStart).toBeGreaterThan(-1);
    const patch = MIGRATION.slice(patchStart, MIGRATION.indexOf('END $check_ramp$;', patchStart));
    const replacement = patch.slice(patch.indexOf('n constant text := $n$'));
    expect(replacement).toContain(
      "v_local < r.starts_local - make_interval(mins => r.ramp_minutes) + interval '15 minutes'"
    );
    // The regression: a second constant beside the row's ramp.
    expect(replacement.replace(/--[^\n]*/g, '')).not.toMatch(
      /r\.starts_local - interval '\d+ minutes'/
    );
    expect(patch).toContain(
      "position('lightning_bomb_pot' IN pg_get_functiondef('public.fn_lightning_prime_time_check()'::regprocedure)) = 0"
    );
    const check = newestBody('fn_lightning_prime_time_check');
    expect(check.body).toContain("public.fn_lightning_alert_raise('prime_time_ramp'");
    expect(check.body).toContain("public.fn_lightning_alert_raise('prime_time_floor'");
    expect(check.body).toContain("public.fn_lightning_alert_raise('prime_time_config'");
    expect(
      check.body.match(/PERFORM public\.fn_lightning_alert_close\(v_key\);/g)?.length
    ).toBeGreaterThanOrEqual(3);
  });

  it('no prime-time function reads a Horse flag (Lightning readiness law 10.5)', () => {
    for (const fn of [
      'fn_lightning_prime_time_state',
      'fn_lightning_prime_time_target',
      'fn_lightning_prime_time_targets',
      'fn_lightning_prime_time_table',
      'fn_lightning_prime_time_check',
    ]) {
      expect(newestBody(fn).body, fn).not.toMatch(/is_horse|horse_id/);
    }
    const patch = MIGRATION.slice(
      MIGRATION.indexOf('DO $check_ramp$'),
      MIGRATION.indexOf('END $check_ramp$;')
    );
    expect(patch.replace(/--[^\n]*/g, '')).not.toMatch(/is_horse|horse_id/);
  });
});

describe('the file installs as the law requires', () => {
  it('pins every pre-image and declares every post-image on its live-proof line', () => {
    const first = MIGRATION.split('\n')[0];
    expect(first.startsWith('-- @live-proof:')).toBe(true);
    for (const md5 of [
      '88db1a184bab85cb1260096d55dbd010',
      '81f7ac126e8a1892e518d5ccd61c6a74',
      'c047c8e26992b6a407e73931cdf0c1ec',
      'f68a0076a961eb602699bf71ffa68746',
      '51e5ebccd6a71c7921d85b384df7e300',
    ]) {
      expect(MIGRATION).toContain(`IS DISTINCT FROM '${md5}'`);
    }
    expect(first.match(/md5\(pg_get_functiondef\(/g)?.length).toBe(5);
    // The proof reads fixed instants, never the wall clock.
    expect(first).not.toMatch(/clock_timestamp|now\(\)/);
  });
});
