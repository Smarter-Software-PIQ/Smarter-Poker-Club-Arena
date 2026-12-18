/**
 * THE NIGHTLY 35K SATELLITES RUN AROUND THE CLOCK, AND STAY ON (2026-12-17).
 *
 * Owner order 2026-12-17 17:12 Chicago: "there should be satellites to this
 * running throughout the night and day to qualify horses and players into
 * this event every day". Native PG17 proof of
 * 20261217232007_nightly_35k_satellites_run_around_the_clock.sql against a
 * catalog with production's live shape (145 entries; 20 active Midway series,
 * 102 weekly starts, 260,250 weekly GTD; both feeders off, Mon-Sat, one start):
 *
 *   1. On an empty board (the schema-only rehearsal copy) it installs.
 *   2. On the real board it installs: both feeders on, every day, six starts,
 *      none between 4:15 PM and the 7:00 PM event; 22 series, 186 starts,
 *      260,250 GTD; no other row changes.
 *   3. A second install is refused (the preimage it reads is gone).
 *   4. The guard: a catalog change that turns a feeder off, drops a day or
 *      cuts its starts is refused; the same change naming an owner order is
 *      allowed; other rows are never judged by it.
 *   5. 20261218012505 (the daily window): the feeders move off 3:45 and 5:45
 *      AM, the overnight starts are 11:45 PM and 1:15 AM, and the database
 *      carve-out admits exactly those (after 11:00 PM up to 1:30 AM, this
 *      event, the Midway Union) while the Midnight Free Buy keeps its own.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const ROOT = resolve(__dirname, '../..');
const MIG = readFileSync(
  join(ROOT, 'supabase/migrations/20261217232007_nightly_35k_satellites_run_around_the_clock.sql'),
  'utf8'
);

const MIG_NIGHT = readFileSync(
  join(ROOT, 'supabase/migrations/20261218012505_nightly_35k_satellites_run_into_the_night.sql'),
  'utf8'
);

const bin = [
  process.env.PG_BIN,
  process.env.PG17_BINDIR,
  '/opt/homebrew/opt/postgresql@17/bin',
  '/opt/homebrew/bin',
  '/usr/lib/postgresql/18/bin',
  '/usr/lib/postgresql/17/bin',
  '/usr/lib/postgresql/16/bin',
  '/usr/bin',
].find((dir) => dir && ['initdb', 'pg_ctl', 'psql'].every((n) => existsSync(`${dir}/${n}`)));

const scratchParent =
  process.env.PG_SCRATCH_PARENT ||
  process.env.RUNNER_TEMP ||
  (existsSync('/Volumes/SmarterWork/agent-work/extreme-capacity')
    ? '/Volumes/SmarterWork/agent-work/extreme-capacity'
    : tmpdir());

const UNION = 'fade0000-0000-0000-0000-000000000001';
const NIGHTLY = '099ac5a4-c866-4acb-917c-31337bf468b1';
const FEEDER_1 = 'f54d66e4-4129-4bf1-8f0e-b267e4e08dfa';
const FEEDER_2 = 'f44bc95c-6f9c-4e88-9aff-b767bab5c5a4';
const SUNDAY_SAT = 'b0b18d55-26de-428c-a016-6963e67433fe';

let scratch = '';
let started = false;
const env: NodeJS.ProcessEnv = { ...process.env, LC_ALL: 'C', LANG: 'C' };
for (const k of Object.keys(env)) if (k.startsWith('PG')) delete env[k];

function psql(db: string, sql: string) {
  const r = spawnSync(
    `${bin}/psql`,
    [
      '-h',
      join(scratch, 's'),
      '-p',
      '5432',
      '-U',
      'postgres',
      '-d',
      db,
      '-X',
      '-q',
      '-A',
      '-t',
      '-v',
      'ON_ERROR_STOP=1',
    ],
    { input: sql, encoding: 'utf8', env, maxBuffer: 16 * 1024 * 1024 }
  );
  return {
    status: r.status ?? 1,
    out: (r.stdout ?? '') + (r.stderr ?? ''),
    stdout: (r.stdout ?? '').trim(),
  };
}
function ok(db: string, sql: string) {
  const r = psql(db, sql);
  expect(r.status, r.out.slice(-3000)).toBe(0);
  return r.stdout;
}

type Entry = Record<string, unknown>;
const entry = (
  id: string,
  name: string,
  active: boolean,
  days: number[],
  times: string[],
  config: Record<string, unknown>
): Entry => ({
  id,
  name,
  active,
  club_id: UNION,
  union_id: UNION,
  time_zone: 'America/Chicago',
  description: 'Owner Weekly Schedule, November 7, 2026',
  days_of_week: days,
  start_times_utc: times,
  interval_minutes: null,
  config: { name, ...config },
});
const uuid = (n: number) => `93000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

/** Production's live shape on 2026-12-17: 145 entries, 20 active, 102 starts, 260,250 GTD. */
function catalog(): Entry[] {
  const all = [0, 1, 2, 3, 4, 5, 6];
  const out: Entry[] = [
    entry(NIGHTLY, 'Nightly 35K (NLH)', true, [1, 2, 3, 4, 5, 6], ['19:00'], {
      type: 'rebuy',
      buyIn: 35,
      guaranteedPrize: 35000,
    }),
    entry(SUNDAY_SAT, 'Sunday Deep Stack Satellite 25', true, all, ['11:15'], {
      type: 'satellite',
      buyIn: 25,
      satelliteSeats: 3,
      satelliteTargetName: 'Sunday 200 Deep Stack',
    }),
    ...[uuid(901), uuid(902), uuid(903)].map((id, i) =>
      entry(id, 'Sunday Deep Stack Satellite 30', true, all, [['13:15', '17:45', '20:15'][i]], {
        type: 'satellite',
        buyIn: 30,
        satelliteSeats: 1,
        satelliteTargetName: 'Sunday 200 Deep Stack',
      })
    ),
  ];
  // 15 other active series: 68 starts, 50,250 GTD (8 x 4 days + 6 x 5 days + 1 x 6 days).
  for (let i = 0; i < 15; i += 1) {
    const days = i < 8 ? [1, 2, 3, 4] : i < 14 ? [1, 2, 3, 4, 5] : [1, 2, 3, 4, 5, 6];
    out.push(
      entry(uuid(i + 1), `Active Series ${i + 1}`, true, days, ['12:00'], {
        type: 'mtt',
        buyIn: 10,
        guaranteedPrize: i === 14 ? 8375 : 0,
      })
    );
  }
  out.push(
    entry(FEEDER_1, 'Nightly 35K Satellite 5', false, [1, 2, 3, 4, 5, 6], ['14:45'], {
      type: 'satellite',
      buyIn: 5,
      satelliteSeats: 1,
      guaranteedPrize: 0,
      satelliteTargetName: 'Nightly 35K (NLH)',
    }),
    entry(FEEDER_2, 'Nightly 35K Satellite 5', false, [1, 2, 3, 4, 5, 6], ['16:15'], {
      type: 'satellite',
      buyIn: 5,
      satelliteSeats: 1,
      guaranteedPrize: 0,
      satelliteTargetName: 'Nightly 35K (NLH)',
    })
  );
  while (out.length < 145)
    out.push(
      entry(uuid(500 + out.length), `Retired Series ${out.length}`, false, [1], ['10:00'], {
        type: 'mtt',
      })
    );
  return out;
}

