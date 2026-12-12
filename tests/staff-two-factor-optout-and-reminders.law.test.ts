/**
 * LAW: STAFF TWO-FACTOR PROMPT OPT-OUT IS ACCOUNT-SCOPED AND OWNER REMINDERS
 * ARE RATE-LIMITED, OWNER-ONLY, LIVE-SESSION-GATED AND NEVER EXPOSE STAFF
 * IDENTITIES (2026-12-12, security wave 2b).
 *
 * Migration 20261212164022 adds:
 *   1. public.staff_second_factor_prompt_optout + fn_ca_decline_staff_second_factor_prompt()
 *      so clicking "No" stops the prompt across every device/browser/origin,
 *      read by fn_ca_my_second_factor_status();
 *   2. public.club_staff_two_factor_reminder_log +
 *      fn_ca_remind_unenrolled_club_staff_two_factor(club_id) so a club owner
 *      can remind unenrolled staff (once per 24h) via in-app notifications
 *      without ever exposing which staff member is unenrolled.
 *
 * Native proof: tests/sql/staff-second-factor-optout-and-reminders-2026-12-12/run.sh.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { sliceBetween } from './helpers/sourceWindow';

const DIR = resolve(process.cwd(), 'supabase/migrations');
const FILE = '20261212164022_staff_two_factor_prompt_optout_and_club_reminders.sql';
const SQL = readFileSync(resolve(DIR, FILE), 'utf8');
const fn = (name: string) =>
  sliceBetween(SQL, `FUNCTION public.${name}(`, `REVOKE ALL ON FUNCTION public.${name}(`);

describe('staff two-factor cross-device opt-out and owner reminders (20261212164022)', () => {
  it('closes both new tables to browsers and adds no FK onto hot tables', () => {
    for (const table of [
      'staff_second_factor_prompt_optout',
      'club_staff_two_factor_reminder_log',
    ]) {
      const def = sliceBetween(SQL, `CREATE TABLE IF NOT EXISTS public.${table}`, ');');
      expect(def).not.toMatch(/REFERENCES/i);
      expect(SQL).toContain(`ALTER TABLE public.${table} ENABLE ROW LEVEL SECURITY;`);
      expect(SQL).toContain(
        `REVOKE ALL ON public.${table} FROM PUBLIC, anon, authenticated, service_role;`
      );
      expect(SQL).not.toMatch(new RegExp(`GRANT[^;]*ON public\\.${table} TO[^;]*authenticated`));
    }
  });

  it('decline RPC gates on live session + auth.uid() and writes only the caller row', () => {
    const body = fn('fn_ca_decline_staff_second_factor_prompt');
    expect(body).toContain('IF NOT public.fn_caller_session_is_live() THEN');
    expect(body).toMatch(/ERRCODE = '28000'/);
    expect(body).toContain('v_uid := auth.uid();');
    expect(body).toContain('INSERT INTO public.staff_second_factor_prompt_optout');
    expect(SQL).toContain(
      'GRANT EXECUTE ON FUNCTION public.fn_ca_decline_staff_second_factor_prompt() TO authenticated, service_role;'
    );
  });

  it('status read keeps every existing key, adds prompt_declined, and suppresses prompt_enrollment once declined', () => {
    const body = fn('fn_ca_my_second_factor_status');
    expect(body).toContain('staff_second_factor_prompt_optout');
    expect(body).toContain("'prompt_declined'");
    expect(body).toMatch(
      /'prompt_enrollment',\s*cardinality\(v_scopes\)\s*>\s*0\s+AND\s+NOT\s+v_verified\s+AND\s+NOT\s+COALESCE\(v_declined,\s*false\)/
    );
  });

  it('owner reminder RPC gates on live session + club owner, serializes 24h cooldown, audits, and returns counts only', () => {
    const body = fn('fn_ca_remind_unenrolled_club_staff_two_factor');
    const live = body.indexOf('fn_caller_session_is_live()');
    const owner = body.indexOf('fn_ca_caller_owns_club(p_club_id)');
    const lock = body.indexOf('pg_advisory_xact_lock');
    const cooldown = body.indexOf('REMINDER_COOLDOWN');
    const insertNotif = body.indexOf('INSERT INTO public.notifications');
    const audit = body.indexOf('INSERT INTO public.audit_trail');
    expect(live).toBeGreaterThan(0);
    expect(owner).toBeGreaterThan(live);
    expect(lock).toBeGreaterThan(owner);
    expect(cooldown).toBeGreaterThan(lock);
    expect(insertNotif).toBeGreaterThan(cooldown);
    expect(audit).toBeGreaterThan(insertNotif);
    expect(body).toMatch(/ERRCODE = '28000'/);
    expect(body).toMatch(/ERRCODE = '42501'/);
    expect(body).toMatch(/interval '24 hours'/);
    expect(body).toContain("'remind_staff_two_factor'");
    // Response payloads return counts/timestamps only, never staff names or ids.
    const ret = sliceBetween(
      body,
      "RETURN jsonb_build_object(\n    'reminded_count', v_reminded",
      ');'
    );
    expect(ret).not.toMatch(/user_id|display_name|username|email|targets/);
  });

  it('native PostgreSQL proof exists and exercises this exact migration', () => {
    const run = readFileSync(
      resolve(
        process.cwd(),
        'tests/sql/staff-second-factor-optout-and-reminders-2026-12-12/run.sh'
      ),
      'utf8'
    );
    expect(run).toContain(FILE);
    expect(run).toContain('REMINDER_COOLDOWN');
    expect(run).toContain('prompt_declined');
  });
});
