/**
 * LAW: PRIME TIME PLAYER STATS SINGLE-SCAN OVERVIEW AND DAILY MANIFEST SHIFT (2026-12-27)
 *
 * Registry: docs/laws.d/dec27-primetime-stats-single-scan-and-manifest-shift.md
 *
 * Permanently prevents regression of two Prime Time DB load root causes:
 *   1. public.ca_player_stats_overview_separated timing out at 8s during Prime Time
 *      because it called ca_player_stats_full(...) (discarding 99% of its output)
 *      and then scanned ca_hand_player_stat/ca_hand_facts 3 more times, with no
 *      work_mem or statement_timeout setting.
 *   2. ca-ledger-day-manifest (70s daily job) running at 25 4 * * * (22:25 Central,
 *      inside the 19:45-22:30 Prime Time window) instead of 48 4 * * * (22:48 Central).
 */
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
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

function newestDef(pattern: RegExp): string {
  const delimiter = '$function$';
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

const OVERVIEW_SEP =
  /create\s+or\s+replace\s+function\s+public\.ca_player_stats_overview_separated\s*\(/i;

describe('Dec 27 Wave 2 Prime Time hardening laws (static corpus invariants)', () => {
  it('ca_player_stats_overview_separated uses a single materialized source_rows scan, never calls ca_player_stats_full, and pins work_mem + statement_timeout', () => {
    const body = newestDef(OVERVIEW_SEP);
    const codeOnly = body.replace(/--[^\n]*/g, '');
    expect(codeOnly).not.toContain('ca_player_stats_full(');
    expect(body).toMatch(/SET\s+work_mem\s+TO\s+'64MB'/i);
    expect(body).toMatch(/SET\s+statement_timeout\s+TO\s+'20s'/i);
    const sourceRowsMatches = body.match(/WITH\s+source_rows\s+AS\s+MATERIALIZED/gi) ?? [];
    expect(sourceRowsMatches.length).toBe(1);
    const tournamentRowsMatches = body.match(/WITH\s+tournament_rows\s+AS\s+MATERIALIZED/gi) ?? [];
    expect(tournamentRowsMatches.length).toBe(1);
  });

  it('ca-ledger-day-manifest is scheduled outside Prime Time (48 4 * * *) and synced in cron-roster.tsv', () => {
    const roster = readFileSync(resolve(__dirname, '../docs/attestation/cron-roster.tsv'), 'utf8');
    expect(roster).toContain('ca-ledger-day-manifest\t48 4 * * *');
    expect(roster).not.toContain('ca-ledger-day-manifest\t25 4 * * *');
  });
});

describe('Dec 27 Wave 2 Prime Time hardening proofs (isolated PostgreSQL)', () => {
  it('proves ca_player_stats_overview_separated preserves exact cash/tournament separation, daily/analysis sections, and caller/mode guards', () => {
    const bin = [
      '/opt/homebrew/opt/postgresql@17/bin',
      '/opt/homebrew/bin',
      '/usr/lib/postgresql/17/bin',
      '/usr/lib/postgresql/18/bin',
      '/usr/lib/postgresql/16/bin',
      '/usr/bin',
    ].find((d) => existsSync(resolve(d, 'initdb')) && existsSync(resolve(d, 'pg_ctl')));
    expect(bin, 'PostgreSQL binaries required for isolated proof').toBeTruthy();

    const root = mkdtempSync(resolve(tmpdir(), 'ca-dec27-w2-'));
    const data = resolve(root, 'data');
    const sock = scratchPostgresSocket(root);
    const log = resolve(root, 'pg.log');
    mkdirSync(sock, { recursive: true });
    // PostgreSQL refuses to run as root, so a root workspace starts it as nobody.
    const as = process.getuid?.() === 0 ? { uid: 65534, gid: 65534 } : {};
    if ('uid' in as) for (const dir of [root, sock]) chmodSync(dir, 0o777);
    const run = (cmd: string, args: string[], input?: string) =>
      execFileSync(resolve(bin!, cmd), args, {
        input,
        encoding: 'utf8',
        stdio: ['pipe', 'pipe', 'pipe'],
        ...as,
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

      psql(`
        CREATE TABLE public.clubs (id uuid PRIMARY KEY, asset text DEFAULT 'chips');
        CREATE TABLE public.tournaments (
          id uuid PRIMARY KEY, club_id uuid, name text, start_time timestamptz, ended_at timestamptz,
          status text, variant text, buy_in_amount numeric, buy_in_fee numeric,
          rebuy_cost numeric, addon_cost numeric, is_mystery_bounty boolean
        );
        CREATE TABLE public.tournament_players (
          tournament_id uuid, user_id uuid, position int, status text,
          prize numeric, bounty_winnings numeric, bounties_collected int, rebuys int, add_on boolean
        );
        CREATE TABLE public.ca_hand_player_stat (
          hand_id uuid, user_id uuid, created_at timestamptz, is_cash boolean,
          tournament_id uuid, game_variant text, big_blind numeric, seat_position text,
          is_winner boolean, vpip boolean, pfr boolean, profit numeric, won_amt numeric,
          invested_actions numeric, my_blind numeric, asset text
        );
        CREATE TABLE public.ca_hand_facts (
          hand_id uuid, user_id uuid, club_id uuid, played_at timestamptz, tournament_id uuid,
          game_variant text, big_blind numeric, position text, returned numeric, net numeric,
          invested numeric, net_bb numeric, vpip boolean, pfr boolean,
          three_bet boolean, three_bet_opportunity boolean,
          cbet_flop boolean, cbet_flop_opportunity boolean,
          faced_three_bet boolean, folded_to_three_bet boolean,
          saw_flop boolean, went_to_showdown boolean, won_at_showdown boolean,
          af_bet_raise_actions int, af_call_actions int
        );

        CREATE OR REPLACE FUNCTION public.ca_assert_self(p_user uuid) RETURNS void LANGUAGE plpgsql AS $$
        BEGIN
          IF current_setting('request.jwt.claim.sub', true) IS DISTINCT FROM p_user::text THEN
            RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
          END IF;
        END $$;
        CREATE OR REPLACE FUNCTION public.ca_stats_calendar_bounds(p_days int, p_tz text)
        RETURNS TABLE(range_days int, range_tz text, from_at timestamptz, to_at timestamptz)
        LANGUAGE sql AS $$ SELECT p_days, coalesce(p_tz, 'UTC'), NULL::timestamptz, NULL::timestamptz $$;
        CREATE OR REPLACE FUNCTION public.ca_player_recorded_hand_coverage(
          p_user uuid, p_rows jsonb, p_from timestamptz, p_to timestamptz
        ) RETURNS jsonb LANGUAGE sql AS $$
          SELECT jsonb_build_object(
            'recorded_coverage', jsonb_build_object('hands', jsonb_array_length(p_rows)),
            'cash_hours_played', 1.5,
            'hours_played', 2.0,
            'aggression_factor', 2.5,
            'metric_availability', jsonb_build_object(
              'aggression_factor', true,
              'aggression_factor_denominator', 4,
              'cash_hours_played', true,
              'hours_played', true
            )
          )
        $$;
        CREATE OR REPLACE FUNCTION public.fn_player_stats_for_caller(p_user uuid, p_payload jsonb)
        RETURNS jsonb LANGUAGE sql AS $$ SELECT p_payload $$;
      `);

      psql(newestDef(OVERVIEW_SEP));

      psql(`
        INSERT INTO public.clubs VALUES ('10000000-0000-0000-0000-000000000001', 'chips');
        INSERT INTO public.tournaments VALUES (
          '90000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001',
          'Nightly', now() - interval '2 hours', now() - interval '1 hour', 'COMPLETED',
          'nlh', 100, 10, 0, 0, false
        );
        INSERT INTO public.tournament_players VALUES (
          '90000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000001',
          1, 'winner', 500, 0, 0, 0, false
        );
        INSERT INTO public.ca_hand_facts VALUES (
          '80000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000001',
          '10000000-0000-0000-0000-000000000001', now() - interval '30 minutes', NULL,
          'nlh', 2, 'BTN', 25, 15, 10, 7.5, true, true,
          true, true, true, true, false, false, true, true, true, 3, 1
        );
        INSERT INTO public.ca_hand_facts VALUES (
          '80000000-0000-0000-0000-000000000002', '20000000-0000-0000-0000-000000000001',
          '10000000-0000-0000-0000-000000000001', now() - interval '20 minutes',
          '90000000-0000-0000-0000-000000000001',
          'nlh', 100, 'CO', 0, -100, 100, -1, false, false,
          false, false, false, false, false, false, false, false, false, 0, 0
        );
      `);

      const cashSummary = psql(`
        SELECT set_config('request.jwt.claim.sub', '20000000-0000-0000-0000-000000000001', false);
        WITH r AS (
          SELECT public.ca_player_stats_overview_separated(
            '20000000-0000-0000-0000-000000000001', NULL, 'UTC', 'chips', 'cash'
          ) AS j
        )
        SELECT (j->>'contract_version')
          || ':' || (j->>'user_id')
          || ':' || (j#>>'{overall,hand_cap}')
          || ':' || (j#>>'{overall,cash_hands}')
          || ':' || (j#>>'{overall,tourney_hands}')
          || ':' || (j#>>'{overall,total_profit}')
          || ':' || jsonb_array_length(j->'daily')::text
          || ':' || jsonb_array_length(j->'positions')::text
          || ':' || jsonb_array_length(j->'sessions')::text
          || ':' || (j#>>'{tournaments,entries}')
        FROM r;
      `)
        .split('\n')
        .pop();
      expect(cashSummary).toBe('2:20000000-0000-0000-0000-000000000001:750:1:0:15.00:1:1:1:0');

      const tournSummary = psql(`
        SELECT set_config('request.jwt.claim.sub', '20000000-0000-0000-0000-000000000001', false);
        WITH r AS (
          SELECT public.ca_player_stats_overview_separated(
            '20000000-0000-0000-0000-000000000001', NULL, 'UTC', 'chips', 'tournament'
          ) AS j
        )
        SELECT (j#>>'{overall,cash_hands}')
          || ':' || (j#>>'{overall,tourney_hands}')
          || ':' || jsonb_array_length(j->'daily')::text
          || ':' || (j#>>'{tournaments,entries}')
          || ':' || (j#>>'{tournaments,wins}')
          || ':' || jsonb_array_length(j->'recent_tournaments')::text
        FROM r;
      `)
        .split('\n')
        .pop();
      expect(tournSummary).toBe('0:1:0:1:1:1');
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
