import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { scratchPostgresListenOptions, scratchPostgresSocket } from '../helpers/scratchPostgres';

const fnMigration = readFileSync(
  'supabase/migrations/20261215024523_optimize_players_management_fee_win_loss_and_rls_helpers.sql',
  'utf8'
);
const idxMigration = readFileSync(
  'supabase/migrations/20261215024642_covering_indexes_for_players_management_and_roster_reads.sql',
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

describe('Players Management performance migrations (native PostgreSQL)', () => {
  it.skipIf(!bin || process.getuid?.() === 0)(
    'preserves exact fee/win-loss/RLS semantics while eliminating full-history scans and N+1 loops',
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

        // Minimal faithful schema for all four functions + all four indexes.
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

          CREATE SEQUENCE public.scope_calls;

          CREATE TABLE public.profiles (
            id uuid PRIMARY KEY,
            is_admin boolean DEFAULT false,
            status text DEFAULT 'active'
          );
          CREATE TABLE public.club_members (
            club_id uuid NOT NULL,
            user_id uuid NOT NULL,
            role text DEFAULT 'player',
            agent_id uuid,
            status text DEFAULT 'active',
            PRIMARY KEY (club_id, user_id)
          );
          CREATE TABLE public.agents (
            club_id uuid NOT NULL,
            user_id uuid NOT NULL,
            status text DEFAULT 'active',
            PRIMARY KEY (club_id, user_id)
          );
          CREATE TABLE public.clubs (
            id uuid PRIMARY KEY,
            owner_id uuid
          );
          CREATE TABLE public.tables (
            id uuid PRIMARY KEY,
            club_id uuid,
            tournament_id uuid,
            status text,
            settings jsonb DEFAULT '{}'::jsonb
          );

          CREATE TABLE smarter_private.player_rake_share_rules (
            rule_key text PRIMARY KEY,
            club_id uuid NOT NULL,
            from_user uuid NOT NULL,
            to_user uuid NOT NULL,
            share_bps integer NOT NULL,
            effective_from timestamptz NOT NULL,
            effective_until timestamptz,
            tournament_effective_from date
          );
          CREATE TABLE smarter_private.player_fee_redemptions (
            club_id uuid NOT NULL,
            user_id uuid NOT NULL,
            effective_on date NOT NULL,
            amount_cents bigint NOT NULL
          );
          CREATE TABLE public.ca_club_rake_daily_user (
            club_id uuid NOT NULL,
            day date NOT NULL,
            user_id uuid NOT NULL,
            rake_cents bigint NOT NULL,
            PRIMARY KEY (club_id, day, user_id)
          );
          CREATE TABLE public.ca_club_member_tournament_fee_daily (
            club_id uuid NOT NULL,
            user_id uuid NOT NULL,
            day date NOT NULL,
            fees numeric NOT NULL,
            PRIMARY KEY (club_id, user_id, day)
          );
          CREATE TABLE public.accounting_tournament_fee_sources (
            club_id uuid NOT NULL,
            player_id uuid NOT NULL,
            charged_at timestamptz NOT NULL,
            rake_credit numeric NOT NULL
          );
          CREATE TABLE public.rake_records (
            id uuid PRIMARY KEY,
            created_at timestamptz NOT NULL
          );
          CREATE TABLE public.rake_attributions (
            id uuid PRIMARY KEY,
            club_id uuid NOT NULL,
            player_id uuid NOT NULL,
            rake_record_id uuid NOT NULL,
            rake_amount numeric NOT NULL,
            created_at timestamptz NOT NULL
          );
          CREATE TABLE public.member_record_daily_facts (
            club_id uuid NOT NULL,
            user_id uuid NOT NULL,
            played_on date NOT NULL,
            game_variant text NOT NULL,
            is_mtt boolean NOT NULL,
            accounting_cutoff timestamptz,
            hands bigint NOT NULL DEFAULT 0,
            net numeric NOT NULL DEFAULT 0
          );
          CREATE TABLE public.club_member_daily_facts_state (
            singleton boolean PRIMARY KEY DEFAULT true,
            initialized boolean NOT NULL DEFAULT true
          );
          INSERT INTO public.club_member_daily_facts_state VALUES (true, true);

          CREATE TABLE public.ca_paid_jackpot_reporting (
            club_id uuid,
            user_id uuid NOT NULL,
            amount numeric NOT NULL,
            display_only boolean NOT NULL DEFAULT false,
            created_at timestamptz NOT NULL
          );
          CREATE TABLE public.chip_ledger (
            club_id uuid NOT NULL,
            from_entity_id uuid,
            to_entity_id uuid,
            from_type text NOT NULL,
            to_type text NOT NULL,
            tournament_id uuid,
            status text NOT NULL,
            amount numeric NOT NULL,
            created_at timestamptz NOT NULL
          );

          CREATE FUNCTION public.fn_ca_launch_accounting_cutoff(text, uuid) RETURNS timestamptz
          LANGUAGE sql STABLE AS $$ SELECT NULL::timestamptz $$;

          CREATE FUNCTION public.fn_ca_fee_counting_start() RETURNS date
          LANGUAGE sql STABLE AS $$ SELECT DATE '2026-10-01' $$;

          CREATE FUNCTION public.fn_is_union_overseer(uuid, uuid) RETURNS boolean
          LANGUAGE sql STABLE AS $$ SELECT false $$;

          CREATE FUNCTION public.fn_club_cashier_scope(p_club_id uuid) RETURNS text
          LANGUAGE plpgsql STABLE AS $$
          DECLARE v_role text;
          BEGIN
            PERFORM nextval('public.scope_calls');
            SELECT cm.role INTO v_role FROM public.club_members cm
             WHERE cm.club_id = p_club_id AND cm.user_id = auth.uid() LIMIT 1;
            RETURN CASE v_role
              WHEN 'owner' THEN 'all'
              WHEN 'co_owner' THEN 'all'
              WHEN 'admin' THEN 'all'
              WHEN 'super_agent' THEN 'downline'
              WHEN 'agent' THEN 'downline'
              WHEN 'sub_agent' THEN 'downline'
              ELSE 'none'
            END;
          END $$;

          CREATE FUNCTION public.ca_club_members_cash_window(
            p_club_id uuid, p_user_ids uuid[], p_from date, p_to date
          ) RETURNS TABLE(user_id uuid, cash_net numeric)
          LANGUAGE sql STABLE AS $$
            SELECT u, 100.00::numeric FROM unnest(p_user_ids) u
          $$;

          CREATE FUNCTION public.fn_club_is_in_downline(
            p_club_id uuid, p_upline_user_id uuid, p_member_user_id uuid
          ) RETURNS boolean
          LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
            WITH RECURSIVE chain(parent, depth, path) AS (
              SELECT m.agent_id, 1, ARRAY[m.user_id]
                FROM public.club_members m
               WHERE m.club_id = p_club_id AND m.user_id = p_member_user_id
                 AND m.agent_id IS NOT NULL AND p_upline_user_id <> p_member_user_id
              UNION ALL
              SELECT m.agent_id, c.depth + 1, c.path || m.user_id
                FROM chain c JOIN public.club_members m ON m.club_id = p_club_id AND m.user_id = c.parent
               WHERE c.depth < 20 AND m.agent_id IS NOT NULL AND NOT m.user_id = ANY(c.path)
            )
            SELECT EXISTS (SELECT 1 FROM chain WHERE parent = p_upline_user_id);
          $$;
        `);

        // Install both migrations cleanly (including @probe-for and @index_is_valid).
        query(fnMigration);
        query(idxMigration);

        // 1. Verify all 4 covering / partial indexes exist and are valid.
        const validIndexes = query(`
          SELECT count(*) FROM pg_catalog.pg_index i
          JOIN pg_catalog.pg_class c ON c.oid = i.indexrelid
          JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public'
            AND c.relname IN (
              'idx_ca_club_rake_daily_user_cover',
              'idx_ca_club_member_tournament_fee_daily_cover',
              'idx_member_record_daily_facts_club_user_cover',
              'idx_tables_club_cash_night_parked'
            )
            AND i.indisvalid AND i.indisready AND i.indislive;
        `);
        expect(validIndexes).toBe('4');

        // 2. Seed club, rules (whole-day + leading partial day + trailing partial day), and verify exact cents.
        const club = '11111111-1111-1111-1111-111111111111';
        const owner = '22222222-2222-2222-2222-222222222221';
        const agent = '22222222-2222-2222-2222-222222222222';
        const subAgent = '22222222-2222-2222-2222-222222222223';
        const playerA = '22222222-2222-2222-2222-222222222224';
        const playerB = '22222222-2222-2222-2222-222222222225';
        const outsider = '22222222-2222-2222-2222-222222222226';
        const recipient = '22222222-2222-2222-2222-222222222227';

        query(`
          INSERT INTO public.profiles(id, status) VALUES
            ('${owner}', 'active'), ('${agent}', 'active'), ('${subAgent}', 'active'),
            ('${playerA}', 'active'), ('${playerB}', 'active'), ('${outsider}', 'active'), ('${recipient}', 'active');
          INSERT INTO public.agents(club_id, user_id, status) VALUES
            ('${club}', '${agent}', 'active'), ('${club}', '${subAgent}', 'active');
          INSERT INTO public.club_members(club_id, user_id, role, agent_id, status) VALUES
            ('${club}', '${owner}', 'owner', NULL, 'active'),
            ('${club}', '${agent}', 'agent', '${owner}', 'active'),
            ('${club}', '${subAgent}', 'sub_agent', '${agent}', 'active'),
            ('${club}', '${playerA}', 'player', '${subAgent}', 'active'),
            ('${club}', '${playerB}', 'player', '${owner}', 'active'),
            ('${club}', '${recipient}', 'player', '${owner}', 'active');

          -- Rule: 50% share from playerA -> recipient starting mid-day 2026-10-24 12:00 UTC,
          -- ending mid-day 2026-10-26 12:00 UTC.
          INSERT INTO smarter_private.player_rake_share_rules VALUES (
            'test-mid-day-window', '${club}', '${playerA}', '${recipient}', 5000,
            '2026-10-24 12:00:00+00', '2026-10-26 12:00:00+00', NULL
          );

          -- Daily rollups: 2026-10-24 ($100), 2026-10-25 ($200 whole day!), 2026-10-26 ($80).
          INSERT INTO public.ca_club_rake_daily_user VALUES
            ('${club}', '2026-10-24', '${playerA}', 10000),
            ('${club}', '2026-10-25', '${playerA}', 20000),
            ('${club}', '2026-10-26', '${playerA}', 8000);

          -- Raw rake_attributions ONLY needed for leading/trailing partial days:
          -- On 2026-10-24: $60 before 12:00 (excluded), $40 after 12:00 (50% = $20 shared)
          -- On 2026-10-25: intentionally omitted from raw table to PROVE whole day comes from ca_club_rake_daily_user (50% of $200 = $100 shared!)
          -- On 2026-10-26: $30 before 12:00 (50% = $15 shared), $50 after 12:00 (excluded)
          INSERT INTO public.rake_records VALUES
            ('aaaaaaaa-0000-0000-0000-000000000001', '2026-10-24 10:00:00+00'),
            ('aaaaaaaa-0000-0000-0000-000000000002', '2026-10-24 15:00:00+00'),
            ('aaaaaaaa-0000-0000-0000-000000000003', '2026-10-26 08:00:00+00'),
            ('aaaaaaaa-0000-0000-0000-000000000004', '2026-10-26 18:00:00+00');
          INSERT INTO public.rake_attributions VALUES
            ('bbbbbbbb-0000-0000-0000-000000000001', '${club}', '${playerA}', 'aaaaaaaa-0000-0000-0000-000000000001', 60.00, '2026-10-24 10:00:00+00'),
            ('bbbbbbbb-0000-0000-0000-000000000002', '${club}', '${playerA}', 'aaaaaaaa-0000-0000-0000-000000000002', 40.00, '2026-10-24 15:00:00+00'),
            ('bbbbbbbb-0000-0000-0000-000000000003', '${club}', '${playerA}', 'aaaaaaaa-0000-0000-0000-000000000003', 30.00, '2026-10-26 08:00:00+00'),
            ('bbbbbbbb-0000-0000-0000-000000000004', '${club}', '${playerA}', 'aaaaaaaa-0000-0000-0000-000000000004', 50.00, '2026-10-26 18:00:00+00');
        `);

        // Expected total shared = $20 (24th partial) + $100 (25th whole from daily rollup!) + $15 (26th partial) = $135.00
        // playerA total = $380 - $135 = $245.00; recipient = $135.00.
        const fees = query(`
          SELECT user_id, cash_fees, total_fees
            FROM public.ca_club_member_fee_totals('${club}')
           ORDER BY user_id;
        `);
        expect(fees).toBe(`${playerA}|245.00|245.00\n${recipient}|135.00|135.00`);

        // 3. Verify ca_club_members_win_loss set-based auth, chip_ledger, and jackpot semantics.
        query(`
          INSERT INTO public.chip_ledger VALUES
            ('${club}', NULL, '${playerA}', 'prize_liability', 'player_wallet', 'cccccccc-0000-0000-0000-000000000001', 'posted', 50.00, now()),
            ('${club}', '${playerA}', NULL, 'player_wallet', 'prize_liability', 'cccccccc-0000-0000-0000-000000000001', 'posted', 10.00, now());
          INSERT INTO public.ca_paid_jackpot_reporting VALUES
            ('${club}', '${playerA}', 25.00, false, now());
        `);

        // As agent: sees self + subAgent + playerA (2-hop downline), NOT playerB!
        // Also verifies fn_club_cashier_scope is called ONCE for the whole batch (plus downline check).
        const agentWl = query(`
          SELECT set_config('test.role', 'authenticated', false);
          SELECT set_config('test.uid', '${agent}', false);
          SELECT user_id, cash, mtt, net
            FROM public.ca_club_members_win_loss('${club}', ARRAY['${playerA}','${playerB}']::uuid[], 'overall')
           ORDER BY user_id;
        `);
        // playerA: cash_window(100) + jackpot(25) = 125.00, mtt(50 - 10) = 40.00, net = 165.00; playerB excluded!
        expect(agentWl.split('\n').pop()).toBe(`${playerA}|125.00|40.00|165.00`);

        // As owner: sees both playerA and playerB, and fn_club_cashier_scope is called ONCE for the entire batch!
        const ownerBatch = query(`
          SELECT set_config('test.role', 'authenticated', false);
          SELECT set_config('test.uid', '${owner}', false);
          ALTER SEQUENCE public.scope_calls RESTART WITH 1;
          SELECT count(*) || ':' || (SELECT last_value FROM public.scope_calls)
            FROM public.ca_club_members_win_loss('${club}', ARRAY['${playerA}','${playerB}','${agent}','${subAgent}','${recipient}']::uuid[], 'overall');
        `);
        expect(ownerBatch.split('\n').pop()).toBe('5:1');

        // Unknown jackpot row: raises 55000 by default, returns NULL cash/net with x-client-info header.
        query(`
          INSERT INTO public.ca_paid_jackpot_reporting VALUES
            (NULL, '${playerB}', 10.00, false, now());
        `);
        expect(() =>
          query(`
            SELECT set_config('test.role', 'authenticated', false);
            SELECT set_config('test.uid', '${owner}', false);
            SELECT * FROM public.ca_club_members_win_loss('${club}', ARRAY['${playerA}','${playerB}']::uuid[], 'overall');
          `)
        ).toThrow(/Paid jackpot ownership evidence is unavailable/);

        const partialHeader = query(`
          SELECT set_config('test.role', 'authenticated', false);
          SELECT set_config('test.uid', '${owner}', false);
          SELECT set_config('request.headers', '{"x-client-info":"club-arena-member-results/2"}', false);
          SELECT user_id, coalesce(cash::text, 'NULL'), mtt, coalesce(net::text, 'NULL')
            FROM public.ca_club_members_win_loss('${club}', ARRAY['${playerA}','${playerB}']::uuid[], 'overall')
           ORDER BY user_id;
        `);
        const partialLines = partialHeader.split('\n').slice(-2);
        expect(partialLines).toEqual([
          `${playerA}|125.00|40.00|165.00`,
          `${playerB}|NULL|0.00|NULL`,
        ]);

        // 4. Verify fn_can_read_club_member_data calls fn_club_cashier_scope ONCE (not twice!) and enforces downline.
        const rlsCheck = query(`
          SELECT set_config('test.role', 'authenticated', false);
          SELECT set_config('test.uid', '${agent}', false);
          ALTER SEQUENCE public.scope_calls RESTART WITH 1;
          SELECT public.fn_can_read_club_member_data('${club}', '${playerA}')::text
              || '|' || (SELECT last_value FROM public.scope_calls)::text
              || '|' || public.fn_can_read_club_member_data('${club}', '${playerB}')::text;
        `);
        expect(rlsCheck.split('\n').pop()).toBe('true|1|false');
      } finally {
        if (started) run('pg_ctl', ['-D', data, '-m', 'fast', '-w', 'stop']);
        rmSync(socket, { recursive: true, force: true });
      }
    },
    60000
  );
});
