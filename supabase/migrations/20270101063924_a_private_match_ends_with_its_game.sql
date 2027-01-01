-- A PRIVATE MATCH ENDS WITH ITS GAME (2026-12-31).
--
-- WHAT WAS WRONG. Only the creator's own close wrote an ending on a private match. A Spin the
-- timeout refunded, a match the nightly close refunded, one an operator cancelled and one played to
-- the end all stayed 'open', and the seats they held for friends stayed 'holding'. Production held
-- four such matches (two refunded Spins, two finished Heads-Ups) and the engine read all four back
-- every few seconds for ever. The same was true of the seats an invited friend's ordinary game held.
--
-- WHY. Every one of those endings is the tournament's own, and nothing in it knew of these rows.
--
-- WHAT CHANGES. fn_tournament_record_conclusion, which already runs once inside the transaction
-- that moves a tournament to COMPLETED or CANCELLED whoever moves it, settles them there.
--   * The match becomes 'played' or 'cancelled'. Not 'closed': that word means the creator closed
--     it, and the waiting page tells the friends so. A match the creator closed keeps it.
--   * The hold becomes 'ended'. A hold its inviter cancelled keeps 'cancelled'.
--
-- WHO READS THESE ROWS (all 17 functions and the engine, read December 31, 2026). Every door first
-- asks whether the game still takes entries, and a finished game never does, so each of them answers
-- exactly as before: the refund promise still says 'refunded', an old link still says the game is
-- over, a second close still pays nothing. fn_private_game_live_holds stops listing finished games,
-- which it listed as not live. No chip, seat, entry or receipt is read or written here.
--
-- @replaces-md5: public.fn_tournament_record_conclusion()=ff1dc28602058962abea8d8dbd3cdb9b
-- @live-proof: (SELECT md5(pg_get_functiondef('public.fn_tournament_record_conclusion()'::regprocedure)) = '11b14c049f97a57d4d02972641089c9c' AND NOT EXISTS (SELECT 1 FROM public.private_seat_first_matches m JOIN public.tournaments t ON t.id = m.tournament_id WHERE m.status = 'open' AND t.status IN ('COMPLETED', 'CANCELLED')) AND NOT EXISTS (SELECT 1 FROM public.private_game_holds h JOIN public.tournaments t ON t.id = h.tournament_id WHERE h.status = 'holding' AND t.status IN ('COMPLETED', 'CANCELLED')))
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

ALTER TABLE public.private_seat_first_matches
  DROP CONSTRAINT private_seat_first_matches_status_check,
  ADD CONSTRAINT private_seat_first_matches_status_check
    CHECK (status IN ('open', 'started', 'closed', 'cancelled', 'played')) NOT VALID;
ALTER TABLE public.private_game_holds
  DROP CONSTRAINT private_game_holds_status_check,
  ADD CONSTRAINT private_game_holds_status_check
    CHECK (status IN ('holding', 'cancelled', 'ended')) NOT VALID;
ALTER TABLE public.private_seat_first_matches VALIDATE CONSTRAINT private_seat_first_matches_status_check;
ALTER TABLE public.private_game_holds VALIDATE CONSTRAINT private_game_holds_status_check;

DO $pre$
BEGIN
  IF md5(pg_get_functiondef('public.fn_tournament_record_conclusion()'::regprocedure)) IS DISTINCT FROM 'ff1dc28602058962abea8d8dbd3cdb9b' THEN
    RAISE EXCEPTION 'pre-image drift on fn_tournament_record_conclusion(): %',
      md5(pg_get_functiondef('public.fn_tournament_record_conclusion()'::regprocedure));
  END IF;
END $pre$;

CREATE OR REPLACE FUNCTION public.fn_tournament_record_conclusion()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
BEGIN
  UPDATE public.accepted_event_operations
     SET concluded_at = now(),
         conclusion = CASE NEW.status WHEN 'COMPLETED' THEN 'completed' ELSE 'cancelled' END
   WHERE event_kind = 'tournament'
     AND event_id = NEW.id
     AND concluded_at IS NULL;
  -- A private match and the seats held for its friends end here too (20261231), whoever ended the
  -- game. The creator's own close has already written 'closed' and 'cancelled', and keeps them.
  UPDATE public.private_seat_first_matches
     SET status = CASE NEW.status WHEN 'COMPLETED' THEN 'played' ELSE 'cancelled' END, updated_at = now()
   WHERE tournament_id = NEW.id AND status IN ('open', 'started');
  UPDATE public.private_game_holds
     SET status = 'ended', updated_at = now()
   WHERE tournament_id = NEW.id AND status = 'holding';
  RETURN NULL;
END
$function$;
-- As before: only the trigger runs it.
REVOKE ALL ON FUNCTION public.fn_tournament_record_conclusion() FROM PUBLIC, anon, authenticated, service_role;

DO $post$
BEGIN
  IF md5(pg_get_functiondef('public.fn_tournament_record_conclusion()'::regprocedure)) IS DISTINCT FROM '11b14c049f97a57d4d02972641089c9c' THEN
    RAISE EXCEPTION 'post-image mismatch on fn_tournament_record_conclusion(): %',
      md5(pg_get_functiondef('public.fn_tournament_record_conclusion()'::regprocedure));
  END IF;
END $post$;

-- THE ROWS ALREADY LEFT BEHIND, once. Two label columns; the games ended and paid long ago.
UPDATE public.private_seat_first_matches m
   SET status = CASE t.status WHEN 'COMPLETED' THEN 'played' ELSE 'cancelled' END, updated_at = now()
  FROM public.tournaments t
 WHERE t.id = m.tournament_id AND t.status IN ('COMPLETED', 'CANCELLED') AND m.status IN ('open', 'started');
UPDATE public.private_game_holds h
   SET status = 'ended', updated_at = now()
  FROM public.tournaments t
 WHERE t.id = h.tournament_id AND t.status IN ('COMPLETED', 'CANCELLED') AND h.status = 'holding';

COMMIT;
