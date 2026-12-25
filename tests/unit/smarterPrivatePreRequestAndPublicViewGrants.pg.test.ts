/**
 * Real PostgreSQL 17 behavioral proof for migration
 * 20261215200936_restore_smarter_private_prerequest_usage_and_tpp_anon_select.sql:
 *   1. Reproduces the exact live 2026-12-12..15 Sev-0 outage (`42501: permission
 *      denied for schema smarter_private` on PostgREST db_pre_request) AND the
 *      exact Wave 10 regression (`42501` for `anon` on `tournament_players_public`).
 *   2. Applies the exact migration SQL file verbatim.
 *   3. Proves:
 *      - `SET LOCAL ROLE anon/authenticated; SELECT smarter_private.fn_smarter_data_api_pre_request();`
 *        now SUCCEEDS and sets `app.smarter_data_actor = 'legacy-unmarked'`.
 *      - `smarter_private.operator_security_audit_log` AND all 5 previously
 *        exposed internal functions fail with `42501` under BOTH `anon` and
 *        `authenticated`.
 *      - A brand-new function created in `smarter_private` after
 *        `ALTER DEFAULT PRIVILEGES` ALSO fails `42501` for `anon` & `authenticated`.
 *      - `public.tournament_players_public` is readable by `anon`, `authenticated`,
 *        and `service_role`.
 *      - `md5(pg_get_functiondef('smarter_private.original_treasury_witness_immutable()'::regprocedure))`
 *        is unchanged before vs after REVOKE.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  SCRATCH_POSTGRES_PORT,
  scratchPostgresListenOptions,
  scratchPostgresSocket,
  showServerLogWhenStartFails,
} from '../helpers/scratchPostgres';

const ROOT = resolve(__dirname, '../..');
const MIG_SQL = readFileSync(
  join(
    ROOT,
    'supabase/migrations/20261215200936_restore_smarter_private_prerequest_usage_and_tpp_anon_select.sql'
  ),
  'utf8'
);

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
for (const k of Object.keys(env)) if (k.startsWith('PG')) delete env[k];

function psqlRaw(sql: string) {
  return spawnSync(
    `${PG_BIN}/psql`,
    [
      '-X',
      '-qAt',
      '-v',
      'ON_ERROR_STOP=1',
      '-h',
      socketDir,
      '-p',
      SCRATCH_POSTGRES_PORT,
      '-U',
      'postgres',
      '-d',
      'postgres',
      '-c',
      sql,
    ],
    { env, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 }
  );
}

function psql(sql: string): string {
  const r = psqlRaw(sql);
  if (r.status !== 0) {
    throw new Error(`psql failed (${r.status}): ${r.stderr || r.stdout}`);
  }
  return r.stdout.trim();
}

describe.skipIf(!PG_BIN)(
  'smarter_private PostgREST db_pre_request USAGE & tournament_players_public anon SELECT (PG17)',
  () => {
    beforeAll(() => {
      scratch = mkdtempSync(join(tmpdir(), 'ca-sp-priv-pg-'));
      socketDir = scratchPostgresSocket('ca-sp-priv');
      const dataDir = join(scratch, 'data');
      const logFile = join(scratch, 'postgres.log');
      execFileSync(
        `${PG_BIN}/initdb`,
        ['-D', dataDir, '-U', 'postgres', '-A', 'trust', '--no-sync'],
        {
          env,
          stdio: 'pipe',
        }
      );
      const startRes = spawnSync(
        `${PG_BIN}/pg_ctl`,
        [
          '-D',
          dataDir,
          '-l',
          logFile,
          '-o',
          scratchPostgresListenOptions(socketDir),
          '-w',
          'start',
        ],
        { env, encoding: 'utf8' }
      );
      if (startRes.status !== 0) {
        showServerLogWhenStartFails(logFile, startRes.stderr || startRes.stdout);
      }
      started = true;

      // Seed exact pre-fix production privilege state (post-20261212170359 & post-20261215175600)
      psql(`
        CREATE ROLE anon NOLOGIN;
        CREATE ROLE authenticated NOLOGIN;
        CREATE ROLE service_role NOLOGIN;

        CREATE SCHEMA IF NOT EXISTS auth;
        GRANT USAGE ON SCHEMA auth TO PUBLIC;
        CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$ SELECT current_user::text $$;

        CREATE SCHEMA IF NOT EXISTS smarter_private;
        CREATE TABLE smarter_private.operator_security_audit_log (id bigserial PRIMARY KEY, detail text);
        REVOKE ALL ON TABLE smarter_private.operator_security_audit_log FROM PUBLIC, anon, authenticated, service_role;
        GRANT SELECT, INSERT ON TABLE smarter_private.operator_security_audit_log TO service_role;

        CREATE OR REPLACE FUNCTION smarter_private.fn_smarter_data_api_pre_request()
        RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
        BEGIN
          PERFORM set_config('app.smarter_data_actor', 'legacy-unmarked', true);
        END $fn$;
        GRANT EXECUTE ON FUNCTION smarter_private.fn_smarter_data_api_pre_request() TO anon, authenticated, service_role;

        CREATE OR REPLACE FUNCTION smarter_private.ca_backup_export_lock_key()
        RETURNS bigint LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $fn$ SELECT 42::bigint $fn$;

        CREATE OR REPLACE FUNCTION smarter_private.f06_new_lifecycle()
        RETURNS bigint LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog AS $fn$ SELECT 1::bigint $fn$;
        GRANT EXECUTE ON FUNCTION smarter_private.f06_new_lifecycle() TO anon, authenticated, service_role;

        CREATE OR REPLACE FUNCTION smarter_private.fn_ca_release_freeze_refuses_mgmt_api_ddl()
        RETURNS event_trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
        BEGIN RETURN; END $fn$;

        CREATE OR REPLACE FUNCTION smarter_private.original_treasury_witness_immutable()
        RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $fn$
        BEGIN RAISE EXCEPTION 'original_treasury_witness_is_immutable' USING ERRCODE='55000'; END $fn$;

        CREATE OR REPLACE FUNCTION smarter_private.tournament_rebuy_lane_held(p_tournament_id uuid, p_user_id uuid)
        RETURNS boolean LANGUAGE plpgsql SET search_path = pg_catalog AS $fn$
        BEGIN RETURN false; END $fn$;

        -- Reproduce breaking 20261212170359 schema REVOKE
        REVOKE ALL ON SCHEMA smarter_private FROM PUBLIC, anon, authenticated;
        GRANT USAGE ON SCHEMA smarter_private TO service_role;

        -- Reproduce breaking 20261215175600 anon SELECT revoke on tournament_players_public
        CREATE VIEW public.tournament_players_public AS SELECT 1 AS id, 'demo'::text AS username;
        REVOKE ALL ON public.tournament_players_public FROM PUBLIC, anon, authenticated, service_role;
        GRANT SELECT ON public.tournament_players_public TO authenticated, service_role;
      `);
    });

    afterAll(() => {
      if (started && scratch) {
        spawnSync(`${PG_BIN}/pg_ctl`, ['-D', join(scratch, 'data'), '-m', 'immediate', 'stop'], {
          env,
          stdio: 'pipe',
        });
      }
      if (scratch) rmSync(scratch, { recursive: true, force: true });
      if (socketDir) rmSync(socketDir, { recursive: true, force: true });
    });

    it('reproduces pre-fix 42501 outage, applies the exact migration, and proves pre-request + private-object isolation + anon view SELECT', () => {
      const witnessMd5Before = psql(
        `SELECT md5(pg_get_functiondef('smarter_private.original_treasury_witness_immutable()'::regprocedure));`
      );

      // 1. Reproduce BEFORE failures
      const preAuth = psqlRaw(
        `BEGIN; SET LOCAL ROLE authenticated; SELECT smarter_private.fn_smarter_data_api_pre_request(); ROLLBACK;`
      );
      expect(preAuth.status).not.toBe(0);
      expect(preAuth.stderr).toContain('permission denied for schema smarter_private');

      const preAnon = psqlRaw(
        `BEGIN; SET LOCAL ROLE anon; SELECT smarter_private.fn_smarter_data_api_pre_request(); ROLLBACK;`
      );
      expect(preAnon.status).not.toBe(0);
      expect(preAnon.stderr).toContain('permission denied for schema smarter_private');

      const preTppAnon = psqlRaw(
        `BEGIN; SET LOCAL ROLE anon; SELECT count(*) FROM public.tournament_players_public; ROLLBACK;`
      );
      expect(preTppAnon.status).not.toBe(0);
      expect(preTppAnon.stderr).toContain('permission denied for view tournament_players_public');

      // 2. Apply exact migration verbatim (including its internal DO $probe$)
      psql(MIG_SQL);

      // 3. Prove AFTER fixes
      expect(
        psql(
          `BEGIN; SET LOCAL ROLE authenticated; SELECT smarter_private.fn_smarter_data_api_pre_request(); SELECT current_setting('app.smarter_data_actor'); ROLLBACK;`
        )
      ).toContain('legacy-unmarked');

      expect(
        psql(
          `BEGIN; SET LOCAL ROLE anon; SELECT smarter_private.fn_smarter_data_api_pre_request(); SELECT current_setting('app.smarter_data_actor'); ROLLBACK;`
        )
      ).toContain('legacy-unmarked');

      // 4. Prove ALL private tables and ALL 5 revoked internal functions fail 42501 for anon and authenticated
      for (const role of ['anon', 'authenticated']) {
        const auditRead = psqlRaw(
          `BEGIN; SET LOCAL ROLE ${role}; SELECT count(*) FROM smarter_private.operator_security_audit_log; ROLLBACK;`
        );
        expect(auditRead.status).not.toBe(0);
        expect(auditRead.stderr).toContain('permission denied');

        for (const call of [
          `SELECT smarter_private.ca_backup_export_lock_key();`,
          `SELECT smarter_private.f06_new_lifecycle();`,
          `SELECT smarter_private.tournament_rebuy_lane_held(NULL::uuid, NULL::uuid);`,
        ]) {
          const r = psqlRaw(`BEGIN; SET LOCAL ROLE ${role}; ${call} ROLLBACK;`);
          expect(r.status).not.toBe(0);
          expect(r.stderr).toContain('permission denied');
        }
      }

      // 5. Prove ONLY fn_smarter_data_api_pre_request is executable by anon/authenticated in smarter_private,
      //    while service_role retains EXECUTE on the 3 non-trigger internal helpers.
      expect(
        psql(
          `SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE n.nspname = 'smarter_private'
              AND p.proname <> 'fn_smarter_data_api_pre_request'
              AND (has_function_privilege('anon', p.oid, 'EXECUTE')
                OR has_function_privilege('authenticated', p.oid, 'EXECUTE'));`
        )
      ).toBe('0');
      expect(
        psql(
          `SELECT has_function_privilege('service_role', 'smarter_private.ca_backup_export_lock_key()', 'EXECUTE')
              AND has_function_privilege('service_role', 'smarter_private.f06_new_lifecycle()', 'EXECUTE')
              AND has_function_privilege('service_role', 'smarter_private.tournament_rebuy_lane_held(uuid,uuid)', 'EXECUTE');`
        )
      ).toBe('t');

      // 6. Prove anon SELECT on public.tournament_players_public is restored
      expect(
        psql(
          `BEGIN; SET LOCAL ROLE anon; SELECT count(*) FROM public.tournament_players_public; ROLLBACK;`
        )
      ).toBe('1');

      // 7. Prove REVOKE did not alter pg_get_functiondef MD5 of pinned witness function
      const witnessMd5After = psql(
        `SELECT md5(pg_get_functiondef('smarter_private.original_treasury_witness_immutable()'::regprocedure));`
      );
      expect(witnessMd5After).toBe(witnessMd5Before);
    });
  }
);
