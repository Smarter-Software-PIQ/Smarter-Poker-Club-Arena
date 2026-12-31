-- 20261231170811_the_owner_of_a_club_that_closed_itself_is_told.sql
--
-- THE OWNER OF A CLUB THAT CLOSED ITSELF IS TOLD (2026-12-31).
--
-- close_abandoned_clubs_tick (20261231085204) closes a club seven days old that
-- nobody joined or used. Its owner found out by looking for it and not seeing it.
--
-- WHAT CHANGES: one bell notice to that owner, written after the club has closed.
-- It names the club and the reason. It sits in its own subtransaction, so a notice
-- that cannot be written never undoes a close. It is an ordinary "system" notice:
-- an owner who turned those off does not get it. Which clubs close, when, and
-- where the chips go do not change.
--
-- @replaces-md5: smarter_private.close_abandoned_clubs_tick()=ecea4b555eea30503d06d6e503a49f4d
-- @live-proof: position('Your Club Was Closed' in pg_get_functiondef('smarter_private.close_abandoned_clubs_tick()'::regprocedure)) > 0
-- @live-proof: NOT has_function_privilege('authenticated', 'smarter_private.close_abandoned_clubs_tick()', 'EXECUTE')

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

CREATE OR REPLACE FUNCTION smarter_private.close_abandoned_clubs_tick()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_club uuid;
  v_closed jsonb;
  v_refused jsonb := '[]'::jsonb;
BEGIN
  IF public.fn_platform_frozen() THEN
    RETURN jsonb_build_object('closed', NULL, 'reason', 'platform_frozen');
  END IF;
  FOR v_club IN
    SELECT c.id FROM public.clubs c
     WHERE c.lifecycle_status = 'active' AND c.created_at <= now() - interval '7 days'
       AND smarter_private.abandoned_club_reason(c.id) IS NOT NULL
     ORDER BY random() LIMIT 5
  LOOP
    v_closed := NULL;
    BEGIN
      v_closed := smarter_private.close_abandoned_club(v_club);
    EXCEPTION WHEN OTHERS THEN
      IF SQLSTATE IN ('40P01', '40001', '57014', '53300') THEN
        RAISE;
      END IF;
      v_refused := v_refused || jsonb_build_object('club_id', v_club, 'why', SQLERRM);
      RAISE WARNING 'abandoned club % stays open: %', v_club, SQLERRM;
    END;
    IF v_closed IS NOT NULL THEN
      -- The club is closed. Telling its owner never undoes that.
      BEGIN
        INSERT INTO public.notifications (user_id, type, title, message, data)
        SELECT c.owner_id, 'system', 'Your Club Was Closed',
               c.name || CASE WHEN v_closed ->> 'reason' LIKE '%Nobody Joined%'
                              THEN ' Closed Because Nobody Joined It Within 7 Days.'
                              ELSE ' Closed Because Nothing Happened In It Within 7 Days.' END,
               jsonb_build_object('kind', 'abandoned_club_closed', 'club_id', c.id)
          FROM public.clubs c WHERE c.id = v_club;
      EXCEPTION WHEN OTHERS THEN
        RAISE WARNING 'abandoned club % closed, but its owner was not told: %', v_club, SQLERRM;
      END;
      RETURN jsonb_build_object('closed', v_closed, 'refused', v_refused);
    END IF;
  END LOOP;
  RETURN jsonb_build_object('closed', NULL, 'refused', v_refused);
END
$function$;

REVOKE ALL ON FUNCTION smarter_private.close_abandoned_clubs_tick() FROM PUBLIC, anon, authenticated;

-- @probe-exempt: smarter_private.close_abandoned_clubs_tick it would close a real club inside the install; the tick, its notice and a notice that fails run in tests/unit/anAbandonedClubClosesItself.pg.test.ts

COMMIT;
