-- 20270102071114_a_union_membership_ends_only_at_its_door.sql
--
-- A UNION MEMBERSHIP ENDS ONLY AT ITS DOOR (2027-01-02).
--
-- WHAT WAS TRUE. Nothing in the database stopped a union_clubs row being deleted by
-- hand, and two World Hub routes did it. Neither asked whether the club's players
-- were in union games or whether its union week was still open. On a copy of
-- production, a club let out that way in a raked week stopped the whole union's
-- Monday payout from starting.
--
-- THE RULE. smarter_private.club_leaves_union (20270102063118) asks, then names the
-- one membership it is ending. Every other delete, and every change of a
-- membership's union or club, is refused and says which door to use. A club or a
-- union that is itself being deleted takes its memberships with it, as before.
--
-- 20270102063118 must be installed first; this refuses to install without it.
-- MONEY: none. LOCKS: union_clubs, a handful of rows, for the trigger alone.
-- ENGINE: the engine reads union_clubs and never writes it.
--
-- @replaces-md5: smarter_private.union_membership_ends_at_its_door()=none
-- @live-proof: EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.union_clubs'::regclass AND tgname = 'aa_union_membership_ends_at_its_door' AND tgenabled = 'O')

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

DO $pre$
BEGIN
  IF to_regprocedure('smarter_private.club_leaves_union(uuid,uuid,uuid,text,text,boolean,boolean)') IS NULL
     OR position('app.club_leaves_union' IN pg_get_functiondef('smarter_private.club_leaves_union(uuid,uuid,uuid,text,text,boolean,boolean)'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'the way out of a union (20270102063118) must be installed first';
  END IF;
END $pre$;

CREATE FUNCTION smarter_private.union_membership_ends_at_its_door()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF (NEW.union_id, NEW.club_id) IS NOT DISTINCT FROM (OLD.union_id, OLD.club_id) THEN
      RETURN NEW;
    END IF;
  ELSIF COALESCE(current_setting('app.club_leaves_union', true), '') = OLD.id::text
     OR OLD.club_id = OLD.union_id
     -- The club or the union is being deleted, and its memberships go with it.
     OR NOT EXISTS (SELECT 1 FROM public.clubs c WHERE c.id = OLD.club_id)
     OR NOT EXISTS (SELECT 1 FROM public.unions u WHERE u.id = OLD.union_id) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION USING
    ERRCODE = 'check_violation',
    MESSAGE = 'A Club Leaves A Union Through Its Own Door.',
    HINT    = 'fn_union_decide_leave answers a request, fn_union_release_club removes a club. They check its games and its week first.';
END;
$function$;
REVOKE ALL ON FUNCTION smarter_private.union_membership_ends_at_its_door() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER aa_union_membership_ends_at_its_door
  BEFORE DELETE OR UPDATE OF union_id, club_id ON public.union_clubs
  FOR EACH ROW EXECUTE FUNCTION smarter_private.union_membership_ends_at_its_door();

COMMIT;
