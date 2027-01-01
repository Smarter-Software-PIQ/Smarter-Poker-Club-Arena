/**
 * Native PostgreSQL proof for
 * 20270101070025_midway_adds_small_buy_ins_and_a_20_chip_prime_time_bounty.sql.
 *
 * Seeded with production's Midway catalog as read on 2027-01-01 (blind
 * structures removed; the file copies entries whole and never reads them). It
 * proves the owner's order of that day: the 8:00 PM bounty is a 20 chip event
 * with a 750 guarantee from January 3, three small daily series exist at 5, 7
 * and 10 chips, no installed entry changed, and no two events share a start.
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
const MIG_PATH = join(
  ROOT,
  'supabase/migrations/20270101070025_midway_adds_small_buy_ins_and_a_20_chip_prime_time_bounty.sql'
);
const CATALOG = readFileSync(
  join(ROOT, 'tests/fixtures/midwayWeeklyCatalog.2027-01-01.json'),
  'utf8'
);

const FEEDER_1 = 'f54d66e4-4129-4bf1-8f0e-b267e4e08dfa';
const OLD_FORTY = 'a70c1028-2000-4000-9000-000000000001';
const PRIME_TIME_20 = 'da73d0af-077d-4412-b9aa-bd5ab7b76d70';
const FIVE_BOUNTY = 'cda8347f-912c-4e2c-a2ba-c46b9fc624fd';
const SEVEN_TURBO = 'cdd880b4-36ab-4a1a-94fb-9f919911e2f1';
const TEN_DEEP = 'd690ed66-8d5b-428d-94d7-1516729421bf';
const NEW_IDS = [PRIME_TIME_20, FIVE_BOUNTY, SEVEN_TURBO, TEN_DEEP]
  .map((id) => `'${id}'`)
  .join(', ');

const PG = postgresBin();
const suite = PG ? describe : describe.skip;

suite('Midway adds small buy-ins and a 20 chip Prime Time bounty (native PostgreSQL)', () => {
  const dir = join(process.env.PG_SCRATCH_PARENT || tmpdir(), `msb-${process.pid}`);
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

  // The board trigger as production holds it: a row the catalog names reads the catalog.
  const bootstrap = `
    CREATE TABLE public.tournament_schedules (
      id uuid PRIMARY KEY, union_id uuid, club_id uuid, name text, description text,
      active boolean, days_of_week integer[], start_times_utc text[], interval_minutes integer,
      config jsonb, time_zone text, updated_at timestamptz DEFAULT now());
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
    for (const db of ['board', 'empty_board']) {
      ok('postgres', `CREATE DATABASE ${db}`);
      const r = psqlFile(db, seed);
      if (r.status !== 0) throw new Error(r.out);
    }
    ok(
      'board',
      `INSERT INTO public.tournament_schedules (id)
       SELECT (e->>'id')::uuid FROM jsonb_array_elements(public.fn_ca_midway_weekly_catalog()) e`
    );
    ok('board', 'CREATE TABLE public.board_before AS SELECT * FROM public.tournament_schedules');
  });

  afterAll(() => {
    run('pg_ctl', ['-D', data, '-m', 'immediate', 'stop']);
    rmSync(dir, { recursive: true, force: true });
  });

  it('starts from the calendar production held: 153 entries, 25 active, 176 weekly starts', () => {
    expect(
      ok(
        'board',
        `SELECT count(*) || ',' || count(*) FILTER (WHERE active) || ',' ||
                sum(cardinality(days_of_week) * cardinality(start_times_utc)) FILTER (WHERE active)
           FROM public.tournament_schedules`
      )
    ).toBe('153,25,176');
  });

  it('installs on a live board and on a schema-only copy', () => {
    for (const db of ['board', 'empty_board']) {
      const r = psqlFile(db, MIG_PATH);
      expect(r.out, db).not.toMatch(/ERROR/);
      expect(r.status, db).toBe(0);
    }
    expect(ok('empty_board', 'SELECT count(*) FROM public.tournament_schedules')).toBe('0');
  });

  it('the board reads the new calendar: 29 active series, 211 weekly starts, 406,750 guaranteed', () => {
    expect(
      ok(
        'board',
        `SELECT count(*) || ',' || sum(cardinality(days_of_week) * cardinality(start_times_utc)) || ',' ||
                sum(cardinality(days_of_week) * cardinality(start_times_utc) * (config->>'guaranteedPrize')::numeric)
           FROM public.tournament_schedules WHERE active`
      )
    ).toBe('29,211,406750');
    expect(ok('board', 'SELECT count(*) FROM public.tournament_schedules')).toBe('157');
  });

  it('changes no series that was already installed', () => {
    expect(
      ok(
        'board',
        `SELECT count(*) FROM public.board_before b JOIN public.tournament_schedules s USING (id)
          WHERE (to_jsonb(s) - 'updated_at') = (to_jsonb(b) - 'updated_at')`
      )
    ).toBe('153');
    expect(
      ok(
        'board',
        `SELECT name || ':' || active || ':' || (config->>'buyIn') FROM public.tournament_schedules
          WHERE id = '${OLD_FORTY}'`
      )
    ).toBe('40 Chip Bounty Freezeout - 1.5K GTD (NLH):false:40');
  });

  it('the 8:00 PM bounty is a 20 chip event: 18 + 2, bounty 5, 750 guaranteed, rebuys', () => {
    expect(
      ok(
        'board',
        `SELECT concat_ws('|', name, array_to_string(days_of_week, ''), array_to_string(start_times_utc, ','),
                  time_zone, config->>'type', config->>'buyIn', config->>'bountyAmount', config->>'guaranteedPrize',
                  config->>'isRebuy', config->>'rebuyCost', config->>'rebuyChips', config->>'startingStack',
                  config->>'lateRegistrationLevels', config->>'addOnAvailable',
                  t->>'name', t->>'buy_in_amount', t->>'buy_in_fee', t->>'bounty_amount', t->>'guaranteed_prize',
                  t->>'is_bounty', t->>'variant', t->>'is_rebuy', t->>'rebuy_cost', t->>'rebuy_chips',
                  t->>'rebuy_levels', coalesce(t->>'max_rebuys', 'unlimited'), t->>'starting_chips',
                  t->>'late_reg_levels', t->>'add_on_available')
           FROM public.tournament_schedules, LATERAL (SELECT config->'midwayWeeklyTerms' AS t) x
          WHERE id = '${PRIME_TIME_20}' AND active`
      )
    ).toBe(
      'Prime Time 20 Chip Bounty (NLH)|0123456|20:00|America/Chicago|bounty|20|5|750|true|20|15000|15000|10|false|' +
        'Prime Time 20 Chip Bounty (NLH)|18|2|5|750|true|bounty|true|20|15000|10|unlimited|15000|10|false'
    );
  });

  it('nothing on the 20 chip event still says 40, 1.5K or freezeout', () => {
    expect(
      ok(
        'board',
        `SELECT count(*) FROM public.tournament_schedules
          WHERE id = '${PRIME_TIME_20}' AND to_jsonb(tournament_schedules)::text ~* '40 Chip|1\\.5K|1,500|freezeout'`
      )
    ).toBe('0');
    expect(
      ok(
        'board',
        `SELECT description || '|' || (config->'midwayWeeklyTerms'->>'short_description')
           FROM public.tournament_schedules WHERE id = '${PRIME_TIME_20}'`
      )
    ).toBe(
      'Daily Bounty, 8:00 PM Central|750 Chip Guarantee. 15,000 Starting Chips. 8 Minute Levels. Late Registration Through Level 10.'
    );
  });

  it('the 20 chip event first runs on January 3, after the two posted 40 chip nights', () => {
    expect(
      ok(
        'board',
        `SELECT (config->'previousStartTimes')::text || '|' || (config->>'startTimesEffectiveFrom')
           FROM public.tournament_schedules WHERE id = '${PRIME_TIME_20}'`
      )
    ).toBe('[]|2027-01-03');
    // The three small series start at once: none carries a first date.
    expect(
      ok(
        'board',
        `SELECT count(*) FROM public.tournament_schedules
          WHERE id IN ('${FIVE_BOUNTY}', '${SEVEN_TURBO}', '${TEN_DEEP}')
            AND NOT (config ? 'startTimesEffectiveFrom') AND NOT (config ? 'previousStartTimes')`
      )
    ).toBe('3');
  });

  it('adds the 5 chip bounty, the 7 chip turbo and the 10 chip deep stack', () => {
    expect(
      ok(
        'board',
        `SELECT string_agg(concat_ws(' ', name, config->>'type', config->>'buyIn',
                  (t->>'buy_in_amount') || '+' || (t->>'buy_in_fee'), 'bounty', t->>'bounty_amount', t->>'is_bounty',
                  'gtd', config->>'guaranteedPrize', t->>'guaranteed_prize', 'rebuy', t->>'rebuy_cost',
                  'addon', t->>'addon_cost', 'stack', t->>'starting_chips', 'turbo', t->>'is_turbo',
                  array_to_string(days_of_week, ''), array_to_string(start_times_utc, ',')), '; ' ORDER BY name)
           FROM public.tournament_schedules, LATERAL (SELECT config->'midwayWeeklyTerms' AS t) x
          WHERE id IN ('${FIVE_BOUNTY}', '${SEVEN_TURBO}', '${TEN_DEEP}') AND active
            AND time_zone = 'America/Chicago'
            AND config->>'midwayWeeklyRevision' = 'owner-sheet-2026-11-07-v1'
            AND config->>'midwaySourceScheduleId' = id::text
            AND config->>'name' = name AND t->>'name' = name
            AND (config->>'rebuyCost')::numeric = (config->>'buyIn')::numeric`
      )
    ).toBe(
      '10 Chip Deep Stack (NLH) rebuy 10 9+1 bounty 0 false gtd 500 500 rebuy 10 addon 10 stack 10000 turbo false 0123456 15:45; ' +
        '5 Chip Bounty (NLH) bounty 5 4.5+0.5 bounty 2 true gtd 250 250 rebuy 5 addon 5 stack 5000 turbo true 0123456 11:30,19:15; ' +
        '7 Chip Turbo (NLH) rebuy 7 6.3+0.7 bounty 0 false gtd 350 350 rebuy 7 addon 7 stack 5000 turbo true 0123456 15:15'
    );
  });

  it('never puts two events on one start, and every new start is inside 06:00 to 23:00', () => {
    expect(
      ok(
        'board',
        `SELECT count(*) FROM (SELECT 1 FROM public.tournament_schedules s, unnest(s.days_of_week) d,
                unnest(s.start_times_utc) tm WHERE s.active GROUP BY d, tm HAVING count(*) > 1) x`
      )
    ).toBe('0');
    expect(
      ok(
        'board',
        `SELECT count(*) FROM public.tournament_schedules s, unnest(s.start_times_utc) tm
          WHERE s.id IN (${NEW_IDS}) AND (tm < '06:00' OR tm > '23:00')`
      )
    ).toBe('0');
  });

  it('no new paid event under 20 chips starts within 15 minutes of another one', () => {
    expect(
      ok(
        'board',
        `WITH starts AS (
           SELECT s.id, d, (split_part(tm, ':', 1)::int * 60 + split_part(tm, ':', 2)::int) AS minute
             FROM public.tournament_schedules s, unnest(s.days_of_week) d, unnest(s.start_times_utc) tm
            WHERE s.active AND (s.config->>'buyIn')::numeric > 0 AND (s.config->>'buyIn')::numeric < 20)
         SELECT count(*) FROM starts a JOIN starts b ON a.d = b.d AND a.id <> b.id
          WHERE a.id IN (${NEW_IDS}) AND abs(a.minute - b.minute) <= 15`
      )
    ).toBe('0');
  });

  it('leaves the satellites as they were: 42, 14 and 5 starts a week into three events', () => {
    expect(
      ok(
        'board',
        `SELECT string_agg(target || '=' || starts, '; ' ORDER BY target) FROM (
           SELECT config->>'satelliteTargetName' AS target,
                  sum(cardinality(days_of_week) * cardinality(start_times_utc)) AS starts
             FROM public.tournament_schedules WHERE active AND config->>'type' = 'satellite' GROUP BY 1) f`
      )
    ).toBe('100 Chip Mystery Bounty (NLH)=14; Nightly 35K (NLH)=42; Sunday 200 Deep Stack=5');
    expect(
      ok(
        'board',
        `SELECT array_to_string(start_times_utc, ' ') FROM public.tournament_schedules WHERE id = '${FEEDER_1}' AND active`
      )
    ).toBe('09:15 19:45');
  });

  it('refuses a second run instead of changing the calendar twice', () => {
    const again = psqlFile('board', MIG_PATH);
    expect(again.status).not.toBe(0);
    expect(again.out).toContain('MIDWAY_CATALOG_PREIMAGE_CHANGED');
    expect(ok('board', 'SELECT count(*) FROM public.tournament_schedules')).toBe('157');
  });
});
