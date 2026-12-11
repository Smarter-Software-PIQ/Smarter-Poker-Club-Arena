/**
 * LAW: A STAFF ACTION THAT MOVES CHIPS, CHANGES A ROLE OR SETS RAKE/PAYOUT
 * TERMS ASKS FOR THE SECOND FACTOR WHEN ITS POLICY ROW SAYS SO (2026-12-10).
 *
 * Migration 20261211030036 adds public.staff_second_factor_policy (one row per
 * surface and role), public.fn_caller_has_aal2() (engine and service_role
 * always pass, otherwise the signed JWT must say aal2) and makes the first
 * statement of nine club-staff doors PERFORM public.fn_ca_require_second_factor().
 * The Club Arena rows are installed OFF: no club owner, co-owner or admin has an
 * aal2 factor and Club Arena has no TOTP enrolment screen yet, so ON would lock
 * every one of them out. The World Hub platform-admin row is installed ON (its
 * own text-code proof is the factor there).
 *
 * These pins keep that true:
 *   1. the migration lists exactly the nine doors and places the guard first;
 *   2. the rows and their defaults are as stated; nothing in a browser can read
 *      or change the policy table;
 *   3. no later migration redefines a door without the guard;
 *   4. the native proof exists and installs this file.
 * Native proof: tests/sql/staff-second-factor-2026-12-10/run.sh (PostgreSQL 16).
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { sliceBetween } from './helpers/sourceWindow';

const DIR = resolve(process.cwd(), 'supabase/migrations');
const FILE = '20261211030036_staff_second_factor_policy_and_gate.sql';
const ALL = readdirSync(DIR)
  .filter((f) => /^\d{14}_.*\.sql$/.test(f))
  .sort();
const read = (f: string) => readFileSync(resolve(DIR, f), 'utf8');
const SQL = read(FILE);

const DOORS = [
  'fn_admin_remove_player_chips(uuid,uuid,numeric,text,uuid)',
  'fn_admin_update_agent(uuid,text,text,numeric,numeric,numeric,uuid,text,boolean)',
  'fn_agent_set_player_rakeback(uuid,numeric)',
  'fn_club_bank_reverse(uuid,text,uuid)',
  'fn_club_bank_send(uuid,uuid,numeric,text,text,uuid)',
  'fn_club_set_member_role(uuid,uuid,text,uuid,numeric,numeric,boolean,numeric)',
  'fn_owner_wallet_claim_back(uuid,uuid,numeric,text,text,text,uuid,uuid,uuid)',
  'promote_member(uuid,uuid,text,uuid)',
  'transfer_club_ownership(uuid,uuid)',
];
const NAMES = DOORS.map((d) => d.slice(0, d.indexOf('(')));

/** Door names a migration redefines (CREATE OR REPLACE) without the guard. */
function unguarded(sql: string): string[] {
  const out: string[] = [];
  const re = /create\s+(?:or\s+replace\s+)?function\s+(?:public\.)?([a-z_0-9]+)\s*\(/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(sql))) {
    const name = m[1].toLowerCase();
    if (!NAMES.includes(name)) continue;
    const rest = sql.slice(m.index);
    const end = rest.search(/\$function\$\s*;/);
    const body = end > 0 ? rest.slice(0, end) : rest;
    if (!body.includes('PERFORM public.fn_ca_require_second_factor();')) out.push(name);
  }
  return out;
}

describe('staff actions ask for the second factor (20261211030036)', () => {
  it('lists exactly the nine doors', () => {
    const listed = [...SQL.matchAll(/\('public\.([a-z_0-9]+\([^)]*\))'\)/g)].map((m) => m[1]).sort();
    expect(listed).toEqual([...DOORS].sort());
  });

  it('places one guard statement right after the top-level BEGIN, and proves it', () => {
    expect(SQL).toContain("PERFORM public.fn_ca_require_second_factor();");
    expect(SQL).toContain("v_at := v_head + length(v_prefix) + length('BEGIN');");
    expect(SQL).toMatch(/changed owner, ACL, security or settings/);
    expect(SQL).toMatch(/cannot place the guard in %/);
  });

  it('the engine and service_role always pass; a browser passes only with aal2', () => {
    const aal = sliceBetween(SQL, 'FUNCTION public.fn_caller_has_aal2()', 'REVOKE ALL ON FUNCTION public.fn_caller_has_aal2()');
    expect(aal).toMatch(/IF COALESCE\(auth\.role\(\), 'service_role'\) = 'service_role' THEN\s+RETURN true;/);
    expect(aal).toMatch(/v_claims ->> 'aal', ''\) = 'aal2'/);
    expect(SQL).toMatch(/USING ERRCODE = 'P0428'/);
  });

  it('installs the Club Arena rows OFF and the World Hub platform-admin row ON', () => {
    expect(SQL).toMatch(/\('wh_platform_admin', true,/);
    for (const s of ['ca_platform_admin', 'ca_club_owner', 'ca_club_co_owner', 'ca_club_admin', 'commander_owner', 'commander_manager']) {
      expect(SQL).toMatch(new RegExp(`\\('${s}',\\s+false,`));
    }
    expect(SQL).toMatch(/ON CONFLICT \(scope\) DO NOTHING/);
  });

  it('nothing in a browser can read or change the policy table', () => {
    expect(SQL).toMatch(/REVOKE ALL ON public\.staff_second_factor_policy FROM PUBLIC, anon, authenticated, service_role;/);
    expect(SQL).not.toMatch(/GRANT[^;]*ON public\.staff_second_factor_policy TO[^;]*authenticated/);
  });

  it('a redefinition without the guard is caught', () => {
    const dropped = 'CREATE OR REPLACE FUNCTION public.promote_member(a uuid) RETURNS void AS $function$ BEGIN END; $function$;';
    expect(unguarded(dropped)).toEqual(['promote_member']);
  });

  it('no later migration redefines a door without the guard', () => {
    const offenders: string[] = [];
    for (const f of ALL.filter((x) => x > FILE)) {
      for (const name of unguarded(read(f))) offenders.push(`${f}: ${name}`);
    }
    expect(offenders).toEqual([]);
  });

  it('the cashier contract hashes the four pinned doors with exactly this guard removed', () => {
    const contract = readFileSync(resolve(process.cwd(), 'scripts/verification-harness/cashier-release-contract.sql'), 'utf8');
    const guard = sliceBetween(SQL, 'c_guard  constant text := ', ';\n  r ').replace(/^.*?:= /, '');
    const pinnedGuard = sliceBetween(contract, 'c_staff_2fa_guard constant text := ', ';\n').replace(/^.*?:= /, '');
    expect(pinnedGuard.replace(/\s+/g, ' ')).toBe(guard.replace(/\s+/g, ' '));
    expect(contract).toMatch(/^\s*WHERE version = '20261211030036'\s*$/m);
    expect(contract).toMatch(/v_def := replace\(pg_get_functiondef\(v_oid\), c_staff_2fa_guard, ''\);/);
    expect(contract).toMatch(/replace\(pg_get_functiondef\(v_oid\), c_staff_2fa_guard, ''\)/);
  });

  it('the native proof exists and installs this file', () => {
    const run = readFileSync(resolve(process.cwd(), 'tests/sql/staff-second-factor-2026-12-10/run.sh'), 'utf8');
    expect(run).toContain(FILE);
  });
});
