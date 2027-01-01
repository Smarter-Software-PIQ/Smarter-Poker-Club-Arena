-- The lobby's Poker Near Me ad has a live number for every player.
--
-- 20270101190234 counts today's tournaments in the player's own state. Read in production
-- the hour it went live: 691 of 10,938 people have a state saved, so nearly everybody saw
-- the plain line, and so does a player whose state has none today (Illinois, January 1).
-- With fewer than two in the state, the ad now counts every tournament listed today.
-- Nothing else in the function changes, and it still writes nothing.
-- @replaces-md5: public.fn_lobby_ads()=0a95fbadefc5d24a8441d9a23e4e81ac
-- @live-proof: md5(pg_get_functiondef('public.fn_lobby_ads()'::regprocedure)) = '8559c6a79af7ade9718fa2f6329da66a'
-- @live-proof: NOT has_function_privilege('anon','public.fn_lobby_ads()','EXECUTE') AND has_function_privilege('authenticated','public.fn_lobby_ads()','EXECUTE')

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

CREATE OR REPLACE FUNCTION public.fn_lobby_ads() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE
  v_user uuid := auth.uid();
  v_today date := (now() AT TIME ZONE 'America/Chicago')::date;
  v_state text;
  v_events integer;
  v_all_events integer;
  v_news text;
  v_issue record;
  v_trained boolean;
  v_learning boolean;
  v_reward integer;
  v_used text[];
BEGIN
  IF v_user IS NULL THEN RETURN '[]'::jsonb; END IF;

  SELECT upper(btrim(p.state)) INTO v_state FROM public.profiles p WHERE p.id = v_user;
  IF v_state ~ '^[A-Z]{2}$' THEN
    SELECT count(*) INTO v_events
      FROM public.venue_daily_tournaments t JOIN public.poker_venues v ON v.id = t.venue_id
     WHERE t.event_date = v_today AND t.is_active IS TRUE AND t.is_suppressed IS NOT TRUE
       AND upper(v.state) = v_state;
  END IF;

  IF COALESCE(v_events, 0) < 2 THEN
    SELECT count(*) INTO v_all_events FROM public.venue_daily_tournaments t
     WHERE t.event_date = v_today AND t.is_active IS TRUE AND t.is_suppressed IS NOT TRUE;
  END IF;

  SELECT n.title INTO v_news FROM public.poker_news n
   WHERE n.is_published AND n.is_archived IS NOT TRUE
     AND n.published_at BETWEEN now() - interval '3 days' AND now()
     -- The lobby prints no money sign and no emoji.
     AND n.title !~ '[$\u2600-\u27BF\U0001F000-\U0001FAFF]'
   ORDER BY n.published_at DESC LIMIT 1;

  SELECT m.slug, m.issue_period, m.cover_image_url INTO v_issue FROM public.magazine_issues m
   WHERE m.status = 'published' ORDER BY m.issue_period DESC LIMIT 1;

  v_trained := EXISTS (SELECT 1 FROM public.training_sessions s WHERE s.user_id = v_user);
  v_learning := EXISTS (SELECT 1 FROM public.academy_enrollments e WHERE e.user_id = v_user);
  IF NOT v_trained THEN
    SELECT c.diamonds INTO v_reward FROM public.diamond_reward_catalog c
     WHERE c.action_key = 'first_training_session' AND c.active;
  END IF;

  v_used := ARRAY[
    CASE WHEN v_trained THEN 'feature_training_games' END,
    CASE WHEN v_learning THEN 'feature_poker_academy' END,
    CASE WHEN EXISTS (SELECT 1 FROM public.trivia_sessions s WHERE s.user_id = v_user)
      THEN 'feature_daily_trivia' END,
    CASE WHEN EXISTS (SELECT 1 FROM public.bankroll_ledger b WHERE b.user_id = v_user)
      THEN 'feature_bankroll_manager' END,
    CASE WHEN EXISTS (SELECT 1 FROM public.video_watch_history h WHERE h.user_id = v_user)
      THEN 'feature_video_library' END,
    CASE WHEN EXISTS (SELECT 1 FROM public.social_posts s WHERE s.author_id = v_user)
      THEN 'feature_social_media' END,
    CASE WHEN EXISTS (SELECT 1 FROM public.chart_study_sessions s WHERE s.user_id = v_user)
      THEN 'feature_preflop_charts' END];

  RETURN COALESCE((
    SELECT jsonb_agg(jsonb_build_object(
             'id', c.id, 'key', c.ad_key, 'title', c.headline, 'image', c.image_url,
             'line', CASE c.ad_key
               WHEN 'feature_poker_near_me' THEN CASE WHEN v_events > 1
                 THEN v_events || ' Tournaments In ' || v_state || ' Today'
                 WHEN v_all_events > 1 THEN v_all_events || ' Live Tournaments Today' END
               WHEN 'feature_breaking_news' THEN v_news
               WHEN 'feature_training_games' THEN CASE WHEN v_reward > 0
                 THEN 'Earn ' || v_reward || ' Diamonds On Your First Session' END
               WHEN 'feature_poker_academy' THEN CASE WHEN v_learning
                 THEN 'Pick Up Where You Left Off' END
             END,
             'words', c.body,
             'path', CASE WHEN c.ad_key = 'feature_magazine' AND v_issue.slug IS NOT NULL
               THEN '/hub/magazine/' || v_issue.slug ELSE c.target_url END,
             'issue', CASE WHEN c.ad_key = 'feature_magazine' THEN v_issue.issue_period END,
             'cover', CASE WHEN c.ad_key = 'feature_magazine' THEN v_issue.cover_image_url END,
             'used', c.ad_key = ANY (v_used) IS TRUE OR EXISTS (
               SELECT 1 FROM public.ad_event e
                WHERE e.user_id = v_user AND e.ad_id = c.id
                  AND e.slot = 'lobby_feature' AND e.event_type = 'click'))
           ORDER BY c.priority DESC, c.created_at, c.id)
      FROM public.ad_catalog c
     WHERE c.is_active AND c.approved_at IS NOT NULL
       AND (c.starts_at IS NULL OR c.starts_at <= now())
       AND (c.ends_at IS NULL OR c.ends_at > now())
       AND EXISTS (SELECT 1 FROM public.ad_placement pl
                    WHERE pl.ad_id = c.id AND pl.slot = 'lobby_feature' AND pl.is_active)
  ), '[]'::jsonb);
