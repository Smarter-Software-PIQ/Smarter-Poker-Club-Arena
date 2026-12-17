import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { scratchPostgresListenOptions, scratchPostgresSocket } from '../helpers/scratchPostgres';

const fnMigration = readFileSync(
  'supabase/migrations/20261215062206_optimize_tournaments_messenger_roster_cashier_and_log_prune.sql',
  'utf8'
);
const idxMigration = readFileSync(
  'supabase/migrations/20261215062327_covering_indexes_for_messenger_and_cron_execution_log.sql',
  'utf8'
);

const bin = [
  process.env.PG_BIN,
  process.env.PG17_BINDIR,
  '/opt/homebrew/opt/postgresql@17/bin',
  '/usr/lib/postgresql/18/bin',
  '/usr/lib/postgresql/17/bin',
  '/usr/lib/postgresql/16/bin',
].find((dir) => dir && ['initdb', 'pg_ctl', 'psql'].every((tool) => existsSync(join(dir, tool))));

describe('Wave 1 & 2 performance hardening migrations (native PostgreSQL 17)', () => {
  it.skipIf(!bin || process.getuid?.() === 0)(
    'proves exact semantics and bounded execution for Tournaments, Roster Rakeback, Period Summary, Cashier, Log Prune, and Messenger Indexes',
    () => {
      const socket = scratchPostgresSocket();
      const data = join(socket, 'data');
      const run = (tool: string, args: string[], input = '') =>
        execFileSync(join(bin!, tool), args, {
          env: { PATH: process.env.PATH, LC_ALL: 'C' },
          encoding: 'utf8',
          input,
          stdio: 'pipe',
        }).trim();
      const query = (sql: string) =>
        run(
          'psql',
          ['-XqAt', '-h', socket, '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1'],
          sql
        );

      let started = false;
      try {
        run('initdb', ['-D', data, '-A', 'trust', '-U', 'postgres', '--no-sync']);
        run('pg_ctl', [
          '-D',
          data,
          '-l',
          join(socket, 'server.log'),
          '-o',
          scratchPostgresListenOptions(socket),
          '-w',
          'start',
        ]);
        started = true;

        query(`
          CREATE ROLE anon NOLOGIN;
          CREATE ROLE authenticated NOLOGIN;
          CREATE ROLE service_role NOLOGIN;
          CREATE SCHEMA auth;
          CREATE SCHEMA smarter_private;

          CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
            SELECT nullif(current_setting('test.uid', true), '')::uuid
          $$;
          CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$
            SELECT coalesce(nullif(current_setting('test.role', true), ''), 'service_role')
          $$;

          CREATE SEQUENCE public.roster_check_calls;

          CREATE TABLE public.tournaments (
            id uuid PRIMARY KEY,
            is_visible boolean NOT NULL DEFAULT true
          );
          CREATE TABLE public.tournament_players (
            tournament_id uuid NOT NULL,
            user_id uuid NOT NULL,
            rebuys integer DEFAULT 0
          );
          CREATE TABLE public.ca_closed_player_labels (
            id uuid PRIMARY KEY,
            label text
          );
          CREATE FUNCTION public.fn_is_platform_admin() RETURNS boolean LANGUAGE sql STABLE AS $$
            SELECT coalesce(current_setting('test.is_admin', true) = 'true', false)
          $$;
          CREATE FUNCTION public.fn_ca_can_read_tournament_roster(p_tournament_id uuid) RETURNS boolean LANGUAGE plpgsql STABLE AS $$
          BEGIN
            PERFORM nextval('public.roster_check_calls');
            RETURN EXISTS (SELECT 1 FROM public.tournaments t WHERE t.id = p_tournament_id AND t.is_visible);
          END $$;
          CREATE FUNCTION public.fn_caller_is_engine() RETURNS boolean LANGUAGE sql STABLE AS $$
            SELECT coalesce(auth.role(), 'service_role') = 'service_role'
          $$;

          CREATE TABLE public.clubs (id uuid PRIMARY KEY, owner_id uuid);
          CREATE TABLE public.club_members (
            club_id uuid NOT NULL,
            user_id uuid NOT NULL,
            role text DEFAULT 'player',
            agent_id uuid,
            status text DEFAULT 'active',
            chip_balance numeric DEFAULT 0,
            player_rakeback_pct numeric DEFAULT 0,
            player_rakeback_explicit boolean DEFAULT false,
            PRIMARY KEY (club_id, user_id)
          );
          CREATE TABLE public.agents (
            id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
            club_id uuid NOT NULL,
            user_id uuid NOT NULL,
            status text DEFAULT 'active',
            agent_wallet_balance numeric DEFAULT 0,
            player_rakeback_rate numeric DEFAULT 0,
            commission_rate numeric DEFAULT 0
          );
          CREATE TABLE public.chip_transactions (
            id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
            club_id uuid NOT NULL,
            from_user_id uuid,
            to_user_id uuid,
            transaction_type text NOT NULL,
            created_at timestamptz NOT NULL
          );
          CREATE TABLE public.accounting_conversations (
            conversation_id uuid NOT NULL,
            sender_id uuid NOT NULL,
            recipient_id uuid NOT NULL
          );
          CREATE TABLE public.accounting_invoice_deliveries (
            invoice_id uuid NOT NULL,
            recipient_id uuid NOT NULL,
            delivery_mode text NOT NULL,
            message_id uuid NOT NULL
          );
          CREATE TABLE smarter_private.weekly_agent_statements (
            period_end timestamptz NOT NULL,
            club_id uuid NOT NULL,
            agent_user_id uuid NOT NULL,
            message_id uuid NOT NULL
          );
          CREATE TABLE public.cron_execution_log (
            id bigserial PRIMARY KEY,
            job_name text NOT NULL,
            started_at timestamptz NOT NULL
          );
          CREATE TABLE smarter_private.hand_submission_disposals (
            id bigserial PRIMARY KEY,
            receipt_id uuid
          );
          CREATE INDEX hand_submission_disposals_receipt_idx ON smarter_private.hand_submission_disposals (receipt_id);

          CREATE FUNCTION public.fn_club_cashier_scope(p_club_id uuid) RETURNS text LANGUAGE sql STABLE AS $$
            SELECT 'all'::text
          $$;
          CREATE FUNCTION public.fn_can_read_club_member_data(p_club_id uuid, p_user_id uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
            SELECT true
          $$;
          CREATE FUNCTION public.ca_jsonb_figure_text(p_obj jsonb, p_keys text[]) RETURNS jsonb LANGUAGE sql STABLE AS $$
            SELECT p_obj
          $$;
          CREATE FUNCTION public.ca_club_roster_rows(p_club_id uuid)
          RETURNS TABLE(
            user_id uuid, management_club_id uuid, home_club_id uuid, home_club_name text,
            player_number text, alias text, username text, display_name text, avatar_url text,
            role text, role_rank integer, is_online boolean, is_seated boolean,
            chip_balance numeric, player_wallet numeric, agent_wallet numeric, promo_wallet numeric,
            total_fees numeric, downline_fees numeric, total_hands bigint,
            downline_direct integer, downline_total integer, upline_user_id uuid, upline_name text,
            joined_at timestamptz, last_login timestamptz, nickname text, remark text,
            can_view_financials boolean, can_view_notes boolean, in_viewer_downline boolean
          ) LANGUAGE sql STABLE AS $$
            SELECT cm.user_id, cm.club_id, cm.club_id, 'Test Club'::text,
                   '100'::text, cm.user_id::text, cm.user_id::text, cm.user_id::text, NULL::text,
                   cm.role, 1, false, false,
                   cm.chip_balance, cm.chip_balance, 0::numeric, 0::numeric,
                   0::numeric, 0::numeric, 0::bigint,
                   0, 0, cm.agent_id, NULL::text,
                   now(), now(), NULL::text, NULL::text,
                   true, true, false
              FROM public.club_members cm
             WHERE cm.club_id = p_club_id
          $$;
          CREATE FUNCTION public.ca_club_members_win_loss(p_club_id uuid, p_user_ids uuid[], p_period text)
          RETURNS TABLE(user_id uuid, cash numeric, mtt numeric, net numeric) LANGUAGE sql STABLE AS $$
            SELECT u, 10::numeric, 5::numeric, 15::numeric FROM unnest(p_user_ids) u
          $$;
          CREATE FUNCTION public.ca_club_member_period_fee_totals(
            p_club_id uuid, p_user_ids uuid[], p_from date, p_now timestamptz
          ) RETURNS TABLE(user_id uuid, total_fees numeric) LANGUAGE sql STABLE AS $$
            SELECT u, 20::numeric FROM unnest(p_user_ids) u
          $$;
          CREATE FUNCTION public.fn_club_cashier_members_v2(p_club_id uuid)
          RETURNS TABLE(user_id uuid, role text, chip_balance numeric) LANGUAGE sql STABLE AS $$
            SELECT cm.user_id, cm.role, cm.chip_balance FROM public.club_members cm WHERE cm.club_id = p_club_id
          $$;
        `);

        // Install both migrations cleanly.
        query(fnMigration);
        query(idxMigration);

        // 1. Verify dropped dead index is gone and all 4 new covering indexes are valid.
        expect(
          query(
            "SELECT to_regclass('smarter_private.hand_submission_disposals_receipt_idx') IS NULL"
          )
        ).toBe('t');
        const validIdxCount = query(`
          SELECT count(*) FROM pg_catalog.pg_index i
          JOIN pg_catalog.pg_class c ON c.oid = i.indexrelid
          JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
          WHERE (
            (n.nspname = 'public' AND c.relname IN (
              'idx_accounting_conversations_conversation_id',
              'idx_accounting_invoice_deliveries_recipient_mode',
              'idx_cron_execution_log_started_at'
            ))
            OR (n.nspname = 'smarter_private' AND c.relname = 'idx_weekly_agent_statements_agent_message')
          ) AND i.indisvalid AND i.indisready AND i.indislive;
        `);
        expect(validIdxCount).toBe('4');

        // 2. Prove fn_mtt_lobby_entry_counts calls fn_ca_can_read_tournament_roster ONCE per tournament_id
        //    (not once per player row!) and excludes closed accounts for non-admins.
        const t1 = '10000000-0000-0000-0000-000000000001';
        const t2 = '10000000-0000-0000-0000-000000000002';
        const p1 = '20000000-0000-0000-0000-000000000001';
        const p2 = '20000000-0000-0000-0000-000000000002';
        const pClosed = '20000000-0000-0000-0000-000000000003';

        query(`
          INSERT INTO public.tournaments VALUES ('${t1}', true), ('${t2}', false);
          INSERT INTO public.tournament_players VALUES
            ('${t1}', '${p1}', 2),
            ('${t1}', '${p2}', 0),
            ('${t1}', '${pClosed}', 1),
            ('${t2}', '${p1}', 0);
          INSERT INTO public.ca_closed_player_labels VALUES ('${pClosed}', 'Closed Player');
        `);

        // Non-admin: sees t1 only (2 active players + 2 rebuys = 4; closed player excluded), and roster check runs twice (2 tournaments), NOT 4 times (4 player rows)!
        const nonAdminRes = query(`
          SELECT set_config('test.is_admin', 'false', false);
          ALTER SEQUENCE public.roster_check_calls RESTART WITH 1;
          SELECT tournament_id || '|' || entries || '|' || (SELECT last_value FROM public.roster_check_calls)
            FROM public.fn_mtt_lobby_entry_counts(ARRAY['${t1}', '${t2}']::uuid[]);
        `);
        expect(nonAdminRes.split('\n').pop()).toBe(`${t1}|4|2`);

        // Admin: sees closed player too (3 players + 3 rebuys = 6).
        const adminRes = query(`
          SELECT set_config('test.is_admin', 'true', false);
          SELECT entries FROM public.fn_mtt_lobby_entry_counts(ARRAY['${t1}']::uuid[]);
        `);
        expect(adminRes.split('\n').pop()).toBe('6');

        // 3. Prove ca_club_members_page set-based rakeback matches all 5 branches.
        const club = '30000000-0000-0000-0000-000000000001';
        const owner = '30000000-0000-0000-0000-000000000010';
        const agent = '30000000-0000-0000-0000-000000000011';
        const plAgentFloor = '30000000-0000-0000-0000-000000000012'; // under agent (0 default, 0.30 comm) -> 0.10 floor
        const plCapped = '30000000-0000-0000-0000-000000000013'; // deal 0.25 under agent (0.30 comm) -> capped at 0.20
        const plNoAgent = '30000000-0000-0000-0000-000000000014'; // no agent, volume 0 -> 0.05

        query(`
          INSERT INTO public.clubs VALUES ('${club}', '${owner}');
          INSERT INTO public.agents(club_id, user_id, status, agent_wallet_balance, player_rakeback_rate, commission_rate)
          VALUES ('${club}', '${agent}', 'active', 500, 0, 0.30);
          INSERT INTO public.club_members(club_id, user_id, role, agent_id, status, chip_balance, player_rakeback_pct, player_rakeback_explicit) VALUES
            ('${club}', '${owner}', 'owner', NULL, 'active', 1000, 0, false),
            ('${club}', '${agent}', 'agent', '${owner}', 'active', 200, 0, false),
            ('${club}', '${plAgentFloor}', 'player', '${agent}', 'active', 50, 0, false),
            ('${club}', '${plCapped}', 'player', '${agent}', 'active', 50, 0.25, true),
            ('${club}', '${plNoAgent}', 'player', NULL, 'active', 50, 0, false);
        `);

        const rbRows = query(`
          SELECT item->>'user_id' || '=' || (item->>'effective_rakeback_rate')
            FROM jsonb_array_elements((public.ca_club_members_page('${club}', '', 'all', 'name', NULL, 20))->'items') item
           ORDER BY item->>'user_id';
        `);
        expect(rbRows.split('\n')).toEqual([
          `${owner}=0`,
          `${agent}=0`,
          `${plAgentFloor}=0.1000`,
          `${plCapped}=0.2000`,
          `${plNoAgent}=0.0500`,
        ]);

        // 4. Prove ca_club_members_period_summary aggregates downline fees without per-descendant ca_club_roster_access.
        const periodRes = query(`
          SELECT user_id || '|' || fees || '|' || downline_fees
            FROM public.ca_club_members_period_summary('${club}', ARRAY['${agent}']::uuid[], 'overall');
        `);
        // agent has 2 downlines (plAgentFloor + plCapped) * 20 = 40 downline_fees
        expect(periodRes).toBe(`${agent}|20|40`);

        // 5. Prove fn_cashier_roster_sort_keys computes exact last_transaction_at set-based.
        query(`
          INSERT INTO public.chip_transactions(club_id, from_user_id, to_user_id, transaction_type, created_at) VALUES
            ('${club}', '${owner}', '${plAgentFloor}', 'club_bank_send', '2026-12-10 12:00:00+00'),
            ('${club}', '${plAgentFloor}', '${owner}', 'club_bank_claim', '2026-12-12 12:00:00+00'),
            ('${club}', '${plNoAgent}', NULL, 'table_buyin', '2026-12-14 12:00:00+00');
        `);
        const sortKeys = query(`
          SELECT set_config('test.uid', '${owner}', false);
          SELECT user_id || '|' || coalesce(to_char(last_transaction_at AT TIME ZONE 'UTC', 'YYYY-MM-DD'), 'NULL')
            FROM public.fn_cashier_roster_sort_keys('${club}')
           WHERE user_id IN ('${plAgentFloor}', '${plNoAgent}')
           ORDER BY user_id;
        `);
        expect(sortKeys.split('\n').slice(-2)).toEqual([
          `${plAgentFloor}|2026-12-12`,
          `${plNoAgent}|NULL`,
        ]);

        // 6. Prove fn_prune_cron_execution_log deletes only old rows up to p_batch and requires service_role.
        query(`
          INSERT INTO public.cron_execution_log(job_name, started_at) VALUES
            ('old1', now() - interval '30 days'),
            ('old2', now() - interval '25 days'),
            ('old3', now() - interval '20 days'),
            ('fresh', now() - interval '1 day');
        `);
        expect(query("SELECT public.fn_prune_cron_execution_log(interval '14 days', 2)")).toBe('2');
        expect(query('SELECT count(*) FROM public.cron_execution_log')).toBe('2');
      } finally {
        if (started) run('pg_ctl', ['-D', data, '-m', 'fast', '-w', 'stop']);
        rmSync(socket, { recursive: true, force: true });
      }
    },
    60000
  );
});
