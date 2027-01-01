/**
 * LAW - LIGHTNING DAILY .50/1.00 HOLD'EM & PLO4 (10:00 AM - 1:00 AM CHICAGO,
 * 1:00-2:00 AM ORGANIC WIND-DOWN, NEVER CLOSES ON HUMANS)
 * (Dan 2026-12-19 13:26 & 14:08 Chicago).
 *
 * Owner ruling, verbatim:
 *   "why are there now [no] lightning games going?! lightning games need to
 *    be running with 12-18 players in them from stakes .50/1.00 for both
 *    holdem and plo4. there should always be at least one table of each game
 *    running from 10am to 1am daily. make sure this is the case and there is
 *    always at least 1 lightning game running throughout the day every day
 *    of the week."
 *   "make sure that both lightning games, start with 12-18 horses from the
 *    start, and stay consistently running throughout the day, and they should
 *    not just shut down instantly, they slowly close out from 1am-2am with a
 *    few horses leaving every few minutes until the game organically closes,
 *    if there are humans playing, the game doesn't close... make sure this is
 *    ran exactly like this."
 *
 * THE LAW. Migration 20261219193500 sets NLH .50/1.00 (57ca90e4) and
 * PLO4 .50/1.00 (f26f6efa) on 10:00-01:00 America/Chicago daily with ramp 30m
 * (09:30, 15 unpaced Horses immediately), floor 14, target 18 (12-18 players,
 * 3 six-max rings) and a 60-minute organic taper (01:00-02:00) stepping 18 -> 1
 * so Horses leave a few every few minutes without instant 01:00 shutdown or
 * Horse refills during wind-down, while any seated/dwell human keeps the full
 * 18+ player Lightning pool open indefinitely.
 * docs/changelog/2026-12-19-lightning-daily-half-one-ten-am-to-one-am.md
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { migrationCorpus } from './helpers/migrationCorpus';

const ROOT = join(__dirname, '..');
const NAME = '20261219193500_lightning_daily_half_one_ten_am_to_one_am.sql';
const HARDENED_CONFIG_NAME = '20261221174128_lightning_config_peak_afk_and_ring_expansion.sql';
const HARDENED_STATE_NAME = '20261221174229_lightning_prime_time_dst_alerts_and_scoreboard.sql';
const WAVE2_STATE_NAME =
  '20261222003742_lightning_wave2_state_alert_dedupe_and_lobby_telemetry.sql';
/** 2026-12-25: the same bodies as plpgsql, so they are planned once a session. */
const PLANNED_ONCE_NAME =
  '20261225162410_a_lightning_clock_asked_by_every_cash_check_is_planned_once.sql';
const WAVE3_STATE_NAME = '20261222061318_lightning_wave3_audit_fixes_and_crons.sql';
const MIGRATION = readFileSync(join(ROOT, 'supabase/migrations', NAME), 'utf8');
const CODE = MIGRATION.replace(/--[^\n]*/g, '');
const SEEDED = JSON.parse(
  readFileSync(join(ROOT, 'server/src/services/horseUnionCashPlan.json'), 'utf8')
) as { lightningHorseSeeded?: Array<{ id: string }> };
const ROSTER = readFileSync(join(ROOT, 'docs/attestation/cron-roster.tsv'), 'utf8');

function newestBody(fn: string): { name: string; body: string } {
  const marker = `CREATE OR REPLACE FUNCTION public.${fn}(`;
  const all = migrationCorpus().filter((m) => m.sql.includes(marker));
  const m = all[all.length - 1];
  const start = m.sql.lastIndexOf(marker);
  const end = m.sql.indexOf('$function$;', start);
  return { name: m.name, body: m.sql.slice(start, end).replace(/--[^\n]*/g, '') };
}

