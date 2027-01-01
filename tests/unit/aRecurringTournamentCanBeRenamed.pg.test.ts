import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';
import { timedSpawnsDue } from '../../server/src/services/ScheduledTournamentService';
import { scheduleOnClock } from '../../src/utils/scheduleTimeZone';
import {
  SCRATCH_POSTGRES_PORT,
  scratchPostgresListenOptions,
  scratchPostgresSocket,
  showServerLogWhenStartFails,
} from '../helpers/scratchPostgres';

/**
 * A RECURRING TOURNAMENT CAN BE RENAMED, AND KEEPS ITS EVENTS WHEN ITS CLOCK
 * CHANGES (2026-12-31), on real isolated PostgreSQL. The dates the engine would
 * post come from the engine's own timedSpawnsDue, so "no second event" is asked
 * the way the engine asks it.
 */
const ROOT = resolve(__dirname, '../..');
const MIGRATION = readFileSync(
  resolve(
    ROOT,
    'supabase/migrations/20261231231934_a_recurring_tournament_can_be_renamed_and_keeps_its_events.sql'
  ),
  'utf8'
);
const CLUB = '10000000-0000-0000-0000-000000000001';
const UNION = '10000000-0000-0000-0000-000000000002';
const OWNER = '10000000-0000-0000-0000-0000000000aa';
const id = (n: number) => `20000000-0000-0000-0000-00000000000${n}`;
const DAILY = [0, 1, 2, 3, 4, 5, 6];
const AHEAD = 72 * 60 * 60 * 1000;

type Clock = { days_of_week: number[]; start_times_utc: string[]; time_zone: string | null };

