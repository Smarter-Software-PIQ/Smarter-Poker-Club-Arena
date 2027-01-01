import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  chmodSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';
import {
  SCRATCH_POSTGRES_PORT,
  scratchPostgresListenOptions,
  scratchPostgresSocket,
  showServerLogWhenStartFails,
} from '../helpers/scratchPostgres';

/**
 * A REFUSED SCHEDULED EVENT TELLS ITS MANAGER WHY (2026-12-31), on real
 * isolated PostgreSQL: who may read it, and what makes it go away.
 */
const ROOT = resolve(__dirname, '../..');
const DIR = resolve(ROOT, 'supabase/migrations');
const FILE = readdirSync(DIR).find((f) =>
  f.endsWith('_a_refused_scheduled_event_tells_its_manager_why.sql')
)!;
const MIG = readFileSync(resolve(DIR, FILE), 'utf8');

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [CLUB, UNION, HOUSE] = [id(1), id(2), id(3)];
const [OWNER, CO_OWNER, ADMIN, AGENT, PLAYER, UNION_OWNER, UNION_ADMIN, SUSPENDED] = [
  id(11),
  id(12),
  id(13),
  id(14),
  id(15),
  id(16),
  id(17),
  id(18),
];
const [DAILY, UNION_DAILY] = [id(21), id(22)];

/** fn_can_manage_tournament_schedule and is_club_admin are production's, 2026-12-31. */
const STUB = `
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
CREATE SCHEMA auth; CREATE SCHEMA extensions;
GRANT USAGE ON SCHEMA public, auth TO anon, authenticated, service_role;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE
  AS $$ SELECT nullif(current_setting('test.uid', true), '')::uuid $$;
CREATE TABLE public.clubs (id uuid PRIMARY KEY, owner_id uuid, asset text DEFAULT 'chips',
  lifecycle_status text DEFAULT 'active');
CREATE TABLE public.club_members (club_id uuid, user_id uuid, role text, status text DEFAULT 'active');
CREATE TABLE public.unions (id uuid PRIMARY KEY, owner_id uuid);
CREATE TABLE public.union_admins (union_id uuid, user_id uuid);
CREATE TABLE public.tournament_schedules (id uuid PRIMARY KEY, union_id uuid, club_id uuid NOT NULL,
  name text NOT NULL, active boolean NOT NULL DEFAULT true, updated_at timestamptz DEFAULT now());
CREATE TABLE public.tournament_schedule_spawns (id bigserial PRIMARY KEY, schedule_id uuid,
  spawn_key text UNIQUE, tournament_id uuid, created_at timestamptz DEFAULT now());
GRANT ALL ON public.tournament_schedules, public.tournament_schedule_spawns TO service_role;
CREATE OR REPLACE FUNCTION public.is_club_admin(p_club_id uuid, p_user_id uuid)
 RETURNS boolean LANGUAGE plpgsql STABLE SET search_path TO 'public', 'extensions'
AS $function$
BEGIN
  IF EXISTS (SELECT 1 FROM public.clubs WHERE id=p_club_id AND asset='diamonds') THEN RETURN false; END IF;
    RETURN EXISTS (
        SELECT 1 FROM clubs WHERE id = p_club_id AND owner_id = p_user_id
    ) OR EXISTS (
        SELECT 1 FROM club_members
        WHERE club_id = p_club_id
        AND user_id = p_user_id
        AND role IN ('owner', 'co_owner', 'admin')
        AND status = 'active'
    );
END;
$function$;
CREATE OR REPLACE FUNCTION public.fn_can_manage_tournament_schedule(p_union_id uuid, p_club_id uuid, p_user_id uuid)
 RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $function$
BEGIN
  IF p_user_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.clubs c
     WHERE c.id = p_club_id AND c.lifecycle_status = 'active'
  ) THEN RETURN false; END IF;
  IF p_union_id IS NOT NULL THEN
    RETURN EXISTS (SELECT 1 FROM public.unions u WHERE u.id=p_union_id AND u.owner_id=p_user_id)
        OR EXISTS (SELECT 1 FROM public.union_admins ua WHERE ua.union_id=p_union_id AND ua.user_id=p_user_id);
  END IF;
  RETURN public.is_club_admin(p_club_id,p_user_id);
END
$function$;
REVOKE ALL ON FUNCTION public.fn_can_manage_tournament_schedule(uuid,uuid,uuid) FROM PUBLIC;
INSERT INTO public.clubs (id, owner_id) VALUES ('${CLUB}','${OWNER}'), ('${HOUSE}', NULL);
INSERT INTO public.club_members (club_id, user_id, role, status) VALUES
  ('${CLUB}','${CO_OWNER}','co_owner','active'), ('${CLUB}','${ADMIN}','admin','active'),
  ('${CLUB}','${AGENT}','agent','active'), ('${CLUB}','${PLAYER}','member','active'),
  ('${CLUB}','${SUSPENDED}','admin','suspended');
INSERT INTO public.unions VALUES ('${UNION}','${UNION_OWNER}');
INSERT INTO public.union_admins VALUES ('${UNION}','${UNION_ADMIN}');
INSERT INTO public.tournament_schedules (id, union_id, club_id, name) VALUES
  ('${DAILY}', NULL, '${CLUB}', 'Daily'), ('${UNION_DAILY}', '${UNION}', '${HOUSE}', 'Union Daily');
`;

