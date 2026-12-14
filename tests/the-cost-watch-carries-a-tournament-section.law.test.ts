/**
 * LAW - THE COST WATCH CARRIES A TOURNAMENT SECTION (cost programme, 2026-12-10).
 *
 * The daily digest's Cost Watch prints the Chicago day's tournament figures per
 * bucket (Free Buy, kept paid MTT, retired-series MTT, satellite, Spin, SNG):
 * hands, share with a person at the table, players dealt in, hands 3+ seats
 * short, events started / completed / cancelled and started with no person
 * entered, beside the day before and the same weekday last week. The Dec 11
 * seven-day and Dec 15 extended cost assessments read it.
 *
 * Pinned here:
 *   1. the figures ride the existing nightly snapshot (no new cron job, no new
 *      channel) and reach the email through the Cost Watch rows it already prints;
 *   2. the day read never detoasts hand_history.players except where the
 *      engine's stored dealt-in count is missing, and every event lookup is a
 *      primary-key lookup;
 *   3. no later migration that rewrites fn_sp_digest_cost_watch or
 *      fn_sp_daily_metrics_snapshot whole may drop the tournament wiring;
 *   4. horses are players: nothing here treats a horse-only event differently
 *      from any other (the only splits are has_human and profiles.is_horse).
 * Native proof: scripts/ci/test-cost-watch-tournament-section-postgres.py.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MIGRATIONS_DIR, migrationNames } from './helpers/migrationCorpus';

const NAME = '20261210073731_the_cost_watch_carries_a_tournament_section.sql';
const sql = readFileSync(join(MIGRATIONS_DIR, NAME), 'utf8');
const ROOT = join(__dirname, '..');

function body(fn: string): string {
  const start = sql.indexOf(`CREATE OR REPLACE FUNCTION public.${fn}(`);
  expect(start, fn).toBeGreaterThan(-1);
  const open = sql.indexOf('$function$', start);
  const close = sql.indexOf('$function$', open + 10);
  return sql.slice(open + 10, close);
}

describe('the Cost Watch carries a tournament section', () => {
  it('is one bounded transaction with a live proof, a periodic-work line, no cron job and no dashes', () => {
    expect(sql.match(/^BEGIN;$/gm)).toHaveLength(1);
    expect(sql.match(/^COMMIT;$/gm)).toHaveLength(1);
    expect(sql).toMatch(/SET LOCAL lock_timeout = '2s';/);
    expect(sql).toMatch(/SET LOCAL statement_timeout = '10s';/);
    expect(sql).toMatch(
      /^-- @live-proof: .*fn_sp_digest_tournament_watch\(p_day\).*fn_sp_digest_tournament_snapshot\(v_day\)/m
    );
    expect(sql).toMatch(/^-- periodic-work: \S/m);
    expect(sql).not.toMatch(/cron\.schedule|cron\.job/);
    expect(sql).not.toMatch(/[–—]/);
  });

  it('stores the figures through the existing nightly snapshot and appends rows to the existing Cost Watch, each exactly once', () => {
    expect(sql).toContain(
      "  v_m := v_m || jsonb_build_object(''tournaments'', public.fn_sp_digest_tournament_snapshot(v_day));\\n"
    );
    expect(sql).toContain(
      "    ''rows'', v_rows || public.fn_sp_digest_tournament_watch(p_day),\\n"
    );
    expect(sql).toContain('TOURNAMENT_WATCH_SNAPSHOT_ANCHOR');
    expect(sql).toContain('TOURNAMENT_WATCH_COST_WATCH_ANCHOR');
    expect(sql).toContain('TOURNAMENT_WATCH_SNAPSHOT_ALREADY');
    expect(sql).toContain('TOURNAMENT_WATCH_COST_WATCH_ALREADY');
  });

  it('reads one bounded day, never detoasts players when the stored count exists, and looks events up by key', () => {
    const day = body('fn_sp_digest_tournament_day');
    expect(day).toContain(
      'h.tournament_id IS NOT NULL AND h.created_at >= d.t0 AND h.created_at < d.t1'
    );
    expect(day.match(/(?<![_a-z])players\b/g)).toHaveLength(1);
    expect(day).toContain(
      'COALESCE(h.horse_exploit_dealt_count::integer, jsonb_array_length(h.players))'
    );
    expect(day).toMatch(/FROM public\.tournaments x WHERE x\.id = ev\.id\s+LIMIT 1/);
    for (const bucket of ['free_buy', 'kept_mtt', 'retired_series', 'satellite', 'spin', 'sng']) {
      expect(day).toContain(`'${bucket}'`);
    }
    // Horses are players: the only person tests are has_human and is_horse.
    expect(day).not.toMatch(/horse_only|all_horse|is_horse\s*=\s*true/i);
    expect(day.match(/is_horse/g)).toHaveLength(1);
  });

  it('the rendered rows come only from stored nightly rows, never from hand_history at send time', () => {
    const watch = body('fn_sp_digest_tournament_watch');
    expect(watch).not.toMatch(/hand_history|tournament_players|public\.tournaments\b/);
    expect(watch).toContain('FROM public.sp_daily_metrics WHERE day = p_day - 1');
    expect(watch).toContain('FROM public.sp_daily_metrics WHERE day = p_day - 7');
    expect(watch).toContain("'Not Recorded Yet'");
    expect(watch).toContain("'Unavailable'");
  });

  it('no later whole rewrite of the Cost Watch or the nightly snapshot drops the tournament wiring', () => {
    const later = migrationNames().filter((n) => n > NAME);
    for (const name of later) {
      const text = readFileSync(join(MIGRATIONS_DIR, name), 'utf8');
      if (/CREATE\s+OR\s+REPLACE\s+FUNCTION\s+public\.fn_sp_digest_cost_watch\s*\(/i.test(text)) {
        expect(text, name).toContain('public.fn_sp_digest_tournament_watch(p_day)');
      }
      if (
        /CREATE\s+OR\s+REPLACE\s+FUNCTION\s+public\.fn_sp_daily_metrics_snapshot\s*\(/i.test(text)
      ) {
        expect(text, name).toContain('public.fn_sp_digest_tournament_snapshot(v_day)');
      }
    }
  });

  it('carries its native proof', () => {
    const proof = readFileSync(
      join(ROOT, 'scripts/ci/test-cost-watch-tournament-section-postgres.py'),
      'utf8'
    );
    expect(proof).toContain('*_the_cost_watch_carries_a_tournament_section.sql');
    expect(proof).toContain("'status': 'passed'");
    const connected = readFileSync(
      join(ROOT, 'scripts/ci/test-infra-metrics-and-pinned-pace-postgres.py'),
      'utf8'
    );
    expect(connected).toContain(NAME);
    expect(connected).toContain("('fn_sp_digest_pct_change', 'fn_sp_digest_tournament_watch')");
    expect(connected).toContain("watch['rows'][19:] == tournament_rows");
    expect(readFileSync(join(ROOT, 'scripts/ci/test-digest-original-alerts.py'), 'utf8')).toContain(
      "str(root/'scripts/ci/test-infra-metrics-and-pinned-pace-postgres.py')"
    );
  });
});
