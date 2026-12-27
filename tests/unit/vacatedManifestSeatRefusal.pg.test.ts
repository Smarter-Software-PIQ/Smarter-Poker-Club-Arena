/**
 * REAL-POSTGRESQL FAIL-BEFORE / PASS-AFTER PROOF (2026-12-26)
 *
 * Proves on an isolated PostgreSQL 17 cluster that:
 *   1. Live pre-image `public.fn_cash_capture_hand_manifest` (762527d29ffb4de1b4f6b375c61018f5,
 *      from 20261119005831) matches its declared pre-image MD5 and FAILS to distinguish
 *      a vacated seat (`left_at IS NOT NULL`) from an in-seat stack change (omits
 *      `vacated_occupancies` and `seat_vacated`).
 *   2. Migration `20261226150948_cash_manifest_vacated_seat_refusal_and_proof_pin.sql`
 *      verifies the pre-image MD5, installs cleanly with its `@probe-for` block and
 *      `DO $postimage$` MD5 assertions (`a05b2ba1c935d0c1b4addaadaaeaa6f3` and
 *      `7f572f5b184fb9893307a83c3ef980e0`), and returns `vacated_occupancies = [OCC_VACATED]`
 *      + `seat_vacated: true` on the vacated chair and `seat_vacated: false, stack_changed: true`
 *      on the in-seat stack-changed chair across both fresh capture and idempotent replay.
 */
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';
import { loadAwareTestTimeout } from '../../scripts/ci/load-aware-test-timeout.mjs';
import {
  SCRATCH_POSTGRES_PORT,
  scratchPostgresListenOptions,
  scratchPostgresSocket,
  showServerLogWhenStartFails,
} from '../helpers/scratchPostgres';

const MIGRATION =
  'supabase/migrations/20261226150948_cash_manifest_vacated_seat_refusal_and_proof_pin.sql';

const UNION = 'fade0000-0000-0000-0000-000000000001';
const CLUB = 'c1000000-0000-0000-0000-000000000001';
const TABLE_ID = '3517278a-397d-420a-8843-fc6e2d389966';
const LEASE_GEN = '70000000-0000-4000-8000-000000000009';
const USER_STAYED = '11111111-1111-4111-8111-111111111111';
const USER_VACATED = 'db695c4b-1034-4201-afc4-a12af4d1f0f9';
const SEAT_STAYED = '22222222-2222-4222-8222-222222222222';
const SEAT_VACATED = '9775c54a-cf56-40c4-adae-30cc6fe77aee';
const OCC_STAYED = '33333333-3333-4333-8333-333333333333';
const OCC_VACATED = '42754abe-52cf-4dd6-a1df-68d88208d529';

const BOOTSTRAP = `
DO $r$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='postgres') THEN CREATE ROLE postgres SUPERUSER; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role; END IF;
END $r$;
CREATE SCHEMA IF NOT EXISTS auth;
CREATE SCHEMA IF NOT EXISTS smarter_private;
CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT NULL::uuid $$;
CREATE OR REPLACE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$ SELECT 'service_role'::text $$;
CREATE OR REPLACE FUNCTION public.fn_caller_is_engine() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT true $$;
CREATE OR REPLACE FUNCTION public.fn_engine_lease_stale_seconds() RETURNS integer LANGUAGE sql STABLE AS $$ SELECT 60 $$;

CREATE TABLE public.clubs (id uuid PRIMARY KEY, union_id uuid, asset text DEFAULT 'chips', chip_treasury numeric DEFAULT 0, updated_at timestamptz);
CREATE TABLE public.tables (id uuid PRIMARY KEY, club_id uuid, union_id uuid, is_private boolean DEFAULT false, tournament_id uuid);
CREATE TABLE public.table_seats (
  id uuid PRIMARY KEY, table_id uuid, user_id uuid, occupancy_id uuid,
  joined_at timestamptz, left_at timestamptz, stack numeric, club_id uuid
);
CREATE TABLE public.engine_table_leases (
  table_id uuid, instance_id text, lease_generation uuid, protocol_version integer, heartbeat_at timestamptz
);
CREATE TABLE public.cash_hand_participant_manifests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  table_id uuid, hand_number bigint, lease_instance_id text, lease_generation uuid,
  request jsonb, game_scope jsonb, participants jsonb, issues jsonb, funding_provenance_complete boolean
);
CREATE TABLE public.cash_participant_funding_receipts (
  id uuid PRIMARY KEY, funding_club_id uuid, funding_union_id uuid, asset text,
  pending_addon_id uuid, occupancy_id uuid
);
CREATE TABLE public.cash_funding_application_receipts (
  funding_receipt_id uuid, pending_addon_id uuid, applied numeric, applied_occupancy_id uuid
);
CREATE TABLE smarter_private.cash_hand_chair_clubs (
  table_id uuid, hand_number bigint, user_id uuid, seat_id uuid, occupancy_id uuid, seat_joined_at timestamptz, club_id uuid,
  PRIMARY KEY (table_id, hand_number, user_id)
);
CREATE TABLE public.financial_alerts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), severity text, source text, message text, context jsonb, resolved boolean DEFAULT false
);
CREATE TABLE public.union_pnl_cash_outcomes (id uuid PRIMARY KEY);
CREATE OR REPLACE FUNCTION public.fn_cash_original_funding_lineage(uuid, uuid, uuid, uuid, timestamptz, timestamptz, boolean)
RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object('funding_receipts', jsonb_build_array(jsonb_build_object('id', '88888888-8888-4888-8888-888888888888')), 'issues', '[]'::jsonb)
$$;
CREATE OR REPLACE FUNCTION smarter_private.cash_initial_funding_receipt(uuid) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT true $$;
INSERT INTO public.cash_participant_funding_receipts VALUES ('88888888-8888-4888-8888-888888888888', '${CLUB}', '${UNION}', 'chips', NULL, NULL);
`;

