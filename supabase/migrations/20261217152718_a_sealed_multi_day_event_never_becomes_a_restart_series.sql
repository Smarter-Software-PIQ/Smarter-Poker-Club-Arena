-- 20261217152718_a_sealed_multi_day_event_never_becomes_a_restart_series.sql
-- @install-window: daily-maintenance
-- @locks: public.tournaments
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- WHAT WAS WRONG. 20261217060744 (R6 of the multi-day release plan) makes the
-- seal refuse a recurring event (restart_every_minutes > 0) with
-- restart_series_not_multi_day. Nothing refused the other order: an event
-- sealed first could be given restart_every_minutes afterwards, before anyone
-- registered (the managed lifecycle guard protects that column only once a
-- tournament_players row exists). When the sealed event finished, the restart
-- clone copied both badge columns (20261102152756), the badge guard refused
-- the INSERT as it must (a clone has no plan), and the series silently stopped.
-- The defect was the edit being admitted, not the clone being refused.
--
-- WHAT THIS CHANGES. One new function and one new trigger, both dedicated to
-- this rule. A tournaments row that carries the multi-day badge, or that has a
-- sealed stage plan, can never hold restart_every_minutes > 0. The trigger
-- fires on UPDATE OF restart_every_minutes, is_multi_day and total_days, so the
-- rule holds whichever is written last (the edit after the seal, and the seal's
-- own badge write over a series that some path set first). It reads one
-- primary-key row of tournament_stage_plans and only when the new restart value
-- is positive. INSERT needs no branch: a badged INSERT is already refused by
-- fn_tournaments_refuse_unbuilt_multi_day and no plan can exist before its row.
-- Every caller is held to it, the engine's service role included.
--
-- WHY A NEW TRIGGER AND NOT A FUNCTION-ONLY PATCH. No existing trigger whose
-- function owns the multi-day rule fires on restart_every_minutes: the badge
-- guard's trigger lists seven named columns, and widening that list means
-- DROP/CREATE TRIGGER. The only BEFORE UPDATE functions that see every column
-- are shared guards (fn_guard_managed_game_lifecycle runs for tables and
-- tournaments and is captured byte for byte by the Diamond SQL suites), so
-- patching one of them to carry a multi-day rule would widen this change into
-- every caller of those suites. CREATE TRIGGER takes SHARE ROW EXCLUSIVE on
-- public.tournaments, so this file installs only inside the daily window
-- (CLAUDE.md section 2 rule 10). Until it installs the gap stays closed in
-- practice: fn_capability_available('tournament.multi_day.single_flight') is
-- false in production, so no seal succeeds and no row can carry a plan.
--
-- NOT CHANGED: capability readiness, the seal, the badge guard, every other
-- trigger, every row. No data moves.
--
-- ROLLBACK: DROP TRIGGER trg_tournaments_sealed_multi_day_never_repeats ON
-- public.tournaments (window only, ACCESS EXCLUSIVE), then DROP FUNCTION.
--
-- @live-proof: (SELECT NOT prosecdef AND proconfig = ARRAY['search_path=public, pg_temp'] AND prosrc LIKE '%tournament_stage_plans%' AND prosrc LIKE '%restart_every_minutes%' FROM pg_catalog.pg_proc WHERE oid = 'public.fn_tournaments_sealed_multi_day_never_repeats()'::regprocedure)
-- @live-proof: (SELECT count(*) = 1 AND bool_and(t.tgenabled = 'O' AND cardinality(t.tgattr::int2[]) = 3 AND pg_get_triggerdef(t.oid) LIKE '%BEFORE UPDATE OF restart_every_minutes, is_multi_day, total_days%') FROM pg_catalog.pg_trigger t WHERE t.tgrelid = 'public.tournaments'::regclass AND t.tgname = 'trg_tournaments_sealed_multi_day_never_repeats' AND t.tgfoid = 'public.fn_tournaments_sealed_multi_day_never_repeats()'::regprocedure)
-- @live-proof: (SELECT count(*) = 1 FROM public.ca_declared_money_triggers WHERE table_name = 'tournaments' AND trigger_name = 'trg_tournaments_sealed_multi_day_never_repeats')

BEGIN;
SET LOCAL lock_timeout = '1s';

DO $pre$
BEGIN
  IF to_regclass('public.tournament_stage_plans') IS NULL THEN
    RAISE EXCEPTION 'MULTI_DAY_STAGE_FOUNDATION_MISSING' USING ERRCODE = '55000';
  END IF;
  -- Nothing may already break the rule this trigger states.
  IF EXISTS (SELECT 1 FROM public.tournaments t
              WHERE COALESCE(t.restart_every_minutes, 0) > 0
                AND (t.is_multi_day IS TRUE OR COALESCE(t.total_days, 1) > 1
                     OR EXISTS (SELECT 1 FROM public.tournament_stage_plans p
                                 WHERE p.tournament_id = t.id))) THEN
    RAISE EXCEPTION 'MULTI_DAY_RESTART_SERIES_ALREADY_PRESENT' USING ERRCODE = '55000';
  END IF;
END
$pre$;

CREATE FUNCTION public.fn_tournaments_sealed_multi_day_never_repeats()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $function$
BEGIN
  IF COALESCE(NEW.restart_every_minutes, 0) <= 0 THEN
    RETURN NEW;
  END IF;
  IF NEW.is_multi_day IS TRUE
     OR COALESCE(NEW.total_days, 1) > 1
     OR EXISTS (SELECT 1 FROM public.tournament_stage_plans p WHERE p.tournament_id = NEW.id) THEN
    RAISE EXCEPTION
      'A multi day event cannot repeat (refused on restart_every_minutes). Its '
      'days are its sealed stage plan, and a restart copy would arrive with no '
      'plan of its own and be refused, so the series would stop. Create each '
      'multi day event on its own.'
      USING ERRCODE = '0A000';
  END IF;
  RETURN NEW;
END
$function$;

COMMENT ON FUNCTION public.fn_tournaments_sealed_multi_day_never_repeats() IS
  'Refuses restart_every_minutes > 0 on a tournaments row that carries the '
  'multi day badge or has a sealed stage plan, for every caller. The seal '
  'refuses the other order (restart_series_not_multi_day). 20261217152718.';

REVOKE ALL ON FUNCTION public.fn_tournaments_sealed_multi_day_never_repeats() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER trg_tournaments_sealed_multi_day_never_repeats
  BEFORE UPDATE OF restart_every_minutes, is_multi_day, total_days ON public.tournaments
  FOR EACH ROW EXECUTE FUNCTION public.fn_tournaments_sealed_multi_day_never_repeats();

INSERT INTO public.ca_declared_money_triggers (table_name, trigger_name, note)
VALUES ('tournaments', 'trg_tournaments_sealed_multi_day_never_repeats',
  'Refuses a restart series on a sealed multi day event (badge or plan). Reads one plan row by key; moves nothing. 20261217152718.')
ON CONFLICT DO NOTHING;

COMMIT;