const catalogFn = (json: string) => `
  CREATE OR REPLACE FUNCTION public.fn_ca_midway_weekly_catalog()
   RETURNS jsonb LANGUAGE sql STABLE SET search_path TO 'pg_catalog', 'public'
  AS $function$ SELECT $midway_cat$${json}$midway_cat$::jsonb; $function$;`;

function bootstrap(db: string, withRows: boolean) {
  ok(
    db,
    `
    DO $r$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN; END IF;
    END $r$;
    CREATE SCHEMA smarter_private;
    -- Production's O(1) zone check (20261208074455).
    CREATE FUNCTION public.fn_schedule_time_zone_is_known(p_zone text) RETURNS boolean
     LANGUAGE plpgsql STABLE SET search_path TO 'pg_catalog' AS $z$
    BEGIN
      IF p_zone IS NULL THEN RETURN true; END IF;
      IF p_zone NOT IN ('UTC', 'GMT') AND p_zone !~ '^[A-Z][A-Za-z]+/[A-Za-z0-9_+-]+(/[A-Za-z0-9_+-]+)?$' THEN RETURN false; END IF;
      PERFORM pg_catalog.timezone(p_zone, '2000-01-01 00:00:00+00'::timestamptz);
      RETURN true;
    EXCEPTION WHEN invalid_parameter_value THEN RETURN false;
    END $z$;
    -- Production's daily window policy and its carve-out before 20261218012505.
    CREATE TABLE smarter_private.daily_window_policy (
      singleton boolean PRIMARY KEY, time_zone text NOT NULL, window_start time NOT NULL,
      window_end time NOT NULL, spin_sng_stop time NOT NULL, last_hand time NOT NULL,
      first_tournament_start time NOT NULL, last_tournament_start time NOT NULL);
    INSERT INTO smarter_private.daily_window_policy
      VALUES (true, 'America/Chicago', '04:00', '06:00', '03:00', '03:58', '06:00', '23:00');
    CREATE FUNCTION smarter_private.daily_window_start_carveout(p_union_id uuid, p_club_id uuid, p_name text, p_local_start time)
     RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path TO 'pg_catalog' AS $f$
     SELECT coalesce((p_union_id='${UNION}'::uuid OR p_club_id='${UNION}'::uuid)
       AND p_name='Midnight Free Buy (NLH)' AND p_local_start='00:30'::time,false) $f$;
    CREATE TABLE public.tournament_schedules (
      id uuid PRIMARY KEY, club_id uuid NOT NULL, union_id uuid, name text NOT NULL,
      active boolean NOT NULL DEFAULT true, time_zone text NOT NULL DEFAULT 'America/Chicago',
      description text, days_of_week integer[] NOT NULL DEFAULT '{}', start_times_utc text[] NOT NULL DEFAULT '{}',
      interval_minutes integer, config jsonb NOT NULL DEFAULT '{}',
      created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
    ${catalogFn(JSON.stringify(catalog()))}
    -- Production's a01 board trigger, reduced to what it does for a catalog row.
    CREATE FUNCTION public.fn_tournament_schedule_board_is_hard_coded() RETURNS trigger LANGUAGE plpgsql AS $f$
    DECLARE owned jsonb;
    BEGIN
      IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
      IF NEW.union_id = '${UNION}'::uuid THEN
        SELECT value INTO owned FROM jsonb_array_elements(public.fn_ca_midway_weekly_catalog()) WHERE value->>'id' = NEW.id::text;
        IF owned IS NOT NULL THEN NEW := jsonb_populate_record(NEW, owned); END IF;
      END IF;
      RETURN NEW;
    END $f$;
    -- Production's grants: service_role writes the board directly; the policy
    -- row and the carve-out are postgres-only; the catalog is service_role's.
    GRANT USAGE ON SCHEMA smarter_private TO service_role, authenticated, anon;
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.tournament_schedules TO service_role;
    REVOKE ALL ON smarter_private.daily_window_policy FROM PUBLIC;
    REVOKE ALL ON FUNCTION smarter_private.daily_window_start_carveout(uuid, uuid, text, time) FROM PUBLIC;
    REVOKE ALL ON FUNCTION public.fn_ca_midway_weekly_catalog() FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION public.fn_ca_midway_weekly_catalog() TO service_role;
    ALTER FUNCTION public.fn_tournament_schedule_board_is_hard_coded() SECURITY DEFINER;
    CREATE TRIGGER a01_tournament_schedule_board_is_hard_coded BEFORE INSERT OR DELETE OR UPDATE ON public.tournament_schedules
      FOR EACH ROW EXECUTE FUNCTION public.fn_tournament_schedule_board_is_hard_coded();
    ${
      withRows
        ? `INSERT INTO public.tournament_schedules (id, club_id, union_id, name)
           SELECT (e->>'id')::uuid, (e->>'club_id')::uuid, (e->>'union_id')::uuid, e->>'name'
             FROM jsonb_array_elements(public.fn_ca_midway_weekly_catalog()) e;`
        : ''
    }
  `
  );
}

