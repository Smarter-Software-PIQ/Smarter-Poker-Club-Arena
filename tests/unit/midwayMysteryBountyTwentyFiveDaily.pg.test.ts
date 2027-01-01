/**
 * Native PostgreSQL proof for
 * 20270101165646_the_nightly_mystery_bounty_is_25_chips_with_10000_guaranteed.sql.
 *
 * Owner, 2027-01-01 10:43 Chicago: the 100 chip mystery bounty becomes 25 chips
 * with 10,000 guaranteed, today and every day. Seeded with production's catalog
 * (the 2027-01-01 fixture carried forward by 20270101070025) and the occurrences
 * posted that morning. Tournament triggers are not here; the entries and refunds
 * of the two files after this one were proved on production in a rolled-back block.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  SCRATCH_POSTGRES_PORT,
  scratchPostgresListenOptions,
  scratchPostgresSocket,
  showServerLogWhenStartFails,
} from '../helpers/scratchPostgres';
import { postgresBin } from '../helpers/postgresBin';

const ROOT = join(__dirname, '..', '..');
const MIG_DIR = join(ROOT, 'supabase/migrations');
const PRIOR = join(
  MIG_DIR,
  '20270101070025_midway_adds_small_buy_ins_and_a_20_chip_prime_time_bounty.sql'
);
const MIG = join(
  MIG_DIR,
  '20270101165646_the_nightly_mystery_bounty_is_25_chips_with_10000_guaranteed.sql'
);
const CATALOG = readFileSync(
  join(ROOT, 'tests/fixtures/midwayWeeklyCatalog.2027-01-01.json'),
  'utf8'
);
const SERIES = 'a70c1028-2100-4000-9000-000000000001';
const TEN = 'e6e07ddb-7ff6-442d-acd9-072574cd9b0d';
const TONIGHT = 'a13891c5-ab84-4e9d-b6bb-8538afc9b9c5';
const SATURDAY = '9d8467b7-826c-4f4c-ab55-1fd08075609c';
const SUNDAY = '7d61a3ff-57dd-4275-aeb6-e5066c36a47a';
const SATELLITE = '421790a3-c571-46df-8648-479ce3e9f377';

const PG = postgresBin();
const suite = PG ? describe : describe.skip;

suite('The nightly mystery bounty is 25 chips, every day (native PostgreSQL)', () => {
  const dir = join(process.env.PG_SCRATCH_PARENT || tmpdir(), `m25-${process.pid}`);
  const data = join(dir, 'data');
  let sock = '';

  const run = (cmd: string, args: string[]) =>
    spawnSync(join(PG!, cmd), args, {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      env: { ...process.env, PGHOST: sock, PGPORT: SCRATCH_POSTGRES_PORT, PGUSER: 'postgres' },
    });
  const psqlFile = (db: string, file: string) => {
    const r = run('psql', ['-v', 'ON_ERROR_STOP=1', '-tAX', '-d', db, '-f', file]);
    return { status: r.status ?? 1, out: (r.stdout + r.stderr).trim() };
  };
  const ok = (db: string, sql: string) => {
    const r = run('psql', ['-v', 'ON_ERROR_STOP=1', '-tAX', '-d', db, '-c', sql]);
    if ((r.status ?? 1) !== 0) throw new Error(`psql ${db} failed:\n${r.stdout}${r.stderr}`);
    return r.stdout.trim();
  };

  const bootstrap = `
    CREATE TABLE public.tournament_schedules (
      id uuid PRIMARY KEY, union_id uuid, club_id uuid, name text, description text,
      active boolean, days_of_week integer[], start_times_utc text[], interval_minutes integer,
      config jsonb, time_zone text, updated_at timestamptz DEFAULT now());
    CREATE TABLE public.tournaments (
      id uuid PRIMARY KEY, schedule_id uuid, satellite_target_id uuid, name text, status text DEFAULT 'REGISTERING',
      start_time timestamptz, started_at timestamptz, entry_contract_locked boolean DEFAULT false,
      is_pinned boolean, buy_in_amount numeric, buy_in_fee numeric, bounty_amount numeric, rebuy_cost numeric,
      addon_cost numeric, guaranteed_prize numeric, mystery_bounty_min numeric, mystery_bounty_max numeric,
      blind_structure text, late_reg_mins integer, late_reg_levels integer, rebuy_levels integer,
      short_description text, updated_at timestamptz);
    CREATE TABLE public.tournament_players (tournament_id uuid, user_id uuid);
    CREATE TABLE public.tournament_schedule_spawns (
      schedule_id uuid NOT NULL, spawn_key text UNIQUE NOT NULL, tournament_id uuid);
    CREATE FUNCTION public.fn_ca_midway_weekly_catalog() RETURNS jsonb LANGUAGE sql STABLE
      SET search_path TO 'pg_catalog', 'public' AS $f$ SELECT $cat$__CATALOG__$cat$::jsonb $f$;
    CREATE FUNCTION public.trg_copy_catalog() RETURNS trigger LANGUAGE plpgsql AS $$
    DECLARE owned jsonb;
    BEGIN
      SELECT value INTO owned FROM jsonb_array_elements(public.fn_ca_midway_weekly_catalog())
       WHERE value->>'id' = NEW.id::text;
      IF owned IS NOT NULL THEN NEW := jsonb_populate_record(NEW, owned); END IF;
      RETURN NEW;
    END $$;
    CREATE TRIGGER a01_board BEFORE INSERT OR UPDATE ON public.tournament_schedules
      FOR EACH ROW EXECUTE FUNCTION public.trg_copy_catalog();
  `.replace('__CATALOG__', CATALOG);

  // The posted rows start tomorrow here, so the proof does not expire on January 1.
  const occurrences = `
    INSERT INTO public.tournaments (id, schedule_id, satellite_target_id, name, start_time, buy_in_amount,
      buy_in_fee, bounty_amount, rebuy_cost, addon_cost, guaranteed_prize, late_reg_levels, rebuy_levels)
    VALUES
      ('${TONIGHT}', '${TEN}', NULL, '10 Chip Mystery Bounty (NLH)', now() + interval '1 day', 9, 1, 5, 10, 10, 1000, 12, 12),
      ('${SATURDAY}', '${SERIES}', NULL, '100 Chip Mystery Bounty (NLH)', now() + interval '2 days', 90, 10, 50, 100, 100, 40000, 9, 12),
      ('${SUNDAY}', '${TEN}', NULL, '10 Chip Mystery Bounty (NLH)', now() + interval '3 days', 9, 1, 5, 10, 10, 1000, 12, 12),
      ('${SATELLITE}', 'a70c1028-2100-4000-9000-0000000000a1', '${SATURDAY}', 'Satellite Into 100 Chip Mystery Bounty (NLH)',
       now() + interval '1 day', 13.5, 1.5, 0, 15, 15, 0, 11, 11);`;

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
    const seed = join(dir, 'bootstrap.sql');
    writeFileSync(seed, bootstrap);
    ok('postgres', 'CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;');
    for (const db of ['board', 'entered', 'empty_board']) {
      ok('postgres', `CREATE DATABASE ${db}`);
      const r = psqlFile(db, seed);
      if (r.status !== 0) throw new Error(r.out);
      if (db !== 'empty_board') {
        ok(
          db,
          `INSERT INTO public.tournament_schedules (id)
           SELECT (e->>'id')::uuid FROM jsonb_array_elements(public.fn_ca_midway_weekly_catalog()) e`
        );
        ok(db, occurrences);
      }
      const prior = psqlFile(db, PRIOR);
      if (prior.status !== 0) throw new Error(prior.out);
    }
  });

  afterAll(() => {
    run('pg_ctl', ['-D', data, '-m', 'immediate', 'stop']);
    rmSync(dir, { recursive: true, force: true });
  });

  it('refuses to reprice an event somebody has entered', () => {
    ok('entered', `INSERT INTO public.tournament_players VALUES ('${TONIGHT}', gen_random_uuid())`);
    const r = psqlFile('entered', MIG);
    expect(r.status).not.toBe(0);
    expect(r.out).toContain('MYSTERY_OCCURRENCE_IS_NO_LONGER_EMPTY');
    expect(ok('entered', `SELECT name FROM public.tournaments WHERE id = '${TONIGHT}'`)).toBe(
      '10 Chip Mystery Bounty (NLH)'
    );
  });

  it('installs on a live board and on a schema-only copy', () => {
    for (const db of ['board', 'empty_board']) {
      const r = psqlFile(db, MIG);
      expect(r.out, db).not.toMatch(/ERROR/);
      expect(r.status, db).toBe(0);
    }
  });

  it('runs the 25 chip event at 9:00 PM all seven days with 10,000 guaranteed', () => {
    expect(
      ok(
        'board',
        `SELECT concat_ws('|', name, active, array_to_string(days_of_week, ''), array_to_string(start_times_utc, ','),
                  config->>'buyIn', config->>'rebuyCost', config->>'addOnCost', config->>'bountyAmount',
                  config->>'guaranteedPrize', t->>'name', t->>'buy_in_amount', t->>'buy_in_fee', t->>'rebuy_cost',
                  t->>'addon_cost', t->>'bounty_amount', t->>'guaranteed_prize', t->>'mystery_bounty_min', t->>'mystery_bounty_max')
           FROM public.tournament_schedules, LATERAL (SELECT config->'midwayWeeklyTerms' AS t) x WHERE id = '${SERIES}'`
      )
    ).toBe(
      '25 Chip Mystery Bounty (NLH)|t|0123456|21:00|25|25|25|12|10000|' +
        '25 Chip Mystery Bounty (NLH)|22.5|2.5|25|25|12|10000|6|120'
    );
    expect(ok('board', `SELECT active FROM public.tournament_schedules WHERE id = '${TEN}'`)).toBe(
      'f'
    );
  });

  it('leaves no active series that still says 100 Chip Mystery', () => {
    expect(
      ok(
        'board',
        `SELECT count(*) FROM public.tournament_schedules s WHERE s.active AND to_jsonb(s)::text ~* '100 Chip Mystery'`
      )
    ).toBe('0');
  });

  it('feeds it with 5 chip satellites and never shares a start', () => {
    expect(
      ok(
        'board',
        `SELECT concat_ws('|', name, config->>'buyIn', config->>'satelliteTargetName', array_to_string(start_times_utc, ','))
           FROM public.tournament_schedules WHERE active AND config->>'satelliteTargetName' ILIKE '%Mystery%'`
      )
    ).toBe('25 Chip Mystery Satellite 5|5|25 Chip Mystery Bounty (NLH)|13:45,22:45');
    expect(
      ok(
        'board',
        `SELECT count(*) FROM (SELECT 1 FROM public.tournament_schedules s, unnest(s.days_of_week) d,
                unnest(s.start_times_utc) tm WHERE s.active GROUP BY d, tm HAVING count(*) > 1) x`
      )
    ).toBe('0');
  });

  it('moves the posted empty events to the new terms and claims Sunday for the series', () => {
    expect(
      ok(
        'board',
        `SELECT count(*) FROM public.tournaments WHERE id IN ('${TONIGHT}', '${SATURDAY}', '${SUNDAY}')
            AND schedule_id = '${SERIES}' AND name = '25 Chip Mystery Bounty (NLH)' AND is_pinned
            AND buy_in_amount = 22.5 AND buy_in_fee = 2.5 AND bounty_amount = 12 AND rebuy_cost = 25
            AND addon_cost = 25 AND guaranteed_prize = 10000`
      )
    ).toBe('3');
    expect(
      ok(
        'board',
        `SELECT name || '|' || (buy_in_amount + buy_in_fee) || '|' || rebuy_cost FROM public.tournaments WHERE id = '${SATELLITE}'`
      )
    ).toBe('Satellite Into 25 Chip Mystery Bounty (NLH)|5.0|5');
    expect(
      ok('board', 'SELECT spawn_key, tournament_id FROM public.tournament_schedule_spawns')
    ).toBe(`${SERIES}:2027-01-03:21:00|${SUNDAY}`);
  });

  it('refuses a second run', () => {
    const again = psqlFile('board', MIG);
    expect(again.status).not.toBe(0);
    expect(again.out).toContain('MIDWAY_CATALOG_PREIMAGE_CHANGED');
  });
});
