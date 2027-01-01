-- @live-proof: (SELECT p.prosecdef AND NOT has_function_privilege('anon', p.oid, 'EXECUTE') AND NOT has_function_privilege('authenticated', p.oid, 'EXECUTE') FROM pg_proc p WHERE p.oid = to_regprocedure('public.commander_chip_count_fits_issued()')) AND EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'commander_tournament_entries_count_fits_issued' AND tgrelid = 'public.commander_tournament_entries'::regclass AND tgenabled = 'O')
-- A chip count cannot put more chips on the tables than the room issued (2026-12-25).
--
-- Club JAQK's Noon Turbo of December 22 issued 211,400 chips (14 entries of
-- 15,100). Seven stacks were then typed in by hand, one every few seconds, and
-- the event showed 539,400. Nothing refused any of them: Commander saved each
-- count and at most warned afterwards that the total was high.
--
-- WHY THE WHOLE TOTAL CANNOT BE THE TEST. A room counts one player at a time.
-- The moment the first big stack goes in, the total is above the chips issued,
-- because the players who lost those chips have not been counted yet. That is a
-- correct count half done. What can never be true is this: the players ALREADY
-- COUNTED holding more than was issued. So the test adds up the stacks counted
-- in this round (the last 30 minutes) and leaves everybody else out. When the
-- last live player is counted the round is complete, and then the total must
-- come out at the chips issued from below as well as from above.
--
-- Rounding is allowed for: 1 percent of the chips issued, or 100 chips a player
-- counted, whichever is more.
--
-- A count that fails is refused with SQLSTATE PT409 and a sentence for the
-- screen. The room can still save it by giving a reason: metadata.chip_override
-- = {reason, by, at}. The reason is kept on the entry as last_chip_override with
-- both totals. A correction that brings a wrong round nearer to the truth is
-- never refused.
--
-- Only a typed count is judged. Rebuys, add-ons, seating, busts, restores and
-- merges change a stack for a reason of their own and are left alone, as is any
-- event that is not being played. No stored row is changed by this file: the
-- Noon Turbo keeps the counts its room gave it.
--
-- Measured on every count production still holds a record of, before writing
-- this: 5 of the 7 Noon Turbo counts are refused; none of the other 13, in two
-- events, one of which was counted in full, 75 chips over.
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '10s';

