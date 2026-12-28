/**
 * LAW: ZERO SPAWN DEADLOCK, BOUNDED ALERT MIRRORS, PROMO SWEEP IDLE REST, AND
 * REPO-WIDE CANONICAL HAND-PATH LOCK HIERARCHY (2026-12-27)
 *
 * Registry: docs/laws.d/dec27-zero-deadlock-sweep-retention-and-lock-hierarchy.md
 *
 * Permanently prevents regression of three production root causes plus a
 * repo-wide hand-path lock hierarchy invariant:
 *   1. AB-BA deadlock in public.fn_ca_retire_welcome_certification_club
 *      (locking public.clubs via board prep before tournament_schedule_spawns
 *      vs concurrent UPDATE tournament_schedule_spawns -> fn_guard_retired_club_mutation
 *      -> public.clubs FOR KEY SHARE).
 *   2. 10s statement timeouts in ca-ops-telemetry-retention caused by an
 *      unbounded resolved-twin join in smarter_private.reconcile_stale_operational_alert_mirrors.
 *   3. Promo sweep burning its full 15s budget every 10 minutes re-probing
 *      confirmed-idle accounts because last_checked_at was not stamped on idle skip.
 *   4. Repo-wide canonical hand-path lock hierarchy: any hand-path function
 *      that locks both public.tables (or fn_ca_f06_share_table_lane) and
 *      public.hand_atomic_commits FOR UPDATE must acquire the table lane first.
 */
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { migrationCorpus } from './helpers/migrationCorpus';
import {
  SCRATCH_POSTGRES_PORT,
  scratchPostgresListenOptions,
  scratchPostgresSocket,
  showServerLogWhenStartFails,
} from './helpers/scratchPostgres';

function newestDef(pattern: RegExp, delimiter: '$function$' | '$procedure$'): string {
  const last = migrationCorpus()
    .filter(({ sql }) => pattern.test(sql))
    .pop();
  expect(last, `no migration matches ${pattern}`).toBeDefined();
  const sql = last!.sql;
  const start = sql.search(pattern);
  const open = sql.indexOf(delimiter, start);
  const close = sql.indexOf(delimiter, open + delimiter.length);
  expect(open).toBeGreaterThan(start);
  expect(close).toBeGreaterThan(open);
  return sql.slice(start, close + delimiter.length) + ';';
}

