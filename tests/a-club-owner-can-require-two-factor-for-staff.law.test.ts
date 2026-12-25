/**
 * LAW: A CLUB OWNER CAN SEE HOW MANY OF THE CLUB'S STAFF HAVE TWO-FACTOR AND
 * REQUIRE IT FOR THEM ONCE EVERY ONE OF THEM HAS IT (2026-12-11, wave 2).
 *
 * Migration 20261211234043 adds public.club_staff_second_factor_rule, an
 * owner-only counts read (fn_ca_club_staff_second_factor_readiness), the
 * owner's switch (fn_ca_set_club_staff_second_factor_rule) and teaches the
 * staff-door guard's question (fn_ca_second_factor_required) to honour the
 * per-club rule beside the global policy rows of 20261211030036.
 *
 * These pins keep that true:
 *   1. the readiness read answers the club owner only and returns counts,
 *      never a name or an id;
 *   2. the switch is owner only, needs aal2 (P0428), and refuses ON with the
 *      count until every owner, co-owner and admin is enrolled; it audits;
 *   3. the internal counts, the owner check and the rule table are closed to
 *      browsers; the table has no foreign key onto the hot clubs table;
 *   4. the guard's question keeps the global policy rows AND adds the club
 *      rule; no later migration drops the club rule from it;
 *   5. the native proof exists and installs this file after the gate.
 * Native proof: tests/sql/club-staff-second-factor-rule-2026-12-11/run.sh.
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { sliceBetween } from './helpers/sourceWindow';

const DIR = resolve(process.cwd(), 'supabase/migrations');
const FILE = '20261211234043_a_club_owner_can_require_two_factor_for_the_club_s_staff.sql';
const ALL = readdirSync(DIR)
  .filter((f) => /^\d{14}_.*\.sql$/.test(f))
  .sort();
const read = (f: string) => readFileSync(resolve(DIR, f), 'utf8');
const SQL = read(FILE);
const fn = (name: string) =>
  sliceBetween(SQL, `FUNCTION public.${name}(`, `REVOKE ALL ON FUNCTION public.${name}(`);

describe('a club owner can require two-factor for the club staff (20261211234043)', () => {
  it('readiness answers the owner only, with counts and no names', () => {
    const body = fn('fn_ca_club_staff_second_factor_readiness');
    expect(body).toMatch(
      /IF NOT public\.fn_ca_caller_owns_club\(p_club_id\) THEN\s+RAISE EXCEPTION 'NOT_CLUB_OWNER/
    );
    expect(body).toMatch(/ERRCODE = '42501'/);
    const built = sliceBetween(body, 'RETURN jsonb_build_object(', ');');
    const keys = [...built.matchAll(/'([a-z_]+)', /g)].map((m) => m[1]).sort();
    expect(keys).toEqual(['enforce', 'ready', 'staff_enrolled', 'staff_total']);
    expect(body).not.toMatch(/user_id|display_name|username|email/);
    expect(SQL).toMatch(
      /GRANT EXECUTE ON FUNCTION public\.fn_ca_club_staff_second_factor_readiness\(uuid\) TO authenticated, service_role;/
    );
  });

  it('the counts are owners, co-owners and admins of THIS club, enrolled = a verified factor', () => {
    const body = fn('fn_ca_club_staff_second_factor_counts');
    expect(body).toMatch(/c\.owner_id AS user_id FROM public\.clubs c WHERE c\.id = \$1/);
    expect(body).toMatch(/cm\.club_id = \$1/);
    expect(body).toMatch(/cm\.role::text IN \(''owner'', ''co_owner'', ''admin''\)/);
    expect(body).toMatch(/to_regclass\('auth\.mfa_factors'\)/);
    expect(body).toMatch(
      /f\.status::text = %L\)\)\)::integer\s+FROM staff', v_factors, 'verified'\)/
    );
  });

  it('the switch is owner only, needs aal2, refuses ON with the count until all staff are enrolled, and audits', () => {
    const body = fn('fn_ca_set_club_staff_second_factor_rule');
    const owner = body.indexOf('fn_ca_caller_owns_club(p_club_id)');
    const aal = body.indexOf('NOT public.fn_caller_has_aal2()');
    const count = body.indexOf('STAFF_NOT_ALL_ENROLLED');
    const write = body.indexOf('INSERT INTO public.club_staff_second_factor_rule');
    expect(owner).toBeGreaterThan(0);
    expect(aal).toBeGreaterThan(owner);
    expect(count).toBeGreaterThan(aal);
    expect(write).toBeGreaterThan(count);
    expect(body).toMatch(/ERRCODE = 'P0428'/);
    expect(body).toMatch(/IF p_enforce AND \(v_total = 0 OR v_enrol < v_total\) THEN/);
    expect(body).toMatch(/STAFF_NOT_ALL_ENROLLED: % Of % Staff Have Two-Factor/);
    expect(body).toMatch(/INSERT INTO public\.audit_trail/);
    expect(body).toMatch(/'staff_second_factor_required'/);
  });

  it('internals and the table are closed to browsers; no foreign key onto clubs', () => {
    expect(SQL).toMatch(
      /REVOKE ALL ON public\.club_staff_second_factor_rule FROM PUBLIC, anon, authenticated, service_role;/
    );
    expect(SQL).not.toMatch(
      /GRANT[^;]*ON public\.club_staff_second_factor_rule TO[^;]*authenticated/
    );
    expect(SQL).toMatch(
      /REVOKE ALL ON FUNCTION public\.fn_ca_club_staff_second_factor_counts\(uuid\) FROM PUBLIC, anon, authenticated;/
    );
    expect(SQL).toMatch(
      /REVOKE ALL ON FUNCTION public\.fn_ca_caller_owns_club\(uuid\) FROM PUBLIC, anon, authenticated;/
    );
    const table = sliceBetween(
      SQL,
      'CREATE TABLE IF NOT EXISTS public.club_staff_second_factor_rule',
      ');'
    );
    expect(table).not.toMatch(/REFERENCES/i);
  });

  it('the guard question keeps the global rows and adds the club rule', () => {
    const body = fn('fn_ca_second_factor_required');
    expect(body).toMatch(
      /FROM public\.staff_second_factor_policy p\s+WHERE p\.enforce\s+AND p\.scope = ANY \(public\.fn_ca_caller_staff_scopes\(\)\)/
    );
    expect(body).toMatch(/FROM public\.club_staff_second_factor_rule r\s+WHERE r\.enforce/);
    expect(body).toMatch(
      /IF COALESCE\(auth\.role\(\), 'service_role'\) = 'service_role' OR auth\.uid\(\) IS NULL THEN\s+RETURN false;/
    );
  });

  it('no later migration redefines the guard question without the club rule', () => {
    const offenders = ALL.filter((f) => f > FILE).filter((f) => {
      const s = read(f);
      return (
        /create\s+(or\s+replace\s+)?function\s+(public\.)?fn_ca_second_factor_required\s*\(/i.test(
          s
        ) && !s.includes('club_staff_second_factor_rule')
      );
    });
    expect(offenders).toEqual([]);
  });

  it('the native proof exists and installs this file after the gate', () => {
    const run = readFileSync(
      resolve(process.cwd(), 'tests/sql/club-staff-second-factor-rule-2026-12-11/run.sh'),
      'utf8'
    );
    expect(run).toContain(FILE);
    expect(run).toContain('20261211030036_staff_second_factor_policy_and_gate.sql');
    expect(run).toMatch(/STAFF_NOT_ALL_ENROLLED: 2 Of 3/);
  });
});