it(
  'proves fn_cash_capture_hand_manifest fails to separate vacated seats before 20261226150948 and passes after',
  () => {
    const root = resolve(__dirname, '../..');
    const bin = [
      process.env.PG_BIN,
      '/opt/homebrew/opt/postgresql@17/bin',
      '/opt/homebrew/bin',
      '/usr/lib/postgresql/18/bin',
      '/usr/lib/postgresql/17/bin',
      '/usr/lib/postgresql/16/bin',
      '/usr/bin',
    ].find(
      (dir) => dir && ['initdb', 'pg_ctl', 'psql'].every((name) => existsSync(`${dir}/${name}`))
    );
    if (!bin) throw new Error('PostgreSQL binaries required');

    const asRoot = typeof process.getuid === 'function' && process.getuid() === 0;
    const serverUser = 'nobody';
    const cache = asRoot ? tmpdir() : resolve(root, 'node_modules/.cache');
    mkdirSync(cache, { recursive: true });
    const scratch = mkdtempSync(resolve(cache, 'vacated-manifest-20261226-'));
    if (asRoot) chmodSync(scratch, 0o777);
    const socket = scratchPostgresSocket();
    const data = resolve(scratch, 'data');
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      LC_ALL: process.env.LC_ALL || 'C',
      PGHOST: socket,
      PGPORT: SCRATCH_POSTGRES_PORT,
      PGDATABASE: 'postgres',
      PGUSER: asRoot ? serverUser : process.env.USER || 'runner',
      PGSSLMODE: 'disable',
    };
    delete env.PGSERVICE;
    delete env.PGSERVICEFILE;
    const isServerCmd = (cmd: string) => cmd === 'initdb' || cmd === 'pg_ctl';
    const run = (cmd: string, args: string[], input?: string) =>
      asRoot && isServerCmd(cmd)
        ? execFileSync('runuser', ['-u', serverUser, '--', `${bin}/${cmd}`, ...args], {
            cwd: scratch,
            env,
            input,
            encoding: 'utf8',
            stdio: ['pipe', 'pipe', 'pipe'],
          })
        : execFileSync(`${bin}/${cmd}`, args, {
            cwd: root,
            env,
            input,
            encoding: 'utf8',
            stdio: ['pipe', 'pipe', 'pipe'],
          });
    const sql = (text: string) => run('psql', ['-X', '-v', 'ON_ERROR_STOP=1', '-q'], text);
    const one = (text: string) =>
      run('psql', ['-X', '-At', '-v', 'ON_ERROR_STOP=1', '-c', text]).trim();

    function extractFunctionSql(relPath: string, qualifiedName: string): string {
      const src = readFileSync(resolve(root, relPath), 'utf8');
      const idx = src.indexOf(`CREATE OR REPLACE FUNCTION ${qualifiedName}(`);
      if (idx < 0) throw new Error(`Missing ${qualifiedName} in ${relPath}`);
      const rest = src.slice(idx);
      const tagMatch = /\bAS\s+(\$[A-Za-z0-9_]*\$)/i.exec(rest);
      if (!tagMatch) throw new Error(`Missing dollar-quote tag for ${qualifiedName} in ${relPath}`);
      const tag = tagMatch[1]!;
      const openAt = rest.indexOf(tag, tagMatch.index);
      const closeAt = rest.indexOf(tag, openAt + tag.length);
      const semiAt = rest.indexOf(';', closeAt + tag.length);
      return rest.slice(0, semiAt + 1);
    }

    const preManifest = extractFunctionSql(
      'supabase/migrations/20261119005831_a_refused_dealt_manifest_is_named_at_its_source.sql',
      'public.fn_cash_capture_hand_manifest'
    );
    const preInventoryPin = extractFunctionSql(
      MIGRATION,
      'smarter_private.original_inventory_proof_sources_match'
    ).replace("'a05b2ba1c935d0c1b4addaadaaeaa6f3'", "'762527d29ffb4de1b4f6b375c61018f5'");

    let started = false;
    try {
      run('initdb', ['--no-sync', '-D', data, '-A', 'trust']);
      showServerLogWhenStartFails(resolve(scratch, 'postgres.log'), () =>
        run('pg_ctl', [
          '-D',
          data,
          '-l',
          resolve(scratch, 'postgres.log'),
          '-o',
          `${scratchPostgresListenOptions(socket)} -F -c synchronous_commit=off -c full_page_writes=off`,
          '-w',
          'start',
        ])
      );
      started = true;

      sql(
        [
          BOOTSTRAP,
          preManifest,
          `ALTER FUNCTION public.fn_cash_capture_hand_manifest(uuid, bigint, jsonb, text, uuid) OWNER TO postgres;`,
          preInventoryPin,
          `ALTER FUNCTION smarter_private.original_inventory_proof_sources_match() OWNER TO postgres;`,
          `
        INSERT INTO public.clubs (id, union_id, asset, chip_treasury) VALUES ('${CLUB}', '${UNION}', 'chips', 50000);
        INSERT INTO public.tables (id, club_id, union_id, is_private) VALUES ('${TABLE_ID}', '${CLUB}', '${UNION}', false);
        INSERT INTO public.engine_table_leases VALUES ('${TABLE_ID}', '1-255b70c2', '${LEASE_GEN}', 2, now());
        INSERT INTO public.table_seats VALUES
          ('${SEAT_STAYED}', '${TABLE_ID}', '${USER_STAYED}', '${OCC_STAYED}', '2026-12-25T01:30:00Z', NULL, 150, '${CLUB}'),
          ('${SEAT_VACATED}', '${TABLE_ID}', '${USER_VACATED}', '${OCC_VACATED}', '2026-12-25T01:30:00Z', '2026-12-25T01:36:09.109Z', 0, '${CLUB}');
        `,
        ].join('\n;\n')
      );

      const rosterJson = JSON.stringify([
        {
          user_id: USER_STAYED,
          seat_id: SEAT_STAYED,
          seat_joined_at: '2026-12-25T01:30:00.000000+00:00',
          occupancy_id: OCC_STAYED,
          stack_before: 100,
          is_horse: true,
        },
        {
          user_id: USER_VACATED,
          seat_id: SEAT_VACATED,
          seat_joined_at: '2026-12-25T01:30:00.000000+00:00',
          occupancy_id: OCC_VACATED,
          stack_before: 100,
          is_horse: false,
        },
      ]);

      // ── FAIL-BEFORE PROOF ──
      expect(
        one(
          `SELECT md5(pg_get_functiondef('public.fn_cash_capture_hand_manifest(uuid,bigint,jsonb,text,uuid)'::regprocedure))`
        )
      ).toBe('762527d29ffb4de1b4f6b375c61018f5');
      expect(
        one(
          `SELECT md5(pg_get_functiondef('smarter_private.original_inventory_proof_sources_match()'::regprocedure))`
        )
      ).toBe('42c261945f2b137a285ff3cfd57894ab');

      const beforeManifest = JSON.parse(
        one(
          `SELECT public.fn_cash_capture_hand_manifest('${TABLE_ID}', 63349800, '${rosterJson}'::jsonb, '1-255b70c2', '${LEASE_GEN}')`
        )
      );
      expect(beforeManifest.version).toBe(1);
      expect(beforeManifest.vacated_occupancies).toBeUndefined();
      expect(
        beforeManifest.issues.every(
          (iss: Record<string, unknown>) => iss.seat_vacated === undefined
        )
      ).toBe(true);

      // ── INSTALL MIGRATION 20261226150948 (includes DO $preimage$, @probe-for, and DO $postimage$ MD5 checks;
      //    only the 68 unseeded weekly P&L function-existence check at the end of $postimage$ is omitted here) ──
      const fullMig = readFileSync(resolve(root, MIGRATION), 'utf8').replace(
        /IF smarter_private\.original_inventory_proof_sources_match\(\) IS DISTINCT FROM true THEN[\s\S]*?END IF;/,
        ''
      );
      sql(fullMig);

      // ── PASS-AFTER PROOF ──
      const afterManifest = JSON.parse(
        one(
          `SELECT public.fn_cash_capture_hand_manifest('${TABLE_ID}', 63349801, '${rosterJson}'::jsonb, '1-255b70c2', '${LEASE_GEN}')`
        )
      );
      expect(afterManifest.vacated_occupancies).toEqual([OCC_VACATED]);
      expect(afterManifest.issues).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            occupancy_id: OCC_VACATED,
            seat_vacated: true,
          }),
          expect.objectContaining({
            occupancy_id: OCC_STAYED,
            seat_vacated: false,
            stack_changed: true,
          }),
        ])
      );

      // Idempotent replay returns identical vacated_occupancies
      const replayedManifest = JSON.parse(
        one(
          `SELECT public.fn_cash_capture_hand_manifest('${TABLE_ID}', 63349801, '${rosterJson}'::jsonb, '1-255b70c2', '${LEASE_GEN}')`
        )
      );
      expect(replayedManifest).toEqual(afterManifest);
    } finally {
      if (started) {
        try {
          run('pg_ctl', ['-D', data, '-m', 'immediate', 'stop']);
        } catch {
          // already stopped
        }
      }
      rmSync(scratch, { recursive: true, force: true });
      rmSync(socket, { recursive: true, force: true });
    }
  },
  loadAwareTestTimeout(180_000)
);
