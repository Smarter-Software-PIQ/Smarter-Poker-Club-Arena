-- 20261217060744_a_sealed_stage_plan_is_the_only_door_to_the_multi_day_badge.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- R6 OF THE MULTI-DAY RELEASE PLAN
-- (docs/handoffs/club-arena-product-completion/MULTI-DAY-DESIGN.md section 9).
--
-- WHAT WAS WRONG. Single-flight multi-day is built (stage tables, bag, resume,
-- engine, client), yet trg_tournaments_refuse_unbuilt_multi_day still refused
-- all seven multi-day columns for every caller, and the seal never wrote the
-- badge. A sealed two-day event therefore had is_multi_day = false and
-- total_days = 1: the lobby tag, the filter and the details line could not see
-- it, and the only way to badge it was a write the guard refuses.
--
-- WHAT THIS CHANGES. Two function bodies. No table, trigger, grant, row or
-- capability readiness is touched; the trigger is NOT dropped or re-created,
-- so nothing here takes a lock on public.tournaments.
--
--   1. fn_tournaments_refuse_unbuilt_multi_day (the function only):
--      - day_number, parent_tournament_id, survivors_advance_to, flight_number
--        and flight_end_chips_snapshot stay refused for every caller, always.
--        Single-flight never uses them, so the later-day exemption inside
--        fn_uncollected_entry_check stays unreachable by design (one row).
--      - is_multi_day / total_days are refused on INSERT always, and admitted on
--        UPDATE only when all of these hold: the seal's transaction-local marker
--        app.multi_day_stage_seal names this row; a sealed single-flight plan
--        with its seal receipt exists; its stage count and its stage rows both
--        equal total_days; the plan's capability is available.
--      - once written the badge is permanent: an UPDATE that changes either
--        column of a badged row is refused, so the lobby cannot be made to lie
--        in the other direction.
--      A restart clone copies both badge columns (20261102152756) and arrives
--      as an INSERT, so a badged row can never be cloned into an unplanned
--      one-session event.
--
--   2. fn_seal_tournament_stage_plan (body pinned by md5, patched in place the
--      way 20261216182322 patches it; aborts on any drift):
--      - writes is_multi_day = true and total_days = <stage count> under the
--        marker, in the same transaction that inserts the plan, the stages and
--        the seal receipt. The seal already refuses once any tournament_players
--        row exists and holds the tournaments row FOR UPDATE, so the badge lands
--        before either contract lock (fn_guard_registered_tournament_contract,
--        fn_guard_managed_game_lifecycle; both act only after a registration)
--        can see a difference, including inside the atomic create-plus-seal
--        request of 20261101034459.
--      - refuses a recurring event (restart_every_minutes > 0) with
--        restart_series_not_multi_day.
--      - compares the Day 1 end level with the real last add-on level. The old
--        test used GREATEST(late_reg_levels, rebuy_levels, addon_levels), but
--        addon_levels counts levels AFTER the entry cutoff (the purchase cap is
--        cutoff + addon_levels, 20260830212857), so a plan could end Day 1
--        inside the add-on window. It is now GREATEST(late, rebuy) + add-on
--        levels (at least 1 when an add-on is offered).
--
-- NOT CHANGED: capability readiness (still planned in production, so every
-- seal is still refused with capability_unavailable until the owner of that
-- registry advances it), the seven-column trigger, every other stage RPC.
--
-- ROLLBACK: CREATE OR REPLACE both functions from their previous definitions
-- (guard: 20260902052302 with SET search_path = public, pg_temp; seal:
-- 20260924043239 as patched by 20261216182322). Safe only while no tournaments
-- row is badged; a badged row would then be refused its own unrelated updates
-- that name the badge columns.
--
-- @live-proof: (SELECT prosrc LIKE '%app.multi_day_stage_seal%' AND prosrc LIKE '%flight_end_chips_snapshot%' AND NOT prosecdef AND proconfig = ARRAY['search_path=public, pg_temp'] FROM pg_catalog.pg_proc WHERE oid = 'public.fn_tournaments_refuse_unbuilt_multi_day()'::regprocedure)
-- @live-proof: (SELECT prosecdef AND prosrc LIKE '%SET is_multi_day = true, total_days = v_n%' AND prosrc LIKE '%restart_series_not_multi_day%' AND prosrc LIKE '%acceptance_version_missing%' AND prosrc NOT LIKE '%COALESCE(v_t.addon_levels, 0));%' FROM pg_catalog.pg_proc WHERE oid = 'public.fn_seal_tournament_stage_plan(uuid,jsonb)'::regprocedure)
-- @live-proof: (SELECT count(*) = 1 AND bool_and(t.tgenabled = 'O' AND cardinality(t.tgattr::int2[]) = 7) FROM pg_catalog.pg_trigger t WHERE t.tgrelid = 'public.tournaments'::regclass AND t.tgname = 'trg_tournaments_refuse_unbuilt_multi_day' AND t.tgfoid = 'public.fn_tournaments_refuse_unbuilt_multi_day()'::regprocedure)
-- @live-proof: (SELECT has_function_privilege('service_role', 'public.fn_seal_tournament_stage_plan(uuid,jsonb)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_seal_tournament_stage_plan(uuid,jsonb)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_seal_tournament_stage_plan(uuid,jsonb)', 'EXECUTE'))

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '5s';

