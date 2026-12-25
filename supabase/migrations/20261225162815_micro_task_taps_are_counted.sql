-- 20261225162815_micro_task_taps_are_counted.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- @replaces-md5: public.fn_club_promo_offer_tap(uuid,text)=c6e1933d5689f63a7cbbfd58495b4c23
-- @live-proof: pg_get_functiondef('public.fn_club_promo_offer_tap(uuid,text)'::regprocedure) LIKE '%micro_task%'
--
-- MICRO TASK TAPS ARE COUNTED (2026-12-25).
-- The Promotions page has sent 'micro_task' for every opened Micro Task since the
-- tasks arrived, and the list of offers this door counts never held it, so each
-- press was dropped and the owner's results never showed one. The list gains the
-- name; every other line is the installed body. A counter only: no chips,
-- Diamonds, grants or tables change.
BEGIN;
SET LOCAL lock_timeout = '3s';

CREATE OR REPLACE FUNCTION public.fn_club_promo_offer_tap(p_club_id uuid, p_offer text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_actor uuid := auth.uid();
BEGIN
  IF v_actor IS NULL OR p_offer IS NULL OR p_offer NOT IN ('page','claim','welcome_spin','bonus_spin','verify_phone',
       'verify_email','vip','refer','freeroll','trivia','daily_bonus','challenges','bankroll_challenge','jackpot',
       'rakeback','achievements','leaderboards','micro_task')
     OR NOT EXISTS (SELECT 1 FROM public.club_members cm WHERE cm.club_id = p_club_id AND cm.user_id = v_actor
                     AND cm.status IN ('active', 'approved')) THEN
    RETURN;
  END IF;
  INSERT INTO smarter_private.club_promo_offer_taps AS t (day, club_id, offer, user_id)
  VALUES ((now() AT TIME ZONE 'America/Chicago')::date, p_club_id, p_offer, v_actor)
  ON CONFLICT (day, club_id, offer, user_id) DO UPDATE SET taps = t.taps + 1 WHERE t.taps < 1000;
  -- Opening the page is when an offer is shown, and when a player finds one
  -- missing because its host is off. Counting that never costs them the page.
  IF p_offer = 'page' THEN
    BEGIN
      PERFORM smarter_private.promo_page_opened(p_club_id, v_actor);
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'promo page count failed: %', SQLERRM;
    END;
  END IF;
END
$function$;
REVOKE ALL ON FUNCTION public.fn_club_promo_offer_tap(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_club_promo_offer_tap(uuid, text) TO authenticated, service_role;

-- @probe-for: public.fn_club_promo_offer_tap
DO $probe$
DECLARE v_member record; v_before integer; v_after integer;
BEGIN
  SELECT cm.club_id, cm.user_id INTO v_member FROM public.club_members cm
   WHERE cm.status IN ('active', 'approved') LIMIT 1;
  IF FOUND THEN
    PERFORM set_config('request.jwt.claim.sub', v_member.user_id::text, true);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_member.user_id)::text, true);
    SELECT coalesce(sum(taps), 0) INTO v_before FROM smarter_private.club_promo_offer_taps
     WHERE offer = 'micro_task' AND user_id = v_member.user_id;
    PERFORM public.fn_club_promo_offer_tap(v_member.club_id, 'micro_task');
    SELECT coalesce(sum(taps), 0) INTO v_after FROM smarter_private.club_promo_offer_taps
     WHERE offer = 'micro_task' AND user_id = v_member.user_id;
    IF v_after <> v_before + 1 THEN
      RAISE EXCEPTION 'micro_task tap not counted';
    END IF;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
