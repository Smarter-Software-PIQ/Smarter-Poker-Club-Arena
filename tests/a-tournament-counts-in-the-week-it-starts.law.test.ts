/**
 * A TOURNAMENT COUNTS IN THE WEEK IT STARTS (owner, 2026-11-14, binding):
 * "ANY TOURNAMENT, SPIN, SIT N GO OR SATELLITE GAME THAT STARTS BEFORE THE CUT
 * OFF MUST BE INCLUDED IN THE WEEK IT STARTED IN."
 *
 * The behaviour is proved on real PostgreSQL by
 * scripts/ci/test-a-tournament-counts-in-the-week-it-starts.py, which CI runs.
 * This file keeps the rule in whichever migration last defines each function
 * that carries it: a later rewrite from an older body would silently put an
 * event back in the week it ends.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const DIR = join(process.cwd(), 'supabase', 'migrations');
const RULE = readdirSync(DIR).find((f) => f.endsWith('_count_in_the_week_it_starts.sql')) as string;
const sql = readFileSync(join(DIR, RULE), 'utf8');
const later = readdirSync(DIR).filter((f) => f.endsWith('.sql') && f > RULE);

const CARRIERS: Array<[string, RegExp]> = [
  ['fn_settle_tournament_rake', /tournament_fee_earned_instant/],
  ['fn_recognize_accounting_tournament_fees', /fn_accounting_tournament_start_week_instant/],
  ['fn_accounting_union_earned_plan_window', /fn_accounting_tournament_charged_before_settled/],
  ['fn_accounting_union_earned_plan_sets', /fn_accounting_tournament_charged_before_settled/],
  ['fn_accounting_union_earned_plan_v3', /fn_accounting_tournament_charged_before_settled/],
  ['fn_accounting_tournament_week_quality', /fn_accounting_tournament_start_week_instant/],
  ['weekly_closed_week_cash_settled', /closed_week_events_running/],
  ['weekly_pnl_precertify', /closed_week_events_running/],
  ['fn_union_rake_ledger_totals', /26 hours/],
  ['fn_union_rake_ledger_checkpoint_verify', /26 hours/],
  ['fn_union_pnl_boundary', /start_week_remaining_result/],
];

describe('a tournament counts in the week it starts', () => {
  it.each(CARRIERS)('%s still carries the rule where it is last defined', (name, mark) => {
    expect(sql).toContain(`${name}(`);
    expect(sql).toMatch(mark);
    for (const file of later) {
      const text = readFileSync(join(DIR, file), 'utf8');
      const at = text.search(new RegExp(`CREATE OR REPLACE FUNCTION\\s+\\w+\\.${name}\\(`, 'i'));
      if (at >= 0)
        expect(text.slice(at), `${file} redefines ${name} without the rule`).toMatch(mark);
    }
  });

  it('changes no week that closed before the rule began, and cannot begin late', () => {
    const start = "'2027-01-04 08:00:00+00'::timestamptz";
    expect(sql).toContain(`w.cutoff >= ${start}`);
    expect(sql).toContain(`IF p_at>=${start} THEN`);
    expect(sql).toContain('WEEK_IT_STARTS_CHANGEOVER_PASSED');
  });

  it("takes the cash batch's locks in the cash batch's order, and queues for the week", () => {
    const at = sql.indexOf('CREATE FUNCTION smarter_private.tournament_fee_earned_instant(');
    const body = sql.slice(at, sql.indexOf('$function$;', at));
    const clubs = body.indexOf("'agent-commission:'");
    const players = body.indexOf('FROM public.profiles');
    const week = body.indexOf("'union-accounting:'");
    expect(clubs).toBeGreaterThan(0);
    expect(players).toBeGreaterThan(clubs);
    expect(week).toBeGreaterThan(players);
    expect(body).not.toMatch(/pg_try_advisory|pg_sleep/);
    expect(body).toMatch(
      /EXCEPTION WHEN lock_not_available OR deadlock_detected THEN\s+RETURN v_now/
    );
  });

  it("never lets a stuck event hold the union's books once the payout is booked", () => {
    expect(sql).toContain("clock_timestamp()<sw_booked+interval '3 minutes'");
  });

  it('never dates back the chip journal, and never reads who is a Horse', () => {
    const code = sql.replace(/^\s*--.*$/gm, '');
    expect(code).not.toMatch(/INSERT INTO public\.chip_ledger/i);
    expect(code).not.toMatch(/is_horse/i);
  });

  it('is proved on PostgreSQL in CI', () => {
    const ci = readFileSync(join(process.cwd(), '.github/workflows/ci.yml'), 'utf8');
    expect(ci).toContain('scripts/ci/test-a-tournament-counts-in-the-week-it-starts.py');
  });
});
