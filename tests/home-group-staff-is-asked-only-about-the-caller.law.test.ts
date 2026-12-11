/**
 * LAW: HOME GROUP STAFF IS ASKED ONLY ABOUT THE CALLER (2026-12-10)
 *
 * public.fn_home_is_group_staff(p_caller, p_group_id) takes a caller argument.
 * Its body has ignored that argument for browser roles since 2026-08-31, but
 * it stayed an anon- and authenticated-callable SECURITY DEFINER, kept honest
 * only by one branch inside it. It could not just be revoked because 15
 * row-level policies on 9 tables and the security_invoker view
 * home_game_members call it, and a policy runs as the querying role.
 *
 * 20261211034150 adds fn_home_caller_is_group_staff(p_group_id), which has no
 * caller argument and asks about auth.uid() only, points every policy and the
 * view at it, and revokes the two-argument helper from PUBLIC, anon and
 * authenticated (service_role keeps it; the postgres-owned definers that call
 * it are unaffected).
 *
 * THE PINS
 *   1. the migration repoints all 15 policies and the view, pins each
 *      policy's pre-image, and refuses to commit if any policy or view still
 *      names fn_home_is_group_staff or a browser role can still execute it;
 *   2. the wrapper derives the caller from auth.uid() and takes no caller
 *      argument; it is granted to anon/authenticated but not PUBLIC;
 *   3. no later migration grants fn_home_is_group_staff back to a browser
 *      role, or writes a policy or view that calls it.
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const DIR = resolve(__dirname, '../supabase/migrations');
const FILE = '20261211034150_home_group_staff_policies_ask_only_about_the_caller.sql';
const SQL = readFileSync(resolve(DIR, FILE), 'utf8');
const LATER = readdirSync(DIR).filter((f) => f.endsWith('.sql') && f > FILE).sort();

describe('home group staff is asked only about the caller', () => {
  it('1. every policy and the view move to the caller-only helper', () => {
    const alters = SQL.match(/^ALTER POLICY \w+ ON public\.\w+$/gm) ?? [];
    expect(alters).toHaveLength(15);
    const tables = new Set(alters.map((a) => a.split(' ON ')[1]));
    expect(tables.size).toBe(9);
    const body = SQL.slice(SQL.indexOf('\nALTER POLICY home_'), SQL.indexOf('REVOKE EXECUTE ON FUNCTION public.fn_home_is_group_staff'));
    expect(body).not.toMatch(/fn_home_is_group_staff\(/);
    expect((body.match(/fn_home_caller_is_group_staff\(/g) ?? []).length).toBeGreaterThanOrEqual(17);
    expect(body).toMatch(/CREATE OR REPLACE VIEW public\.home_game_members\s+WITH \(security_invoker = true\)/);
    expect((SQL.match(/\('public\.\w+', '\w+', '[0-9a-f]{32}'\)/g) ?? []).length).toBe(15);
    expect(SQL).toMatch(/RAISE EXCEPTION 'a policy still calls fn_home_is_group_staff'/);
    expect(SQL).toMatch(/RAISE EXCEPTION 'a view still calls fn_home_is_group_staff'/);
    expect(SQL).toMatch(/REVOKE EXECUTE ON FUNCTION public\.fn_home_is_group_staff\(uuid, uuid\) FROM PUBLIC, anon, authenticated;/);
  });

  it('2. the wrapper has no caller argument and asks about auth.uid()', () => {
    expect(SQL).toMatch(/CREATE OR REPLACE FUNCTION public\.fn_home_caller_is_group_staff\(p_group_id uuid\)/);
    expect(SQL).toMatch(/v_caller uuid := \(SELECT auth\.uid\(\)\);/);
    expect(SQL).toMatch(/RETURN public\.fn_home_is_group_staff\(v_caller, p_group_id\);/);
    expect(SQL).toMatch(/REVOKE ALL ON FUNCTION public\.fn_home_caller_is_group_staff\(uuid\) FROM PUBLIC, anon;/);
  });

  it('3. no later migration reopens the two-argument helper', () => {
    for (const f of LATER) {
      const sql = readFileSync(resolve(DIR, f), 'utf8');
      expect(sql, f).not.toMatch(/GRANT[^;]*fn_home_is_group_staff[^;]*TO[^;]*\b(anon|authenticated|PUBLIC)\b/i);
      expect(sql, f).not.toMatch(/(CREATE|ALTER) POLICY[^;]*fn_home_is_group_staff\(/i);
      expect(sql, f).not.toMatch(/CREATE (OR REPLACE )?VIEW[^;]*fn_home_is_group_staff\(/i);
    }
  });
});
