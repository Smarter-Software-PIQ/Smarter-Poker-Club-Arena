import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { scratchPostgresListenOptions, scratchPostgresSocket } from '../helpers/scratchPostgres';

const migration = readFileSync(
  'supabase/migrations/20261214094633_read_the_roster_hand_cutoff_once_per_club.sql',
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

it.skipIf(!bin || process.getuid?.() === 0)(
  'resolves one cutoff per roster without changing nullable scope, totals or grants',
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
      CREATE TABLE public.ca_stats_member_record_daily_facts(club_id uuid,user_id int,accounting_cutoff date,hands int);
      INSERT INTO public.ca_stats_member_record_daily_facts
        SELECT md5(club)::uuid,1,day,hands FROM (VALUES ('a'),('b')) clubs(club)
        CROSS JOIN (VALUES (NULL::date,3),('2026-10-01',4),('2026-10-01',5),('2026-09-30',100)) facts(day,hands);
      CREATE SEQUENCE calls;
      CREATE FUNCTION public.fn_ca_launch_accounting_cutoff(text,uuid) RETURNS date LANGUAGE plpgsql STABLE AS $$
      BEGIN
        PERFORM nextval('public.calls');
        RETURN CASE WHEN $2=md5('a')::uuid THEN '2026-10-01'::date END;
      END $$;
      CREATE FUNCTION public.ca_club_roster_rows(p_club_id uuid) RETURNS bigint
      LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public','pg_temp' AS $$
        SELECT sum(r.hands)::bigint FROM public.ca_stats_member_record_daily_facts r
        WHERE r.club_id=p_club_id AND r.accounting_cutoff IS NOT DISTINCT FROM public.fn_ca_launch_accounting_cutoff('club',p_club_id)
      $$;
      REVOKE ALL ON FUNCTION public.ca_club_roster_rows(uuid) FROM PUBLIC;
    `);
      const totals =
        "SELECT ca_club_roster_rows(md5('a')::uuid),ca_club_roster_rows(md5('b')::uuid);";
      const access =
        "SELECT proowner,proacl,prosecdef,proconfig FROM pg_proc WHERE oid='public.ca_club_roster_rows(uuid)'::regprocedure";
      const before = query(access);
      expect(query(totals)).toBe('9|3');
      expect(Number(query('SELECT last_value FROM calls'))).toBeGreaterThan(2);
      query(migration);
      expect(query(access)).toBe(before);
      expect(query('ALTER SEQUENCE calls RESTART;' + totals)).toBe('9|3');
      expect(query('SELECT last_value FROM calls')).toBe('2');
      expect(() => query(migration)).toThrow(/ROSTER_HAND_CUTOFF_SOURCE_CHANGED/);
    } finally {
      if (started) run('pg_ctl', ['-D', data, '-m', 'fast', '-w', 'stop']);
      rmSync(socket, { recursive: true, force: true });
    }
  },
  60000
);
