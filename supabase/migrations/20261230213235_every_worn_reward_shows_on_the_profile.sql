-- Equipped frames, badges and pins had a slot and no reader: six calendar prizes,
-- three of them chests, could be equipped and were drawn nowhere.
-- Read only. No balance, item or preference changes here.
-- @live-proof: has_function_privilege('authenticated','public.sp_reward_worn_v1(uuid)','EXECUTE') AND NOT has_function_privilege('anon','public.sp_reward_worn_v1(uuid)','EXECUTE')
-- @live-proof: has_function_privilege('authenticated','public.sp_reward_trophy_rarity_v1()','EXECUTE') AND NOT has_function_privilege('anon','public.sp_reward_trophy_rarity_v1()','EXECUTE')
BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='10s';

-- A player's own look is always readable. Another player's needs their profile
-- consent (the same switch the featured trophies use) and no block either way.
CREATE FUNCTION public.sp_reward_worn_v1(p_target uuid) RETURNS text[]
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE u uuid:=auth.uid();
BEGIN
 IF u IS NULL OR p_target IS NULL THEN RAISE EXCEPTION 'Sign in required' USING ERRCODE='28000'; END IF;
 IF u<>p_target AND (
  NOT EXISTS(SELECT FROM smarter_private.reward_showcase s WHERE s.user_id=p_target AND s.prefs->>'public'='true')
  OR EXISTS(SELECT FROM public.user_blocks WHERE (blocker_id=u AND blocked_id=p_target) OR (blocker_id=p_target AND blocked_id=u))
  OR EXISTS(SELECT FROM public.blocked_users WHERE (blocker_id=u AND blocked_id=p_target) OR (blocker_id=p_target AND blocked_id=u))
 ) THEN RETURN '{}'; END IF;
 RETURN ARRAY(SELECT DISTINCT o.item FROM smarter_private.daily_v1_ownership o
  WHERE o.user_id=p_target AND o.equipped_at IS NOT NULL AND (o.active_until IS NULL OR o.active_until>now())
  AND smarter_private.daily_v1_item_slot(o.item) IN ('frame','badge','pin') ORDER BY o.item);
END $fn$;
REVOKE ALL ON FUNCTION public.sp_reward_worn_v1(uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.sp_reward_worn_v1(uuid) TO authenticated;

-- Share of players with any recorded achievement progress who hold each trophy.
-- Signed-in players only, aggregates only. House players are left out of both sides of the figure.
CREATE FUNCTION public.sp_reward_trophy_rarity_v1() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $fn$
 WITH rows AS (
  SELECT a.user_id,a.achievement_id,a.unlocked_at FROM public.training_user_achievements a
  JOIN public.profiles p ON p.id=a.user_id AND p.is_horse IS NOT TRUE
 ), total AS (SELECT count(DISTINCT user_id) n FROM rows)
 SELECT coalesce(jsonb_object_agg(d.id,round(100.0*coalesce(e.n,0)/total.n,1)),'{}'::jsonb)
 FROM total CROSS JOIN public.training_achievement_definitions d
 LEFT JOIN (SELECT achievement_id,count(DISTINCT user_id) n FROM rows WHERE unlocked_at IS NOT NULL GROUP BY 1) e ON e.achievement_id=d.id
 WHERE total.n>0 AND auth.uid() IS NOT NULL;
$fn$;
REVOKE ALL ON FUNCTION public.sp_reward_trophy_rarity_v1() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.sp_reward_trophy_rarity_v1() TO authenticated;

-- @probe-for: public.sp_reward_worn_v1
-- @probe-for: public.sp_reward_trophy_rarity_v1
DO $probe$
DECLARE u uuid:=gen_random_uuid();
BEGIN
 PERFORM set_config('request.jwt.claims',jsonb_build_object('role','authenticated','sub',u)::text,true),
  set_config('request.jwt.claim.sub',u::text,true);
 IF public.sp_reward_worn_v1(u) IS DISTINCT FROM '{}'::text[] OR public.sp_reward_worn_v1(gen_random_uuid()) IS DISTINCT FROM '{}'::text[] THEN
  RAISE EXCEPTION 'A stranger must see nothing worn'; END IF;
 IF jsonb_typeof(public.sp_reward_trophy_rarity_v1()) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'Rarity must be an object'; END IF;
 RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
 IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
COMMIT;
