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
 * A MOVED OR RENAMED EVENT IS NUMBERED LIKE A NEW ONE (2026-12-31), on real
 * isolated PostgreSQL. A new event at a held name and minute is numbered since
 * 20261231005323; an owner's edit or a schedule's new start time onto the same
 * name and minute was still refused by the occurrence index.
 */
const ROOT = resolve(__dirname, '../..');
const DIR = resolve(ROOT, 'supabase/migrations');
const read = (suffix: string) =>
  readFileSync(resolve(DIR, readdirSync(DIR).find((f) => f.endsWith(suffix))!), 'utf8');
const FIRST = read('_a_second_same_name_event_is_numbered_not_dropped.sql');
const MIG = read('_a_moved_or_renamed_event_is_numbered_like_a_new_one.sql');

const CLUB = 'e35a73f5-0de0-41e1-83ee-c40dcfef221f';
const A = 'd03dc87c-34f8-4cb8-9ee2-48cc0ab8cfe1';
const B = '24befe27-c275-411b-b6bb-d24f0496c4a4';
const OWNER = 'f27546df-bd66-432e-bf0f-a39aa92ce589';

/** Production's start_time trigger function, byte for byte, on 2026-12-31 (md5 f70cee10). */
const INSTALLED = `CREATE OR REPLACE FUNCTION public.trg_lock_tournament_start_time_during_launch()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_target_id uuid;
  v_target_start timestamptz;
BEGIN
  IF NEW.start_time IS DISTINCT FROM OLD.start_time THEN
    IF EXISTS (
      SELECT 1
        FROM public.tournament_launch_receipts r
       WHERE r.tournament_id = OLD.id
         AND r.completed_at IS NULL
    ) THEN
      RAISE EXCEPTION
        'TOURNAMENT_LAUNCH_START_TIME_LOCKED: an incomplete launch receipt owns the advertised start'
        USING ERRCODE = '55000';
    END IF;

    IF upper(COALESCE(NEW.status, '')) IN ('ANNOUNCED', 'REGISTERING', 'SCHEDULED') THEN
      v_target_id := COALESCE(NEW.satellite_target_id, NEW.satellite_target);
      IF v_target_id IS NOT NULL THEN
        SELECT t.start_time INTO v_target_start
          FROM public.tournaments t
         WHERE t.id = v_target_id;
        IF NEW.start_time IS NULL OR NOT isfinite(NEW.start_time)
           OR v_target_start IS NULL OR NOT isfinite(v_target_start)
           OR NEW.start_time >= v_target_start THEN
          RAISE EXCEPTION 'SATELLITE_NEW_TARGET_SCHEDULE_UNAVAILABLE'
            USING ERRCODE = '22023';
        END IF;
      END IF;

      IF EXISTS (
        SELECT 1
          FROM public.tournaments s
         WHERE COALESCE(s.satellite_target_id, s.satellite_target) = NEW.id
           AND s.id <> NEW.id
           AND upper(COALESCE(s.status, '')) NOT IN ('COMPLETED', 'CANCELLED', 'CANCELED')
           AND (NEW.start_time IS NULL OR NOT isfinite(NEW.start_time)
                OR (s.start_time IS NOT NULL AND NEW.start_time <= s.start_time))
      ) THEN
        RAISE EXCEPTION 'SATELLITE_LIVE_TARGET_SCHEDULE_CONFLICT'
          USING ERRCODE = '22023';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;`;

const STUB = `
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE SCHEMA auth; CREATE SCHEMA smarter_private;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE
  AS $$ SELECT nullif(current_setting('test.uid', true), '')::uuid $$;
CREATE FUNCTION public.fn_ca_text_without_zero_guarantee(t text) RETURNS text LANGUAGE sql IMMUTABLE
  AS $$ SELECT t $$;
CREATE FUNCTION public.fn_ca_satellite_name_for_row(uuid,uuid,text,text,timestamptz,uuid,uuid,uuid)
  RETURNS text LANGUAGE sql STABLE AS $$ SELECT 'Satellite Into Target' $$;
CREATE TABLE smarter_private.tournament_create_receipts (tournament_id uuid);
CREATE TABLE public.tournament_launch_receipts (tournament_id uuid, completed_at timestamptz);
CREATE TABLE public.tournaments (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), club_id uuid,
  tournament_type text DEFAULT 'MTT', status text DEFAULT 'REGISTERING', name text, description text,
  short_description text, start_time timestamptz, schedule_id uuid,
  satellite_target_id uuid, satellite_target uuid);
CREATE UNIQUE INDEX uq_scheduled_tournament_one_live_per_occurrence
  ON public.tournaments USING btree (club_id, tournament_type, name, start_time)
  WHERE status = ANY (ARRAY['ANNOUNCED'::text, 'REGISTERING'::text])
    AND tournament_type = ANY (ARRAY['MTT'::text, 'XMTT'::text]);
${INSTALLED}
CREATE TRIGGER tournament_start_time_locked_during_launch BEFORE UPDATE OF start_time
  ON public.tournaments FOR EACH ROW EXECUTE FUNCTION public.trg_lock_tournament_start_time_during_launch();
`;

