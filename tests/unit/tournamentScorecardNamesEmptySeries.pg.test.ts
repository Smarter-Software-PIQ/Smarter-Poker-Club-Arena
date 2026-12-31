/**
 * Native PostgreSQL proof for
 * 20261231201611_tournaments_nobody_real_enters_are_named_every_monday.sql:
 * the Monday line names a series that ran and that no real player entered,
 * and says nothing on any other day, for a new series, for a series that ran
 * once, or when a real player entered. Horses and probe accounts are not real
 * players for this reading only.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  SCRATCH_POSTGRES_PORT,
  scratchPostgresListenOptions,
  scratchPostgresSocket,
  showServerLogWhenStartFails,
} from '../helpers/scratchPostgres';

const ROOT = join(__dirname, '..', '..');
const MIG_PATH = join(
  ROOT,
  'supabase/migrations/20261231201611_tournaments_nobody_real_enters_are_named_every_monday.sql'
);
const UNION = 'fade0000-0000-0000-0000-000000000001';

function pgBin(): string | null {
  for (const dir of [
    '/opt/homebrew/opt/postgresql@17/bin',
    '/opt/homebrew/opt/postgresql@16/bin',
    '/opt/homebrew/bin',
    '/usr/lib/postgresql/17/bin',
    '/usr/lib/postgresql/16/bin',
    '/usr/lib/postgresql/15/bin',
    '/usr/bin',
  ]) {
    if (existsSync(join(dir, 'initdb')) && existsSync(join(dir, 'pg_ctl'))) return dir;
  }
  return null;
}

const PG = pgBin();
const suite = PG ? describe : describe.skip;

suite('tournaments nobody real enters are named every Monday (native PostgreSQL)', () => {
  const dir = join(process.env.PG_SCRATCH_PARENT || tmpdir(), `tsc-${process.pid}`);
  const data = join(dir, 'data');
  let sock = '';

  const run = (cmd: string, args: string[]) =>
    spawnSync(join(PG!, cmd), args, {
      encoding: 'utf8',
      env: { ...process.env, PGHOST: sock, PGPORT: SCRATCH_POSTGRES_PORT, PGUSER: 'postgres' },
    });
  const psql = (sql: string) => {
    const r = run('psql', ['-v', 'ON_ERROR_STOP=1', '-tAX', '-d', 'postgres', '-c', sql]);
    return { status: r.status ?? 1, out: (r.stdout + r.stderr).trim() };
  };
  const ok = (sql: string) => {
    const r = psql(sql);
    if (r.status !== 0) throw new Error(`psql failed:\n${r.out}`);
    return r.out;
  };

  // The digest function as production prints it, reduced to the lines this file reads and keeps.
  const bootstrap = `
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE SCHEMA auth; CREATE SCHEMA smarter_private;
    CREATE TABLE auth.users (id uuid PRIMARY KEY, email text);
    CREATE TABLE public.profiles (id uuid PRIMARY KEY, is_horse boolean);
    CREATE TABLE public.tournament_schedules (id uuid PRIMARY KEY, union_id uuid, name text, active boolean, created_at timestamptz);
    CREATE TABLE public.tournaments (id uuid PRIMARY KEY, schedule_id uuid, status text, start_time timestamptz);
    CREATE TABLE public.tournament_players (tournament_id uuid, user_id uuid, rebuys integer);
    CREATE TABLE smarter_private.reliability_alert_classes (priority integer, source_pattern text, alertname_pattern text,
      severity_pattern text, incident_class text, default_severity text, escalate_immediately boolean, is_incident boolean, note text);
    CREATE FUNCTION public.fn_sp_digest_safety_net_counters(date) RETURNS jsonb LANGUAGE sql AS $$ SELECT '[]'::jsonb $$;
    CREATE FUNCTION public.fn_sp_digest_reward_claims(date) RETURNS jsonb LANGUAGE sql AS $$ SELECT '[]'::jsonb $$;
  `;
  const digest = `CREATE OR REPLACE FUNCTION public.fn_sp_digest_attention(p_day date, p_metrics jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
DECLARE a jsonb := '[]'::jsonb;
BEGIN
  -- The stuck horse rule reads max_degraded_run; later patches must keep it.
  a := a || public.fn_sp_digest_safety_net_counters(p_day);
  a := a || public.fn_sp_digest_reward_claims(p_day);

  -- Failed production verification checks (2026-12-17): first in Needs Your Attention.
  RETURN a;
END $function$`;

  // 2027-01-04 is a Monday. The window is the 14 Chicago days before it.
  const seed = `
    INSERT INTO auth.users VALUES
      ('00000000-0000-4000-8000-000000000001', 'player@gmail.com'),
      ('00000000-0000-4000-8000-000000000002', 'horse@smarter.poker'),
      ('00000000-0000-4000-8000-000000000003', 'cert@probe.smarter.poker');
    INSERT INTO public.profiles VALUES
      ('00000000-0000-4000-8000-000000000001', false),
      ('00000000-0000-4000-8000-000000000002', true),
      ('00000000-0000-4000-8000-000000000003', false);
    INSERT INTO public.tournament_schedules VALUES
      ('10000000-0000-4000-8000-000000000001', '${UNION}', 'Played Series', true, '2026-10-01'),
      ('10000000-0000-4000-8000-000000000002', '${UNION}', 'Horse Only Series', true, '2026-10-01'),
      ('10000000-0000-4000-8000-000000000003', '${UNION}', 'New Series', true, '2027-01-01'),
      ('10000000-0000-4000-8000-000000000004', '${UNION}', 'Ran Once Series', true, '2026-10-01'),
      ('10000000-0000-4000-8000-000000000005', '${UNION}', 'Probe Only Series', true, '2026-10-01'),
      ('10000000-0000-4000-8000-000000000006', '${UNION}', 'Retired Series', false, '2026-10-01'),
      ('10000000-0000-4000-8000-000000000007', '20000000-0000-4000-8000-000000000000', 'Another Union', true, '2026-10-01');
    INSERT INTO public.tournaments
      SELECT ('30000000-0000-4000-8000-' || lpad((s.n * 10 + r.n)::text, 12, '0'))::uuid,
             ('10000000-0000-4000-8000-00000000000' || s.n)::uuid, 'COMPLETED',
             ('2026-12-' || (22 + r.n) || ' 19:00-06')::timestamptz
        FROM generate_series(1, 7) s(n), generate_series(1, 2) r(n)
       WHERE NOT (s.n = 4 AND r.n = 2);
    INSERT INTO public.tournament_players
      SELECT t.id, '00000000-0000-4000-8000-000000000002', 1 FROM public.tournaments t;
    INSERT INTO public.tournament_players
      SELECT t.id, '00000000-0000-4000-8000-000000000001', 2 FROM public.tournaments t
       WHERE t.schedule_id = '10000000-0000-4000-8000-000000000001';
    INSERT INTO public.tournament_players
      SELECT t.id, '00000000-0000-4000-8000-000000000003', 0 FROM public.tournaments t
       WHERE t.schedule_id = '10000000-0000-4000-8000-000000000005';
  `;

  beforeAll(() => {
    mkdirSync(dir, { mode: 0o700 });
    sock = scratchPostgresSocket();
    const init = run('initdb', ['-D', data, '-U', 'postgres', '-A', 'trust', '--no-sync']);
    if (init.status !== 0) throw new Error(init.stderr);
    writeFileSync(join(data, 'postgresql.conf'), `fsync = off\n`, { flag: 'a' });
    const log = join(dir, 'pg.log');
    showServerLogWhenStartFails(log, () => {
      const start = run('pg_ctl', [
        '-D',
        data,
        '-l',
        log,
        '-o',
        scratchPostgresListenOptions(sock),
        'start',
      ]);
      if (start.status !== 0) throw new Error(start.stderr);
    });
    ok(bootstrap);
    ok(digest);
    ok(seed);
    // The file pins the digest's production pre-image; this scratch copy is a stand-in for it.
    const mig = readFileSync(MIG_PATH, 'utf8').replace(
      "IS DISTINCT FROM '2988ba4a8c7b78b76111d3fd45138dd5'",
      "IS DISTINCT FROM md5(pg_get_functiondef('public.fn_sp_digest_attention(date,jsonb)'::regprocedure))"
    );
    const file = join(dir, 'migration.sql');
    writeFileSync(file, mig);
    const r = run('psql', ['-v', 'ON_ERROR_STOP=1', '-tAX', '-d', 'postgres', '-f', file]);
    if ((r.status ?? 1) !== 0) throw new Error(r.stdout + r.stderr);
  });

  afterAll(() => {
    run('pg_ctl', ['-D', data, '-m', 'immediate', 'stop']);
    rmSync(dir, { recursive: true, force: true });
  });

  it('the file itself pins the production pre-image of the daily email', () => {
    const sql = readFileSync(MIG_PATH, 'utf8');
    expect(sql).toContain(
      '@replaces-md5: public.fn_sp_digest_attention(date,jsonb)=2988ba4a8c7b78b76111d3fd45138dd5'
    );
    expect(sql).toContain("IS DISTINCT FROM '2988ba4a8c7b78b76111d3fd45138dd5'");
  });

  it('counts runs, real entries with rebuys and real players for each active Midway series', () => {
    expect(
      ok(`SELECT string_agg(name || ':' || runs || ':' || runs_with_real || ':' || real_entries || ':' || real_players, ' | ' ORDER BY name)
            FROM smarter_private.tournament_series_real_entries('2026-12-21 00:00-06', '2027-01-04 00:00-06')`)
    ).toBe(
      'Horse Only Series:2:0:0:0 | New Series:2:0:0:0 | Played Series:2:2:6:1 | Probe Only Series:2:0:0:0 | Ran Once Series:1:0:0:0'
    );
  });

  it('on a Monday names the series that ran twice, are two weeks old and drew no real player', () => {
    const line = JSON.parse(ok(`SELECT public.fn_sp_digest_tournament_scorecard('2027-01-04')`));
    expect(line).toHaveLength(1);
    expect(line[0].rule).toBe('tournaments_nobody_enters');
    expect(line[0].dispatch).toBe(false);
    expect(line[0].title).toBe(
      'No real player entered 2 tournament series in 14 days: Horse Only Series, Probe Only Series'
    );
    expect(line[0].detail.series).toHaveLength(5);
    expect(line[0].detail.series[0]).toEqual({
      name: 'Played Series',
      runs: 2,
      runs_with_real: 2,
      real_entries: 6,
      real_players: 1,
    });
  });

  it('says nothing on any other day, and nothing once a real player enters', () => {
    for (const day of ['2027-01-03', '2027-01-05', '2026-12-31']) {
      expect(ok(`SELECT public.fn_sp_digest_tournament_scorecard('${day}')`)).toBe('[]');
    }
    ok(`INSERT INTO public.tournament_players
          SELECT t.id, '00000000-0000-4000-8000-000000000001', 0 FROM public.tournaments t
           WHERE t.schedule_id IN ('10000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000005')`);
    expect(ok(`SELECT public.fn_sp_digest_tournament_scorecard('2027-01-04')`)).toBe('[]');
  });

  it('the daily email carries the line and survives the scorecard failing', () => {
    ok(`DELETE FROM public.tournament_players WHERE user_id = '00000000-0000-4000-8000-000000000001'
          AND tournament_id IN (SELECT id FROM public.tournaments WHERE schedule_id = '10000000-0000-4000-8000-000000000002')`);
    const monday = JSON.parse(
      ok(`SELECT public.fn_sp_digest_attention('2027-01-04', '{}'::jsonb)`)
    );
    expect(monday.map((i: { rule: string }) => i.rule)).toEqual(['tournaments_nobody_enters']);
    expect(ok(`SELECT public.fn_sp_digest_attention('2027-01-05', '{}'::jsonb)`)).toBe('[]');
    ok('ALTER TABLE public.tournament_players RENAME TO tournament_players_gone');
    const broken = JSON.parse(
      ok(`SELECT public.fn_sp_digest_attention('2027-01-04', '{}'::jsonb)`)
    );
    ok('ALTER TABLE public.tournament_players_gone RENAME TO tournament_players');
    expect(broken.map((i: { rule: string }) => i.rule)).toEqual(['tournament_scorecard_unknown']);
  });

  it('nobody signed in can call it', () => {
    expect(
      ok(`SELECT has_function_privilege('authenticated', 'public.fn_sp_digest_tournament_scorecard(date)', 'EXECUTE')
              || ',' || has_function_privilege('anon', 'public.fn_sp_digest_tournament_scorecard(date)', 'EXECUTE')
              || ',' || has_function_privilege('service_role', 'public.fn_sp_digest_tournament_scorecard(date)', 'EXECUTE')`)
    ).toBe('false,false,true');
  });
});
