-- 20270101000641_the_union_owner_leaves_with_the_union
--
-- A UNION OWNER IS A MEMBER OF THE UNION'S CLUBS, AND OF NO OTHER CLUB BECAUSE
-- OF IT. Dan, 2026-12-31: "I SHOULD NOT BE "AUTO ADDED" TO ANY STAND ALONE
-- CLUBS... I'M ONLY NEEDED TO BE ADDED TO CLUBS THAT ARE A PART OF THE UNION."
--
-- WHAT WAS MEASURED. Nothing adds him to a standalone club: a membership is
-- written only by the player's own join, by creating a club, or by
-- fn_union_owner_holds_membership (20261012112707), and that one runs only when
-- a club enters a union or the union changes owner. What was missing is the way
-- back out. When a club leaves the union, the membership the union made for its
-- owner stayed, which would leave him inside a club that is now standalone.
-- No club has ever left a union this way, so no row is repaired here.
--
-- THE RULE. When a club leaves a union, the union owner's membership in it ends
-- if the union made it: it began no earlier than the club's own entry into the
-- union, and he is an ordinary player there. It is kept, whole, when he owns or
-- helps run the club, was a member before the union, holds anything there (chips,
-- promo chips, credit, diamonds), has an agent wallet, or is seated or entered in
-- one of its games. Nothing is taken and no balance moves: the same settled
-- departure the staff door makes, so he can join again like any player.
--
-- THE LOCK. CREATE TRIGGER takes a brief lock on union_clubs (4 rows); it gives
-- up after three seconds rather than wait in front of anybody.
--
-- @standalone-clubs: this trigger refuses nobody and no club. It only stops early while the club is still in a union its owner holds; a standalone club gets the point of it, which is that no union owner is left inside it.
--
-- @live-proof: (SELECT count(*) = 1 FROM pg_trigger WHERE tgrelid = 'public.union_clubs'::regclass AND tgname = 'zz_union_owner_leaves_with_the_union' AND tgenabled = 'O')

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

CREATE OR REPLACE FUNCTION smarter_private.union_owner_leaves_with_the_union()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $function$
DECLARE
  v_owner uuid;
  v_row public.club_members%ROWTYPE;
  v_previous text := COALESCE(current_setting('app.club_membership_lifecycle_write', true), '');
BEGIN
  IF TG_OP = 'UPDATE'
     AND (NEW.union_id, NEW.club_id) IS NOT DISTINCT FROM (OLD.union_id, OLD.club_id) THEN
    RETURN NULL;
  END IF;

  SELECT u.owner_id INTO v_owner FROM public.unions u WHERE u.id = OLD.union_id;
  IF v_owner IS NULL
     -- The club itself is being deleted, or it is his own club.
     OR NOT EXISTS (SELECT 1 FROM public.clubs c
                     WHERE c.id = OLD.club_id AND c.owner_id IS DISTINCT FROM v_owner)
     -- Still in a union he owns.
     OR EXISTS (SELECT 1 FROM public.union_clubs uc JOIN public.unions u ON u.id = uc.union_id
                 WHERE uc.club_id = OLD.club_id AND u.owner_id = v_owner) THEN
    RETURN NULL;
  END IF;

  SELECT * INTO v_row FROM public.club_members cm
   WHERE cm.club_id = OLD.club_id AND cm.user_id = v_owner
   FOR UPDATE;
  IF NOT FOUND
     OR v_row.membership_lifecycle_status <> 'active'
     OR COALESCE(v_row.status, 'active') NOT IN ('active', 'approved')
     OR v_row.role IS DISTINCT FROM 'player'
     -- A member before the club ever entered the union: his own choice.
     OR v_row.joined_at IS NULL OR OLD.joined_at IS NULL OR v_row.joined_at < OLD.joined_at
     OR abs(COALESCE(v_row.chip_balance, 0)) + abs(COALESCE(v_row.promo_balance, 0))
        + abs(COALESCE(v_row.held_chips, 0)) + abs(COALESCE(v_row.locked_chips, 0))
        + abs(COALESCE(v_row.credit_used, 0)) + abs(COALESCE(v_row.diamonds, 0)) <> 0
     OR EXISTS (SELECT 1 FROM public.agents a
                 WHERE a.club_id = OLD.club_id AND a.user_id = v_owner)
     OR EXISTS (SELECT 1 FROM public.club_members d
                 WHERE d.club_id = OLD.club_id AND d.membership_lifecycle_status = 'active'
                   AND (d.agent_id = v_owner OR d.parent_agent_id = v_owner))
     OR EXISTS (SELECT 1 FROM public.table_seats ts JOIN public.tables t ON t.id = ts.table_id
                 WHERE t.club_id = OLD.club_id AND ts.user_id = v_owner AND ts.left_at IS NULL)
     OR EXISTS (SELECT 1 FROM public.tournament_players tp
                  JOIN public.tournaments tr ON tr.id = tp.tournament_id
                 WHERE tr.club_id = OLD.club_id AND tp.user_id = v_owner
                   AND lower(COALESCE(tp.status::text, '')) IN ('registered', 'playing')) THEN
    RETURN NULL;
  END IF;

  INSERT INTO public.audit_trail(
    actor_id, actor_role, action, target_type, target_id, club_id, before_state, after_state, reason
  ) VALUES (
    COALESCE(auth.uid(), v_owner), 'system', 'depart_club_member', 'membership', v_owner, OLD.club_id,
    jsonb_build_object('role', v_row.role, 'status', v_row.status, 'membership_lifecycle_status', 'active'),
    jsonb_build_object('departed', true, 'membership_lifecycle_status', 'departed'),
    'The Club Left The Union, So The Union Owner''s Membership Ended'
  );

  PERFORM set_config('app.club_membership_lifecycle_write', 'depart', true);
  UPDATE public.club_members cm
     SET status = 'suspended',
         is_active = false,
         membership_lifecycle_status = 'departed',
         departed_at = clock_timestamp(),
         departed_by = v_owner,
         departure_reason = 'The Club Left The Union',
         updated_at = clock_timestamp()
   WHERE cm.club_id = OLD.club_id AND cm.user_id = v_owner;
  PERFORM set_config('app.club_membership_lifecycle_write', v_previous, true);
  RETURN NULL;
END;
$function$;

REVOKE ALL ON FUNCTION smarter_private.union_owner_leaves_with_the_union()
  FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION smarter_private.union_owner_leaves_with_the_union() IS
  'When a club leaves a union, ends the membership the union made for its owner. Dan, 2026-12-31: he is added only to clubs that are part of the union.';

CREATE OR REPLACE TRIGGER zz_union_owner_leaves_with_the_union
  AFTER DELETE OR UPDATE OF union_id, club_id ON public.union_clubs
  FOR EACH ROW EXECUTE FUNCTION smarter_private.union_owner_leaves_with_the_union();

-- Installed and switched on, or nothing is.
DO $post$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger
                  WHERE tgrelid = 'public.union_clubs'::regclass
                    AND tgname = 'zz_union_owner_leaves_with_the_union' AND tgenabled = 'O') THEN
    RAISE EXCEPTION 'the union owner would still be left in a club that leaves the union';
  END IF;
END $post$;

COMMIT;