it('numbers an event moved or renamed onto another, and still refuses a true duplicate', () => {
  const bin = [
    '/opt/homebrew/opt/postgresql@17/bin',
    '/opt/homebrew/bin',
    '/usr/lib/postgresql/17/bin',
    '/usr/lib/postgresql/18/bin',
    '/usr/lib/postgresql/16/bin',
    '/usr/bin',
  ].find((dir) => ['initdb', 'pg_ctl', 'psql'].every((name) => existsSync(`${dir}/${name}`)));
  if (!bin) throw new Error('PostgreSQL binaries are required for the same-name event regression');
  const asRoot = typeof process.getuid === 'function' && process.getuid() === 0;
  const cache = asRoot ? tmpdir() : resolve(ROOT, 'node_modules/.cache');
  mkdirSync(cache, { recursive: true });
  const scratch = mkdtempSync(resolve(cache, 'moved-event-'));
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
    // The name rule as production has it: the first migration's own preimage, then the file.
    const firstTest = readFileSync(
      resolve(ROOT, 'tests/unit/aSecondSameNameEventIsNumbered.pg.test.ts'),
      'utf8'
    );
    sql(/const INSTALLED = `([\s\S]*?)`;/.exec(firstTest)![1]);
    sql(`REVOKE ALL ON FUNCTION public.fn_ca_tournament_copy_never_says_zero_guarantee() FROM PUBLIC;
      CREATE TRIGGER ac_tournament_copy_never_says_zero_guarantee
        BEFORE INSERT OR UPDATE OF name, description, short_description, satellite_target_id, satellite_target
        ON public.tournaments FOR EACH ROW
        EXECUTE FUNCTION public.fn_ca_tournament_copy_never_says_zero_guarantee();`);
    sql(FIRST);

    const NOON = '2026-12-31 18:00Z';
    const ONE = '2026-12-31 19:00Z';
    const add = (name: string, at: string, schedule: string | null) =>
      one(`INSERT INTO public.tournaments (club_id,name,start_time,schedule_id)
        VALUES ('${CLUB}','${name}','${at}',${schedule ? `'${schedule}'` : 'NULL'}) RETURNING id`).split(
        '\n'
      )[0]!;
    /** fn_update_managed_game's own SET list: name and start_time, always both. */
    const edit = (id: string, name: string, at: string, uid = OWNER) =>
      one(`SELECT set_config('test.uid','${uid}',false); UPDATE public.tournaments
        SET name='${name}', start_time='${at}' WHERE id='${id}' RETURNING name`)
        .split('\n')
        .filter((line) => line !== uid && !line.startsWith('UPDATE '))
        .join('');
    /** The spawner's move: start_time alone, with no person signed in. */
    const move = (id: string, at: string) =>
      one(`UPDATE public.tournaments SET start_time='${at}' WHERE id='${id}' RETURNING name`).split(
        '\n'
      )[0];
    const refused = /uq_scheduled_tournament_one_live_per_occurrence/;

    add('Daily', NOON, A);
    const later = add('Daily', ONE, B);
    expect(() => move(later, NOON), 'the defect: a schedule cannot move its event').toThrow(
      refused
    );
    const hand = add('Evening', ONE, null);
    expect(() => edit(hand, 'Daily', NOON), 'the defect: an owner cannot rename').toThrow(refused);

    sql(MIG);
    expect(move(later, NOON)).toBe('Daily #2');
    expect(edit(hand, 'Daily', NOON)).toBe('Daily #3');
    // Saved again unchanged, an event never collides with itself.
    expect(edit(hand, 'Daily #3', NOON)).toBe('Daily #3');
    // A numbered name moved onto the same numbered name takes the next number.
    const second = add('Daily #2', ONE, null);
    expect(edit(second, 'Daily #2', NOON)).toBe('Daily #4');
    // Moving away keeps the name, and an ordinary edit is untouched.
    expect(edit(second, 'Daily #4', '2026-12-31 21:00Z')).toBe('Daily #4');
    expect(edit(second, 'Night Owl', '2026-12-31 21:00Z')).toBe('Night Owl');
    // The same schedule still cannot hold one occurrence twice.
    const twin = add('Daily', '2027-01-01 18:00Z', B);
    expect(() => move(twin, NOON)).toThrow(refused);
    // A job's unscheduled event is never renamed for it.
    const job = add('Daily', '2027-01-02 18:00Z', null);
    expect(() => move(job, NOON)).toThrow(refused);
    // A launch in progress still owns its start time.
    sql(`INSERT INTO public.tournament_launch_receipts VALUES ('${second}', NULL)`);
    expect(() => edit(second, 'Night Owl', ONE)).toThrow(/TOURNAMENT_LAUNCH_START_TIME_LOCKED/);
    // New events are numbered exactly as before.
    expect(
      one(`INSERT INTO public.tournaments (club_id,name,start_time,schedule_id)
        VALUES ('${CLUB}','Daily','${NOON}','99999999-9999-4999-8999-999999999999') RETURNING name`).split(
        '\n'
      )[0]
    ).toBe('Daily #4');
    expect(() => sql(MIG)).toThrow(/not the pinned text/);
  } finally {
    if (started) run('pg_ctl', ['-D', data, '-m', 'immediate', 'stop']);
    rmSync(scratch, { recursive: true, force: true });
  }
}, 120_000);
