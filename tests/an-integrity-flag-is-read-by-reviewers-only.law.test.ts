/**
 * AN INTEGRITY FLAG IS READ BY REVIEWERS ONLY (2026-12-18).
 *
 * anti_cheat_flags let a player read the unreviewed suspicions filed against
 * them, each naming the detector and the other player. Runs the shipped
 * migration on a real PostgreSQL and keeps any later migration from opening the
 * table to a player role again.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  SCRATCH_POSTGRES_PORT,
  scratchPostgresListenOptions,
  scratchPostgresSocket,
  showServerLogWhenStartFails,
} from './helpers/scratchPostgres';

const ROOT = resolve(__dirname, '..');
const migration = (name: string) => readFileSync(join(ROOT, 'supabase/migrations', name), 'utf8');
const FIX = migration('20261219025121_an_integrity_flag_is_read_by_reviewers_only.sql');
const BEFORE = migration('20260429121007_x21_lock_down_anti_cheat_flags_rls_v2_2026_04_29.sql');

const PG_BIN = [
  process.env.PG_BIN,
  '/opt/homebrew/opt/postgresql@17/bin',
  '/opt/homebrew/bin',
  '/usr/lib/postgresql/18/bin',
  '/usr/lib/postgresql/17/bin',
  '/usr/lib/postgresql/16/bin',
  '/usr/bin',
].find((dir) => dir && ['initdb', 'pg_ctl', 'psql'].every((n) => existsSync(`${dir}/${n}`)));

let scratch = '';
let socketDir = '';
let started = false;
const env = { ...process.env, LC_ALL: 'C', LANG: 'C' };
for (const k of Object.keys(env)) if (k.startsWith('PG') && k !== 'PG_BIN') delete env[k];

function psql(sql: string) {
  const r = spawnSync(
    `${PG_BIN}/psql`,
    ['-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', socketDir, '-p', SCRATCH_POSTGRES_PORT, '-U', 'postgres', '-d', 'postgres'],
    { input: sql, encoding: 'utf8', env }
  );
  if (r.status !== 0) throw new Error(`psql failed (${r.status}): ${r.stderr}\n${r.stdout}`);
  return r.stdout.trim();
}

const ME = '11111111-1111-1111-1111-111111111111';
const readAs = (role: string) =>
  psql(`BEGIN; SET LOCAL ROLE ${role}; SELECT set_config('test.uid', '${ME}', true) IS NOT NULL; SELECT count(*) FROM public.anti_cheat_flags; ROLLBACK;`).split('\n').pop();

beforeAll(() => {
  if (!PG_BIN) throw new Error('PostgreSQL binaries required for an-integrity-flag-is-read-by-reviewers-only.law.test.ts');
  scratch = mkdtempSync(join(tmpdir(), 'ca-flags-20261219-'));
  socketDir = scratchPostgresSocket();
  const log = join(scratch, 'pg.log');
  execFileSync(`${PG_BIN}/initdb`, ['-D', join(scratch, 'd'), '-U', 'postgres', '-A', 'trust', '--no-locale'], { env, stdio: 'pipe' });
  showServerLogWhenStartFails(log, () =>
    execFileSync(`${PG_BIN}/pg_ctl`, ['-D', join(scratch, 'd'), '-l', log, '-o', scratchPostgresListenOptions(socketDir), '-w', 'start'], { env, stdio: 'pipe' })
  );
  started = true;
  psql(`
    CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN;
    CREATE SCHEMA auth; GRANT USAGE ON SCHEMA auth TO authenticated;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS
      $$ SELECT nullif(current_setting('test.uid', true), '')::uuid $$;
    CREATE TABLE public.anti_cheat_flags (id uuid DEFAULT gen_random_uuid(), player_id uuid, reason text);
    ALTER TABLE public.anti_cheat_flags ENABLE ROW LEVEL SECURITY;
    INSERT INTO public.anti_cheat_flags(player_id, reason) VALUES ('${ME}', 'names the other player');
  `);
  psql(BEFORE);
}, 120_000);

afterAll(() => {
  if (started) spawnSync(`${PG_BIN}/pg_ctl`, ['-D', join(scratch, 'd'), '-m', 'immediate', 'stop'], { env });
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

describe('an integrity flag is read by reviewers only', () => {
  it('before: a flagged player could read the flag about themselves', () => {
    expect(readAs('authenticated')).toBe('1');
  });

  it('after: the player reads nothing, without an error, and the service role reads all', () => {
    psql(FIX);
    expect(readAs('authenticated')).toBe('0');
    expect(readAs('service_role')).toBe('1');
    expect(() => readAs('anon')).toThrow(/permission denied/);
  });

  it('the migration refuses to finish while any other player policy remains', () => {
    psql("CREATE POLICY another_way_in ON public.anti_cheat_flags FOR SELECT TO authenticated USING (true);");
    expect(() => psql(FIX)).toThrow(/a player role can still read anti_cheat_flags/);
    psql('DROP POLICY another_way_in ON public.anti_cheat_flags;');
  });

  it('no later migration gives a player role a policy on the table', () => {
    const dir = join(ROOT, 'supabase/migrations');
    const opened = readdirSync(dir)
      .filter((f) => f.endsWith('.sql') && f > '20261219025121')
      .filter((f) =>
        (readFileSync(join(dir, f), 'utf8').replace(/--.*$/gm, '').match(/CREATE\s+POLICY[^;]*;/gi) ?? []).some(
          (p) => /\banti_cheat_flags\b(?=\s+(FOR|TO|AS|USING|WITH))/i.test(p) && !/\bTO\s+service_role\s+(USING|WITH)/i.test(p)
        )
      );
    expect(opened).toEqual([]);
  });
});