/** A catalog change that rewrites one entry, the way every Midway migration does, then touches the row. */
const changeFeeder = (id: string, patch: Record<string, unknown>, ownerOrder?: string) => `
  BEGIN;
  ${ownerOrder ? `SET LOCAL ca.nightly_35k_satellites_owner_order = '${ownerOrder}';` : ''}
  DO $c$
  DECLARE v jsonb;
  BEGIN
    SELECT jsonb_agg(CASE WHEN e->>'id' = '${id}' THEN e || '${JSON.stringify(patch)}'::jsonb ELSE e END ORDER BY o)
      INTO v FROM jsonb_array_elements(public.fn_ca_midway_weekly_catalog()) WITH ORDINALITY t(e, o);
    EXECUTE 'CREATE OR REPLACE FUNCTION public.fn_ca_midway_weekly_catalog() RETURNS jsonb LANGUAGE sql STABLE AS $b$ SELECT '
      || quote_literal(v::text) || '::jsonb $b$';
  END $c$;
  UPDATE public.tournament_schedules SET updated_at = clock_timestamp() WHERE id = '${id}';
  SELECT active::text || '|' || cardinality(days_of_week) || '|' || cardinality(start_times_utc)
    FROM public.tournament_schedules WHERE id = '${id}';
  ROLLBACK;`;