CREATE OR REPLACE FUNCTION public.commander_chip_count_fits_issued()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_live constant text[] := ARRAY['registered','seated','active','bagged'];
  v_round constant interval := interval '30 minutes';
  v_now constant timestamptz := clock_timestamp();
  v_reason text := btrim(coalesce(NEW.metadata #>> '{chip_override,reason}', ''));
  v_marker jsonb := NEW.metadata -> 'chip_override';
  v_self boolean := NEW.metadata ->> 'last_self_reported' IS DISTINCT FROM OLD.metadata ->> 'last_self_reported';
  v_typed boolean := NEW.metadata ->> 'chip_updated_at' IS DISTINCT FROM OLD.metadata ->> 'chip_updated_at';
  v_event record;
  v_issued bigint;
  v_others bigint;
  v_others_counted integer;
  v_uncounted integer;
  v_total bigint;
  v_before bigint;
  v_slack bigint;
  v_over boolean;
  v_recount boolean := coalesce(OLD.last_chip_count_at > v_now - v_round, false);
BEGIN
  -- The marker belongs to one write. It never stays on the row to excuse the next.
  IF v_marker IS NOT NULL THEN
    NEW.metadata := NEW.metadata - 'chip_override';
  END IF;

  IF NOT (v_typed OR v_self OR NEW.current_chips IS DISTINCT FROM OLD.current_chips) THEN
    RETURN NEW;
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status
     OR NEW.tournament_id IS DISTINCT FROM OLD.tournament_id
     OR NEW.rebuy_count IS DISTINCT FROM OLD.rebuy_count
     OR NEW.addon_taken IS DISTINCT FROM OLD.addon_taken
     OR NEW.current_chips IS NULL
     OR NOT (NEW.status = ANY (v_live))
     OR (coalesce(OLD.current_chips, 0) = 0 AND NOT v_typed AND NOT v_self) THEN
    RETURN NEW;
  END IF;

  -- Two tables saving at once take turns here, so each sees the other's count.
  SELECT t.starting_chips, t.rebuy_chips, t.addon_chips, t.status INTO v_event
    FROM public.commander_tournaments t WHERE t.id = NEW.tournament_id FOR UPDATE;
  IF NOT FOUND OR v_event.status NOT IN ('running', 'paused', 'final_table') THEN
    RETURN NEW;
  END IF;

  -- Chips issued, worked out as Commander's chipsIssued.js does: the first stack
  -- each entry was given, its rebuys and its add-on; nothing for a refund or an
  -- alternate still waiting.
  SELECT coalesce(sum(
           CASE WHEN h.seen THEN coalesce(h.opening, 0) ELSE coalesce(v_event.starting_chips, 0) END
           + coalesce(e.rebuy_count, 0)::bigint * coalesce(nullif(v_event.rebuy_chips, 0), v_event.starting_chips, 0)
           + CASE WHEN e.addon_taken THEN coalesce(nullif(v_event.addon_chips, 0), v_event.starting_chips, 0) ELSE 0 END), 0)
    INTO v_issued
    FROM public.commander_tournament_entries e
    LEFT JOIN (
      SELECT entry_id, true AS seen,
             (array_agg(chips ORDER BY recorded_at, id) FILTER (WHERE chips > 0))[1]::bigint AS opening
        FROM public.commander_tournament_chip_history
       WHERE tournament_id = NEW.tournament_id
       GROUP BY entry_id) h ON h.entry_id = e.id
   WHERE e.tournament_id = NEW.tournament_id
     AND e.status NOT IN ('cancelled', 'alternate');
  IF v_issued <= 0 THEN
    RETURN NEW;
  END IF;

  SELECT coalesce(sum(e.current_chips) FILTER (WHERE e.last_chip_count_at > v_now - v_round), 0),
         count(*) FILTER (WHERE e.last_chip_count_at > v_now - v_round),
         count(*) FILTER (WHERE e.last_chip_count_at IS NULL OR e.last_chip_count_at <= v_now - v_round)
    INTO v_others, v_others_counted, v_uncounted
    FROM public.commander_tournament_entries e
   WHERE e.tournament_id = NEW.tournament_id AND e.id <> NEW.id AND e.status = ANY (v_live);

  v_total := v_others + NEW.current_chips;
  v_before := v_others + CASE WHEN v_recount THEN coalesce(OLD.current_chips, 0) ELSE 0 END;
  v_slack := greatest(v_issued / 100, 100 * (v_others_counted + 1));
  v_over := v_total > v_issued + v_slack AND NOT (v_before > v_issued + v_slack AND v_total <= v_before);

  IF v_over OR (NOT v_self AND v_uncounted = 0 AND v_total < v_issued - v_slack
                AND NOT (v_recount AND v_total >= v_before)) THEN
    IF length(v_reason) < 5 OR v_self THEN
      RAISE EXCEPTION USING
        ERRCODE = 'PT409',
        MESSAGE = CASE WHEN v_over
          THEN format('The Players Counted So Far Hold %s Chips, But Only %s Were Issued. Recount, Or Give A Reason To Save It.',
                      to_char(v_total, 'FM999,999,999,999'), to_char(v_issued, 'FM999,999,999,999'))
          ELSE format('Every Player Is Counted And The Stacks Add Up To %s Chips, But %s Were Issued. Recount, Or Give A Reason To Save It.',
                      to_char(v_total, 'FM999,999,999,999'), to_char(v_issued, 'FM999,999,999,999')) END,
        DETAIL = jsonb_build_object('code', 'CHIP_TOTAL_MISMATCH', 'issued', v_issued, 'counted', v_total,
                                    'players_counted', v_others_counted + 1, 'players_left', v_uncounted + v_others_counted + 1)::text;
    END IF;
    NEW.metadata := coalesce(NEW.metadata, '{}'::jsonb) || jsonb_build_object('last_chip_override',
      v_marker || jsonb_build_object('issued', v_issued, 'counted', v_total));
  END IF;

  -- A player's own report is not a count by the room, so it never joins the round.
  IF NOT v_self THEN
    NEW.last_chip_count_at := v_now;
  END IF;
  RETURN NEW;
END;
$function$;

COMMENT ON FUNCTION public.commander_chip_count_fits_issued() IS
  'Refuses a typed chip count (PT409) when the players counted in this round hold more than was issued, or when a complete count comes up short, unless metadata.chip_override carries a reason. 2026-12-25.';

REVOKE ALL ON FUNCTION public.commander_chip_count_fits_issued() FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE TRIGGER commander_tournament_entries_count_fits_issued
  BEFORE UPDATE OF current_chips ON public.commander_tournament_entries
  FOR EACH ROW EXECUTE FUNCTION public.commander_chip_count_fits_issued();

COMMIT;