describe('daily .50/1.00 Holdem and PLO4 Lightning (10:00-01:00 Chicago, 01:00-02:00 organic taper)', () => {
  it('rules NLH .50/1.00 and PLO4 .50/1.00 from 10:00 to 01:00 Chicago daily at 14-18 players with 60-min 01:00-02:00 taper and both are Horse-seeded', () => {
    const ids = ['57ca90e4-815e-4081-a5d2-1f10522d95c7', 'f26f6efa-2470-49e7-8e96-6128f4d0cdb5'];
    const seeded = new Set((SEEDED.lightningHorseSeeded ?? []).map((g) => g.id));
    for (const id of ids) {
      expect(MIGRATION).toContain(`'${id}'::uuid`);
      expect(seeded.has(id), id).toBe(true);
    }
    expect(MIGRATION).toContain("'10:00', '01:00', 30, 14, 18, NULL, NULL, NULL, 60, true");
    expect(MIGRATION).toContain('DELETE FROM public.cash_lightning_prime_time');
    expect(MIGRATION).toContain('563279fc-c09a-48a6-b487-c4f34f289095');
    expect(MIGRATION).toContain('705270cd-03c2-40d9-8749-038f741a295c');
  });

  it('supports midnight-crossing windows in constraints and every time-window reader', () => {
    expect(CODE).toContain('ends_local <> starts_local');
    expect(CODE).toContain('+ (ramp_minutes + taper_minutes) * 60 < 86400');

    const state = newestBody('fn_lightning_prime_time_state');
    expect([
      NAME,
      HARDENED_STATE_NAME,
      WAVE2_STATE_NAME,
      WAVE3_STATE_NAME,
      PLANNED_ONCE_NAME,
    ]).toContain(state.name);
    expect(state.body).toContain('86400.0 - c.s_sec + c.e_sec');
    expect(state.body).toContain("'since_start_s'");
    expect(state.body).toContain("'in_ramp_s'");

    const running = newestBody('fn_lightning_prime_time_running_games');
    expect([NAME, WAVE3_STATE_NAME]).toContain(running.name);
    expect(
      running.body.includes('WHEN r.ends_local <= r.starts_local') ||
        running.body.includes("'window_ends_at'")
    ).toBe(true);

    expect(CODE).toContain("coalesce((v_state ->> 'in_ramp_s')::numeric, 0) < 900");
    expect(CODE).toContain("coalesce((v_state ->> 'since_start_s')::numeric, 0) >= 900");
    expect(CODE).toContain(
      'v_to := ((v_date + CASE WHEN r.ends_local <= r.starts_local THEN 1 ELSE 0 END) + r.ends_local) AT TIME ZONE r.tz;'
    );
  });

  it('winds down organically from 01:00 to 02:00 without instant shutdown and never closes while humans play', () => {
    const state = newestBody('fn_lightning_prime_time_state');
    // Taper steps linearly from target_players (18) down to 1 over the 60-min taper
    expect(state.body).toContain('greatest(1,');
    expect(state.body).toContain('r.target_players - floor(r.target_players');

    const demand = newestBody('fn_cash_cluster_human_demand');
    expect([
      NAME,
      HARDENED_CONFIG_NAME,
      '20261222204500_lightning_wave4_audit_hardening.sql',
      PLANNED_ONCE_NAME,
    ]).toContain(demand.name);
    // Holds demand while taper_target > OFF threshold so pool does not shut down instantly at 01:00
    expect(demand.body).toContain('AS taper_hold');
    expect(demand.body).toContain("'demand', s.prime OR s.taper_hold OR s.present OR");
    // present remains active-only so no brand-new pool starts during taper
    expect(demand.body).toContain("'present', s.present OR s.prime");

    const full = newestBody('fn_ca_horse_lightning_pool_full');
    expect([NAME, PLANNED_ONCE_NAME]).toContain(full.name);
    // During taper with 0 humans (and outside dwell), caps Horses at taper_target even in must_move
    expect(full.body).toContain('AND r.humans = 0');
    expect(full.body).toContain(
      "NOT coalesce((SELECT (dem.d ->> 'people_present')::boolean FROM dem), false)"
    );
    expect(full.body).toContain(
      "NOT coalesce((SELECT (dem.d ->> 'within_dwell')::boolean FROM dem), false)"
    );
    // With any human seated or within dwell, keeps full ring x (humans + 2) >= 18 target
    expect(full.body).toContain(
      'r.players >= greatest(r.target, public.fn_lightning_prime_time_target(p_game_id))'
    );
  });

  it('keeps the bomb-pot check and zero Horse flags in fn_lightning_*', () => {
    expect(CODE).toContain(
      "position('lightning_bomb_pot' IN pg_get_functiondef('public.fn_lightning_prime_time_check()'::regprocedure)) = 0"
    );
    expect(newestBody('fn_lightning_prime_time_state').body).not.toMatch(/is_horse|horse_id/);
    expect(newestBody('fn_lightning_prime_time_running_games').body).not.toMatch(
      /is_horse|horse_id/
    );
    const checkPatch = CODE.slice(
      CODE.indexOf('DO $check_overnight$'),
      CODE.indexOf('END $check_overnight$;')
    );
    expect(checkPatch).not.toMatch(/is_horse|horse_id/);
  });

  it('widens the player-alert cron to 09:55-10:30 Chicago (CST+CDT)', () => {
    expect(CODE).toContain("PERFORM cron.alter_job(v_jobid, schedule := '*/5 14-17,21-23 * * *');");
    // Retired by 20261223173500: pools are never announced to players (Dan, 2026-12-23).
    expect(ROSTER).not.toMatch(/^lightning-prime-time-live-alert-5m\t/m);
  });

  it('uses two-phase NOT VALID constraints, pins all 6 pre-images, and proves fixed instants without wall-clock calls', () => {
    const first = MIGRATION.split('\n')[0];
    expect(first.startsWith('-- @live-proof:')).toBe(true);
    expect(first).not.toMatch(/clock_timestamp|now\(\)/);
    expect(first.match(/md5\(pg_get_functiondef\(/g)?.length).toBe(6);
    for (const md5 of [
      'e240f1b799c08d11dc645d601f9348bf',
      '4ffb9694ee76e089f92be2d21c415629',
      'ddc4238e16fd7b15fb65c96fe46485dd',
      'dbd9900452ec8317e620cf26db482445',
      'a3bc155e00c38c137684114f4b371300',
      '12dc848a38262422f230603c985db1b8',
    ]) {
      expect(MIGRATION).toContain(`IS DISTINCT FROM '${md5}'`);
    }
    expect(CODE).not.toMatch(
      /\b(ALTER TABLE public\.(cash_games|tables|table_seats)|LOCK TABLE|CREATE TRIGGER|REFERENCES\s+public\.)/i
    );
    expect(MIGRATION.match(/^BEGIN;$/gm)?.length).toBe(1);
    expect(MIGRATION.match(/^COMMIT;$/gm)?.length).toBe(1);
  });
});
