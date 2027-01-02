/**
 * Native PostgreSQL proof for 20270102171755_midway_evening_five_chip_bounty_and_deep_stack.sql.
 *
 * Owner, 2027-01-02 11:14 Chicago: the 6:30 PM 20 chip bounty goes and a 5 chip bounty
 * takes its start; the 7:15 PM 5 chip bounty becomes a 5 chip deep stack with 500
 * guaranteed, every day. Seeded with production's catalog (the 2027-01-01 fixture carried
 * forward by the two files before it). Tournament triggers are not here: the refunds of the
 * two files after it, and the four rows it rewrites, were proved on production in
 * rolled-back blocks.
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
const PRIOR = [
  '20270101070025_midway_adds_small_buy_ins_and_a_20_chip_prime_time_bounty.sql',
  '20270101165646_the_nightly_mystery_bounty_is_25_chips_with_10000_guaranteed.sql',
].map((f) => join(MIG_DIR, f));
const MIG = join(MIG_DIR, '20270102171755_midway_evening_five_chip_bounty_and_deep_stack.sql');
const REFUNDS = [
  '20270102171935_tonights_20_chip_bounty_returns_every_entry.sql',
  '20270102171938_tonights_715_five_chip_bounty_returns_every_entry.sql',
].map((f) => join(MIG_DIR, f));
const LATE = join(MIG_DIR, '20270102172737_midway_runs_a_10_chip_plo5_rebuy_at_1130_pm.sql');
const CATALOG = readFileSync(
  join(ROOT, 'tests/fixtures/midwayWeeklyCatalog.2027-01-01.json'),
  'utf8'
);
const TWENTY = 'e173571f-7b5e-46f7-9634-a5094f8cd45b';
const FIVE = 'cda8347f-912c-4e2c-a2ba-c46b9fc624fd';
const DEEP = '5f0c7a1e-3b64-4d0a-9c15-7e2d5a90c415';
const PLO5 = '99f44299-9b4e-488b-b4e8-5dc066115b1b';
const BOUNTY_ROWS = [
  'b258c808-eecd-4340-be5d-f02ebcb519c0',
  'dc5ea9a8-3629-4e63-910b-2737fe677196',
];
const DEEP_ROWS = ['39b3f372-13af-48ea-b6d4-719bed1c0657', '01538608-fda2-48d8-8d74-b2ce38ce5e60'];
const ids = (list: string[]) => list.map((id) => `'${id}'`).join(', ');

// Every key of an event's weekly terms is a tournaments column; amounts are numbers here.
const TERM_COLUMNS = [
  ...new Set(
    (JSON.parse(CATALOG) as { config: { midwayWeeklyTerms: Record<string, unknown> } }[]).flatMap(
      (e) => Object.keys(e.config.midwayWeeklyTerms)
    )
  ),
].sort();
const columnType = (name: string) =>
  /^is_(pinned|bounty|rebuy|turbo)$/.test(name)
    ? 'boolean'
    : /^(late_reg_(mins|levels)|rebuy_levels)$/.test(name)
      ? 'integer'
      : /amount|cost|fee|prize|chips|bounty_m(in|ax)/.test(name)
        ? 'numeric'
        : 'text';

const PG = postgresBin();
const suite = PG ? describe : describe.skip;

suite('6:30 PM is a 5 chip bounty and 7:15 PM a 5 chip deep stack (native PostgreSQL)', () => {
  const dir = join(process.env.PG_SCRATCH_PARENT || tmpdir(), `e5c-${process.pid}`);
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
      id uuid PRIMARY KEY, schedule_id uuid, satellite_target_id uuid, status text DEFAULT 'REGISTERING',
      start_time timestamptz, started_at timestamptz, entry_contract_locked boolean DEFAULT false,
      updated_at timestamptz, ${TERM_COLUMNS.map((c) => `${c} ${columnType(c)}`).join(', ')});
    CREATE TABLE public.tournament_players (tournament_id uuid, user_id uuid);
    CREATE TABLE public.tournament_schedule_spawns (
      schedule_id uuid NOT NULL, spawn_key text UNIQUE NOT NULL, tournament_id uuid);
    CREATE FUNCTION public.fn_ca_midway_weekly_catalog() RETURNS jsonb LANGUAGE sql STABLE
      SET search_path TO 'pg_catalog', 'public' AS $f$ SELECT $cat$__CATALOG__$cat$::jsonb $f$;
    CREATE SCHEMA smarter_private;
    CREATE FUNCTION smarter_private.daily_window_start_carveout(p_union_id uuid, p_club_id uuid, p_name text,
      p_local_start time without time zone) RETURNS boolean LANGUAGE sql IMMUTABLE AS $f$
      SELECT (p_name = 'Midnight Free Buy (NLH)' AND p_local_start = '00:30')
          OR (p_name = 'Nightly 35K Satellite 5' AND (p_local_start > '23:00' OR p_local_start <= '01:30')) $f$;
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

  // The posted rows start tomorrow here, so the proof does not expire.
  const occurrences = `
    INSERT INTO public.tournaments (id, schedule_id, name, start_time, buy_in_amount, buy_in_fee, bounty_amount,
      is_bounty, rebuy_cost, addon_cost, starting_chips, guaranteed_prize)
    SELECT id::uuid, '${TWENTY}'::uuid, '20 Chip Bounty (NLH)', now() + interval '1 day', 18, 2, 5, true, 20, 20, 10000, 1000
      FROM unnest(ARRAY[${ids(BOUNTY_ROWS)}]) id
    UNION ALL
    SELECT id::uuid, '${FIVE}'::uuid, '5 Chip Bounty (NLH)', now() + interval '1 day', 4.5, 0.5, 2, true, 5, 5, 5000, 250
      FROM unnest(ARRAY[${ids(DEEP_ROWS)}]) id;`;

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
      }
      for (const file of PRIOR) {
        const prior = psqlFile(db, file);
        if (prior.status !== 0) throw new Error(prior.out);
      }
      if (db !== 'empty_board') ok(db, occurrences);
    }
  });

  afterAll(() => {
    run('pg_ctl', ['-D', data, '-m', 'immediate', 'stop']);
    rmSync(dir, { recursive: true, force: true });
  });

  it('refuses to change an event somebody has entered', () => {
    ok(
      'entered',
      `INSERT INTO public.tournament_players VALUES ('${BOUNTY_ROWS[0]}', gen_random_uuid())`
    );
    const r = psqlFile('entered', MIG);
    expect(r.status).not.toBe(0);
    expect(r.out).toContain('EVENING_OCCURRENCE_IS_NO_LONGER_EMPTY');
    expect(
      ok('entered', `SELECT active FROM public.tournament_schedules WHERE id = '${TWENTY}'`)
    ).toBe('t');
  });

  it('installs on a live board and on a schema-only copy, refunds included', () => {
    for (const db of ['board', 'empty_board']) {
      for (const file of [MIG, ...(db === 'empty_board' ? REFUNDS : [])]) {
        const r = psqlFile(db, file);
        expect(r.out, db).not.toMatch(/ERROR/);
        expect(r.status, db).toBe(0);
      }
    }
  });

  it('retires the 20 chip bounty and moves the 5 chip bounty to 6:30 PM', () => {
    expect(
      ok(
        'board',
        `SELECT string_agg(concat_ws('|', name, active, array_to_string(days_of_week, ''),
                  array_to_string(start_times_utc, ',')), '; ' ORDER BY name)
           FROM public.tournament_schedules WHERE id IN ('${TWENTY}', '${FIVE}')`
      )
    ).toBe('20 Chip Bounty (NLH)|f|0123456|18:30; 5 Chip Bounty (NLH)|t|0123456|11:30,18:30');
  });

  it('runs a 5 chip deep stack at 7:15 PM all seven days with 500 guaranteed', () => {
    expect(
      ok(
        'board',
        `SELECT concat_ws('|', name, active, array_to_string(days_of_week, ''), array_to_string(start_times_utc, ','),
                  config->>'buyIn', config->>'rebuyCost', config->>'addOnCost', config->>'guaranteedPrize',
                  t->>'name', t->>'buy_in_amount', t->>'buy_in_fee', t->>'rebuy_cost', t->>'addon_cost',
                  t->>'starting_chips', t->>'is_bounty', t->>'guaranteed_prize')
           FROM public.tournament_schedules, LATERAL (SELECT config->'midwayWeeklyTerms' AS t) x WHERE id = '${DEEP}'`
      )
    ).toBe(
      '5 Chip Deep Stack (NLH)|t|0123456|19:15|5|5|5|500|5 Chip Deep Stack (NLH)|4.5|0.5|5|5|10000|false|500'
    );
  });

  it('gives the posted events the new terms and claims their dates', () => {
    expect(
      ok(
        'board',
        `SELECT string_agg(name || '|' || (buy_in_amount + buy_in_fee) || '|' || guaranteed_prize || '|' || starting_chips, '; ' ORDER BY name)
           FROM (SELECT DISTINCT name, buy_in_amount, buy_in_fee, guaranteed_prize, starting_chips FROM public.tournaments) t`
      )
    ).toBe('5 Chip Bounty (NLH)|5.0|250|5000; 5 Chip Deep Stack (NLH)|5.0|500|10000');
    expect(
      ok(
        'board',
        "SELECT count(*) FROM public.tournament_schedule_spawns WHERE spawn_key LIKE schedule_id || ':%'"
      )
    ).toBe('4');
  });

  it('never puts two events on one start', () => {
    expect(
      ok(
        'board',
        `SELECT count(*) FROM (SELECT 1 FROM public.tournament_schedules s, unnest(s.days_of_week) d,
                unnest(s.start_times_utc) tm WHERE s.active GROUP BY d, tm HAVING count(*) > 1) x`
      )
    ).toBe('0');
  });

  it('refuses a second run', () => {
    const again = psqlFile('board', MIG);
    expect(again.status).not.toBe(0);
    expect(again.out).toContain('MIDWAY_CATALOG_PREIMAGE_CHANGED');
  });

  it('then adds a 10 chip PLO5 rebuy and add-on at 11:30 PM with 500 guaranteed (20270102172737)', () => {
    for (const db of ['board', 'empty_board']) {
      const r = psqlFile(db, LATE);
      expect(r.out, db).not.toMatch(/ERROR/);
      expect(r.status, db).toBe(0);
    }
    expect(
      ok(
        'board',
        `SELECT concat_ws('|', name, active, array_to_string(days_of_week, ''), array_to_string(start_times_utc, ','),
                  config->>'gameVariant', config->>'buyIn', config->>'rebuyCost', config->>'addOnCost',
                  config->>'guaranteedPrize', t->>'name', t->>'game_type', t->>'is_rebuy', t->>'add_on_available',
                  t->>'buy_in_amount', t->>'buy_in_fee', t->>'guaranteed_prize')
           FROM public.tournament_schedules, LATERAL (SELECT config->'midwayWeeklyTerms' AS t) x WHERE id = '${PLO5}'`
      )
    ).toBe(
      '10 Chip Rebuy + Add-On (PLO5)|t|0123456|23:30|plo5|10|10|10|500|10 Chip Rebuy + Add-On (PLO5)|PLO5|true|true|9|1|500'
    );
    expect(
      ok(
        'board',
        `SELECT active FROM public.tournament_schedules WHERE name = 'Five-Card Last Chance'`
      )
    ).toBe('f');
    expect(psqlFile('board', LATE).out).toContain('DAILY_WINDOW_CARVEOUT_PREIMAGE_CHANGED');
  });
});
