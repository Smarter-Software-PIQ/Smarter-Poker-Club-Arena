/**
 * LAW - THE MIDWAY SCHEDULE AUDIT FIXES STAY FIXED (owner order 2026-12-31)
 *
 * The December 31 audit of what real players enter found three defects, each
 * with a cause in the way the schedule was maintained, not in one bad row:
 *
 * 1. TWO EVENTS COULD SHARE A START. The catalog
 *    (public.fn_ca_midway_weekly_catalog) is rewritten whole by each schedule
 *    migration and nothing compared one series' starts with another's, so 265
 *    weekly starts were laid on top of each other and real players were split
 *    between events at the same minute. Migration 20261231194149 checks it
 *    (MIDWAY_TWO_EVENTS_SHARE_A_START); every later catalog migration must too.
 *
 * 2. NOBODY WAS TOLD WHEN A SERIES HAD NO REAL PLAYERS. The schedule came from
 *    an owner sheet on November 7 and was never compared with entries again:
 *    24 satellites a day ran for weeks with no real entrant. Migration
 *    20261231201611 names such a series in the Monday email
 *    (fn_sp_digest_tournament_scorecard, called from fn_sp_digest_attention).
 *    The digest is patched by anchor often; a later patch must keep the call.
 *
 * 3. THE SCORECARD COUNTS HORSES AS PLAYERS EVERYWHERE ELSE. It reads
 *    is_horse only to answer "did a real player enter", which is the question
 *    the owner asked; it never hides, pays or refuses anything (law 10.5).
 */
import { describe, expect, it } from 'vitest';
import { migrationCorpus, migrationNames, migrationText } from './helpers/migrationCorpus';

const pick = (suffix: string): string => {
  const n = migrationNames()
    .filter((f) => f.endsWith(suffix))
    .at(-1);
  if (!n) throw new Error(`migration ${suffix} is missing`);
  return n;
};
const SCHEDULE = pick('_the_midway_schedule_follows_where_real_players_play.sql');
const SCORECARD = pick('_tournaments_nobody_real_enters_are_named_every_monday.sql');
const SHARED_START = "RAISE EXCEPTION 'MIDWAY_TWO_EVENTS_SHARE_A_START'";
const CALL = 'public.fn_sp_digest_tournament_scorecard(p_day)';
const code = (sql: string) => sql.replace(/--[^\n]*/g, '');

describe('the Midway schedule audit fixes stay fixed', () => {
  it('the schedule migration refuses two active events on one start', () => {
    expect(code(migrationText(SCHEDULE))).toContain(SHARED_START);
  });

  it('every later migration that redefines the Midway catalog runs the same check', () => {
    const blind = migrationCorpus()
      .filter((m) => m.name > SCHEDULE)
      .filter(
        (m) =>
          /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+public\.fn_ca_midway_weekly_catalog\s*\(/i.test(
            code(m.sql)
          ) && !code(m.sql).includes(SHARED_START)
      )
      .map((m) => m.name);
    expect(
      blind,
      'Copy the MIDWAY_TWO_EVENTS_SHARE_A_START check from ' + SCHEDULE + ' into its verify block.'
    ).toEqual([]);
  });

  it('the scorecard migration wires the Monday line into the daily email', () => {
    const sql = migrationText(SCORECARD);
    expect(sql).toContain('a := a || ' + CALL + ';');
    expect(sql).toContain("'tournaments_nobody_enters'");
  });

  it('no later migration rewrites the daily email without the scorecard, or drops it', () => {
    for (const m of migrationCorpus()) {
      if (m.name <= SCORECARD) continue;
      const sql = m.sql;
      if (
        /FUNCTION\s+public\.fn_sp_digest_attention\s*\(/i.test(sql) ||
        sql.includes("'public.fn_sp_digest_attention(date,jsonb)'")
      ) {
        expect(sql, m.name).toContain('fn_sp_digest_tournament_scorecard');
      }
      expect(sql, m.name).not.toMatch(/DROP\s+FUNCTION[^;]*fn_sp_digest_tournament_scorecard/i);
      expect(sql, m.name).not.toMatch(/DROP\s+FUNCTION[^;]*tournament_series_real_entries/i);
    }
  });

  it('the scorecard only reports: it moves no chips and changes no schedule', () => {
    const sql = code(migrationText(SCORECARD));
    const fn = sql.slice(sql.indexOf('FUNCTION public.fn_sp_digest_tournament_scorecard'));
    const body = fn.slice(0, fn.indexOf('GRANT EXECUTE'));
    expect(body).not.toMatch(/\b(INSERT|UPDATE|DELETE)\b/i);
    expect(body).not.toMatch(/fn_credit_and_log|fn_add_chips|chip_ledger/i);
  });
});