const RETIRE_WELCOME =
  /create\s+or\s+replace\s+function\s+public\.fn_ca_retire_welcome_certification_club\s*\(/i;
const RECONCILE_MIRRORS =
  /create\s+or\s+replace\s+function\s+smarter_private\.reconcile_stale_operational_alert_mirrors\s*\(/i;
const PROMO_SWEEP =
  /create\s+or\s+replace\s+procedure\s+public\.sp_ca_promo_profit_hourly_sweep\s*\(/i;

describe('Dec 27 Wave 1 hardening laws (static corpus invariants)', () => {
  it('fn_ca_retire_welcome_certification_club locks tournament_schedule_spawns ORDER BY id FOR UPDATE before board_leases', () => {
    const body = newestDef(RETIRE_WELCOME, '$function$');
    const spawnLockPos = body.indexOf('FROM public.tournament_schedule_spawns');
    const orderByPos = body.indexOf('ORDER BY s.id', spawnLockPos);
    const forUpdatePos = body.indexOf('FOR UPDATE', orderByPos);
    const boardLeasesPos = body.indexOf('fn_ca_prepare_unused_welcome_certification_board_leases(');
    expect(spawnLockPos).toBeGreaterThan(-1);
    expect(orderByPos).toBeGreaterThan(spawnLockPos);
    expect(forUpdatePos).toBeGreaterThan(orderByPos);
    expect(boardLeasesPos).toBeGreaterThan(forUpdatePos);
  });

  it('reconcile_stale_operational_alert_mirrors bounds the named explicit-twins CTE by last_received_at >= min_received_at - 1 hour', () => {
    const body = newestDef(RECONCILE_MIRRORS, '$function$');
    const namedPos = body.indexOf('WITH named AS MATERIALIZED');
    expect(namedPos).toBeGreaterThan(-1);
    const namedSlice = body.slice(namedPos, namedPos + 1200);
    expect(namedSlice).toContain('min(p.received_at) AS min_received_at');
    expect(namedSlice).toContain(
      "r.last_received_at >= open_names.min_received_at - interval '1 hour'"
    );
  });

  it('sp_ca_promo_profit_hourly_sweep stamps last_checked_at on idle skip without mutating last_swept_at and skips recently checked idle accounts', () => {
    const body = newestDef(PROMO_SWEEP, '$procedure$');
    const forStart = body.search(/FOR\s+r\s+IN\b/i);
    const loopPos = body.indexOf('\n  LOOP', forStart);
    const cursorSql = body.slice(forStart, loopPos);
    const loopBody = body.slice(loopPos);
    expect(cursorSql).toContain("s.last_checked_at <= clock_timestamp() - interval '10 minutes'");
    expect(cursorSql).toContain('COALESCE(s.last_checked_at, s.last_swept_at) NULLS FIRST');
    const idleStart = loopBody.indexOf('IF NOT v_needs_sweep THEN');
    const idleEnd = loopBody.indexOf('CONTINUE;', idleStart);
    const idleBlock = loopBody.slice(idleStart, idleEnd);
    expect(idleBlock).toContain('SET last_checked_at = clock_timestamp()');
    expect(idleBlock).not.toContain('last_swept_at');
    expect(idleBlock).toContain('COMMIT;');
  });

  it('repo-wide canonical hand-path lock hierarchy: table lane always precedes hand_atomic_commits FOR UPDATE', () => {
    const latestByName = new Map<string, string>();
    const fnHeader =
      /create\s+or\s+replace\s+function\s+((?:public|smarter_private)\.[a-z0-9_]+)\s*\(/gi;
    for (const { sql } of migrationCorpus()) {
      for (const m of sql.matchAll(fnHeader)) {
        const name = m[1].toLowerCase();
        const start = m.index!;
        const open = sql.indexOf('$function$', start);
        if (open === -1 || open - start > 600) continue;
        const close = sql.indexOf('$function$', open + 10);
        if (close === -1) continue;
        latestByName.set(name, sql.slice(start, close + 10));
      }
    }

    const violations: string[] = [];
    for (const [name, body] of latestByName.entries()) {
      const hasTableLock =
        /fn_ca_f06_share_table_lane\s*\(/i.test(body) ||
        /FROM\s+public\.tables\b[\s\S]{0,200}FOR\s+(?:NO\s+KEY\s+)?UPDATE/i.test(body);
      const hasCommitLock =
        /FROM\s+public\.hand_atomic_commits\b[\s\S]{0,240}FOR\s+(?:NO\s+KEY\s+)?UPDATE/i.test(body);
      if (!hasTableLock || !hasCommitLock) continue;
      const firstTableLock = Math.min(
        ...[
          body.search(/fn_ca_f06_share_table_lane\s*\(/i),
          body.search(/FROM\s+public\.tables\b[\s\S]{0,200}FOR\s+(?:NO\s+KEY\s+)?UPDATE/i),
        ].filter((i) => i >= 0)
      );
      const firstCommitLock = body.search(
        /FROM\s+public\.hand_atomic_commits\b[\s\S]{0,240}FOR\s+(?:NO\s+KEY\s+)?UPDATE/i
      );
      if (firstCommitLock < firstTableLock) {
        violations.push(name);
      }
    }
    expect(violations).toEqual([]);
  });
});

describe('Dec 27 Wave 1 hardening proofs (isolated PostgreSQL)', () => {
  it('proves spawn-first lock ordering, bounded explicit-twin resolution, and promo sweep last_checked_at idle rest', () => {
    const bin = [
      '/opt/homebrew/opt/postgresql@17/bin',
      '/opt/homebrew/bin',
      '/usr/lib/postgresql/17/bin',
      '/usr/lib/postgresql/18/bin',
      '/usr/lib/postgresql/16/bin',
      '/usr/bin',
    ].find((d) => existsSync(resolve(d, 'initdb')) && existsSync(resolve(d, 'pg_ctl')));
    expect(bin, 'PostgreSQL binaries required for isolated proof').toBeTruthy();

    const root = mkdtempSync(resolve(tmpdir(), 'ca-dec27-w1-'));
    const data = resolve(root, 'data');
    const sock = scratchPostgresSocket(root);
    const log = resolve(root, 'pg.log');
    if (process.getuid?.() === 0) chmodSync(root, 0o777);
    mkdirSync(sock, { recursive: true });
    const run = (cmd: string, args: string[], input?: string) =>
      execFileSync(resolve(bin!, cmd), args, {
        input,
        encoding: 'utf8',
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    const psql = (sql: string) =>
      run(
        'psql',
        [
          '-q',
          '-X',
          '-h',
          sock,
          '-p',
          SCRATCH_POSTGRES_PORT,
          '-U',
          'postgres',
          '-v',
          'ON_ERROR_STOP=1',
          '-tA',
        ],
        sql
      ).trim();

    try {
      run('initdb', ['-D', data, '--auth=trust', '-U', 'postgres', '-E', 'UTF8', '--locale=C']);
      try {
        run('pg_ctl', ['-D', data, '-o', scratchPostgresListenOptions(sock), '-l', log, 'start']);
      } catch (e) {
        throw new Error(showServerLogWhenStartFails(log, e));
      }

      // 1. Minimal schema + latest function definitions
      psql(`
        CREATE SCHEMA IF NOT EXISTS smarter_private;
        CREATE TABLE public.club_welcome_reset_receipts (club_id uuid, result jsonb);
        CREATE TABLE public.club_welcome_package_items (club_id uuid, entity_kind text, entity_id uuid, retired_at timestamptz);
        CREATE TABLE public.tournament_schedule_spawns (id uuid PRIMARY KEY, schedule_id uuid);
        CREATE TABLE public.lock_trace (seq serial PRIMARY KEY, step text);

        CREATE OR REPLACE FUNCTION public.fn_ca_prepare_unused_welcome_certification_board_leases(p_club_id uuid)
        RETURNS jsonb LANGUAGE plpgsql AS $$
        BEGIN
          INSERT INTO public.lock_trace(step) VALUES ('board_leases');
          RETURN jsonb_build_object('prepared', true, 'tournament_leases_removed', 0);
        END $$;
        CREATE OR REPLACE FUNCTION public.fn_ca_prepare_unused_welcome_certification_board_origins(p_club_id uuid)
        RETURNS jsonb LANGUAGE sql AS $$ SELECT '{"prepared":true,"origins_removed":0}'::jsonb $$;
        CREATE OR REPLACE FUNCTION public.fn_ca_prepare_unused_welcome_certification_board_games(p_club_id uuid)
        RETURNS jsonb LANGUAGE sql AS $$ SELECT '{"prepared":true,"tournaments_removed":0,"tables_removed":0}'::jsonb $$;
        CREATE OR REPLACE FUNCTION public.fn_ca_prepare_unused_welcome_certification_schedule_spawns(p_club_id uuid)
        RETURNS jsonb LANGUAGE sql AS $$ SELECT '{"prepared":true,"tournaments_removed":0,"tables_removed":0}'::jsonb $$;
        CREATE OR REPLACE FUNCTION public.fn_ca_prepare_unused_welcome_certification_fixture(p_club_id uuid)
        RETURNS jsonb LANGUAGE sql AS $$ SELECT '{"prepared":true,"child_chips_retired":0}'::jsonb $$;
        CREATE OR REPLACE FUNCTION public.fn_ca_prepare_post_reset_welcome_certification_fixture(p_club_id uuid)
        RETURNS jsonb LANGUAGE sql AS $$ SELECT '{"prepared":true}'::jsonb $$;
        CREATE OR REPLACE FUNCTION public.fn_ca_retire_certification_club(p_club_id uuid, p_reason text)
        RETURNS jsonb LANGUAGE sql AS $$ SELECT '{"success":true,"already_gone":false,"chips_retired":0}'::jsonb $$;

        CREATE TABLE public.operational_alert_events (
          id bigserial PRIMARY KEY,
          source text NOT NULL,
          alertname text NOT NULL,
          event_key text NOT NULL,
          status text NOT NULL,
          received_at timestamptz NOT NULL DEFAULT now(),
          last_received_at timestamptz NOT NULL DEFAULT now(),
          payload jsonb NOT NULL DEFAULT '{}'::jsonb
        );

        CREATE TABLE public.profiles (id uuid PRIMARY KEY, is_horse boolean DEFAULT false);
        CREATE TABLE public.ca_promo_play_through_grants (
          id uuid PRIMARY KEY, club_id uuid, user_id uuid, closed_at timestamptz, granted_at timestamptz DEFAULT now()
        );
        CREATE TABLE public.ca_promo_profit_gates (grant_id uuid PRIMARY KEY, unlocked_at timestamptz);
        CREATE TABLE public.ca_promo_profit_overrides (grant_id uuid PRIMARY KEY);
        CREATE TABLE public.ca_promo_profit_sweep_state (
          club_id uuid NOT NULL,
          user_id uuid NOT NULL,
          last_swept_at timestamptz,
          last_checked_at timestamptz,
          last_ms integer,
          last_error text,
          PRIMARY KEY (club_id, user_id)
        );
        CREATE TABLE public.ca_promo_fee_state_cache (
          club_id uuid NOT NULL,
          user_id uuid NOT NULL,
          computed_at timestamptz,
          valid_until timestamptz,
          signature text,
          PRIMARY KEY (club_id, user_id)
        );
        CREATE TABLE public.rake_attributions (player_id uuid, club_id uuid, created_at timestamptz);
        CREATE TABLE public.accounting_tournament_fee_sources (club_id uuid, player_id uuid, charged_at timestamptz);
        CREATE TABLE public.ca_promo_event_fee_consumption_receipts (club_id uuid, player_id uuid, earned_at timestamptz);
        CREATE TABLE public.club_members (club_id uuid, user_id uuid);

        CREATE TABLE public.sig_calls (n int DEFAULT 0);
        INSERT INTO public.sig_calls VALUES (0);

        CREATE OR REPLACE FUNCTION public.fn_platform_frozen() RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
        CREATE OR REPLACE FUNCTION public.fn_ca_promo_fee_state_signature(p_club uuid, p_user uuid)
        RETURNS text LANGUAGE plpgsql AS $$
        BEGIN
          UPDATE public.sig_calls SET n = n + 1;
          RETURN 'sig-stable';
        END $$;
        CREATE OR REPLACE FUNCTION public.fn_ca_promo_fee_state_refresh(p_club uuid, p_user uuid)
        RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
        CREATE OR REPLACE FUNCTION public.fn_ca_promo_unlock_is_due(p_club uuid, p_user uuid, p_flag boolean)
        RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
        CREATE OR REPLACE FUNCTION public.fn_ca_promo_unlock_paid(p_club uuid, p_user uuid, p_flag boolean)
        RETURNS jsonb LANGUAGE sql AS $$ SELECT '{"closed":0,"winnings":0}'::jsonb $$;
      `);

      psql(newestDef(RETIRE_WELCOME, '$function$'));
      psql(newestDef(RECONCILE_MIRRORS, '$function$'));
      psql(newestDef(PROMO_SWEEP, '$procedure$'));

      // Proof 1: fn_ca_retire_welcome_certification_club runs cleanly with spawns present
      psql(`
        INSERT INTO public.club_welcome_package_items VALUES
          ('11111111-1111-1111-1111-111111111111', 'tournament_schedule', '22222222-2222-2222-2222-222222222222', NULL);
        INSERT INTO public.tournament_schedule_spawns VALUES
          ('33333333-3333-3333-3333-333333333333', '22222222-2222-2222-2222-222222222222');
      `);
      const retireSuccess = psql(`
        SELECT public.fn_ca_retire_welcome_certification_club(
          '11111111-1111-1111-1111-111111111111', 'test'
        )->>'success';
      `);
      const retireTrace = psql(`SELECT string_agg(step, ',') FROM public.lock_trace;`);
      expect(`${retireSuccess}:${retireTrace}`).toBe('true:board_leases');

      // Proof 2: reconcile_stale_operational_alert_mirrors resolves twin within 1h window
      // and ignores ancient historical resolved rows outside the window.
      psql(`
        INSERT INTO public.operational_alert_events(source, alertname, event_key, status, received_at, last_received_at, payload) VALUES
          ('custom-src', 'DiskWarn', 'fire-recent', 'firing', now() - interval '10 minutes', now() - interval '10 minutes', '{}'::jsonb),
          ('custom-src', 'DiskWarn', 'res-recent', 'resolved', now() - interval '5 minutes', now() - interval '5 minutes', jsonb_build_object('resolves', 'fire-recent')),
          ('custom-src', 'DiskWarn', 'fire-old-twin', 'firing', now() - interval '10 minutes', now() - interval '10 minutes', '{}'::jsonb),
          ('custom-src', 'DiskWarn', 'res-ancient', 'resolved', now() - interval '5 days', now() - interval '5 days', jsonb_build_object('resolves', 'fire-old-twin'));
      `);
      const mirrorCount = psql(
        `SELECT smarter_private.reconcile_stale_operational_alert_mirrors(50)->>'explicit_twins_resolved';`
      );
      const mirrorStatuses = psql(`
        SELECT (SELECT status FROM public.operational_alert_events WHERE event_key = 'fire-recent')
          || ':' || (SELECT status FROM public.operational_alert_events WHERE event_key = 'fire-old-twin');
      `);
      expect(`${mirrorCount}:${mirrorStatuses}`).toBe('1:resolved:firing');

      // Proof 3: sp_ca_promo_profit_hourly_sweep stamps last_checked_at on idle skip
      // without changing last_swept_at, and skips the account on the next run within 10m.
      psql(`
        INSERT INTO public.profiles VALUES ('44444444-4444-4444-4444-444444444444', false);
        INSERT INTO public.ca_promo_play_through_grants VALUES
          ('55555555-5555-5555-5555-555555555555', '11111111-1111-1111-1111-111111111111', '44444444-4444-4444-4444-444444444444', NULL, now() - interval '3 hours');
        INSERT INTO public.ca_promo_profit_sweep_state(club_id, user_id, last_swept_at, last_checked_at, last_ms, last_error) VALUES
          ('11111111-1111-1111-1111-111111111111', '44444444-4444-4444-4444-444444444444', now() - interval '2 hours', NULL, 5, NULL);
        INSERT INTO public.ca_promo_fee_state_cache VALUES
          ('11111111-1111-1111-1111-111111111111', '44444444-4444-4444-4444-444444444444', now() - interval '2 hours', now() + interval '4 hours', 'sig-stable');
      `);
      const beforeSweptAt = psql(`
        SELECT last_swept_at::text FROM public.ca_promo_profit_sweep_state
        WHERE club_id = '11111111-1111-1111-1111-111111111111'
          AND user_id = '44444444-4444-4444-4444-444444444444';
      `);
      psql(`
        CALL public.sp_ca_promo_profit_hourly_sweep(15);
        CALL public.sp_ca_promo_profit_hourly_sweep(15);
      `);
      const sweepOut = psql(`
        SELECT (SELECT n FROM public.sig_calls)::text
          || ':' || (last_checked_at IS NOT NULL)::text
          || ':' || (last_swept_at::text = '${beforeSweptAt}')::text
        FROM public.ca_promo_profit_sweep_state
        WHERE club_id = '11111111-1111-1111-1111-111111111111'
          AND user_id = '44444444-4444-4444-4444-444444444444';
      `);
      // First call probed signature once and stamped last_checked_at; second call skipped it (n stays 1),
      // and last_swept_at was never mutated.
      expect(sweepOut).toBe('1:true:true');
    } finally {
      try {
        run('pg_ctl', ['-D', data, '-m', 'immediate', 'stop']);
      } catch {
        // already stopped
      }
      rmSync(root, { recursive: true, force: true });
    }
  }, 60_000);
});
