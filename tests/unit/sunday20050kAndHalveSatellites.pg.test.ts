/**
 * Native PostgreSQL proof for 20261227183000_sunday_200_50k_guarantee_and_halve_satellites.sql:
 *   1. Raises the Sunday 200 Deep Stack recurring schedule guarantee from 25,000 to 50,000
 *      in fn_ca_midway_weekly_catalog() and public.tournament_schedules.
 *   2. Cuts the Sunday 200 Deep Stack satellite schedules in half (4 -> 2 daily: keeps
 *      11:15 AM Satellite 25 and 5:45 PM Satellite 30, retires 1:15 PM and 8:15 PM), while
 *      leaving Nightly 35K (12/day) and 100 Chip Mystery Bounty (12/day) satellites untouched.
 *   3. Upgrades today's open Sunday 200 Deep Stack occurrence (even with entries, or while
 *      RUNNING before prize_pool_finalized) to 50,000 GTD while keeping finalized/completed
 *      occurrences unchanged and keeping the guarantee lock enforced afterward.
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
const MIG = readFileSync(
  join(
    ROOT,
    'supabase/migrations/20261227183000_sunday_200_50k_guarantee_and_halve_satellites.sql'
  ),
  'utf8'
);

const UNION = 'fade0000-0000-0000-0000-000000000001';
const SUNDAY_200 = '4a367d72-c992-44d1-a258-f093646e2c6f';
const KEEP_SAT_1 = 'b0b18d55-26de-428c-a016-6963e67433fe';
const KEEP_SAT_2 = 'e7ffa8ec-1748-4c3b-9a83-f4cc2de40ea4';
const RETIRE_SAT_1 = '048f4390-509c-4485-aa6d-cba7ce9960f5';
const RETIRE_SAT_2 = 'ef80591d-882c-4f10-ac25-43218fa2a865';
const NIGHTLY_SAT_1 = 'f54d66e4-4129-4bf1-8f0e-b267e4e08dfa';
const NIGHTLY_SAT_2 = 'f44bc95c-6f9c-4e88-9aff-b767bab5c5a4';
const MYSTERY_SAT_1 = 'a70c1028-2100-4000-9000-0000000000a1';
const MYSTERY_SAT_2 = 'a70c1028-2100-4000-9000-0000000000a2';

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

suite('Sunday 200 Deep Stack 50K guarantee and halved satellites (native PostgreSQL)', () => {
  const dir = join(process.env.PG_SCRATCH_PARENT || tmpdir(), `s2-${process.pid}`);
  const data = join(dir, 'data');
  let sock = '';

  const run = (cmd: string, args: string[]) =>
    spawnSync(join(PG!, cmd), args, {
      encoding: 'utf8',
      env: { ...process.env, PGHOST: sock, PGPORT: SCRATCH_POSTGRES_PORT, PGUSER: 'postgres' },
    });

  const psql = (db: string, sql: string) => {
    const r = run('psql', ['-v', 'ON_ERROR_STOP=1', '-tAX', '-d', db, '-c', sql]);
    return { status: r.status ?? 1, out: (r.stdout + r.stderr).trim() };
  };

  const ok = (db: string, sql: string) => {
    const r = psql(db, sql);
    if (r.status !== 0) throw new Error(`psql ${db} failed:\n${r.out}`);
    return r.out;
  };

  const catalogSeed = [
    {
      id: SUNDAY_200,
      union_id: UNION,
      club_id: UNION,
      active: true,
      name: 'Sunday 200 Deep Stack',
      days_of_week: [0],
      start_times_utc: ['13:00'],
      time_zone: 'America/Chicago',
      config: {
        name: 'Sunday 200 Deep Stack',
        type: 'rebuy',
        buyIn: 200,
        guaranteedPrize: 25000,
        midwayWeeklyRevision: '2026-12-22',
        midwayWeeklyTerms: {
          name: 'Sunday 200 Deep Stack',
          guaranteed_prize: 25000,
          short_description:
            '30,000 Starting Chips. 10 Minute Levels. Late Registration Through Level 10.',
        },
      },
    },
    {
      id: KEEP_SAT_1,
      union_id: UNION,
      club_id: UNION,
      active: true,
      name: 'Sunday Deep Stack Satellite 25',
      days_of_week: [0, 1, 2, 3, 4, 5, 6],
      start_times_utc: ['11:15'],
      time_zone: 'America/Chicago',
      config: {
        type: 'satellite',
        buyIn: 25,
        satelliteTargetName: 'Sunday 200 Deep Stack',
        midwayWeeklyRevision: '2026-12-22',
      },
    },
    {
      id: RETIRE_SAT_1,
      union_id: UNION,
      club_id: UNION,
      active: true,
      name: 'Sunday Deep Stack Satellite 30',
      days_of_week: [0, 1, 2, 3, 4, 5, 6],
      start_times_utc: ['13:15'],
      time_zone: 'America/Chicago',
      config: {
        type: 'satellite',
        buyIn: 30,
        satelliteTargetName: 'Sunday 200 Deep Stack',
        midwayWeeklyRevision: '2026-12-22',
      },
    },
    {
      id: KEEP_SAT_2,
      union_id: UNION,
      club_id: UNION,
      active: true,
      name: 'Sunday Deep Stack Satellite 30',
      days_of_week: [0, 1, 2, 3, 4, 5, 6],
      start_times_utc: ['17:45'],
      time_zone: 'America/Chicago',
      config: {
        type: 'satellite',
        buyIn: 30,
        satelliteTargetName: 'Sunday 200 Deep Stack',
        midwayWeeklyRevision: '2026-12-22',
      },
    },
    {
      id: RETIRE_SAT_2,
      union_id: UNION,
      club_id: UNION,
      active: true,
      name: 'Sunday Deep Stack Satellite 30',
      days_of_week: [0, 1, 2, 3, 4, 5, 6],
      start_times_utc: ['20:15'],
      time_zone: 'America/Chicago',
      config: {
        type: 'satellite',
        buyIn: 30,
        satelliteTargetName: 'Sunday 200 Deep Stack',
        midwayWeeklyRevision: '2026-12-22',
      },
    },
    {
      id: NIGHTLY_SAT_1,
      union_id: UNION,
      club_id: UNION,
      active: true,
      name: 'Nightly 35K Satellite 5',
      days_of_week: [0, 1, 2, 3, 4, 5, 6],
      start_times_utc: ['06:15', '09:15', '11:45', '14:45', '19:45', '23:45'],
      time_zone: 'America/Chicago',
      config: {
        type: 'satellite',
        buyIn: 5,
        satelliteTargetName: 'Nightly 35K (NLH)',
        midwayWeeklyRevision: '2026-12-22',
      },
    },
    {
      id: NIGHTLY_SAT_2,
      union_id: UNION,
      club_id: UNION,
      active: true,
      name: 'Nightly 35K Satellite 5',
      days_of_week: [0, 1, 2, 3, 4, 5, 6],
      start_times_utc: ['01:15', '07:45', '10:45', '13:15', '16:15', '21:45'],
      time_zone: 'America/Chicago',
      config: {
        type: 'satellite',
        buyIn: 5,
        satelliteTargetName: 'Nightly 35K (NLH)',
        midwayWeeklyRevision: '2026-12-22',
      },
    },
    {
      id: MYSTERY_SAT_1,
      union_id: UNION,
      club_id: UNION,
      active: true,
      name: '100 Chip Mystery Satellite 15',
      days_of_week: [0, 1, 2, 3, 4, 5, 6],
      start_times_utc: ['06:45', '09:30', '12:15', '15:00', '17:15', '22:15'],
      time_zone: 'America/Chicago',
      config: {
        type: 'satellite',
        buyIn: 15,
        satelliteTargetName: '100 Chip Mystery Bounty (NLH)',
        midwayWeeklyRevision: '2026-12-22',
      },
    },
    {
      id: MYSTERY_SAT_2,
      union_id: UNION,
      club_id: UNION,
      active: true,
      name: '100 Chip Mystery Satellite 15',
      days_of_week: [0, 1, 2, 3, 4, 5, 6],
      start_times_utc: ['08:15', '11:00', '13:45', '16:00', '18:15', '22:45'],
      time_zone: 'America/Chicago',
      config: {
        type: 'satellite',
        buyIn: 15,
        satelliteTargetName: '100 Chip Mystery Bounty (NLH)',
        midwayWeeklyRevision: '2026-12-22',
      },
    },
  ];

  const bootstrap = `
    DO $$ DECLARE r record; BEGIN
      FOR r IN SELECT unnest(ARRAY['anon', 'authenticated', 'service_role']) AS name LOOP
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r.name) THEN
          EXECUTE format('CREATE ROLE %I', r.name);
        END IF;
      END LOOP;
    END $$;

    CREATE TABLE public.tournament_schedules (
      id uuid PRIMARY KEY,
      union_id uuid NOT NULL,
      club_id uuid NOT NULL,
      active boolean NOT NULL,
      name text NOT NULL,
      days_of_week integer[] NOT NULL,
      start_times_utc text[] NOT NULL,
      time_zone text NOT NULL,
      config jsonb NOT NULL,
      updated_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE TABLE public.tournaments (
      club_id uuid NOT NULL DEFAULT '${UNION}',
      id uuid PRIMARY KEY,
      schedule_id uuid,
      union_id uuid NOT NULL,
      name text NOT NULL,
      guaranteed_prize numeric NOT NULL DEFAULT 0,
      status text NOT NULL,
      start_time timestamptz NOT NULL,
      started_at timestamptz,
      prize_pool_finalized boolean NOT NULL DEFAULT false,
      current_players integer NOT NULL DEFAULT 0,
      satellite_target_id uuid,
      updated_at timestamptz NOT NULL DEFAULT now()
    );

    CREATE OR REPLACE FUNCTION public.fn_ca_midway_weekly_catalog()
    RETURNS jsonb LANGUAGE sql STABLE SET search_path TO 'pg_catalog', 'public'
    AS $fn$ SELECT $cat$${JSON.stringify(catalogSeed)}$cat$::jsonb $fn$;

    CREATE OR REPLACE FUNCTION public.fn_ca_midway_paid_guarantees_floor_admitted(
      p_old public.tournaments, p_new public.tournaments
    ) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT false $$;

    CREATE OR REPLACE FUNCTION public.fn_ca_owner_nightly_20k_admitted(
      p_old public.tournaments, p_new public.tournaments
    ) RETURNS boolean LANGUAGE sql STABLE AS $$
      SELECT false
      OR public.fn_ca_midway_paid_guarantees_floor_admitted(p_old, p_new)
    $$;

    CREATE OR REPLACE FUNCTION public.trg_copy_catalog() RETURNS trigger LANGUAGE plpgsql AS $$
    DECLARE owned jsonb;
    BEGIN
      SELECT value INTO owned FROM jsonb_array_elements(public.fn_ca_midway_weekly_catalog())
       WHERE value->>'id' = NEW.id::text;
      IF owned IS NOT NULL THEN
        NEW.active := (owned->>'active')::boolean;
        NEW.name := owned->>'name';
        NEW.days_of_week := ARRAY(SELECT jsonb_array_elements_text(owned->'days_of_week')::integer);
        NEW.start_times_utc := ARRAY(SELECT jsonb_array_elements_text(owned->'start_times_utc'));
        NEW.time_zone := owned->>'time_zone';
        NEW.config := owned->'config';
      END IF;
      RETURN NEW;
    END $$;

    CREATE TRIGGER a01_board BEFORE UPDATE ON public.tournament_schedules
      FOR EACH ROW EXECUTE FUNCTION public.trg_copy_catalog();

    CREATE OR REPLACE FUNCTION public.trg_guard_registered_guarantee() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF public.fn_ca_owner_nightly_20k_admitted(OLD, NEW) THEN RETURN NEW; END IF;
      IF NEW.guaranteed_prize IS DISTINCT FROM OLD.guaranteed_prize AND OLD.current_players > 0 THEN
        RAISE EXCEPTION 'registered guarantee is locked';
      END IF;
      RETURN NEW;
    END $$;

    CREATE TRIGGER guard_guarantee BEFORE UPDATE ON public.tournaments
      FOR EACH ROW EXECUTE FUNCTION public.trg_guard_registered_guarantee();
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
    for (const db of ['board', 'empty_board']) {
      ok('postgres', `CREATE DATABASE ${db}`);
      ok(db, bootstrap);
    }
    ok(
      'board',
      `INSERT INTO public.tournament_schedules (id, union_id, club_id, active, name, days_of_week, start_times_utc, time_zone, config)
       SELECT (e->>'id')::uuid, (e->>'union_id')::uuid, (e->>'club_id')::uuid,
              (e->>'active')::boolean, e->>'name',
              ARRAY(SELECT jsonb_array_elements_text(e->'days_of_week')::integer),
              ARRAY(SELECT jsonb_array_elements_text(e->'start_times_utc')),
              e->>'time_zone', e->'config'
         FROM jsonb_array_elements(public.fn_ca_midway_weekly_catalog()) e;`
    );
  });

  afterAll(() => {
    run('pg_ctl', ['-D', data, '-m', 'immediate', 'stop']);
    rmSync(dir, { recursive: true, force: true });
    if (sock) rmSync(sock, { recursive: true, force: true });
  });

  it('raises eligible Sunday 200 guarantees, preserves finalized pools and halves satellites', () => {
    const todayId = '62a564de-12ca-4dfa-9b01-9bb4bbfec898';
    const runningUnfinalizedId = '11111111-1111-4111-8111-111111111111';
    const finalizedId = '22222222-2222-4222-8222-222222222222';
    const completedId = '33333333-3333-4333-8333-333333333333';
    const satId = '44444444-4444-4444-8444-444444444444';

    ok(
      'board',
      `INSERT INTO public.tournaments
         (id, schedule_id, union_id, name, guaranteed_prize, status, start_time, started_at, prize_pool_finalized, current_players, satellite_target_id)
       VALUES
         ('${todayId}', '${SUNDAY_200}', '${UNION}', 'Sunday 200 Deep Stack', 25000, 'REGISTERING', now() + interval '30 minutes', NULL, false, 342, NULL),
         ('${runningUnfinalizedId}', '${SUNDAY_200}', '${UNION}', 'Sunday 200 Deep Stack', 25000, 'RUNNING', now() - interval '5 minutes', now() - interval '5 minutes', false, 350, NULL),
         ('${finalizedId}', '${SUNDAY_200}', '${UNION}', 'Sunday 200 Deep Stack', 25000, 'RUNNING', now() - interval '2 hours', now() - interval '2 hours', true, 400, NULL),
         ('${completedId}', '${SUNDAY_200}', '${UNION}', 'Sunday 200 Deep Stack', 25000, 'COMPLETED', now() - interval '7 days', now() - interval '7 days', true, 0, NULL),
         ('${satId}', '${KEEP_SAT_1}', '${UNION}', 'Satellite Into Sunday 200 Deep Stack', 0, 'RUNNING', now() - interval '1 hour', now() - interval '1 hour', false, 18, '${todayId}');`
    );

    // Direct guarantee edits remain locked before migration.
    expect(
      psql(
        'board',
        `UPDATE public.tournaments SET guaranteed_prize = 50000 WHERE id = '${todayId}'`
      ).out
    ).toContain('registered guarantee is locked');

    const boardQuery =
      "SELECT jsonb_object_agg(id, to_jsonb(s) - 'updated_at') FROM public.tournament_schedules s";
    const expected = JSON.parse(ok('board', boardQuery));
    expected[SUNDAY_200].config.guaranteedPrize = 50000;
    expected[SUNDAY_200].config.midwayWeeklyTerms.guaranteed_prize = 50000;
    expected[RETIRE_SAT_1].active = false;
    expected[RETIRE_SAT_2].active = false;

    for (const db of ['empty_board', 'board']) ok(db, MIG);

    expect(ok('empty_board', 'SELECT count(*) FROM public.tournament_schedules')).toBe('0');
    expect(JSON.parse(ok('board', boardQuery))).toEqual(expected);

    // Open unfinalized occurrences upgraded; finalized & completed untouched.
    expect(
      ok(
        'board',
        `SELECT guaranteed_prize || ':' || current_players FROM public.tournaments WHERE id = '${todayId}'`
      )
    ).toBe('50000:342');
    expect(
      ok(
        'board',
        `SELECT guaranteed_prize FROM public.tournaments WHERE id = '${runningUnfinalizedId}'`
      )
    ).toBe('50000');
    expect(
      ok('board', `SELECT guaranteed_prize FROM public.tournaments WHERE id = '${finalizedId}'`)
    ).toBe('25000');
    expect(
      ok('board', `SELECT guaranteed_prize FROM public.tournaments WHERE id = '${completedId}'`)
    ).toBe('25000');
    expect(
      ok('board', `SELECT satellite_target_id FROM public.tournaments WHERE id = '${satId}'`)
    ).toBe(todayId);

    // The scope setting is transaction-local and grants no authority over a finalized pool.
    expect(
      ok(
        'board',
        `SELECT public.fn_ca_midway_sunday_200_50k_admitted(prior::public.tournaments,
          jsonb_populate_record(prior::public.tournaments, '{"guaranteed_prize":50000}'))
        FROM tournaments prior WHERE prior.id = '${finalizedId}' AND set_config('app.owner_sunday_200_50k', prior.id::text, true) = prior.id::text`
      )
    ).toBe('f');

    // Lock still holds after migration.
    expect(
      psql(
        'board',
        `UPDATE public.tournaments SET guaranteed_prize = 60000 WHERE id = '${todayId}'`
      ).out
    ).toContain('registered guarantee is locked');

    // Re-running migration fails preimage check.
    const again = psql('board', MIG);
    expect(again.status).not.toBe(0);
    expect(again.out).toContain('MIDWAY_SUNDAY_200_CATALOG_PREIMAGE_CHANGED');
  });
});