-- Refuse to install over anything this file was not written against.
DO $pre$
BEGIN
  IF (SELECT md5(p.prosrc) FROM pg_catalog.pg_proc p
       WHERE p.oid = 'public.fn_tournaments_refuse_unbuilt_multi_day()'::regprocedure
         AND NOT p.prosecdef)
     IS DISTINCT FROM '428b31045fc54a32e6207a6c15200cf5' THEN
    RAISE EXCEPTION 'MULTI_DAY_GUARD_SOURCE_CHANGED' USING ERRCODE = '55000';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_trigger t
     WHERE t.tgrelid = 'public.tournaments'::regclass
       AND t.tgname = 'trg_tournaments_refuse_unbuilt_multi_day'
       AND t.tgfoid = 'public.fn_tournaments_refuse_unbuilt_multi_day()'::regprocedure
       AND t.tgenabled = 'O'
       AND cardinality(t.tgattr::int2[]) = 7
  ) THEN
    RAISE EXCEPTION 'MULTI_DAY_GUARD_TRIGGER_CHANGED' USING ERRCODE = '55000';
  END IF;
  IF to_regclass('public.tournament_stage_plans') IS NULL
     OR to_regclass('public.tournament_stages') IS NULL
     OR to_regclass('public.tournament_stage_transitions') IS NULL
     OR to_regprocedure('public.fn_capability_available(text)') IS NULL THEN
    RAISE EXCEPTION 'MULTI_DAY_STAGE_FOUNDATION_MISSING' USING ERRCODE = '55000';
  END IF;
  -- No event may already carry the badge: the new guard would treat it as sealed.
  IF EXISTS (SELECT 1 FROM public.tournaments t
              WHERE t.is_multi_day IS TRUE OR COALESCE(t.total_days, 1) > 1) THEN
    RAISE EXCEPTION 'MULTI_DAY_BADGE_ALREADY_PRESENT' USING ERRCODE = '55000';
  END IF;
END
$pre$;

