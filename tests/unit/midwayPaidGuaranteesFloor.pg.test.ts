/**
 * MIDWAY PAID GUARANTEES FLOOR (2026-12-21).
 *
 * Owner: raise every non-freeroll guaranteed tournament under 1,000 chips:
 *   - 250 guarantees -> 500 GTD ("500 Chip Guarantee." in short_description)
 *   - 500 and 750 guarantees -> 1,000 GTD ("1,000 Chip Guarantee." in short_description)
 * Leave both guaranteed Free Buys (Morning 250, Afternoon 500) untouched.
 *
 * Native PostgreSQL proof of 20261222055000_midway_paid_guarantees_floor.sql
 * covering the catalog projection, tournament_schedules trigger sync, satellite
 * feeder invariants, open unstarted occurrences (with and without registered
 * players), running events, and untouched Free Buys.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const ROOT = resolve(__dirname, '../..');
const MIG = readFileSync(
  join(ROOT, 'supabase/migrations/20261222055000_midway_paid_guarantees_floor.sql'),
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

const PAID_TO_500 = [
  {
    id: '496fe7e6-28a9-4383-9038-692fcf48fa0a',
    name: 'Sunrise Bounty (NLH)',
    buyIn: 5.5,
    gtd: 250,
    nextGtd: 500,
    prefix: '500 Chip Guarantee.',
    desc: '5,000 Starting Chips. 5 Minute Levels. Late Registration Through Level 12.',
  },
  {
    id: '9e781e73-bc37-400b-a2e9-fb9cef8ff859',
    name: 'Lunch Rush (NLH Deep)',
    buyIn: 10,
    gtd: 250,
    nextGtd: 500,
    prefix: '500 Chip Guarantee.',
    desc: '5,000 Starting Chips. 5 Minute Levels. Late Registration Through Level 12.',
  },
  {
    id: '95091bcf-72e8-4bbc-8fc0-5aaaa4aba45b',
    name: 'Happy Hour Bounty (NLH)',
    buyIn: 10,
    gtd: 250,
    nextGtd: 500,
    prefix: '500 Chip Guarantee.',
    desc: '5,000 Starting Chips. 5 Minute Levels. Late Registration Through Level 12.',
  },
  {
    id: 'f62b4f5e-9cdb-4be3-b96a-2512b8435ce7',
    name: 'Last Chance Six-Card PLO',
    buyIn: 10,
    gtd: 250,
    nextGtd: 500,
    prefix: '500 Chip Guarantee.',
    desc: '5,000 Starting Chips. 5 Minute Levels. Late Registration Through Level 12.',
  },
] as const;

const PAID_TO_1000 = [
  {
    id: 'b14c7932-f32b-4481-9106-3e78b14623c6',
    name: 'Afternoon Deep Stack (NLH)',
    buyIn: 15,
    gtd: 500,
    nextGtd: 1000,
    prefix: '1,000 Chip Guarantee.',
    desc: '10,000 Starting Chips. 8 Minute Levels. Late Registration Through Level 12.',
  },
  {
    id: '02c9209a-eb36-4baf-9bca-b698d3d2f99d',
    name: 'Dinner Break PLO (PLO4)',
    buyIn: 20,
    gtd: 500,
    nextGtd: 1000,
    prefix: '1,000 Chip Guarantee.',
    desc: '5,000 Starting Chips. 8 Minute Levels. Late Registration Through Level 12.',
  },
  {
    id: 'c7c8d9f5-c2dc-47ac-8832-adf4c574419c',
    name: 'Wednesday PLO Stack',
    buyIn: 20,
    gtd: 500,
    nextGtd: 1000,
    prefix: '1,000 Chip Guarantee.',
    desc: '10,000 Starting Chips. 8 Minute Levels. Late Registration Through Level 12.',
  },
  {
    id: '296696e7-7789-44f7-85bc-35b2911ef5cd',
    name: 'Monday Knockout',
    buyIn: 30,
    gtd: 750,
    nextGtd: 1000,
    prefix: '1,000 Chip Guarantee.',
    desc: '10,000 Starting Chips. 8 Minute Levels. Late Registration Through Level 10.',
  },
] as const;

const ALL_TARGETS = [...PAID_TO_500, ...PAID_TO_1000];
const MORNING_FREE_BUY = 'a4e5ac92-019f-415a-b4c4-fb95bc037ecc';
const AFTERNOON_FREE_BUY = '9a1b9e88-0bee-4f24-a0b6-f4dee36be24b';
const NIGHTLY_35K = '099ac5a4-c866-4acb-917c-31337bf468b1';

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

const sat = (id: string, name: string, target: string, times: string[]) => ({
  id,
  name,
  active: true,
  club_id: UNION,
  union_id: UNION,
  time_zone: 'America/Chicago',
  description: 'Owner Weekly Schedule, November 7, 2026',
  days_of_week: [0, 1, 2, 3, 4, 5, 6],
  start_times_utc: times,
  interval_minutes: null,
  config: {
    name,
    type: 'satellite',
    buyIn: 15,
    guaranteedPrize: 0,
    satelliteTargetName: target,
    midwayWeeklyRevision: 'owner-sheet-2026-11-07-v1',
    midwayWeeklyTerms: { name, guaranteed_prize: 0 },
  },
});

function buildCatalog() {
  const rows = [
    ...ALL_TARGETS.map((e) => ({
      id: e.id,
      name: e.name,
      active: true,
      club_id: UNION,
      union_id: UNION,
      time_zone: 'America/Chicago',
      description: 'Owner Weekly Schedule, November 7, 2026',
      days_of_week: [0, 1, 2, 3, 4, 5, 6],
      start_times_utc: ['14:00'],
      interval_minutes: null,
      config: {
        name: e.name,
        type: 'fixed_board',
        buyIn: e.buyIn,
        guaranteedPrize: e.gtd,
        midwayWeeklyRevision: 'owner-sheet-2026-11-07-v1',
        midwayWeeklyTerms: {
          name: e.name,
          guaranteed_prize: e.gtd,
          short_description: e.desc,
        },
      },
    })),
    {
      id: MORNING_FREE_BUY,
      name: 'Morning Free Buy (NLH)',
      active: true,
      club_id: UNION,
      union_id: UNION,
      time_zone: 'America/Chicago',
      description: 'Owner Weekly Schedule, November 7, 2026',
      days_of_week: [0, 1, 2, 3, 4, 5, 6],
      start_times_utc: ['08:30'],
      interval_minutes: null,
      config: {
        name: 'Morning Free Buy (NLH)',
        type: 'fixed_board',
        buyIn: 0,
        guaranteedPrize: 250,
        midwayWeeklyRevision: 'owner-sheet-2026-11-07-v1',
        midwayWeeklyTerms: {
          name: 'Morning Free Buy (NLH)',
          guaranteed_prize: 250,
          short_description: null,
        },
      },
    },
    {
      id: AFTERNOON_FREE_BUY,
      name: 'Afternoon Free Buy (NLH)',
      active: true,
      club_id: UNION,
      union_id: UNION,
      time_zone: 'America/Chicago',
      description: 'Owner Weekly Schedule, November 7, 2026',
      days_of_week: [0, 1, 2, 3, 4, 5, 6],
      start_times_utc: ['16:30'],
      interval_minutes: null,
      config: {
        name: 'Afternoon Free Buy (NLH)',
        type: 'fixed_board',
        buyIn: 0,
        guaranteedPrize: 500,
        midwayWeeklyRevision: 'owner-sheet-2026-11-07-v1',
        midwayWeeklyTerms: {
          name: 'Afternoon Free Buy (NLH)',
          guaranteed_prize: 500,
          short_description: null,
        },
      },
    },
    {
      id: NIGHTLY_35K,
      name: 'Nightly 35K (NLH)',
      active: true,
      club_id: UNION,
      union_id: UNION,
      time_zone: 'America/Chicago',
      description: 'Owner Weekly Schedule, November 7, 2026',
      days_of_week: [0, 1, 2, 3, 4, 5, 6],
      start_times_utc: ['20:00'],
      interval_minutes: null,
      config: {
        name: 'Nightly 35K (NLH)',
        type: 'rebuy',
        buyIn: 35,
        guaranteedPrize: 35000,
        midwayWeeklyRevision: 'owner-sheet-2026-11-07-v1',
        midwayWeeklyTerms: {
          name: 'Nightly 35K (NLH)',
          guaranteed_prize: 35000,
          short_description:
            '15,000 Starting Chips. 10 Minute Levels. Late Registration Through Level 10.',
        },
      },
    },
    // Exact 8 active satellites feeding the three headline events.
    sat('f54d66e4-4129-4bf1-8f0e-b267e4e08dfa', 'Nightly 35K Satellite 5', 'Nightly 35K (NLH)', [
      '08:15',
      '10:15',
      '12:15',
      '14:15',
      '16:15',
      '18:15',
    ]),
    sat('f44bc95c-6f9c-4e88-9aff-b767bab5c5a4', 'Nightly 35K Satellite 5', 'Nightly 35K (NLH)', [
      '09:15',
      '11:15',
      '13:15',
      '15:15',
      '17:15',
      '19:15',
    ]),
    sat(
      'a70c1028-2100-4000-9000-0000000000a1',
      '100 Chip Mystery Satellite 15',
      '100 Chip Mystery Bounty (NLH)',
      ['08:45', '10:45', '12:45', '14:45', '16:45', '18:45']
    ),
    sat(
      'a70c1028-2100-4000-9000-0000000000a2',
      '100 Chip Mystery Satellite 15',
      '100 Chip Mystery Bounty (NLH)',
      ['09:45', '11:45', '13:45', '15:45', '17:45', '19:45']
    ),
    sat(
      'b0b18d55-26de-428c-a016-6963e67433fe',
      'Sunday Deep Stack Satellite 25',
      'Sunday 200 Deep Stack',
      ['11:15']
    ),
    sat(
      'ef80591d-882c-4f10-ac25-43218fa2a865',
      'Sunday Deep Stack Satellite 30',
      'Sunday 200 Deep Stack',
      ['13:15']
    ),
    sat(
      'e7ffa8ec-1748-4c3b-9a83-f4cc2de40ea4',
      'Sunday Deep Stack Satellite 30',
      'Sunday 200 Deep Stack',
      ['15:15']
    ),
    sat(
      '048f4390-509c-4485-aa6d-cba7ce9960f5',
      'Sunday Deep Stack Satellite 30',
      'Sunday 200 Deep Stack',
      ['17:15']
    ),
  ];
  return JSON.stringify(rows).replaceAll("'", "''");
}

function schemaSql() {
  return `
    DO $$ BEGIN
      CREATE ROLE anon;
      CREATE ROLE authenticated;
      CREATE ROLE service_role;
    EXCEPTION WHEN duplicate_object THEN NULL; END $$;

    CREATE TABLE public.tournaments (
      id uuid PRIMARY KEY,
      schedule_id uuid,
      union_id uuid,
      name text,
      guaranteed_prize numeric DEFAULT 0,
      short_description text,
      free_buy boolean DEFAULT false,
      status text DEFAULT 'REGISTERING',
      start_time timestamptz NOT NULL,
      started_at timestamptz,
      prize_pool_finalized boolean DEFAULT false,
      current_players integer DEFAULT 0,
      updated_at timestamptz DEFAULT now()
    );

    CREATE FUNCTION public.fn_ca_midway_daily_mystery_40k_admitted(
      p_old public.tournaments, p_new public.tournaments
    ) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT false $$;

    CREATE FUNCTION public.fn_ca_owner_nightly_20k_admitted(
      p_old public.tournaments, p_new public.tournaments
    ) RETURNS boolean LANGUAGE sql STABLE AS $$
      SELECT false
        OR public.fn_ca_midway_daily_mystery_40k_admitted(p_old, p_new)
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
      id uuid PRIMARY KEY,
      club_id uuid NOT NULL,
      union_id uuid,
      name text NOT NULL,
      active boolean NOT NULL DEFAULT true,
      time_zone text,
      description text,
      days_of_week integer[],
      start_times_utc text[],
      interval_minutes integer,
      config jsonb NOT NULL DEFAULT '{}'::jsonb,
      updated_at timestamptz DEFAULT now()
    );

    CREATE FUNCTION public.fn_ca_midway_weekly_catalog() RETURNS jsonb
      LANGUAGE sql STABLE AS $f$ SELECT '${buildCatalog()}'::jsonb $f$;

    CREATE FUNCTION public.fn_tournament_schedule_board_is_hard_coded()
      RETURNS trigger LANGUAGE plpgsql AS $$
    DECLARE owned jsonb;
    BEGIN
      SELECT value INTO owned
        FROM jsonb_array_elements(public.fn_ca_midway_weekly_catalog())
       WHERE value->>'id' = NEW.id::text;
      IF owned IS NOT NULL THEN
        NEW := jsonb_populate_record(NEW, owned);
      END IF;
      RETURN NEW;
    END $$;

    CREATE TRIGGER a01_tournament_schedule_board_is_hard_coded
      BEFORE INSERT OR UPDATE ON public.tournament_schedules
      FOR EACH ROW EXECUTE FUNCTION public.fn_tournament_schedule_board_is_hard_coded();
  `;
}

describe.skipIf(!bin)('Midway paid guarantees floor (native PostgreSQL)', () => {
  beforeAll(() => {
    scratch = mkdtempSync(join(scratchParent, 'p-'));
    mkdirSync(join(scratch, 's'));
    execFileSync(`${bin}/initdb`, ['-D', join(scratch, 'd'), '-U', 'postgres', '-A', 'trust'], {
      env,
      stdio: 'pipe',
    });
    execFileSync(
      `${bin}/pg_ctl`,
      [
        '-D',
        join(scratch, 'd'),
        '-l',
        join(scratch, 'pg.log'),
        '-o',
        `-k ${join(scratch, 's')} -h '' -p 5432 -F`,
        'start',
      ],
      { env, stdio: 'pipe' }
    );
    started = true;

    for (const db of ['empty_board', 'board']) {
      ok('postgres', `CREATE DATABASE ${db};`);
      ok(db, schemaSql());
    }
    ok(
      'board',
      `
      INSERT INTO public.tournament_schedules
        (id, club_id, union_id, name, active, time_zone, description, days_of_week, start_times_utc, interval_minutes, config)
      SELECT (e->>'id')::uuid, (e->>'club_id')::uuid, (e->>'union_id')::uuid, e->>'name',
             (e->>'active')::boolean, e->>'time_zone', e->>'description',
             ARRAY(SELECT jsonb_array_elements_text(e->'days_of_week')::int),
             ARRAY(SELECT jsonb_array_elements_text(e->'start_times_utc')),
             (e->>'interval_minutes')::int, e->'config'
        FROM jsonb_array_elements(public.fn_ca_midway_weekly_catalog()) e;
    `
    );
  }, 60_000);

  afterAll(() => {
    if (started) {
      spawnSync(`${bin}/pg_ctl`, ['-D', join(scratch, 'd'), '-m', 'immediate', 'stop'], { env });
    }
    if (scratch) rmSync(scratch, { recursive: true, force: true });
  });

  it('raises 250 paid events to 500 and 500/750 paid events to 1,000 with descriptions, preserving freerolls and running events', () => {
    const reg250 = '11111111-1111-4111-8111-111111111111';
    const reg750 = '22222222-2222-4222-8222-222222222222';
    const open500 = '33333333-3333-4333-8333-333333333333';
    const runningOcc = '44444444-4444-4444-8444-444444444444';
    const morningFbOcc = '55555555-5555-4555-8555-555555555555';
    const afternoonFbOcc = '66666666-6666-4666-8666-666666666666';

    ok(
      'board',
      `
      INSERT INTO public.tournaments
        (id, schedule_id, union_id, name, guaranteed_prize, short_description, free_buy, status, start_time, started_at, current_players)
      VALUES
        ('${reg250}', '${PAID_TO_500[0].id}', '${UNION}', '${PAID_TO_500[0].name}', 250, '${PAID_TO_500[0].desc}', false, 'REGISTERING', now() + interval '2 hours', NULL, 4),
        ('${reg750}', '${PAID_TO_1000[3].id}', '${UNION}', '${PAID_TO_1000[3].name}', 750, '${PAID_TO_1000[3].desc}', false, 'REGISTERING', now() + interval '3 hours', NULL, 7),
        ('${open500}', '${PAID_TO_1000[0].id}', '${UNION}', '${PAID_TO_1000[0].name}', 500, '${PAID_TO_1000[0].desc}', false, 'REGISTERING', now() + interval '1 day', NULL, 0),
        ('${runningOcc}', '${PAID_TO_1000[1].id}', '${UNION}', '${PAID_TO_1000[1].name}', 500, '${PAID_TO_1000[1].desc}', false, 'RUNNING', now(), now(), 16),
        ('${morningFbOcc}', '${MORNING_FREE_BUY}', '${UNION}', 'Morning Free Buy (NLH)', 250, 'Free Entry. Midway Promo Funds Your Entry. 250 Chip Guarantee. 1-Chip Rebuys And Add-Ons For The First Hour. No Rake.', true, 'REGISTERING', now() + interval '1 day', NULL, 400),
        ('${afternoonFbOcc}', '${AFTERNOON_FREE_BUY}', '${UNION}', 'Afternoon Free Buy (NLH)', 500, 'All-In Or Fold. Free Entry. Midway Promo Funds Your Entry. 500 Chip Guarantee. 1-Chip Rebuys And Add-Ons For The First Hour. No Rake.', true, 'REGISTERING', now() + interval '1 day', NULL, 300);
    `
    );

    expect(
      psql('board', `UPDATE public.tournaments SET guaranteed_prize=500 WHERE id='${reg250}'`).out
    ).toContain('registered guarantee is locked');
    expect(
      psql('board', `UPDATE public.tournaments SET guaranteed_prize=1000 WHERE id='${reg750}'`).out
    ).toContain('registered guarantee is locked');

    const boardQuery =
      "SELECT jsonb_object_agg(id, to_jsonb(s) - 'updated_at') FROM tournament_schedules s";
    const expected = JSON.parse(ok('board', boardQuery));
    for (const e of ALL_TARGETS) {
      const row = expected[e.id];
      row.config.guaranteedPrize = e.nextGtd;
      row.config.midwayWeeklyTerms.guaranteed_prize = e.nextGtd;
      row.config.midwayWeeklyTerms.short_description = `${e.prefix} ${e.desc}`;
    }

    for (const db of ['empty_board', 'board']) ok(db, MIG);
    expect(JSON.parse(ok('board', boardQuery))).toEqual(expected);

    // 250 -> 500 with description and preserved entries.
    expect(
      ok(
        'board',
        `SELECT guaranteed_prize || '|' || current_players || '|' || short_description FROM tournaments WHERE id='${reg250}'`
      )
    ).toBe(`500|4|500 Chip Guarantee. ${PAID_TO_500[0].desc}`);

    // 750 -> 1000 and 500 -> 1000 with description and preserved entries.
    expect(
      ok(
        'board',
        `SELECT guaranteed_prize || '|' || current_players || '|' || short_description FROM tournaments WHERE id='${reg750}'`
      )
    ).toBe(`1000|7|1,000 Chip Guarantee. ${PAID_TO_1000[3].desc}`);
    expect(
      ok(
        'board',
        `SELECT guaranteed_prize || '|' || short_description FROM tournaments WHERE id='${open500}'`
      )
    ).toBe(`1000|1,000 Chip Guarantee. ${PAID_TO_1000[0].desc}`);

    // Already-running occurrence untouched.
    expect(
      ok(
        'board',
        `SELECT guaranteed_prize || '|' || short_description FROM tournaments WHERE id='${runningOcc}'`
      )
    ).toBe(`500|${PAID_TO_1000[1].desc}`);

    // Both Free Buys untouched.
    expect(ok('board', `SELECT guaranteed_prize FROM tournaments WHERE id='${morningFbOcc}'`)).toBe(
      '250'
    );
    expect(
      ok('board', `SELECT guaranteed_prize FROM tournaments WHERE id='${afternoonFbOcc}'`)
    ).toBe('500');

    // Registration lock remains active after migration.
    expect(
      psql('board', `UPDATE public.tournaments SET guaranteed_prize=1500 WHERE id='${reg750}'`).out
    ).toContain('registered guarantee is locked');

    // Re-running fails closed on preimage.
    expect(psql('board', MIG).status).not.toBe(0);
  });
});
