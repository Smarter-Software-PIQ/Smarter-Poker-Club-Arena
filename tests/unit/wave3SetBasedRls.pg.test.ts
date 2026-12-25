import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { scratchPostgresListenOptions, scratchPostgresSocket } from '../helpers/scratchPostgres';

const MIGRATION_SQL = readFileSync(
  'supabase/migrations/20261215063240_set_based_agent_member_boundary_rls.sql',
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

describe('Wave 3 set-based agent_member_boundary RLS (native PostgreSQL 17)', () => {
  it.skipIf(!bin || process.getuid?.() === 0)(
    'matches per-row fn_can_read_club_member_data semantics across all roles while using Hashed SubPlans',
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
          CREATE SCHEMA IF NOT EXISTS auth;
          CREATE ROLE authenticated NOLOGIN;
          CREATE ROLE service_role NOLOGIN;
          CREATE ROLE anon NOLOGIN;

          CREATE OR REPLACE FUNCTION auth.uid()
          RETURNS uuid
          LANGUAGE sql
          STABLE
          AS $$ SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid $$;

          CREATE TABLE public.profiles (
            id uuid PRIMARY KEY,
            status text DEFAULT 'active'
          );

          CREATE TABLE public.clubs (
            id uuid PRIMARY KEY,
            owner_id uuid NOT NULL,
            asset text DEFAULT 'chips'
          );

          CREATE TABLE public.club_members (
            club_id uuid NOT NULL,
            user_id uuid NOT NULL,
            role text DEFAULT 'player',
            status text DEFAULT 'active',
            agent_id uuid,
            PRIMARY KEY (club_id, user_id)
          );

          CREATE TABLE public.agents (
            club_id uuid NOT NULL,
            user_id uuid NOT NULL,
            status text DEFAULT 'active',
            PRIMARY KEY (club_id, user_id)
          );

          CREATE TABLE public.player_stats (
            club_id uuid NOT NULL,
            user_id uuid NOT NULL,
            hands_played integer DEFAULT 0,
            PRIMARY KEY (club_id, user_id)
          );

          GRANT USAGE ON SCHEMA public, auth TO authenticated, service_role, anon;
          GRANT SELECT ON public.clubs, public.club_members, public.agents, public.player_stats, public.profiles
            TO authenticated, service_role;

          CREATE OR REPLACE FUNCTION public.fn_cashier_member_is_active(p_club uuid, p_user uuid)
          RETURNS boolean
          LANGUAGE sql
          STABLE SECURITY DEFINER
          SET search_path TO 'public', 'pg_temp'
          AS $$
            SELECT EXISTS (
              SELECT 1 FROM public.club_members m
              WHERE m.club_id = p_club AND m.user_id = p_user
                AND NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = m.user_id AND p.status = 'deleted')
                AND coalesce(m.status, 'active') IN ('active', 'approved')
                AND (coalesce(m.role, 'player') NOT IN ('super_agent', 'agent', 'sub_agent')
                  OR EXISTS (SELECT 1 FROM public.agents a WHERE a.club_id = m.club_id AND a.user_id = m.user_id AND a.status = 'active'))
            );
          $$;

          CREATE OR REPLACE FUNCTION public.fn_club_bank_role(p_club_id uuid, p_user_id uuid DEFAULT NULL::uuid)
          RETURNS text
          LANGUAGE sql
          STABLE SECURITY DEFINER
          SET search_path TO 'public', 'pg_temp'
          AS $$
            SELECT CASE
              WHEN p_club_id IS NULL THEN NULL
              WHEN EXISTS (SELECT 1 FROM public.clubs c WHERE c.id = p_club_id AND c.owner_id = coalesce(p_user_id, auth.uid())) THEN 'owner'
              ELSE (
                SELECT m.role FROM public.club_members m
                WHERE m.club_id = p_club_id AND m.user_id = coalesce(p_user_id, auth.uid())
                  AND public.fn_cashier_member_is_active(m.club_id, m.user_id)
                LIMIT 1
              )
            END;
          $$;

          CREATE OR REPLACE FUNCTION public.fn_club_cashier_scope(p_club_id uuid, p_user_id uuid DEFAULT NULL::uuid)
          RETURNS text
          LANGUAGE sql
          STABLE SECURITY DEFINER
          SET search_path TO 'public', 'pg_temp'
          AS $$
            SELECT CASE public.fn_club_bank_role(p_club_id, coalesce(p_user_id, auth.uid()))
              WHEN 'owner' THEN 'all'
              WHEN 'co_owner' THEN 'all'
              WHEN 'admin' THEN 'all'
              WHEN 'super_agent' THEN 'downline'
              WHEN 'agent' THEN 'downline'
              WHEN 'sub_agent' THEN 'downline'
              ELSE 'none'
            END;
          $$;

          CREATE OR REPLACE FUNCTION public.fn_club_is_in_downline(p_club_id uuid, p_upline_user_id uuid, p_member_user_id uuid)
          RETURNS boolean
          LANGUAGE sql
          STABLE SECURITY DEFINER
          SET search_path TO 'public', 'pg_temp'
          AS $$
            WITH RECURSIVE chain(parent, depth, path) AS (
              SELECT m.agent_id, 1, ARRAY[m.user_id]
              FROM public.club_members m
              WHERE m.club_id = p_club_id AND m.user_id = p_member_user_id AND m.agent_id IS NOT NULL
                AND p_upline_user_id IS NOT NULL AND p_member_user_id IS NOT NULL AND p_upline_user_id <> p_member_user_id
                AND public.fn_cashier_member_is_active(m.club_id, m.user_id)
              UNION ALL
              SELECT m.agent_id, c.depth + 1, c.path || m.user_id
              FROM chain c
              JOIN public.club_members m ON m.club_id = p_club_id AND m.user_id = c.parent
              WHERE c.depth < 20 AND m.agent_id IS NOT NULL AND NOT m.user_id = ANY(c.path)
                AND public.fn_cashier_member_is_active(m.club_id, m.user_id)
            )
            SELECT EXISTS(SELECT 1 FROM chain WHERE parent = p_upline_user_id);
          $$;

          CREATE OR REPLACE FUNCTION public.fn_can_read_club_member_data(p_club_id uuid, p_user_id uuid)
          RETURNS boolean
          LANGUAGE sql
          STABLE SECURITY DEFINER
          SET search_path TO 'public', 'pg_temp'
          AS $$
            SELECT auth.uid() IS NOT NULL
              AND (
                p_user_id = auth.uid()
                OR CASE public.fn_club_cashier_scope(p_club_id)
                     WHEN 'all' THEN true
                     WHEN 'downline' THEN public.fn_club_is_in_downline(p_club_id, auth.uid(), p_user_id)
                     ELSE false
                   END
              );
          $$;

          CREATE OR REPLACE FUNCTION public.is_club_admin(p_club_id uuid, p_user_id uuid)
          RETURNS boolean
          LANGUAGE sql
          STABLE SECURITY DEFINER
          SET search_path TO 'public', 'pg_temp'
          AS $$
            SELECT EXISTS (SELECT 1 FROM public.clubs c WHERE c.id = p_club_id AND c.owner_id = p_user_id)
                OR EXISTS (
                  SELECT 1 FROM public.club_members m
                  WHERE m.club_id = p_club_id AND m.user_id = p_user_id
                    AND m.role IN ('owner', 'co_owner', 'admin') AND m.status = 'active'
                );
          $$;

          ALTER TABLE public.club_members ENABLE ROW LEVEL SECURITY;
          ALTER TABLE public.agents ENABLE ROW LEVEL SECURITY;
          ALTER TABLE public.player_stats ENABLE ROW LEVEL SECURITY;

          CREATE POLICY "Club staff can read club rosters" ON public.club_members
            AS PERMISSIVE FOR SELECT TO authenticated
            USING (public.is_club_admin(club_id, (SELECT auth.uid())));
          CREATE POLICY "Members can read own club memberships" ON public.club_members
            AS PERMISSIVE FOR SELECT TO authenticated USING (user_id = (SELECT auth.uid()));
          CREATE POLICY "cashier_downline_read" ON public.club_members
            AS PERMISSIVE FOR SELECT TO authenticated USING (false);
          CREATE POLICY "agent_member_boundary" ON public.club_members
            AS RESTRICTIVE FOR SELECT TO authenticated USING (public.fn_can_read_club_member_data(club_id, user_id));

          CREATE POLICY "agents_cashier_scoped_read" ON public.agents
            AS PERMISSIVE FOR SELECT TO authenticated USING (false);
          CREATE POLICY "agent_member_boundary" ON public.agents
            AS RESTRICTIVE FOR SELECT TO authenticated USING (public.fn_can_read_club_member_data(club_id, user_id));

          CREATE POLICY "player_stats_club_member_read" ON public.player_stats
            AS PERMISSIVE FOR SELECT TO authenticated USING (true);
          CREATE POLICY "agent_member_boundary" ON public.player_stats
            AS RESTRICTIVE FOR SELECT TO authenticated USING (public.fn_can_read_club_member_data(club_id, user_id));
        `);

        // Apply Wave 3 migration
        query(MIGRATION_SQL);

        const clubA = '10000000-0000-0000-0000-000000000001';
        const clubB = '10000000-0000-0000-0000-000000000002';
        const ownerA = '20000000-0000-0000-0000-000000000001';
        const adminA = '20000000-0000-0000-0000-000000000002';
        const superAgentA = '20000000-0000-0000-0000-000000000003';
        const subAgentA = '20000000-0000-0000-0000-000000000004';
        const player1 = '20000000-0000-0000-0000-000000000005';
        const player2 = '20000000-0000-0000-0000-000000000006';
        const inactiveAgentA = '20000000-0000-0000-0000-000000000007';
        const playerUnderInactive = '20000000-0000-0000-0000-000000000008';
        const deletedPlayer = '20000000-0000-0000-0000-000000000009';
        const unrelatedPlayer = '20000000-0000-0000-0000-000000000010';
        const ownerB = '20000000-0000-0000-0000-000000000011';

        query(`
          INSERT INTO public.profiles (id, status) VALUES
            ('${ownerA}', 'active'),
            ('${adminA}', 'active'),
            ('${superAgentA}', 'active'),
            ('${subAgentA}', 'active'),
            ('${player1}', 'active'),
            ('${player2}', 'active'),
            ('${inactiveAgentA}', 'active'),
            ('${playerUnderInactive}', 'active'),
            ('${deletedPlayer}', 'deleted'),
            ('${unrelatedPlayer}', 'active'),
            ('${ownerB}', 'active');

          INSERT INTO public.clubs (id, owner_id) VALUES
            ('${clubA}', '${ownerA}'),
            ('${clubB}', '${ownerB}');

          INSERT INTO public.agents (club_id, user_id, status) VALUES
            ('${clubA}', '${superAgentA}', 'active'),
            ('${clubA}', '${subAgentA}', 'active'),
            ('${clubA}', '${inactiveAgentA}', 'suspended');

          INSERT INTO public.club_members (club_id, user_id, role, status, agent_id) VALUES
            ('${clubA}', '${ownerA}', 'owner', 'active', NULL),
            ('${clubA}', '${adminA}', 'admin', 'active', NULL),
            ('${clubA}', '${superAgentA}', 'super_agent', 'active', NULL),
            ('${clubA}', '${subAgentA}', 'sub_agent', 'active', '${superAgentA}'),
            ('${clubA}', '${player1}', 'player', 'active', '${subAgentA}'),
            ('${clubA}', '${player2}', 'player', 'approved', '${superAgentA}'),
            ('${clubA}', '${inactiveAgentA}', 'agent', 'active', '${superAgentA}'),
            ('${clubA}', '${playerUnderInactive}', 'player', 'active', '${inactiveAgentA}'),
            ('${clubA}', '${deletedPlayer}', 'player', 'active', '${superAgentA}'),
            ('${clubA}', '${unrelatedPlayer}', 'player', 'active', NULL),
            ('${clubB}', '${ownerB}', 'owner', 'active', NULL),
            ('${clubB}', '${unrelatedPlayer}', 'player', 'active', NULL);

          INSERT INTO public.player_stats (club_id, user_id, hands_played)
          SELECT club_id, user_id, 10 FROM public.club_members;
        `);

        // 1. Exact equivalence against fn_can_read_club_member_data for every actor
        const actors = [
          ownerA,
          adminA,
          superAgentA,
          subAgentA,
          inactiveAgentA,
          player1,
          unrelatedPlayer,
          ownerB,
        ];

        for (const actor of actors) {
          const out = query(`
            BEGIN;
            DO $$ BEGIN PERFORM set_config('request.jwt.claim.sub', '${actor}', true); END $$;
            SET LOCAL ROLE authenticated;
            WITH visible_stats AS (
              SELECT club_id, user_id FROM public.player_stats
            ),
            oracle AS (
              SELECT club_id, user_id
              FROM public.player_stats
              WHERE public.fn_can_read_club_member_data(club_id, user_id)
            )
            SELECT count(*)::int FROM (
              (SELECT * FROM visible_stats EXCEPT SELECT * FROM oracle)
              UNION ALL
              (SELECT * FROM oracle EXCEPT SELECT * FROM visible_stats)
            ) d;
            ROLLBACK;
          `);
          expect(out, `player_stats visibility mismatch for actor ${actor}`).toBe('0');
        }

        // 2. Super agent sees multi-hop active downline, excludes inactive subtree & deleted player
        const superAgentMembers = query(`
          BEGIN;
          DO $$ BEGIN PERFORM set_config('request.jwt.claim.sub', '${superAgentA}', true); END $$;
          SET LOCAL ROLE authenticated;
          SELECT string_agg(user_id::text, ',' ORDER BY user_id)
          FROM public.club_members
          WHERE club_id = '${clubA}';
          ROLLBACK;
        `);
        expect(superAgentMembers).toBe([superAgentA, subAgentA, player1, player2].sort().join(','));

        // 3. Owner sees all agents in their club
        const ownerAgents = query(`
          BEGIN;
          DO $$ BEGIN PERFORM set_config('request.jwt.claim.sub', '${ownerA}', true); END $$;
          SET LOCAL ROLE authenticated;
          SELECT string_agg(user_id::text, ',' ORDER BY user_id)
          FROM public.agents
          WHERE club_id = '${clubA}';
          ROLLBACK;
        `);
        expect(ownerAgents).toBe([superAgentA, subAgentA, inactiveAgentA].sort().join(','));

        // 4. Unauthenticated (NULL auth.uid()) sees 0 rows
        const anonCount = query(`
          BEGIN;
          DO $$ BEGIN PERFORM set_config('request.jwt.claim.sub', '', true); END $$;
          SET LOCAL ROLE authenticated;
          SELECT count(*)::int FROM public.club_members;
          ROLLBACK;
        `);
        expect(anonCount).toBe('0');

        // 5. Query plan uses Hashed SubPlan and never invokes fn_can_read_club_member_data
        const planText = query(`
          BEGIN;
          DO $$ BEGIN PERFORM set_config('request.jwt.claim.sub', '${superAgentA}', true); END $$;
          SET LOCAL ROLE authenticated;
          EXPLAIN (COSTS OFF) SELECT user_id FROM public.player_stats WHERE club_id = '${clubA}';
          ROLLBACK;
        `);
        expect(planText).toContain('hashed SubPlan');
        expect(planText).not.toContain('fn_can_read_club_member_data');
      } finally {
        if (started) {
          try {
            run('pg_ctl', ['-D', data, '-m', 'immediate', 'stop']);
          } catch {
            // ignore
          }
        }
        rmSync(socket, { recursive: true, force: true });
      }
    }
  );
});
