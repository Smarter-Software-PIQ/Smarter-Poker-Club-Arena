/**
 * A DIRECT INSTALL NAMES ITS SAVED FILE (2026-12-28, issue #14742).
 *
 * On 2026-12-27 twelve schema changes reached production through the Supabase migration endpoint with no
 * file on any main. That endpoint is how World Hub and Club Commander install before their files merge, so
 * it stays open, and the database asks it for the pushed file before the first lock. The behaviour is
 * proved on PostgreSQL by section 8 of scripts/ci/test-manual-ddl-is-refused-postgres.py; this pins what
 * must stay true of the installed text and that the proof keeps running.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '..');
const read = (path: string) => readFileSync(resolve(ROOT, path), 'utf8');
const FILES = readdirSync(resolve(ROOT, 'supabase/migrations')).filter((f) =>
  /CREATE EVENT TRIGGER ca_mgmt_api_ddl_names_its_file\b/.test(
    f > '20261228' ? read(`supabase/migrations/${f}`) : ''
  )
);
const SQL = read(`supabase/migrations/${FILES[0]}`);
const body = (name: string) =>
  new RegExp(`CREATE FUNCTION smarter_private\\.${name}\\([\\s\\S]*?\\n\\$fn\\$;`).exec(SQL)![0];

describe('a direct install names its saved file', () => {
  it('asks before the first command takes a lock', () => {
    expect(FILES).toHaveLength(1);
    expect(SQL).toMatch(
      /CREATE EVENT TRIGGER ca_mgmt_api_ddl_names_its_file ON ddl_command_start\s+EXECUTE FUNCTION smarter_private\.fn_ca_mgmt_api_ddl_names_its_file\(\);/
    );
  });

  it('asks only the migration endpoint, and never closes it', () => {
    const guard = body('fn_ca_mgmt_api_ddl_names_its_file');
    expect(guard).toMatch(/<> 'mgmt-api' THEN\s+RETURN;/);
    expect(guard).toMatch(/left\(v_query, length\(c_envelope\)\) <> c_envelope/);
    // Pushed is enough: nothing here asks whether the file is merged.
    expect(guard).toContain('it need not be merged');
  });

  it('reads one public file of two repositories at an exact commit, and nothing a caller can choose', () => {
    const reader = body('fn_ca_pushed_migration_file');
    expect(reader.match(/https?:\/\/[^/'%]+/g)).toEqual(['https://raw.githubusercontent.com']);
    expect(body('fn_ca_declared_migration_file')).toContain(
      '(world-hub|commander)[ \\t]+([0-9a-f]{40})[ \\t]+(supabase/migrations/'
    );
  });

  it('an answer GitHub did not give is a warning and never a refusal', () => {
    const guard = body('fn_ca_mgmt_api_ddl_names_its_file');
    const unread = guard.slice(
      guard.indexOf('    ELSE\n      RAISE WARNING'),
      guard.indexOf('IF v_why IS NOT NULL')
    );
    expect(unread).toContain('could not be checked');
    expect(unread).not.toContain('v_why :=');
  });

  it('the native proof runs on every change to it', () => {
    const workflow = read('.github/workflows/manual-ddl-guard-proof.yml');
    expect(workflow.split(`supabase/migrations/${FILES[0]}`).length - 1).toBe(2);
    expect(read('scripts/ci/test-manual-ddl-is-refused-postgres.py')).toContain(
      '*_a_direct_install_names_its_saved_file.sql'
    );
  });
});
