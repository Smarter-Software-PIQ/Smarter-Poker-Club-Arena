import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { scratchPostgresListenOptions, scratchPostgresSocket } from '../helpers/scratchPostgres';

const MIGRATION_SQL = readFileSync(
  'supabase/migrations/20261215144104_set_based_union_overseer_rls.sql',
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

describe('Wave 4 set-based union_overseer_read RLS (native PostgreSQL 17)', () => {
  it.skipIf(!bin || process.getuid?.() === 0)(
    'matches fn_is_any_union_overseer + fn_union_oversees_club semantics exactly while using a hashed SubPlan',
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
          RETURNS uuid LANGUAGE sql STABLE
          AS $$ SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid $$;

          CREATE TABLE public.unions (id uuid PRIMARY KEY, owner_id uuid NOT NULL);
          CREATE TABLE public.union_admins (union_id uuid NOT NULL, user_id uuid NOT NULL, PRIMARY KEY (union_id, user_id));
          CREATE TABLE public.clubs (id uuid PRIMARY KEY, owner_id uuid NOT NULL, union_id uuid, is_union boolean DEFAULT false);
          CREATE TABLE public.union_clubs (union_id uuid NOT NULL, club_id uuid NOT NULL, PRIMARY KEY (union_id, club_id));
          CREATE TABLE public.club_members (club_id uuid NOT NULL, user_id uuid NOT NULL, role text DEFAULT 'player', status text DEFAULT 'active', PRIMARY KEY (club_id, user_id));
          CREATE TABLE public.agents (club_id uuid NOT NULL, user_id uuid NOT NULL, status text DEFAULT 'active', PRIMARY KEY (club_id, user_id));

          GRANT USAGE ON SCHEMA public, auth TO authenticated, service_role, anon;
          GRANT SELECT ON public.club_members, public.agents TO authenticated, service_role;

          CREATE OR REPLACE FUNCTION public.fn_union_overseer_of_record(p_union_id uuid, p_user_id uuid)
          RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
            SELECT p_union_id IS NOT NULL AND p_user_id IS NOT NULL AND (
              EXISTS (SELECT 1 FROM public.unions u WHERE u.id = p_union_id AND u.owner_id = p_user_id)
              OR EXISTS (SELECT 1 FROM public.union_admins a WHERE a.union_id = p_union_id AND a.user_id = p_user_id)
              OR EXISTS (SELECT 1 FROM public.clubs c WHERE c.id = p_union_id AND COALESCE(c.is_union, false) AND c.owner_id = p_user_id)
              OR EXISTS (SELECT 1 FROM public.club_members m WHERE m.club_id = p_union_id AND m.user_id = p_user_id AND m.role IN ('owner','co_owner','admin') AND m.status IN ('active','approved'))
            );
          $$;

          CREATE OR REPLACE FUNCTION public.fn_is_any_union_overseer(p_user_id uuid)
          RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
            SELECT p_user_id IS NOT NULL AND (
              EXISTS (SELECT 1 FROM public.unions u WHERE u.owner_id = p_user_id)
              OR EXISTS (SELECT 1 FROM public.union_admins a WHERE a.user_id = p_user_id)
              OR EXISTS (SELECT 1 FROM public.clubs c WHERE COALESCE(c.is_union, false) AND c.owner_id = p_user_id)
              OR EXISTS (SELECT 1 FROM public.club_members m JOIN public.clubs c2 ON c2.id = m.club_id AND COALESCE(c2.is_union, false) WHERE m.user_id = p_user_id AND m.role IN ('owner','co_owner','admin') AND m.status IN ('active','approved'))
            );
          $$;

          CREATE OR REPLACE FUNCTION public.fn_union_oversees_club(p_club_id uuid, p_user_id uuid)
          RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
            SELECT p_club_id IS NOT NULL AND p_user_id IS NOT NULL AND public.fn_union_overseer_of_record(
              COALESCE(
                (SELECT uc.union_id FROM public.union_clubs uc WHERE uc.club_id = p_club_id LIMIT 1),
                (SELECT c.union_id FROM public.clubs c WHERE c.id = p_club_id),
                CASE WHEN EXISTS (SELECT 1 FROM public.clubs c WHERE c.id = p_club_id AND c.is_union IS TRUE)
                       OR EXISTS (SELECT 1 FROM public.unions u WHERE u.id = p_club_id)
                     THEN p_club_id END
              ),
              p_user_id
            );
          $$;

          ALTER TABLE public.club_members ENABLE ROW LEVEL SECURITY;
          ALTER TABLE public.agents ENABLE ROW LEVEL SECURITY;

          CREATE POLICY "union_overseer_read" ON public.club_members
            AS PERMISSIVE FOR SELECT TO authenticated
            USING ((SELECT public.fn_is_any_union_overseer((SELECT auth.uid()))) AND public.fn_union_oversees_club(club_id, (SELECT auth.uid())));

          CREATE POLICY "union_overseer_read" ON public.agents
            AS PERMISSIVE FOR SELECT TO authenticated
            USING ((SELECT public.fn_is_any_union_overseer((SELECT auth.uid()))) AND public.fn_union_oversees_club(club_id, (SELECT auth.uid())));
        `);

        // Apply Wave 4 migration
        query(MIGRATION_SQL);

        const u1 = '11000000-0000-0000-0000-000000000001';
        const uClub = '11000000-0000-0000-0000-000000000002';
        const cViaJoin = '12000000-0000-0000-0000-000000000001';
        const cViaCol = '12000000-0000-0000-0000-000000000002';
        const cOther = '12000000-0000-0000-0000-000000000003';

        const unionOwner = '21000000-0000-0000-0000-000000000001';
        const unionAdmin = '21000000-0000-0000-0000-000000000002';
        const unionClubStaff = '21000000-0000-0000-0000-000000000003';
        const outsider = '21000000-0000-0000-0000-000000000004';
        const p1 = '21000000-0000-0000-0000-000000000005';

        query(`
          INSERT INTO public.unions (id, owner_id) VALUES ('${u1}', '${unionOwner}');
          INSERT INTO public.union_admins (union_id, user_id) VALUES ('${u1}', '${unionAdmin}');
          INSERT INTO public.clubs (id, owner_id, union_id, is_union) VALUES
            ('${uClub}', '${unionOwner}', NULL, true),
            ('${cViaJoin}', '${outsider}', NULL, false),
            ('${cViaCol}', '${outsider}', '${uClub}', false),
            ('${cOther}', '${outsider}', NULL, false);
          INSERT INTO public.union_clubs (union_id, club_id) VALUES ('${u1}', '${cViaJoin}');
          INSERT INTO public.club_members (club_id, user_id, role, status) VALUES
            ('${uClub}', '${unionClubStaff}', 'admin', 'active'),
            ('${cViaJoin}', '${p1}', 'player', 'active'),
            ('${cViaCol}', '${p1}', 'player', 'active'),
            ('${cOther}', '${p1}', 'player', 'active');
          INSERT INTO public.agents (club_id, user_id, status) VALUES
            ('${cViaJoin}', '${p1}', 'active'),
            ('${cViaCol}', '${p1}', 'active'),
            ('${cOther}', '${p1}', 'active');
        `);

        for (const actor of [unionOwner, unionAdmin, unionClubStaff, outsider]) {
          const diffs = query(`
            BEGIN;
            DO $$ BEGIN PERFORM set_config('request.jwt.claim.sub', '${actor}', true); END $$;
            SET LOCAL ROLE authenticated;
            WITH visible AS (SELECT club_id, user_id FROM public.club_members),
                 oracle AS (
                   SELECT club_id, user_id FROM public.club_members
                   WHERE public.fn_is_any_union_overseer('${actor}'::uuid)
                     AND public.fn_union_oversees_club(club_id, '${actor}'::uuid)
                 )
            SELECT count(*)::int FROM (
              (SELECT * FROM visible EXCEPT SELECT * FROM oracle)
              UNION ALL
              (SELECT * FROM oracle EXCEPT SELECT * FROM visible)
            ) d;
            ROLLBACK;
          `);
          expect(diffs, `union_overseer_read mismatch for ${actor}`).toBe('0');
        }

        // Unauthenticated sees 0 rows
        const anonCnt = query(`
          BEGIN;
          DO $$ BEGIN PERFORM set_config('request.jwt.claim.sub', '', true); END $$;
          SET LOCAL ROLE authenticated;
          SELECT count(*)::int FROM public.club_members;
          ROLLBACK;
        `);
        expect(anonCnt).toBe('0');

        // EXPLAIN uses hashed SubPlan and never calls fn_union_oversees_club
        const plan = query(`
          BEGIN;
          DO $$ BEGIN PERFORM set_config('request.jwt.claim.sub', '${unionOwner}', true); END $$;
          SET LOCAL ROLE authenticated;
          EXPLAIN (COSTS OFF) SELECT user_id FROM public.club_members WHERE club_id = '${cViaJoin}';
          ROLLBACK;
        `);
        expect(plan).toContain('hashed SubPlan');
        expect(plan).not.toContain('fn_union_oversees_club');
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
