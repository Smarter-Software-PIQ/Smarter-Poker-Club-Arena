/**
 * THE DAILY 100 CHIP MYSTERY BOUNTY, 9:00 PM CHICAGO, 20K GUARANTEED (2026-12-18).
 *
 * Owner: "100 chip daily mystery bounty at 9pm cst 50% of prize pool goes to
 * the mystery bounty pool like always. 20k guarantee". Native PostgreSQL proof
 * of the migration below on a catalog with production's shape (145 entries,
 * 22 active, 186 weekly starts, 260,250 weekly GTD).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const ROOT = resolve(__dirname, '../..');
const MIG = readFileSync(
  join(ROOT, 'supabase/migrations/20261218170258_daily_9_pm_100_chip_mystery_bounty_20k.sql'),
  'utf8'
);

const MIG_SATS = readFileSync(
  join(
    ROOT,
    'supabase/migrations/20261218184808_satellites_run_into_the_daily_100_chip_mystery_bounty.sql'
  ),
  'utf8'
);

const INCREASE = readFileSync(
  join(ROOT, 'supabase/migrations/20261221173101_midway_daily_mystery_bounty_40k_guarantee.sql'),
  'utf8'
);
const NIGHTLY = '099ac5a4-c866-4acb-917c-31337bf468b1';
const SUNDAY = readFileSync(
  join(ROOT, 'supabase/migrations/20261220142805_nightly_35k_runs_on_sundays.sql'),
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
const NEW_ID = 'a70c1028-2100-4000-9000-000000000001';
const KNOCKOUT = '296696e7-7789-44f7-85bc-35b2911ef5cd';
const TEMPLATE = '255eb83a-6c6d-4757-b04e-e659885705d0';
const FEEDERS = ['f54d66e4-4129-4bf1-8f0e-b267e4e08dfa', 'f44bc95c-6f9c-4e88-9aff-b767bab5c5a4'];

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

const uuid = (n: number) => `93000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ALL = [0, 1, 2, 3, 4, 5, 6];
const entry = (
  id: string,
  name: string,
  active: boolean,
  days: number[],
  times: string[],
  config: Record<string, unknown> = {}
) => ({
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

function catalog() {
  const six = ['06:15', '09:15', '11:45', '14:45', '19:45', '23:45'];
  const sixB = ['01:15', '07:45', '10:45', '13:15', '16:15', '21:45'];
  const out = [
    ...FEEDERS.map((id, i) =>
      entry(id, 'Nightly 35K Satellite 5', true, ALL, i === 0 ? six : sixB, {
        type: 'satellite',
        buyIn: 5,
        satelliteSeats: 1,
        satelliteTargetName: 'Nightly 35K (NLH)',
        midwayWeeklyRevision: 'owner-sheet-2026-11-07-v1',
        midwayWeeklyTerms: {
          name: 'Nightly 35K Satellite 5',
          variant: 'satellite',
          buy_in_amount: 4.5,
          buy_in_fee: 0.5,
          rebuy_cost: 5,
          addon_cost: 5,
          satellite_seats: 1,
        },
      })
    ),
    ...['11:15', '13:15', '17:45', '20:15'].map((t, i) =>
      entry(uuid(900 + i), 'Sunday Deep Stack Satellite 30', true, ALL, [t], {
        type: 'satellite',
        satelliteTargetName: 'Sunday 200 Deep Stack',
      })
    ),
    entry(KNOCKOUT, 'Monday Knockout', true, [1], ['21:00'], { buyIn: 30, guaranteedPrize: 750 }),
    entry(TEMPLATE, 'Sunday Night Mystery Bounty', false, [0], ['20:00'], {
      type: 'mystery_bounty',
      buyIn: 50,
      bountyAmount: 25,
      guaranteedPrize: 2500,
      startingStack: 10000,
      mysteryBountyPoolPercent: 100,
      midwaySourceScheduleId: TEMPLATE,
      midwayWeeklyRevision: 'owner-sheet-2026-11-07-v1',
      midwayWeeklyTerms: {
        name: 'Sunday Night Mystery Bounty',
        game_type: 'NLH',
        is_mystery_bounty: true,
        is_pinned: false,
        buy_in_amount: 45,
        buy_in_fee: 5,
        rebuy_cost: 50,
        addon_cost: 50,
        bounty_amount: 25,
        guaranteed_prize: 2500,
        starting_chips: 10000,
        late_reg_levels: 10,
        mystery_bounty_min: 12.5,
        mystery_bounty_max: 250,
        mystery_bounty_pool_percent: 100,
      },
    }),
  ];
  out.push(
    entry(NIGHTLY, 'Nightly 35K (NLH)', true, [1, 2, 3, 4, 5, 6], ['19:00'], {
      buyIn: 35,
      guaranteedPrize: 35000,
      midwayWeeklyTerms: { buy_in_amount: 31.5, buy_in_fee: 3.5, guaranteed_prize: 35000 },
    })
  );
  // 14 more active series: 11 x 5 days + 3 x 4 days = 67 starts, 49,500 GTD.
  for (let i = 0; i < 14; i += 1) {
    const days = i < 11 ? [1, 2, 3, 4, 5] : [1, 2, 3, 4];
    out.push(
      entry(uuid(i + 1), `Active Series ${i + 1}`, true, days, ['12:00'], {
        guaranteedPrize: i === 0 ? 9900 : 0,
      })
    );
  }
  while (out.length < 145)
    out.push(entry(uuid(500 + out.length), `Retired ${out.length}`, false, [1], ['21:00']));
  return out;
}

function bootstrap(db: string, withRows: boolean) {
  ok(
    db,
    `
    DO $r$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN; END IF;
    END $r$;
    CREATE TABLE public.tournaments (
      id uuid PRIMARY KEY, schedule_id uuid, start_time timestamptz, union_id uuid, name text,
      guaranteed_prize numeric, status text, started_at timestamptz, prize_pool_finalized boolean,
      current_players integer, satellite_target_id uuid, updated_at timestamptz
    );
    CREATE FUNCTION public.fn_ca_owner_nightly_35k_admitted(p_old public.tournaments, p_new public.tournaments)
      RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT false $$;
    CREATE FUNCTION public.fn_ca_owner_nightly_20k_admitted(p_old public.tournaments, p_new public.tournaments)
      RETURNS boolean LANGUAGE sql STABLE AS $$
        SELECT false OR public.fn_ca_owner_nightly_35k_admitted(p_old, p_new)
      $$;
    CREATE FUNCTION public.registrations_are_protected() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF OLD.current_players > 0 AND NEW.guaranteed_prize IS DISTINCT FROM OLD.guaranteed_prize
         AND NOT coalesce(public.fn_ca_owner_nightly_20k_admitted(OLD, NEW), false) THEN
        RAISE EXCEPTION 'registered guarantee is locked';
      END IF;
      RETURN NEW;
    END $$;
    CREATE TRIGGER registrations_are_protected BEFORE UPDATE ON public.tournaments
      FOR EACH ROW EXECUTE FUNCTION public.registrations_are_protected();
    CREATE TABLE public.tournament_schedules (
      id uuid PRIMARY KEY, club_id uuid NOT NULL, union_id uuid, name text NOT NULL,
      active boolean NOT NULL DEFAULT true, time_zone text, description text,
      days_of_week integer[] NOT NULL DEFAULT '{}', start_times_utc text[] NOT NULL DEFAULT '{}',
      interval_minutes integer, config jsonb NOT NULL DEFAULT '{}', created_by uuid,
      created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
    CREATE FUNCTION public.fn_ca_midway_weekly_catalog() RETURNS jsonb LANGUAGE sql STABLE
      AS $f$ SELECT $c$${JSON.stringify(catalog())}$c$::jsonb $f$;
    -- Production's a01 board trigger, reduced to what it does for a catalog row.
    CREATE FUNCTION public.board() RETURNS trigger LANGUAGE plpgsql AS $f$
    DECLARE owned jsonb;
    BEGIN
      SELECT value INTO owned FROM jsonb_array_elements(public.fn_ca_midway_weekly_catalog())
       WHERE value->>'id' = NEW.id::text;
      IF owned IS NOT NULL THEN NEW := jsonb_populate_record(NEW, owned); END IF;
      RETURN NEW;
    END $f$;
    CREATE TRIGGER a01 BEFORE INSERT OR UPDATE ON public.tournament_schedules
      FOR EACH ROW EXECUTE FUNCTION public.board();
    ${
      withRows
        ? `INSERT INTO public.tournament_schedules (id, club_id, union_id, name)
           SELECT (e->>'id')::uuid, (e->>'club_id')::uuid, (e->>'union_id')::uuid, e->>'name'
             FROM jsonb_array_elements(public.fn_ca_midway_weekly_catalog()) e;`
        : ''
    }`
  );
}

describe.skipIf(!bin)('the daily 100 chip mystery bounty, 9:00 PM, 20K (native PG)', () => {
  beforeAll(() => {
    mkdirSync(scratchParent, { recursive: true });
    scratch = mkdtempSync(join(scratchParent, 'pg-mystery20k-'));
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
    ok('postgres', 'CREATE DATABASE board; CREATE DATABASE empty_board; CREATE DATABASE posted;');
    bootstrap('board', true);
    bootstrap('empty_board', false);
    bootstrap('posted', true);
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

  const others = `SELECT md5(string_agg((to_jsonb(s) - 'updated_at')::text, ',' ORDER BY id))
      FROM public.tournament_schedules s WHERE id NOT IN ('${NEW_ID}','${KNOCKOUT}')`;

  it('installs on the schema-only rehearsal copy, and adds no row there', () => {
    ok('empty_board', MIG);
    expect(ok('empty_board', 'SELECT count(*) FROM public.tournament_schedules')).toBe('0');
  });

  it('posts the event daily at 21:00 with half of each entry as the bounty, and changes only the Knockout start', () => {
    const before = ok('board', others);
    ok('board', MIG);
    const row = JSON.parse(
      ok('board', `SELECT to_jsonb(s) FROM public.tournament_schedules s WHERE id = '${NEW_ID}'`)
    );
    expect(row).toMatchObject({
      name: '100 Chip Mystery Bounty - 20K GTD (NLH)',
      active: true,
      time_zone: 'America/Chicago',
      days_of_week: ALL,
      start_times_utc: ['21:00'],
    });
    expect(row.config).toMatchObject({
      name: row.name,
      buyIn: 100,
      bountyAmount: 50,
      guaranteedPrize: 20000,
      startingStack: 10000,
      midwaySourceScheduleId: NEW_ID,
      midwayWeeklyRevision: 'owner-sheet-2026-11-07-v1',
    });
    const t = row.config.midwayWeeklyTerms;
    expect(t).toMatchObject({
      name: row.name,
      is_pinned: true,
      is_mystery_bounty: true,
      guaranteed_prize: 20000,
      rebuy_cost: 100,
      addon_cost: 100,
      starting_chips: 10000,
      late_reg_levels: 10,
      mystery_bounty_pool_percent: 100,
    });
    expect(t.buy_in_amount + t.buy_in_fee).toBe(100);
    expect(t.bounty_amount).toBe((t.buy_in_amount + t.buy_in_fee) / 2);
    expect(
      ok(
        'board',
        `SELECT start_times_utc::text || days_of_week::text || (config->>'guaranteedPrize')
           FROM public.tournament_schedules WHERE id = '${KNOCKOUT}'`
      )
    ).toBe('{21:30}{1}750');
    expect(ok('board', others)).toBe(before);
  });

  it('refuses a second install', () => {
    const r = psql('board', MIG);
    expect(r.status).not.toBe(0);
    expect(r.out).toContain('MIDWAY_CATALOG_PREIMAGE_CHANGED');
  });

  it('then runs satellites into it: two series, twelve starts, 15 chips, and nothing else changes', () => {
    const rest = `SELECT md5(string_agg((to_jsonb(s) - 'updated_at')::text, ',' ORDER BY id))
      FROM public.tournament_schedules s WHERE id::text NOT LIKE 'a70c1028-2100-4000-9000-0000000000a%'`;
    const before = ok('board', rest);
    for (const db of ['empty_board', 'board']) ok(db, MIG_SATS);
    expect(ok('empty_board', 'SELECT count(*) FROM public.tournament_schedules')).toBe('0');
    expect(ok('board', rest)).toBe(before);
    const rows = JSON.parse(
      ok(
        'board',
        `SELECT jsonb_agg(to_jsonb(s) ORDER BY id) FROM public.tournament_schedules s
          WHERE config->>'satelliteTargetName' = '100 Chip Mystery Bounty - 20K GTD (NLH)'`
      )
    );
    expect(rows.map((r: { start_times_utc: string[] }) => r.start_times_utc)).toEqual([
      ['06:45', '09:30', '12:15', '15:00', '17:15', '22:15'],
      ['08:15', '11:00', '13:45', '16:00', '18:15', '22:45'],
    ]);
    for (const r of rows) {
      expect(r).toMatchObject({ active: true, days_of_week: ALL, time_zone: 'America/Chicago' });
      expect(r.config).toMatchObject({ type: 'satellite', buyIn: 15, satelliteSeats: 1 });
      expect(r.config.midwayWeeklyTerms).toMatchObject({
        name: '100 Chip Mystery Satellite 15',
        buy_in_amount: 13.5,
        buy_in_fee: 1.5,
        rebuy_cost: 15,
        addon_cost: 15,
        satellite_seats: 1,
      });
    }
    const again = psql('board', MIG_SATS);
    expect(again.status).not.toBe(0);
    expect(again.out).toContain('MIDWAY_CATALOG_PREIMAGE_CHANGED');
  });

  // Both feeder schedules already ran on Sundays when the event was missing.
  // A start count alone would pass while every seat still went to Monday.
  // Match resolveSatelliteTarget's nearest strictly later event in the same union.
  const weekendDestinations = () =>
    JSON.parse(
      ok(
        'board',
        `
      WITH starts AS (
        SELECT s.*, d.day + t.hhmm::time AS local_start
          FROM tournament_schedules s
          CROSS JOIN unnest(s.start_times_utc) t(hhmm)
          CROSS JOIN (SELECT DATE '2026-12-26' + i AS day FROM generate_series(0,2) i) d
         WHERE s.active AND s.time_zone = 'America/Chicago'
           AND extract(dow FROM d.day)::int = ANY(s.days_of_week)
      )
      SELECT jsonb_object_agg(to_char(f.local_start, 'MM-DD HH24:MI'),
                              to_char(dest.local_start, 'MM-DD HH24:MI'))
        FROM starts f
        LEFT JOIN LATERAL (
          SELECT m.local_start FROM starts m
           WHERE m.union_id = f.union_id AND m.id = '${NIGHTLY}'
             AND m.name = f.config->>'satelliteTargetName' AND m.local_start > f.local_start
           ORDER BY m.local_start LIMIT 1
        ) dest ON true
       WHERE f.id IN ('${FEEDERS[0]}','${FEEDERS[1]}')
         AND f.config @> '{"type":"satellite","buyIn":5,"satelliteSeats":1}'::jsonb
         AND NOT (f.config ?| ARRAY['satelliteTargetId','satellite_target_id','satelliteTarget','satellite_target'])
         AND f.local_start BETWEEN '2026-12-26 19:01' AND '2026-12-27 19:45'
    `
      )
    );

  it('routes the Saturday night and Sunday qualifiers to Sunday 7 PM, preserving the rest of the board', () => {
    const qualifiers = [
      '12-26 19:45',
      '12-26 21:45',
      '12-26 23:45',
      '12-27 01:15',
      '12-27 06:15',
      '12-27 07:45',
      '12-27 09:15',
      '12-27 10:45',
      '12-27 11:45',
      '12-27 13:15',
      '12-27 14:45',
      '12-27 16:15',
    ];
    const expectedTargets = (target: string) => ({
      ...Object.fromEntries(qualifiers.map((time) => [time, target])),
      '12-27 19:45': '12-28 19:00',
    });
    expect(weekendDestinations()).toEqual(expectedTargets('12-28 19:00'));
    const rows =
      "SELECT jsonb_object_agg(id, to_jsonb(s) - 'updated_at') FROM tournament_schedules s";
    const expected = JSON.parse(ok('board', rows));
    expect(expected[NIGHTLY].days_of_week).toEqual([1, 2, 3, 4, 5, 6]);
    expected[NIGHTLY].days_of_week = ALL;
    for (const db of ['empty_board', 'board']) ok(db, SUNDAY);
    expect(ok('empty_board', 'SELECT count(*) FROM tournament_schedules')).toBe('0');
    expect(JSON.parse(ok('board', rows))).toEqual(expected);
    expect(weekendDestinations()).toEqual(expectedTargets('12-27 19:00'));
    const again = psql('board', SUNDAY);
    expect(again.status).not.toBe(0);
    expect(again.out).toContain('NIGHTLY_35K_PREIMAGE_CHANGED');
  });

  it('raises the posted and recurring guarantees while preserving entries and feeder destinations', () => {
    const registered = 'd80e43f6-e0c2-4621-b462-a9f83c01dc40';
    const future = 'cf3131a9-ff5e-4f35-b384-0eedc4f7b5bc';
    const started = '47835b26-b42b-4063-8f84-52fbab87dca7';
    const previousName = '100 Chip Mystery Bounty - 20K GTD (NLH)';
    const feeder = uuid(477);
    ok(
      'board',
      `
      INSERT INTO public.tournaments
        (id, schedule_id, union_id, name, guaranteed_prize, status, start_time, started_at, current_players, satellite_target_id)
      VALUES
        ('${registered}', '${NEW_ID}', '${UNION}', '${previousName}', 20000, 'REGISTERING', now() + interval '1 day', NULL, 82, NULL),
        ('${future}', '${NEW_ID}', '${UNION}', '${previousName}', 20000, 'REGISTERING', now() + interval '2 days', NULL, 0, NULL),
        ('${started}', '${NEW_ID}', '${UNION}', '${previousName}', 20000, 'RUNNING', now(), now(), 42, NULL),
        ('${feeder}', NULL, '${UNION}', 'Satellite Into 100 Chip Mystery Bounty (NLH)', 0, 'REGISTERING', now(), NULL, 0, '${registered}');
    `
    );
    expect(
      psql('board', `UPDATE public.tournaments SET guaranteed_prize=40000 WHERE id='${registered}'`)
        .out
    ).toContain('registered guarantee is locked');

    const board =
      "SELECT jsonb_object_agg(id, to_jsonb(s) - 'updated_at') FROM tournament_schedules s";
    const expected = JSON.parse(ok('board', board));
    const series = expected[NEW_ID];
    series.name =
      series.config.name =
      series.config.midwayWeeklyTerms.name =
        '100 Chip Mystery Bounty (NLH)';
    series.config.guaranteedPrize = series.config.midwayWeeklyTerms.guaranteed_prize = 40000;
    for (const row of Object.values(expected) as (typeof series)[]) {
      if (row.config.satelliteTargetName === previousName)
        row.config.satelliteTargetName = series.name;
    }

    for (const db of ['empty_board', 'board']) ok(db, INCREASE);
    expect(JSON.parse(ok('board', board))).toEqual(expected);
    expect(
      ok(
        'board',
        `SELECT guaranteed_prize || ':' || current_players FROM tournaments WHERE id='${registered}'`
      )
    ).toBe('40000:82');
    expect(ok('board', `SELECT guaranteed_prize FROM tournaments WHERE id='${future}'`)).toBe(
      '40000'
    );
    expect(ok('board', `SELECT guaranteed_prize FROM tournaments WHERE id='${started}'`)).toBe(
      '20000'
    );
    expect(ok('board', `SELECT satellite_target_id FROM tournaments WHERE id='${feeder}'`)).toBe(
      registered
    );
    expect(
      psql('board', `UPDATE public.tournaments SET guaranteed_prize=41000 WHERE id='${registered}'`)
        .out
    ).toContain('registered guarantee is locked');
  });

  it('the satellites refuse to install before the event they feed', () => {
    const r = psql('posted', MIG_SATS);
    expect(r.status).not.toBe(0);
    expect(r.out).toContain('MIDWAY_CATALOG_PREIMAGE_CHANGED');
  });

  it('refuses when a Monday Knockout is already posted at the old time, and leaves the board alone', () => {
    ok(
      'posted',
      `INSERT INTO public.tournaments (id, schedule_id, start_time) VALUES (gen_random_uuid(), '${KNOCKOUT}', now() + interval '1 day')`
    );
    const r = psql('posted', MIG);
    expect(r.status).not.toBe(0);
    expect(r.out).toContain('MONDAY_KNOCKOUT_ALREADY_POSTED_AT_THE_OLD_TIME');
    expect(
      ok('posted', `SELECT count(*) FROM public.tournament_schedules WHERE id = '${NEW_ID}'`)
    ).toBe('0');
  });
});