it('shows a refused event to the schedule managers only, until it is created or changed', () => {
  const bin = [
    '/opt/homebrew/opt/postgresql@17/bin',
    '/opt/homebrew/bin',
    '/usr/lib/postgresql/17/bin',
    '/usr/lib/postgresql/18/bin',
    '/usr/lib/postgresql/16/bin',
    '/usr/bin',
  ].find((dir) => ['initdb', 'pg_ctl', 'psql'].every((name) => existsSync(`${dir}/${name}`)));
  if (!bin) throw new Error('PostgreSQL binaries are required for the schedule refusal regression');
  const asRoot = typeof process.getuid === 'function' && process.getuid() === 0;
  const cache = asRoot ? tmpdir() : resolve(ROOT, 'node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  const scratch = mkdtempSync(resolve(cache, 'schedule-refusal-'));
  if (asRoot) chmodSync(scratch, 0o777);
  const socket = scratchPostgresSocket();
  const data = resolve(scratch, 'data');
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    LC_ALL: 'C',
    PGHOST: socket,
    PGPORT: SCRATCH_POSTGRES_PORT,
    PGDATABASE: 'postgres',
    PGUSER: asRoot ? 'nobody' : process.env.USER || 'runner',
    PGSSLMODE: 'disable',
  };
  delete env.PGSERVICE;
  delete env.PGSERVICEFILE;
  const run = (cmd: string, args: string[], input?: string) => {
    const drop = asRoot && cmd !== 'psql';
    return execFileSync(
      drop ? 'runuser' : `${bin}/${cmd}`,
      drop ? ['-u', 'nobody', '--', `${bin}/${cmd}`, ...args] : args,
      {
        cwd: scratch,
        env,
        input,
        encoding: 'utf8',
        stdio: ['pipe', 'pipe', 'pipe'],
      }
    );
  };
  const sql = (text: string) => run('psql', ['-X', '-v', 'ON_ERROR_STOP=1', '-q'], text);
  const one = (text: string) =>
    run('psql', ['-X', '-At', '-v', 'ON_ERROR_STOP=1', '-c', text]).trim();
  let started = false;
  try {
    run('initdb', ['-D', data, '-A', 'trust']);
    const log = resolve(scratch, 'postgres.log');
    showServerLogWhenStartFails(log, () =>
      run('pg_ctl', [
        '-D',
        data,
        '-l',
        log,
        '-o',
        scratchPostgresListenOptions(socket),
        '-w',
        'start',
      ])
    );
    started = true;
    sql(STUB);
    sql(MIG);

    /** What this player's browser reads, as `reason` lines. */
    const seen = (uid: string, club: string | null = CLUB, union: string | null = null) =>
      run(
        'psql',
        ['-X', '-At', '-q', '-v', 'ON_ERROR_STOP=1'],
        `
        SET test.uid = '${uid}'; SET ROLE authenticated;
        SELECT schedule_name || '=' || reason FROM public.fn_ca_tournament_schedule_refusals(
          ${club ? `'${club}'` : 'NULL'}, ${union ? `'${union}'` : 'NULL'})`
      ).trim();
    /** The engine's own write. */
    const refuse = (schedule: string, key: string, start: string, reason: string) =>
      sql(`SET ROLE service_role;
        INSERT INTO public.tournament_schedule_refusals
          (occurrence_key, schedule_id, occurrence_start, reason, schedule_updated_at, refused_at)
        SELECT '${key}', id, ${start}, '${reason}', updated_at, now()
          FROM public.tournament_schedules WHERE id = '${schedule}'
        ON CONFLICT (occurrence_key) DO UPDATE SET reason = EXCLUDED.reason,
          occurrence_start = EXCLUDED.occurrence_start,
          schedule_updated_at = EXCLUDED.schedule_updated_at, refused_at = EXCLUDED.refused_at`);

    // The engine running today writes nothing: the page reads no rows.
    expect(seen(OWNER)).toBe('');

    refuse(DAILY, 'd1', `now() + interval '1 day'`, 'name_and_time_already_used');
    refuse(UNION_DAILY, 'u1', `now() + interval '1 day'`, 'guarantee_not_covered');
    for (const manager of [OWNER, CO_OWNER, ADMIN])
      expect(seen(manager)).toBe('Daily=name_and_time_already_used');
    for (const other of [AGENT, PLAYER, SUSPENDED, UNION_OWNER, '']) expect(seen(other)).toBe('');
    for (const manager of [UNION_OWNER, UNION_ADMIN])
      expect(seen(manager, null, UNION)).toBe('Union Daily=guarantee_not_covered');
    for (const other of [OWNER, PLAYER]) expect(seen(other, null, UNION)).toBe('');

    // The table itself is closed to every browser, and so is the function to a visitor.
    for (const role of ['anon', 'authenticated'])
      expect(() =>
        sql(`SET ROLE ${role}; SELECT * FROM public.tournament_schedule_refusals`)
      ).toThrow(/permission denied/);
    expect(() =>
      sql(`SET ROLE anon; SELECT * FROM public.fn_ca_tournament_schedule_refusals('${CLUB}', NULL)`)
    ).toThrow(/permission denied/);
    expect(() => refuse(DAILY, 'raw', 'now()', 'ERROR: raw database text')).toThrow(/check/);

    // One row per schedule: the next start, then the last one missed this week.
    refuse(DAILY, 'd2', `now() + interval '2 days'`, 'club_closed');
    refuse(DAILY, 'd0', `now() - interval '1 day'`, 'structure_missing');
    expect(seen(OWNER)).toBe('Daily=name_and_time_already_used');
    sql(`DELETE FROM public.tournament_schedule_refusals WHERE occurrence_key IN ('d1','d2')`);
    expect(seen(OWNER)).toBe('Daily=structure_missing');
    refuse(DAILY, 'd0', `now() - interval '8 days'`, 'structure_missing');
    expect(seen(OWNER)).toBe('');

    // It goes when the occurrence exists; a claim with no event yet is not that.
    refuse(DAILY, 'd1', `now() + interval '1 day'`, 'club_closed');
    sql(
      `INSERT INTO public.tournament_schedule_spawns (schedule_id, spawn_key) VALUES ('${DAILY}','d1')`
    );
    expect(seen(OWNER)).toBe('Daily=club_closed');
    sql(`UPDATE public.tournament_schedule_spawns SET tournament_id = '${id(99)}'`);
    expect(seen(OWNER)).toBe('');

    // An interval schedule's undated refusal goes with the next event it makes.
    refuse(DAILY, 'interval', 'NULL', 'club_closed');
    expect(seen(OWNER)).toBe('Daily=club_closed');
    sql(`INSERT INTO public.tournament_schedule_spawns (schedule_id, spawn_key, tournament_id)
      VALUES ('${DAILY}','minute','${id(98)}')`);
    expect(seen(OWNER)).toBe('');

    // It goes when the schedule is edited, switched off or deleted.
    refuse(DAILY, 'd3', `now() + interval '3 days'`, 'club_closed');
    sql(`UPDATE public.tournament_schedules SET active = false WHERE id = '${DAILY}'`);
    expect(seen(OWNER)).toBe('');
    sql(`UPDATE public.tournament_schedules SET active = true WHERE id = '${DAILY}'`);
    expect(seen(OWNER)).toBe('Daily=club_closed');
    sql(`UPDATE public.tournament_schedules SET updated_at = now() WHERE id = '${DAILY}'`);
    expect(seen(OWNER)).toBe('');
    sql(`DELETE FROM public.tournament_schedules WHERE id = '${DAILY}'`);
    expect(
      one(`SELECT count(*) FROM public.tournament_schedule_refusals WHERE schedule_id = '${DAILY}'`)
    ).toBe('0');
  } finally {
    if (started) run('pg_ctl', ['-D', data, '-m', 'immediate', 'stop']);
    rmSync(scratch, { recursive: true, force: true });
  }
}, 120_000);
