/**
 * Native PostgreSQL proof for
 * 20261231194149_the_midway_schedule_follows_where_real_players_play.sql.
 *
 * Seeded with production's Midway catalog as read on 2026-12-31 (blind
 * structures removed; the file never reads them). It proves the calendar the
 * owner ordered that day: fewer satellites at the starts real players enter,
 * the 100 Chip Mystery Bounty weekly with a daily 10 chip one, the retired 40
 * Chip Bounty Freezeout and Dinner Break PLO, the daily low buy-ins, four new
 * series, no two events on one start, and the Nightly 35K feeders still on.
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
const MIG_PATH = join(
  ROOT,
  'supabase/migrations/20261231194149_the_midway_schedule_follows_where_real_players_play.sql'
);
const CATALOG = readFileSync(
  join(ROOT, 'tests/fixtures/midwayWeeklyCatalog.2026-12-31.json'),
  'utf8'
);

const FEEDER_1 = 'f54d66e4-4129-4bf1-8f0e-b267e4e08dfa';
const FEEDER_2 = 'f44bc95c-6f9c-4e88-9aff-b767bab5c5a4';
const NEW_MYSTERY = 'e6e07ddb-7ff6-442d-acd9-072574cd9b0d';
const NEW_BOUNTY = 'e173571f-7b5e-46f7-9634-a5094f8cd45b';
const NEW_NIGHT_OWL = '08d30c4a-b287-430c-8635-c7465682c734';
const NEW_THREE_CHIP = '6cfe1d6a-0b6a-4ab9-b6f0-02a197b407c1';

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

suite('the Midway schedule follows where real players play (native PostgreSQL)', () => {
  const dir = join(process.env.PG_SCRATCH_PARENT || tmpdir(), `mfr-${process.pid}`);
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
  const psql = (db: string, sql: string) => {
    const r = run('psql', ['-v', 'ON_ERROR_STOP=1', '-tAX', '-d', db, '-c', sql]);
    return { status: r.status ?? 1, out: (r.stdout + r.stderr).trim() };
  };
  const ok = (db: string, sql: string) => {
    const r = psql(db, sql);
    if (r.status !== 0) throw new Error(`psql ${db} failed:\n${r.out}`);
    return r.out;
  };

  // The board trigger and the Nightly 35K guard as production holds them before this file.
  const bootstrap = `
    CREATE SCHEMA smarter_private;
    CREATE TABLE public.tournament_schedules (
      id uuid PRIMARY KEY, union_id uuid, club_id uuid, name text, description text,
      active boolean, days_of_week integer[], start_times_utc text[], interval_minutes integer,
      config jsonb, time_zone text, updated_at timestamptz DEFAULT now());
    CREATE FUNCTION public.fn_ca_midway_weekly_catalog() RETURNS jsonb LANGUAGE sql STABLE
      SET search_path TO 'pg_catalog', 'public' AS \$f\$ SELECT \$cat\$__CATALOG__\$cat\$::jsonb \$f\$;
    CREATE FUNCTION public.trg_copy_catalog() RETURNS trigger LANGUAGE plpgsql AS \$\$
    DECLARE owned jsonb;
    BEGIN
      SELECT value INTO owned FROM jsonb_array_elements(public.fn_ca_midway_weekly_catalog())
       WHERE value->>'id' = NEW.id::text;
      IF owned IS NOT NULL THEN NEW := jsonb_populate_record(NEW, owned); END IF;
      RETURN NEW;
    END \$\$;
    CREATE TRIGGER a01_board BEFORE INSERT OR UPDATE ON public.tournament_schedules
      FOR EACH ROW EXECUTE FUNCTION public.trg_copy_catalog();
    CREATE FUNCTION smarter_private.fn_ca_nightly_35k_satellites_stay_on() RETURNS trigger
      LANGUAGE plpgsql SET search_path TO 'pg_catalog', 'public' AS \$\$
    DECLARE v_order text := btrim(coalesce(current_setting('ca.nightly_35k_satellites_owner_order', true), ''));
    BEGIN
      IF NEW.active IS TRUE AND NEW.days_of_week @> ARRAY[0,1,2,3,4,5,6]
         AND cardinality(NEW.start_times_utc) >= 6 AND NEW.config->>'type' = 'satellite'
         AND NEW.config->>'satelliteTargetName' = 'Nightly 35K (NLH)' THEN RETURN NEW; END IF;
      IF length(v_order) >= 20 THEN RETURN NEW; END IF;
      RAISE EXCEPTION 'NIGHTLY_35K_SATELLITES_STAY_ON' USING ERRCODE = 'check_violation';
    END \$\$;
    CREATE TRIGGER zz_nightly_35k_satellites_stay_on BEFORE UPDATE ON public.tournament_schedules
      FOR EACH ROW WHEN (OLD.id IN ('${FEEDER_1}'::uuid, '${FEEDER_2}'::uuid))
      EXECUTE FUNCTION smarter_private.fn_ca_nightly_35k_satellites_stay_on();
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
  });

  afterAll(() => {
    run('pg_ctl', ['-D', data, '-m', 'immediate', 'stop']);
    rmSync(dir, { recursive: true, force: true });
  });

  it('starts from the calendar production held: 149 entries, 24 active, 265 weekly starts', () => {
    expect(
      ok(
        'board',
        `SELECT count(*) || ',' || count(*) FILTER (WHERE active) || ',' ||
                sum(cardinality(days_of_week) * cardinality(start_times_utc)) FILTER (WHERE active)
           FROM public.tournament_schedules`
      )
    ).toBe('149,24,265');
  });

  it('installs on a live board and on a schema-only copy', () => {
    for (const db of ['board', 'empty_board']) {
      const r = psqlFile(db, MIG_PATH);
      expect(r.out, db).not.toMatch(/ERROR/);
      expect(r.status, db).toBe(0);
    }
    expect(ok('empty_board', 'SELECT count(*) FROM public.tournament_schedules')).toBe('0');
  });

  it('the board reads the new calendar: 25 active series, 176 weekly starts, 392,050 guaranteed', () => {
    expect(
      ok(
        'board',
        `SELECT count(*) || ',' || sum(cardinality(days_of_week) * cardinality(start_times_utc)) || ',' ||
                sum(cardinality(days_of_week) * cardinality(start_times_utc) * (config->>'guaranteedPrize')::numeric)
           FROM public.tournament_schedules WHERE active`
      )
    ).toBe('25,176,392050');
  });

  it('keeps both Nightly 35K feeders on every day at the six starts real players entered', () => {
    expect(
      ok(
        'board',
        `SELECT string_agg(array_to_string(start_times_utc, ' '), ' | ' ORDER BY start_times_utc[1])
           FROM public.tournament_schedules
          WHERE id IN ('${FEEDER_1}', '${FEEDER_2}') AND active AND cardinality(days_of_week) = 7`
      )
    ).toBe('09:15 19:45 | 10:45 13:15 16:15 21:45');
  });

  it('runs the 100 Chip Mystery Bounty on Saturday and a 10 chip one the other six nights', () => {
    expect(
      ok(
        'board',
        `SELECT name || ':' || array_to_string(days_of_week, '') || ':' || (config->>'buyIn') || ':' ||
                (config->>'guaranteedPrize') || ':' || (config->'midwayWeeklyTerms'->>'buy_in_amount') || '+' ||
                (config->'midwayWeeklyTerms'->>'buy_in_fee') || ':' || (config->'midwayWeeklyTerms'->>'bounty_amount')
           FROM public.tournament_schedules
          WHERE active AND start_times_utc = ARRAY['21:00'] ORDER BY name`
      )
    ).toBe(
      '10 Chip Mystery Bounty (NLH):012345:10:1000:9+1:5\n100 Chip Mystery Bounty (NLH):6:100:40000:90+10:50'
    );
  });

  it('adds the 20 chip bounty, the Night Owl and the 3 chip turbo with their own identities', () => {
    expect(
      ok(
        'board',
        `SELECT string_agg(name || ' ' || (config->>'buyIn') || ' ' || (config->>'guaranteedPrize') || ' ' ||
                           array_to_string(start_times_utc, ','), '; ' ORDER BY name)
           FROM public.tournament_schedules
          WHERE id IN ('${NEW_BOUNTY}', '${NEW_NIGHT_OWL}', '${NEW_THREE_CHIP}', '${NEW_MYSTERY}')
            AND active AND config->>'midwayWeeklyRevision' = 'owner-sheet-2026-11-07-v1'
            AND config->>'midwaySourceScheduleId' = id::text`
      )
    ).toBe(
      '10 Chip Mystery Bounty (NLH) 10 1000 21:00; 20 Chip Bounty (NLH) 20 1000 18:30; ' +
        '3 Chip Turbo (NLH) 3 300 09:30,13:30,22:00; Night Owl Turbo (NLH) 5 500 23:00'
    );
  });

  it('retires the three series nobody real entered and never puts two events on one start', () => {
    expect(
      ok(
        'board',
        `SELECT string_agg(name, '; ' ORDER BY name) FROM public.tournament_schedules
          WHERE NOT active AND id IN ('a70c1028-2100-4000-9000-0000000000a1',
            'a70c1028-2000-4000-9000-000000000001', '02c9209a-eb36-4baf-9bca-b698d3d2f99d')`
      )
    ).toBe(
      '100 Chip Mystery Satellite 15; 40 Chip Bounty Freezeout - 1.5K GTD (NLH); Dinner Break PLO (PLO4)'
    );
    expect(
      ok(
        'board',
        `SELECT count(*) FROM (SELECT 1 FROM public.tournament_schedules s, unnest(s.days_of_week) d,
                unnest(s.start_times_utc) tm WHERE s.active GROUP BY d, tm HAVING count(*) > 1) x`
      )
    ).toBe('0');
  });

  it('the feeder guard lets a later touch through and still refuses turning a feeder off', () => {
    expect(
      psql(
        'board',
        `UPDATE public.tournament_schedules SET updated_at = now() WHERE id = '${FEEDER_1}'`
      ).status
    ).toBe(0);
    ok('board', 'ALTER TABLE public.tournament_schedules DISABLE TRIGGER a01_board');
    const off = psql(
      'board',
      `UPDATE public.tournament_schedules SET active = false WHERE id = '${FEEDER_2}'`
    );
    ok('board', 'ALTER TABLE public.tournament_schedules ENABLE TRIGGER a01_board');
    expect(off.status).not.toBe(0);
    expect(off.out).toContain('NIGHTLY_35K_SATELLITES_STAY_ON');
  });

  it('refuses a second run instead of changing the calendar twice', () => {
    const again = psqlFile('board', MIG_PATH);
    expect(again.status).not.toBe(0);
    expect(again.out).toContain('MIDWAY_CATALOG_PREIMAGE_CHANGED');
  });
});
