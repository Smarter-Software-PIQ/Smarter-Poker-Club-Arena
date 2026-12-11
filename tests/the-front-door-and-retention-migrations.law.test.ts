/**
 * LAW: THE FRONT DOOR AND THE RETENTION SWEEP (security swarm, 2026-12-11)
 *
 * 20261211213330 adds compact CSP violation samples, a signup front-door pass
 * and Supabase Auth's before-user-created hook; 20261211213411 adds the
 * hourly retention sweep for raw addresses, user agents and disposable logs.
 * Behaviour was proven on a local Postgres 17 copy of the shapes
 * (scripts/dev/prove-front-door-and-retention.sh); this law pins the
 * properties a later edit could quietly undo:
 *
 *   - the hook FAILS OPEN on its own error and starts in 'observe';
 *   - only supabase_auth_admin may run the hook, only service_role the two
 *     World Hub RPCs, and nobody but the owner the sweep;
 *   - the CSP sample refuses query strings and raw addresses;
 *   - the sweep never deletes a money, ledger, rake or hand row, keeps
 *     rake_attributions audit rows, and changes append-only audit tables only
 *     through their erasure path;
 *   - the sweep is scheduled outside the :50-:03 break window and says why.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const DIR = join(__dirname, '..', 'supabase', 'migrations');
const FRONT = readFileSync(
  join(DIR, '20261211213330_front_door_csp_violation_samples_and_signup_pass_hook.sql'),
  'utf8'
);
const SWEEP = readFileSync(
  join(DIR, '20261211213411_retention_limits_for_addresses_and_logs.sql'),
  'utf8'
);
const code = (sql: string) => sql.replace(/--.*$/gm, '');

describe('the before-user-created hook', () => {
  it('fails open on its own error and starts in observe', () => {
    const hook = code(FRONT).slice(
      code(FRONT).indexOf('FUNCTION public.fn_auth_before_user_created')
    );
    expect(hook).toMatch(/EXCEPTION WHEN OTHERS THEN[\s\S]*?RETURN '\{\}'::jsonb;/);
    expect(code(FRONT)).toMatch(/\('signup_hook_mode', 'observe',/);
    expect(hook).toMatch(/fn_front_door_setting\('signup_hook_mode', 'observe'\) = 'enforce'/);
  });

  it('judges only a self-service email signup', () => {
    expect(code(FRONT)).toMatch(/v_provider <> 'email' OR v_email = ''/);
    expect(code(FRONT)).toMatch(/email_confirmed_at/);
  });

  it('is callable only by Supabase Auth', () => {
    expect(FRONT).toMatch(
      /REVOKE ALL ON FUNCTION public\.fn_auth_before_user_created\(jsonb\) FROM PUBLIC, anon, authenticated, service_role;/
    );
    expect(FRONT).toMatch(
      /GRANT EXECUTE ON FUNCTION public\.fn_auth_before_user_created\(jsonb\) TO supabase_auth_admin;/
    );
  });
});

describe('the World Hub RPCs', () => {
  it('are service-role only', () => {
    for (const fn of [
      'fn_csp_report_record(text, jsonb)',
      'fn_front_door_pass_issue(text, text, text)',
    ]) {
      expect(FRONT).toContain(
        `REVOKE ALL ON FUNCTION public.${fn} FROM PUBLIC, anon, authenticated;`
      );
      expect(FRONT).toContain(`GRANT EXECUTE ON FUNCTION public.${fn} TO service_role;`);
    }
  });

  it('never store a query string, a raw address or a raw email', () => {
    expect(code(FRONT)).toMatch(/v_page ~ '\[\?#\\s\]'/);
    expect(code(FRONT)).toMatch(/v_blocked ~ '\[\?#\\s\]'/);
    expect(code(FRONT)).toMatch(/p_reporter !~ '\^\[a-z\]\{1,4\}:\[0-9a-f\]\{16,64\}\$'/);
    expect(code(FRONT)).toMatch(
      /email_key\s+text\s+NOT NULL CHECK \(email_key ~ '\^h:\[0-9a-f\]\{40\}\$'\)/
    );
  });

  it('carry no foreign key to any table', () => {
    expect(code(FRONT)).not.toMatch(/REFERENCES/i);
    expect(code(SWEEP)).not.toMatch(/REFERENCES/i);
  });
});

describe('the retention sweep', () => {
  const body = code(SWEEP);

  it('deletes only from the listed disposable tables', () => {
    const deleted = [...body.matchAll(/DELETE FROM ([a-z_]+\.[a-z_]+)/g)].map((m) => m[1]).sort();
    expect([...new Set(deleted)]).toEqual([
      'public.anti_cheat_device_sightings',
      'public.client_crash_log',
      'public.client_shell_telemetry',
      'public.data_audit_log',
      'public.signup_errors_archive',
      'public.user_sessions',
      'smarter_private.csp_violation_shapes',
      'smarter_private.front_door_daily_outcomes',
      'smarter_private.front_door_passes',
    ]);
    const statements = body.slice(0, body.indexOf('COMMENT ON FUNCTION public.fn_retention_sweep'));
    expect(statements).not.toMatch(/ledger|wallet|hand_history|settlement/i);
  });

  it('deletes only the scrape rows of data_audit_log, never rake_attributions', () => {
    expect(body).toMatch(/w\.table_name IN \('venue_daily_tournaments', 'poker_events'\)/);
  });

  it('changes append-only audit tables only through their erasure path, and scrubs the copy', () => {
    expect(body).toMatch(/set_config\('app\.audit_erasure', c_reason, true\)/);
    expect(body).toMatch(/set_config\('app\.audit_erasure', '', true\)/);
    expect(body).toMatch(
      /UPDATE public\.ca_audit_erasure_log e[\s\S]*?WHERE e\.id > v_mark\s+AND e\.erased_by = c_reason/
    );
    expect(body).not.toMatch(/commander_audit_logs/);
  });

  it('is bounded, owner-only, and scheduled outside the break window with its reason', () => {
    expect(body).toMatch(/LEAST\(20000, GREATEST\(COALESCE\(p_batch, 5000\), 1\)\)/);
    expect(body).toMatch(/pg_try_advisory_xact_lock/);
    expect(SWEEP).toMatch(
      /REVOKE ALL ON FUNCTION public\.fn_retention_sweep\(integer\) FROM PUBLIC, anon, authenticated, service_role;/
    );
    const schedule = /cron\.schedule\(\s*'retention-sweep',\s*'(\d+) \* \* \* \*'/.exec(SWEEP);
    expect(schedule).not.toBeNull();
    const minute = Number(schedule![1]);
    expect(minute >= 4 && minute <= 49).toBe(true);
    expect(SWEEP).toMatch(/^-- periodic-work: retention only\./m);
  });
});