-- 1. THE GUARD. Function only; the seven-column trigger keeps calling it.
CREATE OR REPLACE FUNCTION public.fn_tournaments_refuse_unbuilt_multi_day()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_field text := NULL;
BEGIN
  /* THE STRUCTURE COLUMNS. Refused for every caller, always. Single-flight
     multi-day is ONE row whose days are tournament_stages; these five would
     make a child row or a flight, which nothing on the platform runs, and
     day_number / parent_tournament_id would switch on the later-day exemption
     inside fn_uncollected_entry_check. */
  IF COALESCE(NEW.day_number, 1) > 1 THEN
    v_field := 'day_number';
  ELSIF NEW.parent_tournament_id IS NOT NULL THEN
    v_field := 'parent_tournament_id';
  ELSIF NEW.survivors_advance_to IS NOT NULL THEN
    v_field := 'survivors_advance_to';
  ELSIF NEW.flight_number IS NOT NULL THEN
    v_field := 'flight_number';
  ELSIF NEW.flight_end_chips_snapshot IS NOT NULL THEN
    v_field := 'flight_end_chips_snapshot';
  END IF;
  IF v_field IS NOT NULL THEN
    RAISE EXCEPTION
      'Multi flight tournament structure is not built (refused on %). A multi '
      'day event is one row whose days are its sealed stage plan; child rows, '
      'flights and flight merges do not exist, and a half built flight would '
      'excuse its seats from the uncollected entry check.', v_field
      USING ERRCODE = '0A000';
  END IF;

  /* THE BADGE COLUMNS, what the lobby reads. */
  IF TG_OP = 'UPDATE' THEN
    IF NEW.is_multi_day IS NOT DISTINCT FROM OLD.is_multi_day
       AND NEW.total_days IS NOT DISTINCT FROM OLD.total_days THEN
      RETURN NEW;
    END IF;
    IF COALESCE(OLD.is_multi_day, false) IS TRUE OR COALESCE(OLD.total_days, 1) > 1 THEN
      RAISE EXCEPTION
        'The multi day badge of a sealed event is permanent (refused on %). '
        'Its days are its sealed stage plan, which cannot be changed.',
        CASE WHEN NEW.is_multi_day IS DISTINCT FROM OLD.is_multi_day
             THEN 'is_multi_day' ELSE 'total_days' END
        USING ERRCODE = '0A000';
    END IF;
  END IF;

  IF COALESCE(NEW.is_multi_day, false) IS NOT TRUE AND COALESCE(NEW.total_days, 1) <= 1 THEN
    RETURN NEW;
  END IF;

  /* Setting the badge. Only fn_seal_tournament_stage_plan does this: it sets
     the transaction-local marker after writing the plan, its stages and the
     seal receipt, so all three are visible here. The marker alone admits
     nothing; the sealed records are the authority. */
  IF TG_OP = 'UPDATE'
     AND NEW.is_multi_day IS TRUE
     AND COALESCE(NEW.total_days, 1) >= 2
     AND COALESCE(current_setting('app.multi_day_stage_seal', true), '') = NEW.id::text
     AND EXISTS (
       SELECT 1
         FROM public.tournament_stage_plans p
         JOIN public.tournament_stage_transitions s
           ON s.tournament_id = p.tournament_id AND s.kind = 'seal' AND s.stage_no = 1
          AND s.idempotency_key = 'seal:' || p.tournament_id::text
          AND s.facts ->> 'plan_hash' = p.plan_hash
        WHERE p.tournament_id = NEW.id
          AND p.capability_id = 'tournament.multi_day.single_flight'
          AND p.plan_hash = md5(p.plan::text)
          AND p.stage_count = NEW.total_days
          AND public.fn_capability_available(p.capability_id)
          AND (SELECT count(*) FROM public.tournament_stages g
                WHERE g.tournament_id = p.tournament_id) = NEW.total_days
     ) THEN
    RETURN NEW;
  END IF;

  RAISE EXCEPTION
    'The multi day badge is written only by a sealed stage plan (refused on %). '
    'Create the event through the day schedule so its plan is sealed first; '
    'without one it would play down to a single winner in one session while '
    'the lobby promised otherwise.',
    CASE WHEN COALESCE(NEW.is_multi_day, false) IS TRUE THEN 'is_multi_day' ELSE 'total_days' END
    USING ERRCODE = '0A000';
END
$function$;

