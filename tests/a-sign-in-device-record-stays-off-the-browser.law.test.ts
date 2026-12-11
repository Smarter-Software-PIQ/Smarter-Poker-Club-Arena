/**
 * LAW: A SIGN-IN DEVICE RECORD STAYS OFF THE BROWSER (2026-12-11).
 *
 * 20261211200557 gives every account a record of the browsers it signs in
 * from (public.account_sign_in_devices) and an append-only audit of new-device
 * notices and Sign Out Everywhere (public.account_security_events), so World
 * Hub can tell a player when a new device signs in and let them sign every
 * session out. Both tables are owner-read-only to a signed-in player, nobody
 * in a browser can write either, the per-account device key (an HMAC of an
 * HttpOnly cookie) is never readable by the player's browser, and the four
 * functions run for the service role only: World Hub calls them after it has
 * verified the caller's own session, and passes that caller's id.
 *
 * These pins keep that true: the shape of the file stays, and no later
 * migration grants a browser role a write on either table, the device_key
 * column, or EXECUTE on one of the four functions.
 * Native proof: tests/sql/player-protection-2026-12-11/run.sh.
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const DIR = resolve(process.cwd(), 'supabase/migrations');
const FILE = '20261211200557_a_player_is_told_when_a_new_device_signs_in_and_can_sign_out.sql';
const ALL = readdirSync(DIR)
  .filter((f) => /^\d{14}_.*\.sql$/.test(f))
  .sort();
const read = (f: string) => readFileSync(resolve(DIR, f), 'utf8');
const code = (sql: string) => sql.replace(/--[^\n]*/g, '');
const SQL = code(read(FILE));
const TABLES = ['account_sign_in_devices', 'account_security_events'];
const FUNCTIONS = [
  'fn_account_sign_in_device_record',
  'fn_account_sign_in_device_notice_result',
  'fn_account_sign_out_everywhere_record',
  'fn_account_sign_in_devices_list',
];

describe('a sign-in device record stays off the browser (20261211200557)', () => {
  it('both tables have row-level security, owner-only reads and no browser write', () => {
    for (const t of TABLES) {
      expect(SQL).toContain(`ALTER TABLE public.${t} ENABLE ROW LEVEL SECURITY`);
      expect(SQL).toContain(
        `REVOKE ALL ON public.${t} FROM PUBLIC, anon, authenticated, service_role`
      );
      expect(SQL).toMatch(
        new RegExp(
          `CREATE POLICY \\w+ ON public\\.${t}\\s+FOR SELECT TO authenticated USING \\(user_id = \\(SELECT auth\\.uid\\(\\)\\)\\)`
        )
      );
    }
    // The player may read labels and times, never the device key.
    const grant = SQL.match(
      /GRANT SELECT \(([^)]*)\)\s+ON public\.account_sign_in_devices TO authenticated/
    );
    expect(grant).not.toBeNull();
    expect(grant![1]).not.toMatch(/device_key|last_session_id|user_id/);
    expect(SQL).not.toMatch(/GRANT[^;]*(INSERT|UPDATE|DELETE)[^;]*TO[^;]*(anon|authenticated)/i);
  });

  it('the audit is append-only and the service role may only read and add to it', () => {
    expect(SQL).toMatch(
      /BEFORE UPDATE OR DELETE ON public\.account_security_events\s+FOR EACH ROW EXECUTE FUNCTION public\.fn_ca_audit_append_only\(\)/
    );
    expect(SQL).toMatch(
      /BEFORE TRUNCATE ON public\.account_security_events\s+FOR EACH STATEMENT EXECUTE FUNCTION public\.fn_ca_audit_append_only\(\)/
    );
    expect(SQL).toContain('GRANT SELECT, INSERT ON public.account_security_events TO service_role');
  });

  it('every function is an owner-rights function with a pinned path, for the service role only, and probed', () => {
    for (const f of FUNCTIONS) {
      const body = SQL.slice(SQL.indexOf(`CREATE OR REPLACE FUNCTION public.${f}(`));
      const head = body.slice(0, body.indexOf('$function$'));
      expect(head).toMatch(/SECURITY DEFINER/);
      expect(head).toMatch(/SET search_path TO 'pg_catalog', 'public'/);
      expect(SQL).toMatch(
        new RegExp(
          `REVOKE ALL ON FUNCTION public\\.${f}\\([^)]*\\) FROM PUBLIC, anon, authenticated;`
        )
      );
      expect(SQL).toMatch(
        new RegExp(`GRANT EXECUTE ON FUNCTION public\\.${f}\\([^)]*\\) TO service_role;`)
      );
      expect(read(FILE)).toContain(`-- @probe-for: public.${f}`);
    }
  });

  it('nothing in it locks a live table: no foreign key, a lock timeout and a statement budget', () => {
    expect(SQL).not.toMatch(/\bREFERENCES\b/i);
    expect(SQL).toMatch(/SET LOCAL lock_timeout = '2s'/);
    expect(SQL).toMatch(/SET LOCAL statement_timeout = '10s'/);
  });

  it('no later migration opens a table, the device key or a function to a browser', () => {
    const offenders: string[] = [];
    for (const f of ALL.filter((x) => x > FILE)) {
      const s = code(read(f));
      for (const t of TABLES) {
        if (
          new RegExp(
            `grant[^;]*(insert|update|delete|truncate|all)[^;]*on\\s+(table\\s+)?(public\\.)?${t}\\b[^;]*to[^;]*(anon|authenticated|public)`,
            'i'
          ).test(s)
        )
          offenders.push(`${f}: browser write on ${t}`);
        if (
          new RegExp(
            `(disable|no force) row level security[^;]*|alter table (public\\.)?${t} disable`,
            'i'
          ).test(s) &&
          s.includes(t)
        )
          offenders.push(`${f}: row security off on ${t}`);
      }
      if (/grant[^;]*device_key[^;]*to[^;]*(anon|authenticated|public)/i.test(s))
        offenders.push(`${f}: device_key to a browser`);
      for (const fn of FUNCTIONS) {
        if (
          new RegExp(
            `grant\\s+execute\\s+on\\s+function\\s+(public\\.)?${fn}\\b[^;]*to[^;]*(anon|authenticated|public)`,
            'i'
          ).test(s)
        )
          offenders.push(`${f}: ${fn} to a browser`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('the native proof exists and installs this file', () => {
    const run = readFileSync(
      resolve(process.cwd(), 'tests/sql/player-protection-2026-12-11/run.sh'),
      'utf8'
    );
    expect(run).toContain(FILE);
  });
});
