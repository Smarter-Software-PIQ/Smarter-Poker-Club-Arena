/**
 * LAW - LIGHTNING DAILY .50/1.00 HOLD'EM & PLO4 (10:00 AM - 1:00 AM CHICAGO)
 * (Dan 2026-12-19 13:26 Chicago).
 *
 * Owner ruling, verbatim:
 *   "why are there now [no] lightning games going?! lightning games need to
 *    be running with 12-18 players in them from stakes .50/1.00 for both
 *    holdem and plo4. there should always be at least one table of each game
 *    running from 10am to 1am daily. make sure this is the case and there is
 *    always at least 1 lightning game running throughout the day every day
 *    of the week."
 *
 * WHAT BROKE, AND HOW (production, 2026-12-19 13:27 Chicago):
 *   - All 9 enabled Lightning games were dormant at 0 players in must_move.
 *   - public.cash_lightning_prime_time only held Dec 18 17:00-23:00 rows for
 *     NLH 1/2 and PLO4 .25/.50; neither NLH .50/1.00 nor PLO4 .50/1.00 was
 *     ruled, and outside 16:30-23:30 every Horse-only Lightning game stood down.
 *   - Table constraints (ends_local > starts_local) and four readers assumed a
 *     window never crosses midnight, refusing 10:00-01:00 and miscomputing
 *     post-midnight floor checks, ends_at timestamps and nightly reports.
 *   - Cron lightning-prime-time-live-alert-5m only ran 21-23 UTC (5 PM).
 *   - LightningPrimeTimeBanner.tsx hardcoded "Daily 5 PM Alert".
 *
 * THE LAW. Migration 20261219193500 sets NLH .50/1.00 (57ca90e4) and
 * PLO4 .50/1.00 (f26f6efa) on 10:00-01:00 America/Chicago daily with floor 14
 * (above the 6-max OFF line of 12, below the 15-player unpaced start) and
 * target 18 (12-18 players, 3 six-max rings), generalizes constraints and all
 * four time-window readers to overnight windows, widens the alert cron to
 * 14-17,21-23 UTC, preserves the bomb-pot check and zero Horse flags in
 * fn_lightning_*, and keeps both games in LIGHTNING_HORSE_SEEDED.
 * docs/changelog/2026-12-19-lightning-daily-half-one-ten-am-to-one-am.md
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { migrationCorpus } from './helpers/migrationCorpus';

const ROOT = join(__dirname, '..');
const NAME = '20261219193500_lightning_daily_half_one_ten_am_to_one_am.sql';
const MIGRATION = readFileSync(join(ROOT, 'supabase/migrations', NAME), 'utf8');
const CODE = MIGRATION.replace(/--[^\n]*/g, '');
const SEEDED = JSON.parse(
  readFileSync(join(ROOT, 'server/src/services/horseUnionCashPlan.json'), 'utf8')
) as { lightningHorseSeeded?: Array<{ id: string }> };
const BANNER = readFileSync(
  join(ROOT, 'src/components/lobby/LightningPrimeTimeBanner.tsx'),
  'utf8'
);
const ROSTER = readFileSync(join(ROOT, 'docs/attestation/cron-roster.tsv'), 'utf8');

function newestBody(fn: string): { name: string; body: string } {
  const marker = `CREATE OR REPLACE FUNCTION public.${fn}(`;
  const all = migrationCorpus().filter((m) => m.sql.includes(marker));
  const m = all[all.length - 1];
  const start = m.sql.lastIndexOf(marker);
  const end = m.sql.indexOf('$function$;', start);
  return { name: m.name, body: m.sql.slice(start, end).replace(/--[^\n]*/g, '') };
}

describe('daily .50/1.00 Holdem and PLO4 Lightning (10:00-01:00 Chicago, 12-18 players)', () => {
  it('rules NLH .50/1.00 and PLO4 .50/1.00 from 10:00 to 01:00 Chicago daily at 14-18 players and both are Horse-seeded', () => {
    const ids = ['57ca90e4-815e-4081-a5d2-1f10522d95c7', 'f26f6efa-2470-49e7-8e96-6128f4d0cdb5'];
    const seeded = new Set((SEEDED.lightningHorseSeeded ?? []).map((g) => g.id));
    for (const id of ids) {
      expect(MIGRATION).toContain(`'${id}'::uuid`);
      expect(seeded.has(id), id).toBe(true);
    }
    expect(MIGRATION).toContain("'10:00', '01:00', 30, 14, 18, NULL, NULL, NULL, 30, true");
    // Retires the Dec 18 placeholder rows cleanly (no leftover disabled rows)
    expect(MIGRATION).toContain('DELETE FROM public.cash_lightning_prime_time');
    expect(MIGRATION).toContain('563279fc-c09a-48a6-b487-c4f34f289095');
    expect(MIGRATION).toContain('705270cd-03c2-40d9-8749-038f741a295c');
  });

  it('supports midnight-crossing windows in constraints and every time-window reader', () => {
    expect(CODE).toContain('ends_local <> starts_local');
    expect(CODE).toContain('+ (ramp_minutes + taper_minutes) * 60 < 86400');

    const state = newestBody('fn_lightning_prime_time_state');
    expect(state.name).toBe(NAME);
    expect(state.body).toContain('86400.0 - c.s_sec + c.e_sec');
    expect(state.body).toContain("'since_start_s'");
    expect(state.body).toContain("'in_ramp_s'");

    const running = newestBody('fn_lightning_prime_time_running_games');
    expect(running.name).toBe(NAME);
    expect(running.body).toContain('WHEN r.ends_local <= r.starts_local');

    expect(CODE).toContain("coalesce((v_state ->> 'in_ramp_s')::numeric, 0) < 900");
    expect(CODE).toContain("coalesce((v_state ->> 'since_start_s')::numeric, 0) >= 900");
    expect(CODE).toContain(
      'v_to := ((v_date + CASE WHEN r.ends_local <= r.starts_local THEN 1 ELSE 0 END) + r.ends_local) AT TIME ZONE r.tz;'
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

  it('widens the player-alert cron to 09:55-10:30 Chicago (CST+CDT) in sync with cron-roster.tsv and drops the hardcoded 5 PM banner label', () => {
    expect(CODE).toContain("PERFORM cron.alter_job(v_jobid, schedule := '*/5 14-17,21-23 * * *');");
    expect(ROSTER).toContain('lightning-prime-time-live-alert-5m\t*/5 14-17,21-23 * * *');
    expect(BANNER).not.toContain('Daily 5 PM Alert');
    expect(BANNER).toContain('Daily Lightning Alert:');
  });

  it('uses two-phase NOT VALID constraints, pins all 4 pre-images, and proves fixed instants without wall-clock calls', () => {
    const first = MIGRATION.split('\n')[0];
    expect(first.startsWith('-- @live-proof:')).toBe(true);
    expect(first).not.toMatch(/clock_timestamp|now\(\)/);
    expect(first.match(/md5\(pg_get_functiondef\(/g)?.length).toBe(4);
    for (const md5 of [
      'e240f1b799c08d11dc645d601f9348bf',
      '4ffb9694ee76e089f92be2d21c415629',
      'ddc4238e16fd7b15fb65c96fe46485dd',
      'dbd9900452ec8317e620cf26db482445',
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