it('renames in both places, and never posts an event twice when the clock changes', () => {
  const bin = [
    '/opt/homebrew/opt/postgresql@17/bin',
    '/opt/homebrew/bin',
    '/usr/lib/postgresql/18/bin',
    '/usr/lib/postgresql/17/bin',
    '/usr/lib/postgresql/16/bin',
    '/usr/bin',
  ].find((dir) => ['initdb', 'pg_ctl', 'psql'].every((name) => existsSync(`${dir}/${name}`)));
  if (!bin) throw new Error('PostgreSQL binaries are required for the schedule rename regression');
  const asRoot = typeof process.getuid === 'function' && process.getuid() === 0;
  const cache = asRoot ? tmpdir() : resolve(ROOT, 'node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  const scratch = mkdtempSync(resolve(cache, 'schedule-rename-'));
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
      { cwd: scratch, env, input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }
    );
  };
  const sql = (text: string) => run('psql', ['-X', '-v', 'ON_ERROR_STOP=1', '-q'], text);
  const one = (text: string) =>
    run('psql', ['-X', '-At', '-v', 'ON_ERROR_STOP=1', '-c', text]).trim();
  let started = false;
  try {
    run('initdb', ['-D', data, '-A', 'trust']);
    showServerLogWhenStartFails(resolve(scratch, 'postgres.log'), () =>
      run('pg_ctl', [
        '-D',
        data,
        '-l',
        resolve(scratch, 'postgres.log'),
        '-o',
        scratchPostgresListenOptions(socket),
        '-w',
        'start',
      ])
    );
    started = true;
    sql(`CREATE SCHEMA auth; CREATE SCHEMA smarter_private;
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS
        $$ SELECT (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid $$;
      CREATE FUNCTION public.fn_caller_session_is_live() RETURNS boolean LANGUAGE sql STABLE AS
        $$ SELECT (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'session_id') IS NOT NULL $$;
      CREATE FUNCTION public.fn_can_manage_tournament_schedule(u uuid, c uuid, p uuid) RETURNS boolean
        LANGUAGE sql AS $$ SELECT p = '${OWNER}'::uuid $$;
      CREATE TABLE public.tournament_schedules(id uuid PRIMARY KEY, union_id uuid, club_id uuid NOT NULL,
        name text NOT NULL, active boolean NOT NULL DEFAULT true, days_of_week integer[] NOT NULL DEFAULT '{0,1,2,3,4,5,6}',
        start_times_utc text[] NOT NULL DEFAULT '{}', interval_minutes integer, config jsonb NOT NULL,
        time_zone text, updated_at timestamptz NOT NULL DEFAULT now());
      CREATE TABLE public.tournament_schedule_spawns(id bigserial PRIMARY KEY,
        schedule_id uuid NOT NULL REFERENCES public.tournament_schedules(id), spawn_key text NOT NULL UNIQUE,
        tournament_id uuid, created_at timestamptz NOT NULL DEFAULT now());
      -- As installed: an off schedule can claim nothing new.
      CREATE FUNCTION smarter_private.fn_ca_block_retired_schedule_spawn() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          IF NOT (SELECT s.active FROM public.tournament_schedules s WHERE s.id = NEW.schedule_id) THEN
            RAISE EXCEPTION 'SCHEDULE_RETIRED' USING ERRCODE = 'check_violation';
          END IF;
          RETURN NEW;
        END $$;
      CREATE TRIGGER retired BEFORE INSERT ON public.tournament_schedule_spawns
        FOR EACH ROW EXECUTE FUNCTION smarter_private.fn_ca_block_retired_schedule_spawn();`);

    const literal = (value: unknown) => `'${JSON.stringify(value)}'::jsonb`;
    const array = (values: (string | number)[]) => `'{${values.join(',')}}'`;
    const now = new Date();
    const due = (row: Clock) =>
      timedSpawnsDue({ id: id(1), ...row } as never, now, AHEAD).map((d) => ({
        key: d.spawnKey,
        at: d.startTime.toISOString(),
      }));
    const claims = () =>
      JSON.parse(
        one(`SELECT coalesce(jsonb_object_agg(spawn_key, tournament_id), '{}')
          FROM public.tournament_schedule_spawns`)
      ) as Record<string, string>;
    /** Post everything due, change the clock, and list each start the engine would post again. */
    const change = (before: Clock, after: Clock, active = true) => {
      const posted = due(before);
      expect(posted.length).toBeGreaterThan(0);
      const event = (n: number) => `30000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
      sql(`TRUNCATE public.tournament_schedule_spawns, public.tournament_schedules;
        INSERT INTO public.tournament_schedules(id,club_id,name,days_of_week,start_times_utc,config,time_zone)
          VALUES('${id(1)}','${CLUB}','Daily',${array(before.days_of_week)},${array(before.start_times_utc)},
            '{"name":"Daily"}',${before.time_zone ? `'${before.time_zone}'` : 'NULL'});
        ${posted.map((p, i) => `INSERT INTO public.tournament_schedule_spawns(schedule_id,spawn_key,tournament_id) VALUES('${id(1)}','${p.key}','${event(i)}');`).join('\n')}
        UPDATE public.tournament_schedules SET active = ${active};
        UPDATE public.tournament_schedules SET days_of_week=${array(after.days_of_week)},
          start_times_utc=${array(after.start_times_utc)}, time_zone=${after.time_zone ? `'${after.time_zone}'` : 'NULL'};`);
      const held = claims();
      const eventAt = new Map(posted.map((p, i) => [p.at, event(i)]));
      return {
        // The new pass, and a pass that read the schedule just before the change.
        again: due(after).filter((d) => eventAt.has(d.at) && !(d.key in held)).length,
        stale: posted.filter((d) => !(d.key in held)).length,
        // Every start still on the timetable answers to its own event.
        wrong: due(after).filter((d) => eventAt.has(d.at) && held[d.key] !== eventAt.get(d.at))
          .length,
        fresh: due(after).filter((d) => !eventAt.has(d.at) && d.key in held).length,
        held,
      };
    };
    const utc = (times: string[], days = DAILY): Clock => ({
      days_of_week: days,
      start_times_utc: times,
      time_zone: null,
    });
    const moved = (row: Clock, zone = 'America/Chicago') => {
      const next = scheduleOnClock({ ...row, interval_minutes: null, config: {} }, zone);
      if (!next || next === 'split') throw new Error('expected a schedule');
      return next;
    };
    const evening = utc(['01:00', '20:00']);

    expect(
      change(evening, moved(evening)).again,
      'as installed, every posted event would be posted a second time'
    ).toBeGreaterThan(0);

    sql(MIGRATION);
    // It can run again over itself.
    sql(MIGRATION);

    const none = { again: 0, stale: 0, wrong: 0, fresh: 0 };
    expect(change(evening, moved(evening))).toMatchObject(none);
    // One event's new spelling is another's old one: 00:00 becomes 18:00 or 19:00.
    const chicagoNow = Number(moved(utc(['00:00'])).start_times_utc[0].slice(0, 2));
    const chained = utc(['00:00', `${chicagoNow}:00`]);
    expect(change(chained, moved(chained))).toMatchObject({ again: 0, wrong: 0, fresh: 0 });
    // Off when it is moved, and still nothing doubles when it is turned on again.
    expect(change(evening, moved(evening), false)).toMatchObject({ again: 0, wrong: 0, fresh: 0 });
    expect(change(evening, moved(evening, 'Asia/Kolkata'), true)).toMatchObject(none);
    // And back to UTC by the Edit form.
    const chicago = moved(evening);
    expect(change(chicago, evening)).toMatchObject(none);

    // An edit that keeps the digits and changes the zone means new starts: the
    // posted events are left exactly as they were.
    const digits = change(utc(['20:00']), { ...utc(['20:00']), time_zone: 'America/Chicago' });
    expect(Object.keys(digits.held).sort()).toEqual(
      due(utc(['20:00']))
        .map((d) => d.key)
        .sort()
    );

    /** The rename as its owner, or as anybody else. */
    const rename = (which: number, name: string, claim: object = { sub: OWNER, session_id: 'x' }) =>
      JSON.parse(
        one(`SELECT set_config('request.jwt.claims','${JSON.stringify(claim)}',false);
          SELECT public.fn_rename_tournament_schedule('${id(which)}', '${name}')`)
          .split('\n')
          .pop()!
      );
    const seed = (rows: [number, string, object, object?][]) =>
      sql(`TRUNCATE public.tournament_schedule_spawns, public.tournament_schedules;
        ${rows
          .map(
            ([n, name, config, extra = {}]) => `INSERT INTO public.tournament_schedules
              SELECT * FROM jsonb_populate_record(NULL::public.tournament_schedules, ${literal({
                id: id(n),
                club_id: CLUB,
                name,
                active: true,
                days_of_week: DAILY,
                start_times_utc: ['20:00'],
                updated_at: '2026-01-01',
                config: { name, ...config },
                ...extra,
              })});`
          )
          .join('\n')}`);
    const row = (n: number) =>
      JSON.parse(one(`SELECT to_jsonb(s) FROM public.tournament_schedules s WHERE id='${id(n)}'`));

    const art = { mttArtwork: { background: 'new' }, buyIn: 25, blindStructure: [{ level: 1 }] };
    seed([[1, 'Daily 25', art, { active: false }]]);
    const before = row(1);
    expect(rename(1, '  Friday   Night 25 ')).toEqual({
      ok: true,
      schedule_id: id(1),
      name: 'Friday Night 25',
      satellites: 0,
    });
    // The name in both places, and nothing else: on or off, times and artwork stay.
    expect({ ...row(1), updated_at: before.updated_at }).toEqual({
      ...before,
      name: 'Friday Night 25',
      config: { ...before.config, name: 'Friday Night 25' },
    });

    expect(rename(1, '   ')).toEqual({ error: 'name_required' });
    expect(rename(1, 'x'.repeat(45))).toEqual({ error: 'name_too_long' });
    expect(rename(9, 'X')).toEqual({ error: 'schedule_not_found' });
    expect(rename(1, 'X', { sub: CLUB, session_id: 'x' })).toEqual({ error: 'not_authorised' });
    expect(rename(1, 'X', { sub: OWNER })).toEqual({ error: 'not_authenticated' });
    expect(row(1).name).toBe('Friday Night 25');

    // Satellites follow by exact name or by the start of it; one that names its
    // event outright, or another schedule, or another owner's, does not.
    seed([
      [1, 'Sunday Major 10K', {}],
      [2, 'Sat A', { satelliteTargetName: 'Sunday Major 10K' }],
      [3, 'Sat B', { satelliteTargetName: 'sunday major' }],
      [4, 'Sat C', { satelliteTargetName: 'Nightly' }],
      [5, 'Sat D', { satelliteTargetName: 'Sunday Major 10K' }, { union_id: UNION }],
      [6, 'Sunday Major 10K', {}, { active: false }],
    ]);
    expect(rename(1, 'Big Sunday').satellites).toBe(2);
    expect([2, 3, 4, 5].map((n) => row(n).config.satelliteTargetName)).toEqual([
      'Big Sunday',
      'Big Sunday',
      'Nightly',
      'Sunday Major 10K',
    ]);
    // Another active schedule still answers to the words, so the satellite keeps them.
    seed([
      [1, 'Nightly', {}],
      [2, 'Sat', { satelliteTargetName: 'Nightly' }],
      [3, 'Nightly', {}],
    ]);
    expect(rename(1, 'Late Night').satellites).toBe(0);
    expect(row(2).config.satelliteTargetName).toBe('Nightly');

    seed([
      [1, 'Board', { type: 'fixed_board' }],
      [2, 'Owner Event', {}],
      [3, 'Board Sat', { fixedBoard: 'x', satelliteTargetName: 'Owner Event' }],
    ]);
    expect(rename(1, 'X')).toEqual({ error: 'schedule_is_fixed' });
    expect(rename(2, 'X')).toEqual({ error: 'schedule_feeds_the_fixed_board' });
    expect([row(1).name, row(2).name]).toEqual(['Board', 'Owner Event']);

    expect(
      one(`SELECT has_function_privilege('authenticated','public.fn_rename_tournament_schedule(uuid,text)','EXECUTE'),
        has_function_privilege('anon','public.fn_rename_tournament_schedule(uuid,text)','EXECUTE'),
        has_function_privilege('authenticated','smarter_private.fn_ca_schedule_claims_follow_the_clock()','EXECUTE')`)
    ).toBe('t|f|f');
  } finally {
    if (started) run('pg_ctl', ['-D', data, '-m', 'immediate', '-w', 'stop']);
    rmSync(scratch, { recursive: true, force: true });
    rmSync(socket, { recursive: true, force: true });
  }
}, 120_000);
