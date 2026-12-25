/**
 * LAW: THE SENSITIVE-ACTION AUDIT TABLES ARE APPEND-ONLY (2026-12-10).
 *
 * Role changes, rake and club settings, platform admin actions, Commander staff
 * changes (PIN resets included) and moderation are recorded in ten tables that,
 * until 20261211030041, any service-role caller could rewrite and two of which
 * every signed-in browser could UPDATE and DELETE. The migration puts
 * fn_ca_audit_append_only() in front of UPDATE, DELETE and TRUNCATE on all ten.
 * Only a foreign-key cascade and a named erasure (fn_delete_user_gdpr,
 * cleanup_reserved_certification_account, fn_sweep_test_account, each logged
 * to ca_audit_erasure_log) pass.
 *
 * These pins keep that true: the ten tables stay listed, no later migration
 * drops the trigger or grants UPDATE/DELETE/TRUNCATE on one of them to a
 * browser role, and no later migration sets app.audit_erasure outside the
 * three erasers.
 * Native proof: tests/sql/staff-second-factor-2026-12-10/run.sh.
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const DIR = resolve(process.cwd(), 'supabase/migrations');
const FILE = '20261211030041_sensitive_action_audit_tables_are_append_only.sql';
const ALL = readdirSync(DIR)
  .filter((f) => /^\d{14}_.*\.sql$/.test(f))
  .sort();
const read = (f: string) => readFileSync(resolve(DIR, f), 'utf8');
const code = (sql: string) => sql.replace(/--[^\n]*/g, '');
const SQL = read(FILE);

const TABLES = [
  'audit_trail', 'admin_audit_log', 'role_changes', 'club_arena_audit_logs',
  'commander_audit_logs', 'commander_activity_log', 'commander_home_audit_log',
  'live_ban_audit', 'rake_rate_audit', 'commission_rate_audit',
];
const ERASERS = ['fn_delete_user_gdpr', 'cleanup_reserved_certification_account', 'fn_sweep_test_account'];

describe('sensitive-action audit tables are append-only (20261211030041)', () => {
  it('guards all ten tables against UPDATE, DELETE and TRUNCATE', () => {
    for (const t of TABLES) expect(SQL).toContain(`'${t}'`);
    expect(SQL).toMatch(/BEFORE UPDATE OR DELETE ON public\.%I/);
    expect(SQL).toMatch(/BEFORE TRUNCATE ON public\.%I/);
    expect(SQL).toMatch(/REVOKE UPDATE, DELETE, TRUNCATE ON public\.%I FROM anon, authenticated/);
    expect(SQL).toMatch(/USING ERRCODE = 'P0403'/);
  });

  it('only a cascade or a named, logged erasure passes', () => {
    const fn = code(SQL.slice(SQL.indexOf('FUNCTION public.fn_ca_audit_append_only()')));
    expect(fn).toMatch(/pg_trigger_depth\(\) > 1/);
    expect(fn).toMatch(/INSERT INTO public\.ca_audit_erasure_log/);
    for (const e of ERASERS) expect(SQL).toContain(`'${e}'`);
  });

  it('the club settings trigger watches bbj_enabled', () => {
    expect(SQL).toContain("'bbj_enabled'',''bbj_rake_enabled'',''spins_enabled'''");
  });

  it('no later migration drops the guard, re-grants a browser, or names a new erasure', () => {
    const offenders: string[] = [];
    for (const f of ALL.filter((x) => x > FILE)) {
      const s = code(read(f));
      if (/drop\s+trigger[^;]*zz_ca_audit_(append_only|no_truncate)/i.test(s)) offenders.push(`${f}: drops the guard`);
      for (const t of TABLES) {
        const re = new RegExp(`grant[^;]*(update|delete|truncate)[^;]*on\\s+(table\\s+)?(public\\.)?${t}\\b[^;]*to[^;]*(anon|authenticated)`, 'i');
        if (re.test(s)) offenders.push(`${f}: grants a browser write on ${t}`);
      }
      const named = [...s.matchAll(/set_config\(\s*'app\.audit_erasure'\s*,\s*'([a-z_0-9]+)'/gi)].map((m) => m[1]);
      for (const n of named) if (!ERASERS.includes(n)) offenders.push(`${f}: new erasure ${n}`);
    }
    expect(offenders).toEqual([]);
  });

  it('the native proof exists and installs this file', () => {
    const run = readFileSync(resolve(process.cwd(), 'tests/sql/staff-second-factor-2026-12-10/run.sh'), 'utf8');
    expect(run).toContain(FILE);
  });
});