COMMENT ON FUNCTION public.fn_tournaments_refuse_unbuilt_multi_day() IS
  'Refuses the five multi-flight structure columns always, and admits '
  'is_multi_day / total_days only from fn_seal_tournament_stage_plan with a '
  'sealed single-flight stage plan whose stage count equals total_days '
  '(R6, 20261217060744). A badge once written is permanent. Because '
  'day_number and parent_tournament_id stay refused, the later-day exemption '
  'in fn_uncollected_entry_check is unreachable by design: a multi-day event '
  'is one row.';

-- 2. THE SEAL WRITES THE BADGE. Complete source pinned; abort on any drift.
DO $install$
DECLARE
  definition text;
  window_old constant text := $w$COALESCE(v_t.addon_levels, 0));$w$;
  window_new constant text := $w$0)
    + CASE WHEN COALESCE(v_t.add_on_available, false) OR COALESCE(v_t.addon_levels, 0) > 0
           THEN GREATEST(COALESCE(v_t.addon_levels, 0), 1) ELSE 0 END;$w$;
  format_old constant text := $f$IF upper(COALESCE(v_t.tournament_type, '')) <> 'MTT'$f$;
  format_new constant text := $f$IF COALESCE(v_t.restart_every_minutes, 0) > 0 THEN
    -- A restart clone copies the badge columns and has no plan of its own.
    RETURN jsonb_build_object('ok', false, 'reason', 'restart_series_not_multi_day');
  END IF;
  IF upper(COALESCE(v_t.tournament_type, '')) <> 'MTT'$f$;
  close_old constant text := $c$PERFORM set_config('app.multi_day_stage_writer', '', true);$c$;
  close_new constant text := $c$-- The badge is part of the seal: same transaction as the plan, before any
  -- registration can exist. The guard admits it only under this marker.
  PERFORM set_config('app.multi_day_stage_seal', p_tournament_id::text, true);
  UPDATE public.tournaments SET is_multi_day = true, total_days = v_n WHERE id = p_tournament_id;
  PERFORM set_config('app.multi_day_stage_seal', '', true);
  PERFORM set_config('app.multi_day_stage_writer', '', true);$c$;
BEGIN
  SELECT pg_get_functiondef(p.oid) INTO definition FROM pg_catalog.pg_proc p
   WHERE p.oid = 'public.fn_seal_tournament_stage_plan(uuid,jsonb)'::regprocedure
     AND p.prosecdef AND md5(p.prosrc) = 'af99631497291f3264a7c9d02d1bc24b';
  IF NOT FOUND
     OR (length(definition) - length(replace(definition, window_old, ''))) <> length(window_old)
     OR (length(definition) - length(replace(definition, format_old, ''))) <> length(format_old)
     OR (length(definition) - length(replace(definition, close_old, ''))) <> length(close_old) THEN
    RAISE EXCEPTION 'STAGE_SEAL_SOURCE_CHANGED' USING ERRCODE = '55000';
  END IF;
  definition := replace(definition, window_old, window_new);
  definition := replace(definition, format_old, format_new);
  definition := replace(definition, close_old, close_new);
  EXECUTE definition;
END
$install$;

-- CREATE OR REPLACE keeps the grants; prove it rather than assume it.
DO $post$
BEGIN
  IF NOT has_function_privilege('service_role', 'public.fn_seal_tournament_stage_plan(uuid,jsonb)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.fn_seal_tournament_stage_plan(uuid,jsonb)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.fn_seal_tournament_stage_plan(uuid,jsonb)', 'EXECUTE') THEN
    RAISE EXCEPTION 'STAGE_SEAL_GRANTS_NOT_AS_DECLARED' USING ERRCODE = '42501';
  END IF;
END
$post$;

-- NULL identifiers cannot reach an event, whatever the readiness.
-- @probe-for: public.fn_seal_tournament_stage_plan
DO $probe$
BEGIN
  IF (public.fn_seal_tournament_stage_plan(NULL, NULL) -> 'ok') IS DISTINCT FROM 'false'::jsonb THEN
    RAISE EXCEPTION 'fn_seal_tournament_stage_plan accepted NULL';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END
$probe$;

COMMIT;
