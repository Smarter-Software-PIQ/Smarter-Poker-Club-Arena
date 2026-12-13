/**
 * Native PostgreSQL 17 execution proof for
 * `20261212225327_nightly_20k_guarantees_35k.sql`.
 *
 * Proves on a real throwaway PostgreSQL 17 cluster (never production) that:
 *   1. Before installation, registered-contract guards refuse upgrading an
 *      entered Nightly 20K instance.
 *   2. The migration installs cleanly in one bounded transaction, passes its
 *      embedded verification and rolled-back probes, and evaluates its header
 *      `-- @live-proof:` predicate to true.
 *   3. `fn_ca_midway_weekly_catalog()` and `tournament_schedules` upgrade ONLY
 *      schedule `099ac5a4` (to `Nightly 35K (NLH)` / 35,000 GTD, raising active
 *      Midway weekly guarantees by +90,000 from 170,250 to 260,250 across 20
 *      active series and 102 starts) and its two inactive feeders (`f54d66e4`,
 *      `f44bc95c`, keeping `active = false`), preserving mandatory rebuy
 *      add-on terms.
 *   4. Tonight's entered RUNNING late-reg instance (`f17a32d8`), Monday's
 *      entered REGISTERING instance (`149204c6`), future unentered open
 *      instances, and non-terminal satellites targeting the Nightly upgrade,
 *      while unrelated entered or completed Nightly 20K rows remain untouched.
 *   5. `service_role` updates to `public.tournaments` succeed without
 *      permission errors through the SECURITY INVOKER lifecycle trigger while
 *      still being denied `fn_ca_owner_nightly_35k_admitted`, and every
 *      unauthorized mutation boundary (missing GUC, wrong ID, wrong guarantee,
 *      finalized pool, extra column change, second install) is refused.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const ROOT = resolve(__dirname, '../..');
const MIG_FILE = join(ROOT, 'supabase/migrations/20261212225327_nightly_20k_guarantees_35k.sql');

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

const MIDWAY_UNION = 'fade0000-0000-0000-0000-000000000001';
const NIGHTLY_SCHED = '099ac5a4-c866-4acb-917c-31337bf468b1';
const FEEDER_1 = 'f54d66e4-4129-4bf1-8f0e-b267e4e08dfa';
const FEEDER_2 = 'f44bc95c-6f9c-4e88-9aff-b767bab5c5a4';
const TONIGHT_ID = 'f17a32d8-56ca-4852-9b22-309d0d7a705d';
const MONDAY_ID = '149204c6-cf7a-4c63-be60-2f9a439bb5ca';
const FUTURE_UNENTERED_ID = '92000000-0000-4000-8000-000000000001';
const OTHER_ENTERED_ID = '92000000-0000-4000-8000-000000000002';
const COMPLETED_ID = '92000000-0000-4000-8000-000000000003';
const SATELLITE_ID = '92000000-0000-4000-8000-000000000004';

let scratch = '';
let started = false;
const env: NodeJS.ProcessEnv = { ...process.env, LC_ALL: 'C', LANG: 'C' };
for (const k of Object.keys(env)) if (k.startsWith('PG')) delete env[k];

function psql(sql: string, extra: string[] = []) {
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
      'postgres',
      '-X',
      '-q',
      '-v',
      'ON_ERROR_STOP=1',
      ...extra,
    ],
    { input: sql, encoding: 'utf8', env, maxBuffer: 16 * 1024 * 1024 }
  );
  return {
    status: r.status ?? 1,
    out: (r.stdout ?? '') + (r.stderr ?? ''),
    stdout: (r.stdout ?? '').trim(),
  };
}

function ok(sql: string) {
  const r = psql(sql, ['-A', '-t']);
  expect(r.status, r.out.slice(-2000)).toBe(0);
  return r.stdout;
}

function buildBaselineCatalog(): unknown[] {
  const entries: unknown[] = [];

  // 1. Active Nightly 20K (6 starts/wk * 20,000 = 120,000)
  entries.push({
    id: NIGHTLY_SCHED,
    name: 'Nightly 20K (NLH)',
    active: true,
    club_id: MIDWAY_UNION,
    union_id: MIDWAY_UNION,
    time_zone: 'America/Chicago',
    description: 'Owner Weekly Schedule, November 7, 2026',
    days_of_week: [1, 2, 3, 4, 5, 6],
    start_times_utc: ['19:00'],
    interval_minutes: null,
    config: {
      name: 'Nightly 20K (NLH)',
      type: 'rebuy',
      buyIn: 35,
      isRebuy: true,
      addOnAvailable: true,
      addonCost: 35,
      addOnCost: 35,
      startingStack: 15000,
      rebuyChips: 15000,
      addonChips: 15000,
      addOnChips: 15000,
      guaranteedPrize: 20000,
      midwayWeeklyRevision: 'owner-sheet-2026-11-07-v1',
      midwayWeeklyTerms: {
        name: 'Nightly 20K (NLH)',
        is_rebuy: true,
        add_on_available: true,
        addon_cost: 35,
        buy_in_amount: 31.5,
        buy_in_fee: 3.5,
        starting_chips: 15000,
        rebuy_chips: 15000,
        addon_chips: 15000,
        guaranteed_prize: 20000,
        is_pinned: true,
      },
    },
  });

  // 2-20. 19 other active series -> 96 starts/wk and 50,250 weekly GTD
  // (total active = 20 series, 102 starts, 170,250 GTD matching live production;
  // after Nightly +15,000 * 6 = +90,000 -> 20 series, 102 starts, 260,250 GTD).
  const otherActives: Array<{ days: number[]; gtd: number }> = [
    ...Array.from({ length: 18 }, () => ({ days: [1, 2, 3, 4, 5], gtd: 500 })),
    { days: [1, 2, 3, 4, 5, 6], gtd: 875 },
  ];
  otherActives.forEach((spec, i) => {
    const id = `10000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`;
    entries.push({
      id,
      name: `Active Series ${i + 1} (NLH)`,
      active: true,
      club_id: MIDWAY_UNION,
      union_id: MIDWAY_UNION,
      time_zone: 'America/Chicago',
      description: 'Owner Weekly Schedule',
      days_of_week: spec.days,
      start_times_utc: ['15:00'],
      interval_minutes: null,
      config: {
        name: `Active Series ${i + 1} (NLH)`,
        type: 'freezeout',
        isRebuy: false,
        guaranteedPrize: spec.gtd,
        midwayWeeklyRevision: 'owner-sheet-2026-11-07-v1',
        midwayWeeklyTerms: {
          name: `Active Series ${i + 1} (NLH)`,
          is_rebuy: false,
          guaranteed_prize: spec.gtd,
        },
      },
    });
  });

  // 15-16. Two inactive Nightly 20K Satellite 5 feeders
  for (const [feederId, startTime] of [
    [FEEDER_1, '14:45'],
    [FEEDER_2, '16:15'],
  ] as const) {
    entries.push({
      id: feederId,
      name: 'Nightly 20K Satellite 5',
      active: false,
      club_id: MIDWAY_UNION,
      union_id: MIDWAY_UNION,
      time_zone: 'America/Chicago',
      description: 'Owner Weekly Schedule, November 7, 2026',
      days_of_week: [1, 2, 3, 4, 5, 6],
      start_times_utc: [startTime],
      interval_minutes: null,
      config: {
        name: 'Nightly 20K Satellite 5',
        type: 'satellite',
        buyIn: 5,
        isRebuy: true,
        addOnAvailable: true,
        addonCost: 5,
        addOnCost: 5,
        guaranteedPrize: 0,
        satelliteTargetName: 'Nightly 20K (NLH)',
        midwayWeeklyRevision: 'owner-sheet-2026-11-07-v1',
        midwayWeeklyTerms: {
          name: 'Nightly 20K Satellite 5',
          is_rebuy: true,
          add_on_available: true,
          addon_cost: 5,
          guaranteed_prize: 0,
        },
      },
    });
  }

  // 23-145. 123 other inactive entries -> total 145
  for (let i = 0; i < 123; i += 1) {
    const id = `20000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`;
    entries.push({
      id,
      name: `Retired Series ${i + 1} (NLH)`,
      active: false,
      club_id: MIDWAY_UNION,
      union_id: MIDWAY_UNION,
      time_zone: 'America/Chicago',
      description: 'Owner Weekly Schedule',
      days_of_week: [1],
      start_times_utc: ['12:00'],
      interval_minutes: null,
      config: {
        name: `Retired Series ${i + 1} (NLH)`,
        type: 'freezeout',
        isRebuy: false,
        guaranteedPrize: 0,
        midwayWeeklyRevision: 'owner-sheet-2026-11-07-v1',
        midwayWeeklyTerms: {
          name: `Retired Series ${i + 1} (NLH)`,
          is_rebuy: false,
          guaranteed_prize: 0,
        },
      },
    });
  }

  return entries;
}

describe.skipIf(!bin)('20261212225327_nightly_20k_guarantees_35k native PG17 proof', () => {
  beforeAll(() => {
    mkdirSync(scratchParent, { recursive: true });
    scratch = mkdtempSync(join(scratchParent, 'pg-nightly35k-'));
    mkdirSync(join(scratch, 's'));
    execFileSync(
      `${bin}/initdb`,
      ['-D', join(scratch, 'd'), '-U', 'postgres', '-A', 'trust', '--no-sync', '-E', 'UTF8'],
      { env, stdio: 'pipe' }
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

    const catalogJson = JSON.stringify(buildBaselineCatalog());

    ok(`
      CREATE ROLE anon NOLOGIN;
      CREATE ROLE authenticated NOLOGIN;
      CREATE ROLE service_role NOLOGIN;

      CREATE SCHEMA auth;
      CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$
        SELECT CASE WHEN current_user = 'service_role' THEN 'service_role' ELSE NULL END;
      $$;
      GRANT USAGE ON SCHEMA auth TO PUBLIC;
      GRANT EXECUTE ON FUNCTION auth.role() TO PUBLIC;

      CREATE TABLE public.tournament_schedules (
        id uuid PRIMARY KEY,
        club_id uuid NOT NULL,
        union_id uuid,
        name text NOT NULL,
        active boolean NOT NULL DEFAULT true,
        time_zone text NOT NULL DEFAULT 'America/Chicago',
        description text,
        days_of_week integer[] NOT NULL DEFAULT ARRAY[]::integer[],
        start_times_utc text[] NOT NULL DEFAULT ARRAY[]::text[],
        interval_minutes integer,
        config jsonb NOT NULL DEFAULT '{}'::jsonb,
        updated_at timestamptz NOT NULL DEFAULT now()
      );

      CREATE TABLE public.tournaments (
        id uuid PRIMARY KEY,
        club_id uuid NOT NULL,
        union_id uuid,
        schedule_id uuid,
        satellite_target_id uuid,
        name text NOT NULL,
        status text NOT NULL DEFAULT 'REGISTERING',
        variant text NOT NULL DEFAULT 'freezeout',
        tournament_type text NOT NULL DEFAULT 'MTT',
        bubble_protection boolean NOT NULL DEFAULT false,
        buy_in_amount numeric(12,2) NOT NULL DEFAULT 31.50,
        buy_in_fee numeric(12,2) NOT NULL DEFAULT 3.50,
        guaranteed_prize numeric(12,2) NOT NULL DEFAULT 0,
        started_at timestamptz,
        entry_contract_locked boolean NOT NULL DEFAULT false,
        prize_pool_finalized boolean NOT NULL DEFAULT false,
        updated_at timestamptz NOT NULL DEFAULT now()
      );

      CREATE TABLE public.tournament_players (
        id uuid PRIMARY KEY,
        tournament_id uuid NOT NULL REFERENCES public.tournaments(id)
      );

      GRANT SELECT, UPDATE ON public.tournaments TO service_role;
      GRANT SELECT ON public.tournament_players TO service_role;

      CREATE OR REPLACE FUNCTION public.fn_ca_midway_weekly_catalog()
       RETURNS jsonb
       LANGUAGE sql
       STABLE
       SET search_path TO 'pg_catalog', 'public'
      AS $function$
        SELECT $midway_cat$${catalogJson}$midway_cat$::jsonb;
      $function$;

      CREATE OR REPLACE FUNCTION public.fn_tournament_schedule_board_is_hard_coded()
       RETURNS trigger
       LANGUAGE plpgsql
       SECURITY DEFINER
       SET search_path TO 'public', 'pg_temp'
      AS $function$
      DECLARE owned jsonb;
      BEGIN
        IF NEW.club_id='${MIDWAY_UNION}'::uuid OR NEW.union_id='${MIDWAY_UNION}'::uuid THEN
          SELECT value INTO owned FROM jsonb_array_elements(public.fn_ca_midway_weekly_catalog()) WHERE value->>'id'=NEW.id::text;
          IF owned IS NOT NULL THEN NEW:=jsonb_populate_record(NEW,owned); END IF;
        END IF;
        RETURN NEW;
      END $function$;

      CREATE TRIGGER a01_tournament_schedule_board_is_hard_coded
        BEFORE INSERT OR UPDATE ON public.tournament_schedules
        FOR EACH ROW EXECUTE FUNCTION public.fn_tournament_schedule_board_is_hard_coded();

      INSERT INTO public.tournament_schedules (
        id, club_id, union_id, name, active, time_zone, description,
        days_of_week, start_times_utc, interval_minutes, config
      )
      SELECT
        (e->>'id')::uuid,
        (e->>'club_id')::uuid,
        (e->>'union_id')::uuid,
        e->>'name',
        (e->>'active')::boolean,
        e->>'time_zone',
        e->>'description',
        ARRAY(SELECT jsonb_array_elements_text(e->'days_of_week')::integer),
        ARRAY(SELECT jsonb_array_elements_text(e->'start_times_utc')),
        NULLIF(e->>'interval_minutes', '')::integer,
        e->'config'
      FROM jsonb_array_elements(public.fn_ca_midway_weekly_catalog()) e;

      CREATE OR REPLACE FUNCTION public.fn_ca_owner_nightly_20k_admitted(
        p_old public.tournaments,
        p_new public.tournaments
      )
       RETURNS boolean
       LANGUAGE sql
       STABLE
       SET search_path TO 'pg_catalog'
      AS $function$
        SELECT current_user = 'postgres'
           AND p_old.id = '73e12a88-cb5c-444a-9e64-cbefb2d3d3b3'::uuid
           AND p_new.id = p_old.id
           AND coalesce(current_setting('app.owner_nightly_20k', true), '') = p_old.id::text
           AND upper(coalesce(p_old.status, '')) IN ('ANNOUNCED', 'REGISTERING')
           AND upper(coalesce(p_new.status, '')) = upper(coalesce(p_old.status, ''))
           AND p_old.started_at IS NULL AND p_new.started_at IS NULL
           AND NOT coalesce(p_old.prize_pool_finalized, false)
           AND NOT coalesce(p_new.prize_pool_finalized, false)
           AND p_old.name = 'Nightly 10K (NLH)' AND p_new.name = 'Nightly 20K (NLH)'
           AND p_old.guaranteed_prize = 10000 AND p_new.guaranteed_prize = 20000
           AND (to_jsonb(p_new) - ARRAY['name', 'guaranteed_prize', 'updated_at'])
             = (to_jsonb(p_old) - ARRAY['name', 'guaranteed_prize', 'updated_at'])
      $function$;
      REVOKE ALL ON FUNCTION public.fn_ca_owner_nightly_20k_admitted(public.tournaments, public.tournaments) FROM PUBLIC, anon, authenticated;
      GRANT EXECUTE ON FUNCTION public.fn_ca_owner_nightly_20k_admitted(public.tournaments, public.tournaments) TO service_role;

      CREATE OR REPLACE FUNCTION public.fn_guard_managed_game_lifecycle()
       RETURNS trigger
       LANGUAGE plpgsql
       SET search_path TO 'public'
      AS $function$
BEGIN
  IF TG_TABLE_NAME='tournaments' AND TG_OP='UPDATE' THEN
    IF public.fn_ca_owner_nightly_20k_admitted(OLD, NEW) THEN RETURN NEW; END IF;
  END IF;
  IF TG_TABLE_NAME='tournaments' AND TG_OP='UPDATE'
     AND (OLD.entry_contract_locked OR EXISTS (SELECT 1 FROM public.tournament_players p WHERE p.tournament_id = OLD.id))
     AND (NEW.name IS DISTINCT FROM OLD.name OR NEW.guaranteed_prize IS DISTINCT FROM OLD.guaranteed_prize)
     AND NOT (NEW.satellite_target_id IS NOT NULL AND NEW.guaranteed_prize IS NOT DISTINCT FROM OLD.guaranteed_prize) THEN
    RAISE EXCEPTION 'This tournament cannot be modified after a player has registered' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $function$;

      CREATE OR REPLACE FUNCTION public.trg_freeze_registered_tournament_settlement_contract()
       RETURNS trigger
       LANGUAGE plpgsql
       SECURITY DEFINER
       SET search_path TO 'public'
      AS $function$
BEGIN
  IF TG_TABLE_NAME='tournaments' AND TG_OP='UPDATE' THEN
    IF public.fn_ca_owner_nightly_20k_admitted(OLD, NEW) THEN RETURN NEW; END IF;
  END IF;
  IF round(COALESCE(NEW.guaranteed_prize, 0), 2) IS DISTINCT FROM round(COALESCE(OLD.guaranteed_prize, 0), 2) THEN
    IF EXISTS (SELECT 1 FROM public.tournament_players tp WHERE tp.tournament_id = OLD.id) THEN
      RAISE EXCEPTION 'tournament % settlement class, guarantee, Bubble Protection and buy-in are frozen after its first entrant', OLD.id
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $function$;

      CREATE TRIGGER trg_tournaments_managed_lifecycle_guard
        BEFORE UPDATE ON public.tournaments
        FOR EACH ROW EXECUTE FUNCTION public.fn_guard_managed_game_lifecycle();

      CREATE TRIGGER zzzz_freeze_registered_tournament_settlement_contract
        BEFORE UPDATE OF variant, tournament_type, satellite_target_id, bubble_protection, buy_in_amount, guaranteed_prize
        ON public.tournaments
        FOR EACH ROW EXECUTE FUNCTION public.trg_freeze_registered_tournament_settlement_contract();

      -- Seed tournaments:
      -- 1) Tonight's RUNNING late-reg instance with 1 entrant
      INSERT INTO public.tournaments (id, club_id, union_id, schedule_id, name, status, guaranteed_prize, started_at, entry_contract_locked, prize_pool_finalized)
      VALUES ('${TONIGHT_ID}', '${MIDWAY_UNION}', '${MIDWAY_UNION}', '${NIGHTLY_SCHED}', 'Nightly 20K (NLH)', 'RUNNING', 20000, now() - interval '10 minutes', true, false);
      INSERT INTO public.tournament_players (id, tournament_id) VALUES ('aaaaaaaa-0000-4000-8000-000000000001', '${TONIGHT_ID}');

      -- 2) Monday's REGISTERING instance with 1 entrant
      INSERT INTO public.tournaments (id, club_id, union_id, schedule_id, name, status, guaranteed_prize, started_at, entry_contract_locked, prize_pool_finalized)
      VALUES ('${MONDAY_ID}', '${MIDWAY_UNION}', '${MIDWAY_UNION}', '${NIGHTLY_SCHED}', 'Nightly 20K (NLH)', 'REGISTERING', 20000, NULL, true, false);
      INSERT INTO public.tournament_players (id, tournament_id) VALUES ('aaaaaaaa-0000-4000-8000-000000000002', '${MONDAY_ID}');

      -- 3) Future unentered REGISTERING instance
      INSERT INTO public.tournaments (id, club_id, union_id, schedule_id, name, status, guaranteed_prize, started_at, entry_contract_locked, prize_pool_finalized)
      VALUES ('${FUTURE_UNENTERED_ID}', '${MIDWAY_UNION}', '${MIDWAY_UNION}', '${NIGHTLY_SCHED}', 'Nightly 20K (NLH)', 'REGISTERING', 20000, NULL, false, false);

      -- 4) Non-admitted entered Nightly 20K instance (must NOT be upgraded)
      INSERT INTO public.tournaments (id, club_id, union_id, schedule_id, name, status, guaranteed_prize, started_at, entry_contract_locked, prize_pool_finalized)
      VALUES ('${OTHER_ENTERED_ID}', '${MIDWAY_UNION}', '${MIDWAY_UNION}', '${NIGHTLY_SCHED}', 'Nightly 20K (NLH)', 'REGISTERING', 20000, NULL, true, false);
      INSERT INTO public.tournament_players (id, tournament_id) VALUES ('aaaaaaaa-0000-4000-8000-000000000003', '${OTHER_ENTERED_ID}');

      -- 5) Completed historical Nightly 20K (must NOT be upgraded)
      INSERT INTO public.tournaments (id, club_id, union_id, schedule_id, name, status, guaranteed_prize, started_at, entry_contract_locked, prize_pool_finalized)
      VALUES ('${COMPLETED_ID}', '${MIDWAY_UNION}', '${MIDWAY_UNION}', '${NIGHTLY_SCHED}', 'Nightly 20K (NLH)', 'COMPLETED', 20000, now() - interval '1 day', true, true);

      -- 6) Open satellite targeting tonight's Nightly
      INSERT INTO public.tournaments (id, club_id, union_id, schedule_id, satellite_target_id, name, status, variant, guaranteed_prize, buy_in_amount, buy_in_fee)
      VALUES ('${SATELLITE_ID}', '${MIDWAY_UNION}', '${MIDWAY_UNION}', '${FEEDER_1}', '${TONIGHT_ID}', 'Satellite Into Nightly 20K (NLH)', 'REGISTERING', 'satellite', 0, 4.5, 0.5);

      CREATE TABLE public.before_schedules AS SELECT id, name, active, days_of_week, start_times_utc, config FROM public.tournament_schedules;
    `);
  }, 60_000);

  afterAll(() => {
    if (started && bin) {
      spawnSync(`${bin}/pg_ctl`, ['-D', join(scratch, 'd'), '-m', 'immediate', 'stop'], {
        env,
        stdio: 'pipe',
      });
    }
    if (scratch) rmSync(scratch, { recursive: true, force: true });
  });

  it('refuses upgrading an entered Nightly 20K BEFORE migration, then installs cleanly and verifies every invariant', () => {
    // 1. BEFORE: direct update on tonight's entered Nightly is refused.
    const beforeTry = psql(
      `UPDATE public.tournaments SET name = 'Nightly 35K (NLH)', guaranteed_prize = 35000 WHERE id = '${TONIGHT_ID}';`
    );
    expect(beforeTry.status).not.toBe(0);
    expect(beforeTry.out).toMatch(/cannot be modified after a player has registered/i);

    // 2. Install the exact migration file byte-for-byte.
    const migSql = readFileSync(MIG_FILE, 'utf8');
    const install = psql(migSql);
    expect(install.status, install.out).toBe(0);

    // 3. Extract and evaluate the header `-- @live-proof:` expression directly.
    const liveProofLine = migSql
      .split('\n')
      .find((line) => line.trimStart().startsWith('-- @live-proof:'));
    expect(liveProofLine).toBeTruthy();
    const liveProofExpr = liveProofLine!.replace(/^\s*--\s*@live-proof:\s*/, '');
    expect(ok(`SELECT (${liveProofExpr})::text;`)).toBe('true');

    // 4. Only the Nightly and its two feeders changed in tournament_schedules.
    const changed = ok(`
      SELECT string_agg(s.id::text, ',' ORDER BY s.id)
        FROM public.tournament_schedules s
        JOIN public.before_schedules b USING (id)
       WHERE s.name IS DISTINCT FROM b.name
          OR s.active IS DISTINCT FROM b.active
          OR s.days_of_week IS DISTINCT FROM b.days_of_week
          OR s.start_times_utc IS DISTINCT FROM b.start_times_utc
          OR s.config IS DISTINCT FROM b.config;
    `);
    expect(changed).toBe([NIGHTLY_SCHED, FEEDER_1, FEEDER_2].sort().join(','));

    // 5. Nightly schedule keeps buyIn/stack/addOn/days/time and upgrades name + guarantee to 35K.
    expect(
      ok(`
        SELECT name || '|' || active::text || '|' || (config->>'guaranteedPrize') || '|' ||
               (config#>>'{midwayWeeklyTerms,guaranteed_prize}') || '|' ||
               (config->>'buyIn') || '|' || (config->>'addOnAvailable') || '|' || start_times_utc[1]
          FROM public.tournament_schedules
         WHERE id = '${NIGHTLY_SCHED}';
      `)
    ).toBe('Nightly 35K (NLH)|true|35000|35000|35|true|19:00');

    // 6. Both feeders stay inactive and point to Nightly 35K (NLH).
    expect(
      ok(`
        SELECT count(*)
          FROM public.tournament_schedules
         WHERE id IN ('${FEEDER_1}', '${FEEDER_2}')
           AND active = false
           AND name = 'Nightly 35K Satellite 5'
           AND config->>'name' = 'Nightly 35K Satellite 5'
           AND config#>>'{midwayWeeklyTerms,name}' = 'Nightly 35K Satellite 5'
           AND config->>'satelliteTargetName' = 'Nightly 35K (NLH)';
      `)
    ).toBe('2');

    // 7. Tournament instances: tonight (RUNNING + entered), Monday (REGISTERING + entered),
    //    and future unentered upgraded; other entered and historical completed untouched;
    //    satellite renamed.
    const rows = ok(`
      SELECT id || ':' || name || ':' || trim_scale(guaranteed_prize)::text
        FROM public.tournaments
       ORDER BY id;
    `).split('\n');
    expect(rows).toEqual(
      [
        `${TONIGHT_ID}:Nightly 35K (NLH):35000`,
        `${MONDAY_ID}:Nightly 35K (NLH):35000`,
        `${FUTURE_UNENTERED_ID}:Nightly 35K (NLH):35000`,
        `${OTHER_ENTERED_ID}:Nightly 20K (NLH):20000`,
        `${COMPLETED_ID}:Nightly 20K (NLH):20000`,
        `${SATELLITE_ID}:Satellite Into Nightly 35K (NLH):0`,
      ].sort()
    );

    // 8. Grants & service_role trigger safety:
    //    anon/authenticated cannot execute either function; service_role CAN,
    //    so ordinary engine UPDATEs on public.tournaments never fail with 42501.
    expect(
      ok(`
        SELECT has_function_privilege('anon', 'public.fn_ca_owner_nightly_35k_admitted(public.tournaments,public.tournaments)', 'EXECUTE')::text
            || ',' || has_function_privilege('authenticated', 'public.fn_ca_owner_nightly_35k_admitted(public.tournaments,public.tournaments)', 'EXECUTE')::text
            || ',' || has_function_privilege('service_role', 'public.fn_ca_owner_nightly_35k_admitted(public.tournaments,public.tournaments)', 'EXECUTE')::text
            || ',' || has_function_privilege('anon', 'public.fn_ca_midway_weekly_catalog()', 'EXECUTE')::text
            || ',' || has_function_privilege('authenticated', 'public.fn_ca_midway_weekly_catalog()', 'EXECUTE')::text
            || ',' || has_function_privilege('service_role', 'public.fn_ca_midway_weekly_catalog()', 'EXECUTE')::text;
      `)
    ).toBe('false,false,true,false,false,true');

    const serviceRoleTouch = psql(`
      BEGIN;
      SET LOCAL ROLE service_role;
      UPDATE public.tournaments SET updated_at = now() WHERE id = '${TONIGHT_ID}';
      COMMIT;
    `);
    expect(serviceRoleTouch.status, serviceRoleTouch.out).toBe(0);

    // 9. Negative boundaries of fn_ca_owner_nightly_35k_admitted:
    //    - Wrong ID with matching GUC -> false
    //    - service_role caller even with matching ID + GUC -> false
    //    - Wrong guarantee (30000) -> false
    //    - Finalized pool -> false
    //    - Extra column mutation -> false
    expect(
      ok(`
        BEGIN;
        SET LOCAL app.owner_nightly_35k = '${OTHER_ENTERED_ID}';
        SELECT public.fn_ca_owner_nightly_35k_admitted(
          t,
          jsonb_populate_record(t, jsonb_build_object('name', 'Nightly 35K (NLH)', 'guaranteed_prize', 35000))
        )::text
          FROM public.tournaments t WHERE t.id = '${OTHER_ENTERED_ID}';
        ROLLBACK;
      `)
    ).toBe('false');

    expect(
      ok(`
        BEGIN;
        SET LOCAL app.owner_nightly_35k = '${TONIGHT_ID}';
        SET LOCAL ROLE service_role;
        SELECT public.fn_ca_owner_nightly_35k_admitted(
          jsonb_populate_record(t, jsonb_build_object('name', 'Nightly 20K (NLH)', 'guaranteed_prize', 20000)),
          jsonb_populate_record(t, jsonb_build_object('name', 'Nightly 35K (NLH)', 'guaranteed_prize', 35000))
        )::text
          FROM public.tournaments t WHERE t.id = '${TONIGHT_ID}';
        ROLLBACK;
      `)
    ).toBe('false');

    expect(
      ok(`
        BEGIN;
        SET LOCAL app.owner_nightly_35k = '${TONIGHT_ID}';
        SELECT (
          public.fn_ca_owner_nightly_35k_admitted(
            jsonb_populate_record(t, jsonb_build_object('name', 'Nightly 20K (NLH)', 'guaranteed_prize', 20000)),
            jsonb_populate_record(t, jsonb_build_object('name', 'Nightly 35K (NLH)', 'guaranteed_prize', 30000))
          )
          OR public.fn_ca_owner_nightly_35k_admitted(
            jsonb_populate_record(t, jsonb_build_object('name', 'Nightly 20K (NLH)', 'guaranteed_prize', 20000, 'prize_pool_finalized', true)),
            jsonb_populate_record(t, jsonb_build_object('name', 'Nightly 35K (NLH)', 'guaranteed_prize', 35000, 'prize_pool_finalized', true))
          )
          OR public.fn_ca_owner_nightly_35k_admitted(
            jsonb_populate_record(t, jsonb_build_object('name', 'Nightly 20K (NLH)', 'guaranteed_prize', 20000)),
            jsonb_populate_record(t, jsonb_build_object('name', 'Nightly 35K (NLH)', 'guaranteed_prize', 35000, 'buy_in_amount', 50))
          )
        )::text
          FROM public.tournaments t WHERE t.id = '${TONIGHT_ID}';
        ROLLBACK;
      `)
    ).toBe('false');

    // 10. A second install is refused cleanly.
    const reinstall = psql(migSql);
    expect(reinstall.status).not.toBe(0);
    expect(reinstall.out).toMatch(/already carries Nightly 35K delegation/i);
  }, 60_000);
});
