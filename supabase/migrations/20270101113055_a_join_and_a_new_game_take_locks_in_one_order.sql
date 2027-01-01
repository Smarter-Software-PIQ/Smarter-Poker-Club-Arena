-- A union join and a new game take their locks in one order.
--
-- WHY. Opening a Spin, a table or any game locks the club's row, then the club's game key. A union join
-- took the game key first and the club's row after it. At the same moment each held what the other
-- needed, and PostgreSQL refused one of them: the join, or the new game. Nobody lost a chip.
-- WHAT. A join now takes the club's settlement lane, then its row, then its game key. The lane comes
-- first because every club-wide money door takes it first, and because the join cancels the club's
-- waiting games, which needs it. A game waits for a join at the club's row and then meets the new
-- membership, as it did. Writing a membership that already exists takes no lane.
-- Nothing else in the function changes, and no row is written.
-- @standalone-clubs: both sides are about a club in no union: its own games, and its way into a union. A club in a union is asked what it was asked before.
-- @replaces-md5: smarter_private.guard_member_club_standalone_game()=25473fc8b6947747779c03611cd163e1
-- @live-proof: md5(pg_get_functiondef('smarter_private.guard_member_club_standalone_game()'::regprocedure)) = '65dad24cb1fdda0bae045011ff77e669'
-- @live-proof: NOT has_function_privilege('anon','smarter_private.guard_member_club_standalone_game()','EXECUTE') AND NOT has_function_privilege('authenticated','smarter_private.guard_member_club_standalone_game()','EXECUTE')
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $before$
BEGIN
  IF md5(pg_get_functiondef('smarter_private.guard_member_club_standalone_game()'::regprocedure))
     IS DISTINCT FROM '25473fc8b6947747779c03611cd163e1' THEN
    RAISE EXCEPTION 'LOCK_ORDER_PREIMAGE_MISMATCH: smarter_private.guard_member_club_standalone_game()';
  END IF;
END
$before$;

CREATE OR REPLACE FUNCTION smarter_private.guard_member_club_standalone_game()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog'
AS $function$
DECLARE
  closed text[]:=ARRAY['CLOSED','DELETED','COMPLETED','CANCELLED','CANCELED','FAILED'];
BEGIN
  IF NEW.club_id IS NULL THEN RETURN NEW; END IF;
  IF TG_TABLE_NAME='union_clubs' THEN
    IF NEW.club_id=NEW.union_id THEN RETURN NEW; END IF;
    IF TG_WHEN='BEFORE' THEN
      IF NEW.joined_at IS NULL THEN
        IF TG_OP='UPDATE' THEN NEW.joined_at:=OLD.joined_at; END IF;
        NEW.joined_at:=coalesce(NEW.joined_at,transaction_timestamp());
      END IF;
      /* ONE ORDER (2027-01-01): the club's lane, the club's row, then its game key. A new game holds the
         club's row and then asks for this key; a join held the key and then asked for the row, so the
         two refused each other. A pair that is already a membership moves no club and takes no lane. */
      IF NOT EXISTS(SELECT FROM public.union_clubs m WHERE m.club_id=NEW.club_id AND m.union_id=NEW.union_id) THEN
        PERFORM public.fn_ca_lock_settlement_lane_for_club(NEW.club_id);
        -- @lifecycle-exclusive-lock: no game may open and no chips may move in a club while it changes hands.
        PERFORM 1 FROM public.clubs WHERE id=NEW.club_id FOR UPDATE;
      END IF;
      PERFORM pg_advisory_xact_lock(hashtextextended('club-game-ownership:'||NEW.club_id::text,0));
    ELSIF EXISTS(SELECT FROM public.cash_games WHERE club_id=NEW.club_id AND (enabled OR state<>'dormant'))
      OR EXISTS(SELECT FROM public.tables WHERE club_id=NEW.club_id AND is_private AND NOT coalesce(is_deleted,false) AND NOT coalesce(upper(status)=ANY(closed),false))
      OR EXISTS(SELECT FROM public.tournament_schedules WHERE club_id=NEW.club_id AND active) THEN
      RAISE EXCEPTION 'Close club cash games and schedules before joining a union' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_TABLE_NAME='cash_games' THEN
    IF NEW.enabled IS FALSE AND NEW.state='dormant' THEN RETURN NEW; END IF;
  ELSIF TG_TABLE_NAME='tournament_schedules' THEN
    IF NEW.active IS NOT TRUE THEN RETURN NEW; END IF;
  ELSE
    IF upper(NEW.status)=ANY(closed) THEN RETURN NEW; END IF;
    IF TG_OP='UPDATE' THEN
      IF (OLD.club_id,OLD.union_id,OLD.is_private) IS NOT DISTINCT FROM (NEW.club_id,NEW.union_id,NEW.is_private)
         AND NOT coalesce(upper(OLD.status)=ANY(closed),false) THEN RETURN NEW; END IF;
    END IF;
  END IF;
  PERFORM pg_advisory_xact_lock_shared(hashtextextended('club-game-ownership:'||NEW.club_id::text,0));
  IF EXISTS(SELECT FROM public.union_clubs m WHERE m.club_id=NEW.club_id AND m.union_id<>m.club_id) THEN
    RAISE EXCEPTION 'A union member club cannot operate a standalone cash game or tournament' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END
$function$;

-- Who may call it is unchanged: a trigger only.
REVOKE ALL ON FUNCTION smarter_private.guard_member_club_standalone_game() FROM PUBLIC, anon, authenticated;

DO $after$
BEGIN
  IF md5(pg_get_functiondef('smarter_private.guard_member_club_standalone_game()'::regprocedure))
     IS DISTINCT FROM '65dad24cb1fdda0bae045011ff77e669' THEN
    RAISE EXCEPTION 'LOCK_ORDER_POSTIMAGE_MISMATCH: smarter_private.guard_member_club_standalone_game()';
  END IF;
END
$after$;

-- @probe-for: smarter_private.guard_member_club_standalone_game
-- A membership for a club and a union that are not there: the guard takes its three locks on nothing,
-- and the row is refused after it. Anything but a refusal of the row means the guard itself broke.
DO $probe$
BEGIN
  INSERT INTO public.union_clubs (union_id, club_id) VALUES (gen_random_uuid(), gen_random_uuid());
  RAISE EXCEPTION 'LOCK_ORDER_PROBE_WAS_ACCEPTED';
EXCEPTION WHEN integrity_constraint_violation OR null_value_not_allowed THEN
  NULL; -- No such club: the row is refused, by the check that the club is empty or by its own keys.
END
$probe$;

COMMIT;
