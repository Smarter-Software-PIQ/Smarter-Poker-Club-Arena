-- 20261212225327_nightly_20k_guarantees_35k
--
-- Reserved by scripts/reserve-migration-version.sh on 2026-12-12 22:53:27 UTC.
--
-- Dan 2026-12-12, verbatim:
--   1. "change the nightly 20k guarantee to a now 30k guarantee. make sure you
--      change the art work to now say 30k guarantee inside the tournament lobby
--      and forward facing screens."
--   2. "make it a 35k gurarantee not 30k"
--
-- The 7:00 PM America/Chicago Nightly (Midway Union schedule 099ac5a4, Monday
-- through Saturday, 6 weekly starts) and its two inactive Satellite 5 feeders
-- (f54d66e4, f44bc95c) are hard-coded by public.fn_ca_midway_weekly_catalog():
-- a01_tournament_schedule_board_is_hard_coded repopulates Midway rows in
-- public.tournament_schedules from that static 145-element array, and
-- fn_ca_midway_weekly_terms copies catalog terms into every spawned instance.
--
-- Measured live baseline on 2026-12-12 (Supabase kuklfnapbkmacvwxktbh):
--   - Active Midway calendar: 20 active series, 102 weekly starts, 170,250
--     weekly advertised guarantees.
--   - Target schedule 099ac5a4-c866-4acb-917c-31337bf468b1: active=true,
--     name='Nightly 20K (NLH)', buyIn=35 (31.5+3.5), startingStack=15000,
--     addOnAvailable=true, guaranteedPrize=20000, days=[1,2,3,4,5,6], 19:00.
--   - Two inactive feeders f54d66e4 / f44bc95c: active=false,
--     name='Nightly 20K Satellite 5', satelliteTargetName='Nightly 20K (NLH)'.
--   - Two already-spawned live instances of 099ac5a4:
--       * f17a32d8-56ca-4852-9b22-309d0d7a705d (Sat 2026-12-12 19:00 CST /
--         2026-12-13 01:00 UTC): 1 entrant, entry_contract_locked=true,
--         prize_pool_finalized=false. May be in RUNNING late registration when
--         the post-freeze 19:10 CST install runs (late reg runs 10 levels).
--       * 149204c6-cf7a-4c63-be60-2f9a439bb5ca (Mon 2026-12-14 19:00 CST /
--         2026-12-15 01:00 UTC): 0 entrants at qualification, admitted in case
--         a player registers before install.
--
-- Changes in one bounded transaction:
--   1. Create public.fn_ca_owner_nightly_35k_admitted(public.tournaments,
--      public.tournaments) admitting ONLY postgres (current_user, session_user,
--      role), those exact two spawned Nightly IDs on schedule 099ac5a4 under
--      transaction-local app.owner_nightly_35k=<id>, status unchanged in
--      ANNOUNCED/REGISTERING/RUNNING/LATE_REG/BREAK, prize_pool_finalized=false,
--      name 'Nightly 20K (NLH)' -> 'Nightly 35K (NLH)', guaranteed_prize
--      20000 -> 35000, and every other column (except updated_at) identical.
--      Delegate to it from public.fn_ca_owner_nightly_20k_admitted() (which is
--      already called at the top of both fn_guard_managed_game_lifecycle() and
--      trg_freeze_registered_tournament_settlement_contract()), preserving the
--      original 73e12a88 clause and avoiding any DDL rewrite of those trigger
--      functions. Grant EXECUTE to service_role to match the SECURITY INVOKER
--      lifecycle trigger (body still requires postgres).
--   2. Project public.fn_ca_midway_weekly_catalog() from its installed 145
--      entries, upgrading 099ac5a4 to 'Nightly 35K (NLH)' / 35000 and the two
--      inactive feeders to 'Nightly 35K Satellite 5' / 'Nightly 35K (NLH)'
--      (preserving active=false, rebuy/add-on terms, and all other 142 entries).
--      Active weekly advertised guarantees rise by +90,000 (170,250 -> 260,250).
--   3. Touch those three Midway rows in public.tournament_schedules so
--      a01_tournament_schedule_board_is_hard_coded materializes the update.
--   4. Update open unentered instances of 099ac5a4, the two owner-directed
--      spawned instances under app.owner_nightly_35k, and any non-terminal
--      satellites targeting a Nightly 35K instance.
--   5. Verify exact catalog delta (+90,000 weekly GTD, unchanged active count
--      and start count) and schedule post-image, and run rolled-back probes.
--
-- Chips, not money. No new table, trigger, cron or repair loop.
-- periodic-work: none added.
--
-- @live-proof: COALESCE((SELECT count(*) = 1 AND bool_and(s.name = 'Nightly 35K (NLH)' AND (s.config->>'guaranteedPrize')::numeric = 35000 AND (s.config#>>'{midwayWeeklyTerms,guaranteed_prize}')::numeric = 35000) FROM public.tournament_schedules s WHERE s.id = '099ac5a4-c866-4acb-917c-31337bf468b1'::uuid AND s.active = true), false) AND COALESCE((SELECT count(*) = 2 AND bool_and(s.active = false AND s.name = 'Nightly 35K Satellite 5' AND s.config->>'satelliteTargetName' = 'Nightly 35K (NLH)') FROM public.tournament_schedules s WHERE s.id IN ('f54d66e4-4129-4bf1-8f0e-b267e4e08dfa'::uuid, 'f44bc95c-6f9c-4e88-9aff-b767bab5c5a4'::uuid)), false)

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '12s';

DO $precheck$
DECLARE
  v_src text;
BEGIN
  v_src := pg_get_functiondef('public.fn_ca_owner_nightly_20k_admitted(public.tournaments,public.tournaments)'::regprocedure);
  IF position('fn_ca_owner_nightly_35k_admitted' IN v_src) > 0 THEN
    RAISE EXCEPTION 'Nightly 20K admission helper already carries Nightly 35K delegation';
  END IF;
  IF position('73e12a88-cb5c-444a-9e64-cbefb2d3d3b3' IN v_src) = 0 THEN
    RAISE EXCEPTION 'Nightly 20K admission helper changed since qualification';
  END IF;
END $precheck$;

CREATE OR REPLACE FUNCTION public.fn_ca_owner_nightly_35k_admitted(
  p_old public.tournaments,
  p_new public.tournaments
)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog'
AS $function$
  SELECT current_user = 'postgres'
     AND session_user = 'postgres'
     AND coalesce(current_setting('role', true), 'none') IN ('none', 'postgres')
     AND p_old.schedule_id = '099ac5a4-c866-4acb-917c-31337bf468b1'::uuid
     AND p_old.id IN (
       'f17a32d8-56ca-4852-9b22-309d0d7a705d'::uuid,
       '149204c6-cf7a-4c63-be60-2f9a439bb5ca'::uuid
     )
     AND p_new.id = p_old.id
     AND coalesce(current_setting('app.owner_nightly_35k', true), '') = p_old.id::text
     AND upper(coalesce(p_old.status, '')) IN ('ANNOUNCED', 'REGISTERING', 'RUNNING', 'LATE_REG', 'BREAK')
     AND upper(coalesce(p_new.status, '')) = upper(coalesce(p_old.status, ''))
     AND NOT coalesce(p_old.prize_pool_finalized, false)
     AND NOT coalesce(p_new.prize_pool_finalized, false)
     AND p_old.name = 'Nightly 20K (NLH)'
     AND p_new.name = 'Nightly 35K (NLH)'
     AND p_old.guaranteed_prize = 20000
     AND p_new.guaranteed_prize = 35000
     AND (to_jsonb(p_new) - ARRAY['name', 'guaranteed_prize', 'updated_at'])
       = (to_jsonb(p_old) - ARRAY['name', 'guaranteed_prize', 'updated_at'])
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_owner_nightly_35k_admitted(public.tournaments, public.tournaments)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_ca_owner_nightly_35k_admitted(public.tournaments, public.tournaments)
  TO service_role;

CREATE OR REPLACE FUNCTION public.fn_ca_owner_nightly_20k_admitted(
  p_old public.tournaments,
  p_new public.tournaments
)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog'
AS $function$
  SELECT (
    current_user = 'postgres'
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
  )
  OR public.fn_ca_owner_nightly_35k_admitted(p_old, p_new)
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_owner_nightly_20k_admitted(public.tournaments, public.tournaments)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_ca_owner_nightly_20k_admitted(public.tournaments, public.tournaments)
  TO service_role;

DO $nightly$
DECLARE
  v_union constant uuid := 'fade0000-0000-0000-0000-000000000001';
  v_target constant uuid := '099ac5a4-c866-4acb-917c-31337bf468b1';
  v_feeders constant uuid[] := ARRAY[
    'f54d66e4-4129-4bf1-8f0e-b267e4e08dfa'::uuid,
    'f44bc95c-6f9c-4e88-9aff-b767bab5c5a4'::uuid
  ];
  v_admitted_ids constant uuid[] := ARRAY[
    'f17a32d8-56ca-4852-9b22-309d0d7a705d'::uuid,
    '149204c6-cf7a-4c63-be60-2f9a439bb5ca'::uuid
  ];
  v_current jsonb := public.fn_ca_midway_weekly_catalog();
  v_before_active integer;
  v_before_starts integer;
  v_before_gtd numeric;
  v_after_active integer;
  v_after_starts integer;
  v_after_gtd numeric;
  v_sched_active integer;
  v_sched_starts integer;
  v_sched_gtd numeric;
  v_projected jsonb;
  v_hits integer := 0;
  v_entry jsonb;
  v_rec record;
  v_rows jsonb[] := ARRAY[]::jsonb[];
  v_tid uuid;
  v_sat record;
BEGIN
  IF v_current IS NULL
     OR jsonb_typeof(v_current) <> 'array'
     OR jsonb_array_length(v_current) <> 145 THEN
    RAISE EXCEPTION 'Midway catalog shape changed since qualification (len=%)',
      coalesce(jsonb_array_length(v_current), -1);
  END IF;

  SELECT
    count(*),
    coalesce(sum(jsonb_array_length(e->'days_of_week') * jsonb_array_length(e->'start_times_utc')), 0),
    coalesce(sum(jsonb_array_length(e->'days_of_week') * jsonb_array_length(e->'start_times_utc') * coalesce((e->'config'->>'guaranteedPrize')::numeric, 0)), 0)
  INTO v_before_active, v_before_starts, v_before_gtd
  FROM jsonb_array_elements(v_current) e
  WHERE (e->>'active')::boolean = true;

  FOR v_rec IN
    SELECT elem, ord
      FROM jsonb_array_elements(v_current) WITH ORDINALITY AS t(elem, ord)
     ORDER BY ord
  LOOP
    v_entry := v_rec.elem;

    IF (v_entry->>'id')::uuid = v_target THEN
      IF coalesce((v_entry->>'active')::boolean, false) IS DISTINCT FROM true
         OR v_entry->>'name' IS DISTINCT FROM 'Nightly 20K (NLH)'
         OR v_entry#>>'{config,name}' IS DISTINCT FROM 'Nightly 20K (NLH)'
         OR (v_entry#>>'{config,guaranteedPrize}')::numeric IS DISTINCT FROM 20000
         OR v_entry#>>'{config,midwayWeeklyTerms,name}' IS DISTINCT FROM 'Nightly 20K (NLH)'
         OR (v_entry#>>'{config,midwayWeeklyTerms,guaranteed_prize}')::numeric IS DISTINCT FROM 20000 THEN
        RAISE EXCEPTION 'Nightly 20K catalog entry changed since qualification';
      END IF;

      v_entry := jsonb_set(v_entry, '{name}', '"Nightly 35K (NLH)"'::jsonb, false);
      v_entry := jsonb_set(v_entry, '{config,name}', '"Nightly 35K (NLH)"'::jsonb, false);
      v_entry := jsonb_set(v_entry, '{config,guaranteedPrize}', '35000'::jsonb, false);
      v_entry := jsonb_set(v_entry, '{config,midwayWeeklyTerms,name}', '"Nightly 35K (NLH)"'::jsonb, false);
      v_entry := jsonb_set(v_entry, '{config,midwayWeeklyTerms,guaranteed_prize}', '35000'::jsonb, false);

      IF position('Nightly 20K' IN v_entry::text) > 0 THEN
        RAISE EXCEPTION 'Nightly 20K residual text remained in catalog entry %', v_target;
      END IF;
      v_hits := v_hits + 1;

    ELSIF (v_entry->>'id')::uuid = ANY(v_feeders) THEN
      IF coalesce((v_entry->>'active')::boolean, true) IS DISTINCT FROM false
         OR v_entry->>'name' IS DISTINCT FROM 'Nightly 20K Satellite 5'
         OR v_entry#>>'{config,name}' IS DISTINCT FROM 'Nightly 20K Satellite 5'
         OR v_entry#>>'{config,midwayWeeklyTerms,name}' IS DISTINCT FROM 'Nightly 20K Satellite 5'
         OR v_entry#>>'{config,satelliteTargetName}' IS DISTINCT FROM 'Nightly 20K (NLH)' THEN
        RAISE EXCEPTION 'Nightly feeder % changed since qualification', v_entry->>'id';
      END IF;

      v_entry := jsonb_set(v_entry, '{name}', '"Nightly 35K Satellite 5"'::jsonb, false);
      v_entry := jsonb_set(v_entry, '{config,name}', '"Nightly 35K Satellite 5"'::jsonb, false);
      v_entry := jsonb_set(v_entry, '{config,midwayWeeklyTerms,name}', '"Nightly 35K Satellite 5"'::jsonb, false);
      v_entry := jsonb_set(v_entry, '{config,satelliteTargetName}', '"Nightly 35K (NLH)"'::jsonb, false);

      IF position('Nightly 20K' IN v_entry::text) > 0 THEN
        RAISE EXCEPTION 'Nightly 20K residual text remained in feeder %', v_entry->>'id';
      END IF;
      v_hits := v_hits + 1;
    END IF;

    v_rows := array_append(v_rows, v_entry);
  END LOOP;

  IF v_hits <> 3 THEN
    RAISE EXCEPTION 'Expected the Nightly and its two feeders, found %', v_hits;
  END IF;

  SELECT jsonb_agg(r ORDER BY ord)
    INTO v_projected
    FROM unnest(v_rows) WITH ORDINALITY AS u(r, ord);

  IF v_projected IS NULL OR jsonb_array_length(v_projected) <> 145 THEN
    RAISE EXCEPTION 'Nightly 35K catalog projection failed';
  END IF;

  EXECUTE $create_fn$
    CREATE OR REPLACE FUNCTION public.fn_ca_midway_weekly_catalog()
     RETURNS jsonb
     LANGUAGE sql
     STABLE
     SET search_path TO 'pg_catalog', 'public'
    AS $function$
      SELECT $midway_cat$
  $create_fn$ || v_projected::text || $create_fn_end$
      $midway_cat$::jsonb;
    $function$;
  $create_fn_end$;

  -- Materialize the three updated catalog entries into public.tournament_schedules
  -- via a01_tournament_schedule_board_is_hard_coded without touching unrelated rows.
  UPDATE public.tournament_schedules s
     SET updated_at = clock_timestamp()
   WHERE s.union_id = v_union
     AND (s.id = v_target OR s.id = ANY(v_feeders));

  -- Open instances nobody has entered (e.g., future occurrences spawned before install).
  UPDATE public.tournaments t
     SET name = 'Nightly 35K (NLH)',
         guaranteed_prize = 35000
   WHERE t.schedule_id = v_target
     AND t.name = 'Nightly 20K (NLH)'
     AND t.guaranteed_prize = 20000
     AND t.status IN ('ANNOUNCED', 'REGISTERING', 'SCHEDULED', 'PENDING')
     AND t.started_at IS NULL
     AND NOT coalesce(t.entry_contract_locked, false)
     AND NOT coalesce(t.prize_pool_finalized, false)
     AND NOT EXISTS (
       SELECT 1 FROM public.tournament_players p WHERE p.tournament_id = t.id
     );

  -- Owner-directed upgrade of the two already-spawned instances (Sat 2026-12-12
  -- and Mon 2026-12-14) while unfinalized, even if entrants are registered or
  -- late registration is already underway.
  FOREACH v_tid IN ARRAY v_admitted_ids LOOP
    PERFORM set_config('app.owner_nightly_35k', v_tid::text, true);
    UPDATE public.tournaments t
       SET name = 'Nightly 35K (NLH)',
           guaranteed_prize = 35000
     WHERE t.id = v_tid
       AND t.schedule_id = v_target
       AND t.name = 'Nightly 20K (NLH)'
       AND t.guaranteed_prize = 20000
       AND upper(coalesce(t.status, '')) IN ('ANNOUNCED', 'REGISTERING', 'RUNNING', 'LATE_REG', 'BREAK')
       AND NOT coalesce(t.prize_pool_finalized, false);
    PERFORM set_config('app.owner_nightly_35k', '', true);
  END LOOP;

  -- Non-terminal satellites targeting an upgraded Nightly take the matching title.
  FOR v_sat IN
    SELECT t.id
      FROM public.tournaments t
      JOIN public.tournaments g ON g.id = t.satellite_target_id
     WHERE g.schedule_id = v_target
       AND g.name = 'Nightly 35K (NLH)'
       AND t.name LIKE 'Satellite Into Nightly 20K%'
       AND t.status NOT IN ('COMPLETED', 'COMPLETING', 'CANCELLED')
  LOOP
    UPDATE public.tournaments
       SET name = replace(name, 'Nightly 20K', 'Nightly 35K')
     WHERE id = v_sat.id;
  END LOOP;

  -- Verify exact catalog delta (+90,000 weekly GTD across the 6 Nightly starts,
  -- unchanged active series count and weekly start count) inside the transaction.
  SELECT
    count(*),
    coalesce(sum(jsonb_array_length(e->'days_of_week') * jsonb_array_length(e->'start_times_utc')), 0),
    coalesce(sum(jsonb_array_length(e->'days_of_week') * jsonb_array_length(e->'start_times_utc') * coalesce((e->'config'->>'guaranteedPrize')::numeric, 0)), 0)
  INTO v_after_active, v_after_starts, v_after_gtd
  FROM jsonb_array_elements(public.fn_ca_midway_weekly_catalog()) e
  WHERE (e->>'active')::boolean = true;

  IF v_after_active IS DISTINCT FROM v_before_active
     OR v_after_starts IS DISTINCT FROM v_before_starts
     OR v_after_gtd IS DISTINCT FROM (v_before_gtd + 90000) THEN
    RAISE EXCEPTION 'NIGHTLY_35K_CATALOG_DELTA_MISMATCH: before=(%,%,%) after=(%,%,%)',
      v_before_active, v_before_starts, v_before_gtd,
      v_after_active, v_after_starts, v_after_gtd;
  END IF;

  IF EXISTS (
    SELECT 1
      FROM jsonb_array_elements(public.fn_ca_midway_weekly_catalog()) e
     WHERE (
       coalesce(e->'config'->>'isRebuy', 'false') = 'true'
       OR coalesce(e->'config'->'midwayWeeklyTerms'->>'is_rebuy', 'false') = 'true'
     )
       AND (
         coalesce(e->'config'->>'addOnAvailable', 'false') <> 'true'
         OR coalesce(e->'config'->'midwayWeeklyTerms'->>'add_on_available', 'false') <> 'true'
         OR coalesce(nullif(e->'config'->>'addonCost', '')::numeric, 0) <= 0
         OR coalesce(nullif(e->'config'->'midwayWeeklyTerms'->>'addon_cost', '')::numeric, 0) <= 0
       )
  ) THEN
    RAISE EXCEPTION 'NIGHTLY_35K_REBUY_ADDON_REGRESSION';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.tournament_schedules WHERE union_id = v_union
  ) THEN
    SELECT
      count(*),
      coalesce(sum(cardinality(days_of_week) * cardinality(start_times_utc)), 0),
      coalesce(sum(cardinality(days_of_week) * cardinality(start_times_utc) * coalesce((config->>'guaranteedPrize')::numeric, 0)), 0)
    INTO v_sched_active, v_sched_starts, v_sched_gtd
    FROM public.tournament_schedules
    WHERE active = true
      AND union_id = v_union;

    IF v_sched_active IS DISTINCT FROM v_after_active
       OR v_sched_starts IS DISTINCT FROM v_after_starts
       OR v_sched_gtd IS DISTINCT FROM v_after_gtd THEN
      RAISE EXCEPTION 'NIGHTLY_35K_SCHEDULE_POSTIMAGE_MISMATCH: sched=(%,%,%) cat=(%,%,%)',
        v_sched_active, v_sched_starts, v_sched_gtd,
        v_after_active, v_after_starts, v_after_gtd;
    END IF;

    IF (SELECT count(*) FROM public.tournament_schedules
         WHERE id = v_target
           AND active = true
           AND name = 'Nightly 35K (NLH)'
           AND (config->>'guaranteedPrize')::numeric = 35000
           AND (config#>>'{midwayWeeklyTerms,guaranteed_prize}')::numeric = 35000) <> 1
       OR (SELECT count(*) FROM public.tournament_schedules
            WHERE id = ANY(v_feeders)
              AND active = false
              AND name = 'Nightly 35K Satellite 5'
              AND config->>'satelliteTargetName' = 'Nightly 35K (NLH)') <> 2 THEN
      RAISE EXCEPTION 'NIGHTLY_35K_ROWS_POSTIMAGE_MISMATCH';
    END IF;
  END IF;

  IF EXISTS (
    SELECT 1
      FROM public.tournaments t
     WHERE t.id = ANY(v_admitted_ids)
       AND upper(coalesce(t.status, '')) IN ('ANNOUNCED', 'REGISTERING', 'RUNNING', 'LATE_REG', 'BREAK')
       AND NOT coalesce(t.prize_pool_finalized, false)
       AND (t.name IS DISTINCT FROM 'Nightly 35K (NLH)' OR t.guaranteed_prize IS DISTINCT FROM 35000)
  ) THEN
    RAISE EXCEPTION 'NIGHTLY_35K_SPAWNED_INSTANCES_POSTIMAGE_MISMATCH';
  END IF;
END $nightly$;

REVOKE ALL ON FUNCTION public.fn_ca_midway_weekly_catalog()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_ca_midway_weekly_catalog()
  TO service_role;

-- @probe-for: public.fn_ca_midway_weekly_catalog
DO $probe$
DECLARE v_cat jsonb;
BEGIN
  v_cat := public.fn_ca_midway_weekly_catalog();
  IF jsonb_array_length(v_cat) <> 145
     OR NOT EXISTS (
       SELECT 1
         FROM jsonb_array_elements(v_cat) e
        WHERE e->>'id' = '099ac5a4-c866-4acb-917c-31337bf468b1'
          AND e->>'name' = 'Nightly 35K (NLH)'
          AND (e#>>'{config,guaranteedPrize}')::numeric = 35000
     ) THEN
    RAISE EXCEPTION 'probe_nightly_35k_catalog_mismatch';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_owner_nightly_35k_admitted
DO $probe$
BEGIN
  IF public.fn_ca_owner_nightly_35k_admitted(NULL::public.tournaments, NULL::public.tournaments) IS TRUE THEN
    RAISE EXCEPTION 'probe_nightly_35k_admitted_null_accepted';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_owner_nightly_20k_admitted
DO $probe$
BEGIN
  IF public.fn_ca_owner_nightly_20k_admitted(NULL::public.tournaments, NULL::public.tournaments) IS TRUE THEN
    RAISE EXCEPTION 'probe_nightly_20k_admitted_null_accepted';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