describe.skipIf(!bin)(
  '20261217232007 the Nightly 35K satellites run around the clock (native PG17)',
  () => {
    beforeAll(() => {
      mkdirSync(scratchParent, { recursive: true });
      scratch = mkdtempSync(join(scratchParent, 'pg-sat35k-'));
      mkdirSync(join(scratch, 's'));
      execFileSync(
        `${bin}/initdb`,
        ['-D', join(scratch, 'd'), '-U', 'postgres', '-A', 'trust', '--no-sync', '-E', 'UTF8'],
        {
          env,
          stdio: 'pipe',
        }
      );
      execFileSync(
        `${bin}/pg_ctl`,
        [
          '-D',
          join(scratch, 'd'),
          '-l',
          join(scratch, 'pg.log'),
          '-o',
          `-k ${join(scratch, 's')} -h "" -p 5432`,
          '-w',
          'start',
        ],
        { env, stdio: 'pipe' }
      );
      started = true;
      ok('postgres', 'CREATE DATABASE board; CREATE DATABASE empty_board;');
      bootstrap('board', true);
      bootstrap('empty_board', false);
    }, 60_000);

    afterAll(() => {
      if (started && bin) {
        try {
          execFileSync(`${bin}/pg_ctl`, ['-D', join(scratch, 'd'), '-m', 'immediate', 'stop'], {
            env,
            stdio: 'pipe',
          });
        } catch {
          /* already stopped */
        }
      }
      if (scratch) rmSync(scratch, { recursive: true, force: true });
    });

    it('installs on an empty board, the schema-only rehearsal copy', () => {
      ok('empty_board', MIG);
      expect(
        ok(
          'empty_board',
          `SELECT count(*) FROM jsonb_array_elements(public.fn_ca_midway_weekly_catalog()) e
          WHERE e->>'id' IN ('${FEEDER_1}','${FEEDER_2}') AND (e->>'active')::boolean`
        )
      ).toBe('2');
    });

    it('turns both feeders on, every day, twelve starts, none in the last stretch before 7:00 PM, and changes nothing else', () => {
      const before = ok(
        'board',
        `SELECT string_agg(id || ':' || active || ':' || days_of_week::text || ':' || start_times_utc::text, ',' ORDER BY id)
         FROM public.tournament_schedules WHERE id NOT IN ('${FEEDER_1}','${FEEDER_2}')`
      );
      ok('board', MIG);
      expect(
        ok(
          'board',
          `SELECT string_agg(id || '|' || active || '|' || days_of_week::text || '|' || array_to_string(start_times_utc, ','), E'\\n' ORDER BY id)
           FROM public.tournament_schedules WHERE id IN ('${FEEDER_1}','${FEEDER_2}')`
        ).split('\n')
      ).toEqual([
        `${FEEDER_2}|true|{0,1,2,3,4,5,6}|01:45,05:45,09:45,13:15,16:15,21:45`,
        `${FEEDER_1}|true|{0,1,2,3,4,5,6}|03:45,07:45,11:45,14:45,19:45,23:45`,
      ]);
      expect(
        ok(
          'board',
          `SELECT count(*) || '|' || sum(cardinality(days_of_week) * cardinality(start_times_utc)) || '|' ||
                sum(cardinality(days_of_week) * cardinality(start_times_utc) * coalesce((config->>'guaranteedPrize')::numeric, 0))
           FROM public.tournament_schedules WHERE active AND union_id = '${UNION}'`
        )
      ).toBe('22|186|260250');
      expect(
        ok(
          'board',
          `SELECT string_agg(id || ':' || active || ':' || days_of_week::text || ':' || start_times_utc::text, ',' ORDER BY id)
           FROM public.tournament_schedules WHERE id NOT IN ('${FEEDER_1}','${FEEDER_2}')`
        )
      ).toBe(before);
      expect(
        ok(
          'board',
          `SELECT count(*) FROM public.tournament_schedules s, unnest(s.start_times_utc) st
          WHERE s.id IN ('${FEEDER_1}','${FEEDER_2}') AND st > '16:15' AND st < '19:00'`
        )
      ).toBe('0');
    });

    it('refuses a second install', () => {
      const r = psql('board', MIG);
      expect(r.status).not.toBe(0);
      expect(r.out).toMatch(/(MIDWAY_CATALOG|NIGHTLY_35K_FEEDER)_PREIMAGE_CHANGED/);
    });

    it('refuses turning a feeder off, dropping a day or cutting its starts with no owner order', () => {
      for (const [id, patch] of [
        [FEEDER_1, { active: false }],
        [FEEDER_2, { days_of_week: [1, 2, 3, 4, 5, 6] }],
        [FEEDER_1, { start_times_utc: ['14:45'] }],
      ] as const) {
        const r = psql('board', changeFeeder(id, patch as Record<string, unknown>));
        expect(r.status, JSON.stringify(patch)).not.toBe(0);
        expect(r.out).toContain('NIGHTLY_35K_SATELLITES_STAY_ON');
      }
      // A short reason is not an owner order.
      const short = psql('board', changeFeeder(FEEDER_1, { active: false }, 'tidy up'));
      expect(short.status).not.toBe(0);
      expect(short.out).toContain('NIGHTLY_35K_SATELLITES_STAY_ON');
    });

    it('allows the same change when the transaction names the owner order', () => {
      expect(
        ok(
          'board',
          changeFeeder(
            FEEDER_1,
            { active: false },
            'Owner 2027-01-05 10:00 Chicago: pause the Nightly satellites'
          )
        )
      ).toBe('false|7|6');
    });

    it('never judges another row, and the feeders are still on afterwards', () => {
      expect(ok('board', changeFeeder(SUNDAY_SAT, { active: false }))).toBe('false|7|1');
      expect(
        ok(
          'board',
          `SELECT count(*) FROM public.tournament_schedules WHERE id IN ('${FEEDER_1}','${FEEDER_2}') AND active`
        )
      ).toBe('2');
    });
    it('moves the feeders out of the close and runs them into the night (20261218012505)', () => {
      for (const db of ['empty_board', 'board']) ok(db, MIG_NIGHT);
      expect(
        ok(
          'board',
          `SELECT string_agg(id || '|' || active || '|' || days_of_week::text || '|' || array_to_string(start_times_utc, ','), E'\\n' ORDER BY id)
           FROM public.tournament_schedules WHERE id IN ('${FEEDER_1}','${FEEDER_2}')`
        ).split('\n')
      ).toEqual([
        `${FEEDER_2}|true|{0,1,2,3,4,5,6}|01:15,07:45,10:45,13:15,16:15,21:45`,
        `${FEEDER_1}|true|{0,1,2,3,4,5,6}|06:15,09:15,11:45,14:45,19:45,23:45`,
      ]);
      expect(
        ok(
          'board',
          `SELECT count(*) || '|' || sum(cardinality(days_of_week) * cardinality(start_times_utc)) || '|' ||
                sum(cardinality(days_of_week) * cardinality(start_times_utc) * coalesce((config->>'guaranteedPrize')::numeric, 0))
           FROM public.tournament_schedules WHERE active AND union_id = '${UNION}'`
        )
      ).toBe('22|186|260250');
      const carve = (name: string, t: string, club = UNION) =>
        ok(
          'board',
          `SELECT smarter_private.daily_window_start_carveout('${club}', '${club}', '${name}', '${t}'::time)`
        );
      expect(carve('Nightly 35K Satellite 5', '23:45')).toBe('t');
      expect(carve('Nightly 35K Satellite 5', '01:15')).toBe('t');
      expect(carve('Nightly 35K Satellite 5', '01:30')).toBe('t');
      expect(carve('Nightly 35K Satellite 5', '01:31')).toBe('f');
      expect(carve('Nightly 35K Satellite 5', '03:45')).toBe('f');
      expect(carve('Nightly 35K Satellite 5', '05:45')).toBe('f');
      expect(carve('Sunday Deep Stack Satellite 30', '23:45')).toBe('f');
      expect(
        carve('Nightly 35K Satellite 5', '23:45', '002c2d27-9584-4e52-835a-bb2be148fc81')
      ).toBe('f');
      expect(carve('Midnight Free Buy (NLH)', '00:30')).toBe('t');
      expect(carve('Midnight Free Buy (NLH)', '00:31')).toBe('f');
      // The board now refuses an active start the engine would never post,
      // from any writer; an inactive row and the carved-out times are fine.
      const insert = (name: string, active: boolean, times: string[]) =>
        psql(
          'board',
          `INSERT INTO public.tournament_schedules (id, club_id, union_id, name, active, start_times_utc, days_of_week)
         VALUES (gen_random_uuid(), '002c2d27-9584-4e52-835a-bb2be148fc81', NULL, '${name}', ${active},
                 ARRAY[${times.map((t) => `'${t}'`).join(',')}], ARRAY[1])`
        );
      const early = insert('Dawn Patrol', true, ['03:00']);
      expect(early.status).not.toBe(0);
      expect(early.out).toContain('SCHEDULE_START_THE_ENGINE_NEVER_POSTS');
      expect(insert('Late Owl', true, ['23:30']).out).toContain(
        'SCHEDULE_START_THE_ENGINE_NEVER_POSTS'
      );
      expect(insert('Dawn Patrol', false, ['03:00']).status).toBe(0);
      expect(insert('Lunch Rush', true, ['12:00', '23:00', '06:00']).status).toBe(0);
      // service_role (the engine) writes the board directly and holds none of
      // the postgres-only reads the guard makes: it still gets the guard's own
      // answer, never a permission error, and an ordinary write goes through.
      const asService = (sql: string) => psql('board', `SET ROLE service_role; ${sql}`);
      const svcBad = asService(
        `INSERT INTO public.tournament_schedules (id, club_id, name, active, start_times_utc, days_of_week)
       VALUES (gen_random_uuid(), '002c2d27-9584-4e52-835a-bb2be148fc81', 'Dawn Patrol', true, ARRAY['03:00'], ARRAY[1])`
      );
      expect(svcBad.status).not.toBe(0);
      expect(svcBad.out).toContain('SCHEDULE_START_THE_ENGINE_NEVER_POSTS');
      expect(svcBad.out).not.toMatch(/permission denied/i);
      const svcOk = asService(
        `UPDATE public.tournament_schedules SET updated_at = clock_timestamp() WHERE id IN ('${FEEDER_1}','${FEEDER_2}');
       INSERT INTO public.tournament_schedules (id, club_id, name, active, start_times_utc, days_of_week)
       VALUES (gen_random_uuid(), '002c2d27-9584-4e52-835a-bb2be148fc81', 'Brunch Stack', true, ARRAY['10:00'], ARRAY[1]);`
      );
      expect(svcOk.status, svcOk.out).toBe(0);
      // Installed once: a second run reads a preimage that is gone.
      const again = psql('board', MIG_NIGHT);
      expect(again.status).not.toBe(0);
      expect(again.out).toMatch(/PREIMAGE_CHANGED/);
    });
  }
);
