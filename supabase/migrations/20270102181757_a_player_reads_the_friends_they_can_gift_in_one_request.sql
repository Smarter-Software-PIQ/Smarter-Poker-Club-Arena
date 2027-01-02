-- 20270102181757_a_player_reads_the_friends_they_can_gift_in_one_request.sql
--
-- THE FRIENDS A PLAYER CAN SEND DIAMONDS TO, IN ONE REQUEST (2027-01-02)
--
-- The Wallet's friend search read both directions of friendships page by page,
-- then every name and every player number in chunks of 200: about 34 requests
-- for the largest list (2,322 friends). Which accounts may be listed was decided
-- by which table the browser happened to read, and for two months it read
-- `profiles`, so 158 deleted, banned or test accounts were offered.
--
-- One function answers now: the caller's own accepted friends, either way round,
-- listed players only (`smarter_private.fn_ca_listed_player`, the rule behind
-- `ca_listed_profiles`). Measured on production for the largest list: 194 ms.
-- jsonb, because PostgREST caps a row set at 1,000. A display name that is the
-- player's legal name is left out, as every Arena surface must.
--
-- Read only. No row, table or existing function changes.
--
-- Regression: tests/unit/aPlayerReadsTheirGiftFriends.pg.test.ts.
--
-- @live-proof: to_regprocedure('public.fn_my_gift_friends(uuid[])') IS NOT NULL

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

CREATE FUNCTION public.fn_my_gift_friends(p_only uuid[] DEFAULT NULL)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'id', p.id,
           'alias', p.alias,
           'username', p.username,
           'display_name', CASE
             WHEN lower(btrim(p.display_name)) = lower(btrim(p.full_name)) THEN NULL
             ELSE p.display_name END,
           'player_number', p.player_number)), '[]'::jsonb)
    FROM (
      SELECT f.friend_id AS id FROM public.friendships f
       WHERE f.user_id = auth.uid() AND f.status = 'accepted'
      UNION
      SELECT f.user_id FROM public.friendships f
       WHERE f.friend_id = auth.uid() AND f.status = 'accepted'
    ) friend
    JOIN public.profiles p ON p.id = friend.id
   WHERE friend.id <> auth.uid()
     AND (p_only IS NULL OR friend.id = ANY (p_only))
     AND smarter_private.fn_ca_listed_player(friend.id)
$function$;

COMMENT ON FUNCTION public.fn_my_gift_friends(uuid[]) IS
  'The caller''s own accepted friends who are listed players, for Send Diamonds. Never takes a player id: the caller is auth.uid().';

REVOKE ALL ON FUNCTION public.fn_my_gift_friends(uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_my_gift_friends(uuid[]) TO authenticated, service_role;

-- Reads only: a caller with no friends, and no caller at all.
-- @probe-for: public.fn_my_gift_friends
DO $probe$
BEGIN
  PERFORM set_config('request.jwt.claims',
    jsonb_build_object('sub', gen_random_uuid(), 'role', 'authenticated')::text, true);
  IF public.fn_my_gift_friends() IS DISTINCT FROM '[]'::jsonb
     OR public.fn_my_gift_friends(ARRAY[gen_random_uuid()]) IS DISTINCT FROM '[]'::jsonb THEN
    RAISE EXCEPTION 'a player with no friends was given some';
  END IF;
  PERFORM set_config('request.jwt.claims', '', true);
  IF public.fn_my_gift_friends() IS DISTINCT FROM '[]'::jsonb THEN
    RAISE EXCEPTION 'a signed-out caller was given friends';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
