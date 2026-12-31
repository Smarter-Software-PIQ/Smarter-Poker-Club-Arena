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
 * A SECOND EVENT WITH THE SAME NAME IS NUMBERED, NOT DROPPED (2026-12-30), on
 * real isolated PostgreSQL.
 *
 * POW poker's owner saved two daily tournaments with one name and one start
 * time, a 20 chip and a 5 chip entry. The spawner's insert of the second was
 * refused by uq_scheduled_tournament_one_live_per_occurrence every minute and
 * the event never appeared.
 */
const ROOT = resolve(__dirname, '../..');
const DIR = resolve(ROOT, 'supabase/migrations');
const FILE = readdirSync(DIR).find((f) =>
  f.endsWith('_a_second_same_name_event_is_numbered_not_dropped.sql')
)!;
const MIG = readFileSync(resolve(DIR, FILE), 'utf8');

const CLUB = 'e35a73f5-0de0-41e1-83ee-c40dcfef221f';
const OTHER_CLUB = 'c0000000-0000-4000-8000-000000000001';
const TWENTY = 'd03dc87c-34f8-4cb8-9ee2-48cc0ab8cfe1';
const FIVE = '24befe27-c275-411b-b6bb-d24f0496c4a4';
const OWNER = 'f27546df-bd66-432e-bf0f-a39aa92ce589';
const NAME = 'NLH 0.05/0.10';

/** Production's function, byte for byte, on 2026-12-30 (md5 fa76c521). */
const INSTALLED = `CREATE OR REPLACE FUNCTION public.fn_ca_tournament_copy_never_says_zero_guarantee()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_satellite_name text;
BEGIN
  NEW.name := public.fn_ca_text_without_zero_guarantee(NEW.name);
  NEW.description := public.fn_ca_text_without_zero_guarantee(NEW.description);
  NEW.short_description := public.fn_ca_text_without_zero_guarantee(NEW.short_description);
  IF NEW.satellite_target_id IS NOT NULL OR NEW.satellite_target IS NOT NULL THEN
    v_satellite_name := public.fn_ca_satellite_name_for_row(
      NEW.id, NEW.club_id, NEW.tournament_type, NEW.status, NEW.start_time,
      NEW.schedule_id, NEW.satellite_target_id, NEW.satellite_target);
    IF v_satellite_name IS NOT NULL THEN
      NEW.name := v_satellite_name;
    END IF;
  END IF;
  RETURN NEW;
END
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
CREATE TABLE public.tournaments (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), club_id uuid,
  tournament_type text DEFAULT 'MTT', status text DEFAULT 'REGISTERING', name text, description text,
  short_description text, start_time timestamptz DEFAULT '2026-12-31 18:00Z', schedule_id uuid,
  satellite_target_id uuid, satellite_target uuid);
CREATE UNIQUE INDEX uq_scheduled_tournament_one_live_per_occurrence
  ON public.tournaments USING btree (club_id, tournament_type, name, start_time)
  WHERE status = ANY (ARRAY['ANNOUNCED'::text, 'REGISTERING'::text])
    AND tournament_type = ANY (ARRAY['MTT'::text, 'XMTT'::text]);
${INSTALLED}
REVOKE ALL ON FUNCTION public.fn_ca_tournament_copy_never_says_zero_guarantee() FROM PUBLIC;
CREATE TRIGGER ac_tournament_copy_never_says_zero_guarantee
  BEFORE INSERT OR UPDATE OF name, description, short_description, satellite_target_id, satellite_target
  ON public.tournaments FOR EACH ROW EXECUTE FUNCTION public.fn_ca_tournament_copy_never_says_zero_guarantee();
CREATE TRIGGER tournaments_lz_copy_follows_the_level_clock BEFORE INSERT ON public.tournaments
  FOR EACH ROW EXECUTE FUNCTION public.fn_ca_tournament_copy_never_says_zero_guarantee();
`;

it('numbers a second event of the same name and minute, and still refuses a true duplicate', () => {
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
  const scratch = mkdtempSync(resolve(cache, 'same-name-event-'));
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
    type Row = { schedule?: string; club?: string; name?: string; uid?: string; more?: string };
    const add = ({ schedule, club = CLUB, name = NAME, uid = '', more }: Row) =>
      one(`SELECT set_config('test.uid','${uid}',false); INSERT INTO public.tournaments
        (club_id,name,schedule_id${more ? ',' + more.split('=')[0] : ''}) VALUES
        ('${club}','${name}',${schedule ? `'${schedule}'` : 'NULL'}${more ? ',' + more.split('=')[1] : ''})
        RETURNING name`)
        .split('\n')
        .filter((line) => line !== uid && !line.startsWith('INSERT '))
        .join('');
    const refused = /uq_scheduled_tournament_one_live_per_occurrence/;

    expect(add({ schedule: TWENTY })).toBe(NAME);
    expect(() => add({ schedule: FIVE }), 'the defect: the second event is refused').toThrow(
      refused
    );

    sql(MIG);
    expect(add({ schedule: FIVE })).toBe(`${NAME} #2`);
    // Each schedule still gets one copy of its own occurrence, numbered or not.
    expect(() => add({ schedule: TWENTY })).toThrow(refused);
    expect(() => add({ schedule: FIVE })).toThrow(refused);
    // A third, by hand, by a signed-in person.
    expect(add({ uid: OWNER })).toBe(`${NAME} #3`);
    // Even when the unnumbered one has begun, the numbered schedule is not doubled.
    sql(`UPDATE public.tournaments SET status='RUNNING' WHERE schedule_id='${TWENTY}'`);
    expect(() => add({ schedule: FIVE })).toThrow(refused);

    // Another club, another minute: untouched.
    expect(add({ schedule: FIVE, club: OTHER_CLUB })).toBe(NAME);
    expect(add({ schedule: FIVE, more: `start_time='2027-01-01 18:00Z'` })).toBe(NAME);
    // Seat-first boards may repeat a name and never carry a number.
    expect(add({ name: 'Turbo', more: `tournament_type='SNG'` })).toBe('Turbo');
    expect(add({ name: 'Turbo', more: `tournament_type='SNG'` })).toBe('Turbo');
    // A satellite keeps the name its own rule gives it.
    expect(add({ schedule: FIVE, more: `satellite_target='${TWENTY}'` })).toBe(
      'Satellite Into Target'
    );

    // A server job writing one unscheduled event twice is still refused, and a
    // schedule still stands down for it.
    expect(add({ name: 'Free Buy' })).toBe('Free Buy');
    expect(() => add({ name: 'Free Buy' })).toThrow(refused);
    expect(() => add({ name: 'Free Buy', schedule: FIVE })).toThrow(refused);
    // One a person created is a different event from the schedule's.
    expect(add({ name: 'By Hand', uid: OWNER })).toBe('By Hand');
    sql(`INSERT INTO smarter_private.tournament_create_receipts
      SELECT id FROM public.tournaments WHERE name='By Hand'`);
    expect(add({ name: 'By Hand', schedule: FIVE })).toBe('By Hand #2');
    // An owner's rename is theirs: nothing is numbered on an update.
    sql(`UPDATE public.tournaments SET name='Renamed' WHERE name='By Hand #2'`);
    expect(one(`SELECT count(*) FROM public.tournaments WHERE name='Renamed'`)).toBe('1');
    // Installed once: the pinned preimage refuses a second run.
    expect(() => sql(MIG)).toThrow(/not the pinned text/);
  } finally {
    if (started) run('pg_ctl', ['-D', data, '-m', 'immediate', 'stop']);
    rmSync(scratch, { recursive: true, force: true });
  }
}, 120_000);