END $fn$;

REVOKE ALL ON FUNCTION public.fn_lobby_ads() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_lobby_ads() TO authenticated;

-- @probe-for: public.fn_lobby_ads
DO $probe$
DECLARE
  v_user uuid := COALESCE((SELECT id FROM public.profiles LIMIT 1), gen_random_uuid());
BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_user)::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_user::text, true);
  -- A schema-only copy holds no ads. Undone with the rest of the probe.
  INSERT INTO public.ad_catalog (ad_key, category, headline, approved_at)
  VALUES ('feature_poker_near_me', 'feature', 'Poker Near Me', now()) ON CONFLICT (ad_key) DO NOTHING;
  INSERT INTO public.ad_placement (ad_id, slot)
  SELECT id, 'lobby_feature' FROM public.ad_catalog WHERE ad_key = 'feature_poker_near_me'
  ON CONFLICT DO NOTHING;
  IF jsonb_array_length(public.fn_lobby_ads()) = 0 THEN
    RAISE EXCEPTION 'fn_lobby_ads returned no ads';
  END IF;
  IF (SELECT count(*) FROM public.venue_daily_tournaments t
       WHERE t.event_date = (now() AT TIME ZONE 'America/Chicago')::date
         AND t.is_active IS TRUE AND t.is_suppressed IS NOT TRUE) > 1
     AND (SELECT e ->> 'line' FROM jsonb_array_elements(public.fn_lobby_ads()) e
           WHERE e ->> 'key' = 'feature_poker_near_me') IS NULL THEN
    RAISE EXCEPTION 'Poker Near Me has no live line on a day with tournaments';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
