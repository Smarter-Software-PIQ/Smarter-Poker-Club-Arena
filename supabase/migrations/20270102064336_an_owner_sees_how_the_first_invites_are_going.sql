-- 20270102064336_an_owner_sees_how_the_first_invites_are_going.sql
--
-- HOW THE FIRST INVITES ARE GOING (owner order, January 2, 2027).
--
-- The first steps of a new club tick Invite Players when somebody joins, and say nothing
-- before that. An owner who has sent his link to a dozen friends cannot tell nobody opened
-- it from everybody opened it and nobody joined. This is the one read behind that line. It
-- writes nothing, and it answers whoever fn_club_first_steps answers, for the same clubs.
--
-- WHAT COUNTS
--   opened   opens of every invite link of this club. fn_club_invite_resolve adds one when
--            the landing page is opened by a person: link previews and a second open in the
--            same browser are left out, and so is a link opened inside the app by somebody
--            already signed in. So it is opens, never people, and never fewer than it says.
--   joined   people in the club now besides its owner, however they came in. The owner of
--            its union is put in by the union rule and did not join; a Horse the club's
--            bank lent itself did not either (smarter_private.club_horse_visits).
--   played   of those, the ones with a hand in this club or an entry in an event of it
--            that started.
-- Nothing says how many invites were SENT: a share sheet does not tell, so nor does this.
--
-- @standalone-clubs: a club outside a union and a club inside one are counted the same way; the union's own owner is left out because he did not join.
-- @live-proof: to_regprocedure('public.fn_club_first_players(uuid)') IS NOT NULL
-- @live-proof: NOT has_function_privilege('anon', 'public.fn_club_first_players(uuid)', 'EXECUTE')
-- @live-proof: has_function_privilege('authenticated', 'public.fn_club_first_players(uuid)', 'EXECUTE')

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

CREATE FUNCTION public.fn_club_first_players(p_club_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_club public.clubs%ROWTYPE;
  v_opened bigint;
  v_joined bigint;
  v_played bigint;
BEGIN
  IF v_uid IS NULL THEN RETURN NULL; END IF;
  SELECT * INTO v_club FROM public.clubs c
   WHERE c.id = p_club_id
     AND c.lifecycle_status = 'active'
     AND c.opening_checklist_started_at IS NOT NULL
     AND NOT COALESCE(c.is_union, false)
     AND NOT COALESCE(c.is_platform, false)
     AND (c.owner_id = v_uid OR EXISTS (
       SELECT 1 FROM public.club_members m
        WHERE m.club_id = c.id AND m.user_id = v_uid
          AND m.role = 'co_owner' AND m.status IN ('active', 'approved')));
  IF NOT FOUND THEN RETURN NULL; END IF;

  SELECT COALESCE(sum(l.click_count), 0) INTO v_opened
    FROM public.club_invite_links l WHERE l.club_id = v_club.id;

  SELECT count(*), count(*) FILTER (WHERE EXISTS (
           SELECT 1 FROM public.player_stats s
            WHERE s.user_id = p.user_id AND s.club_id = v_club.id AND s.hands_played > 0)
         OR EXISTS (
           SELECT 1 FROM public.tournament_players e
             JOIN public.tournaments t ON t.id = e.tournament_id
            WHERE e.user_id = p.user_id AND e.club_id = v_club.id
              AND t.started_at IS NOT NULL
              AND upper(t.status::text) IN ('RUNNING', 'BREAK', 'COMPLETING', 'COMPLETED')))
    INTO v_joined, v_played
    FROM (
      SELECT m.user_id FROM public.club_members m
       WHERE m.club_id = v_club.id
         AND m.user_id <> v_club.owner_id
         AND m.status IN ('active', 'approved')
         AND NOT EXISTS (
           SELECT 1 FROM smarter_private.club_horse_visits v
            WHERE v.club_id = v_club.id AND v.horse_id = m.user_id)
         AND NOT EXISTS (
           SELECT 1 FROM public.unions u
            WHERE u.owner_id = m.user_id
              AND (u.id = v_club.union_id
                OR u.id IN (SELECT uc.union_id FROM public.union_clubs uc WHERE uc.club_id = v_club.id)))
    ) p;

  RETURN jsonb_build_object(
    'clubId', v_club.id, 'opened', v_opened, 'joined', v_joined, 'played', v_played);
END
$function$;
REVOKE ALL ON FUNCTION public.fn_club_first_players(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_club_first_players(uuid) TO authenticated, service_role;

-- @probe-for: public.fn_club_first_players
DO $probe$
DECLARE
  v_club uuid;
  v_sub text := gen_random_uuid()::text;
  v_answer jsonb;
BEGIN
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_sub, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_sub, true);
  SELECT c.id, c.owner_id::text INTO v_club, v_sub FROM public.clubs c
   WHERE c.lifecycle_status = 'active' AND c.opening_checklist_started_at IS NOT NULL
     AND NOT COALESCE(c.is_union, false) AND NOT COALESCE(c.is_platform, false)
   ORDER BY c.created_at DESC LIMIT 1;
  v_answer := public.fn_club_first_players(COALESCE(v_club, gen_random_uuid()));
  IF v_answer IS NOT NULL THEN
    RAISE EXCEPTION 'somebody outside the club was answered %', v_answer;
  END IF;
  v_sub := COALESCE(v_sub, gen_random_uuid()::text);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_sub, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_sub, true);
  v_answer := public.fn_club_first_players(COALESCE(v_club, gen_random_uuid()));
  -- A copy of production without rows has no club to ask as its owner.
  IF v_club IS NOT NULL AND (
       v_answer ->> 'clubId' IS DISTINCT FROM v_club::text
       OR jsonb_typeof(v_answer -> 'opened') IS DISTINCT FROM 'number'
       OR (v_answer ->> 'played')::bigint > (v_answer ->> 'joined')::bigint) THEN
    RAISE EXCEPTION 'the owner was answered %', v_answer;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
