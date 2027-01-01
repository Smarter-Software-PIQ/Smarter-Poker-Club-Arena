-- The lobby's rotating Smarter.Poker ad (docs/changelog/2027-01-01-the-lobby-ad-counts-itself.md).
--
-- Its nine pictures went out on 2027-01-01 with no way to tell which were seen or
-- tapped: the old strip had been seen 48,780 times and tapped 13 times before anybody
-- looked. It joins the house ad system already here, as the slot lobby_feature:
--   1. the slot, and one row per feature so views and taps have something to count;
--   2. approval: an ad for this slot shows only after staff approve it, and changing
--      its picture, words or link takes the approval away;
--   3. a folder staff can upload to;
--   4. fn_lobby_ads(): one read with each ad's current line and whether this player
--      has used the feature. It writes nothing.
-- Nothing here pays Diamonds. The training line names the reward already in
-- diamond_reward_catalog and only while this player can still earn it.
-- @live-proof: md5(pg_get_functiondef('public.fn_lobby_ads()'::regprocedure)) = '0a95fbadefc5d24a8441d9a23e4e81ac'
-- @live-proof: md5(pg_get_functiondef('public.fn_ad_change_needs_approval()'::regprocedure)) = 'cc4fed990244937225680e832b606c6f'
-- @live-proof: NOT has_function_privilege('anon','public.fn_lobby_ads()','EXECUTE') AND has_function_privilege('authenticated','public.fn_lobby_ads()','EXECUTE')
-- @live-proof: (SELECT count(*) FROM pg_constraint WHERE conname IN ('ad_placement_slot_check','ad_event_slot_check') AND convalidated AND pg_get_constraintdef(oid) LIKE '%lobby_feature%') = 2
-- @live-proof: to_regclass('storage.objects') IS NULL OR EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects' AND policyname = 'ad creatives platform staff insert' AND with_check LIKE '%fn_is_platform_admin%')

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

ALTER TABLE public.ad_placement DROP CONSTRAINT ad_placement_slot_check;
ALTER TABLE public.ad_placement ADD CONSTRAINT ad_placement_slot_check CHECK (slot = ANY (ARRAY[
  'lobby_strip', 'session_summary', 'empty_state', 'hub_promotions', 'table_between_hands', 'lobby_feature'])) NOT VALID;
ALTER TABLE public.ad_placement VALIDATE CONSTRAINT ad_placement_slot_check;
ALTER TABLE public.ad_event DROP CONSTRAINT ad_event_slot_check;
ALTER TABLE public.ad_event ADD CONSTRAINT ad_event_slot_check CHECK (slot = ANY (ARRAY[
  'lobby_strip', 'session_summary', 'empty_state', 'hub_promotions', 'table_between_hands', 'lobby_feature'])) NOT VALID;
ALTER TABLE public.ad_event VALIDATE CONSTRAINT ad_event_slot_check;

ALTER TABLE public.ad_catalog ADD COLUMN approved_at timestamptz, ADD COLUMN approved_by uuid;
COMMENT ON COLUMN public.ad_catalog.approved_at IS
  'When staff approved it for lobby_feature. Cleared when its picture, words or link change.';

CREATE FUNCTION public.fn_ad_change_needs_approval() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $fn$
BEGIN
  IF (NEW.image_url, NEW.headline, NEW.body, NEW.target_url)
     IS DISTINCT FROM (OLD.image_url, OLD.headline, OLD.body, OLD.target_url) THEN
    NEW.approved_at := NULL;
    NEW.approved_by := NULL;
  END IF;
  RETURN NEW;
END $fn$;
REVOKE ALL ON FUNCTION public.fn_ad_change_needs_approval() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER ad_change_needs_approval BEFORE UPDATE ON public.ad_catalog
  FOR EACH ROW EXECUTE FUNCTION public.fn_ad_change_needs_approval();

WITH feature(place, ad_key, headline, body, target_url, cta_label) AS (
    VALUES
      (1, 'feature_daily_trivia', 'Daily Trivia', 'Test Your Poker Knowledge', '/hub/trivia/daily', 'Play Now'),
      (2, 'feature_magazine', 'Poker Magazine', 'Read The Newest Issue', '/hub/magazine', 'Read Now'),
      (3, 'feature_poker_near_me', 'Poker Near Me', 'Find Live Games And Events', '/hub/poker-near-me/lobby', 'Find A Game'),
      (4, 'feature_training_games', 'Training Games', 'Sharpen Every Part Of Your Game', '/hub/training', 'Start Training'),
      (5, 'feature_bankroll_manager', 'Bankroll Manager', 'Track Every Session And Result', '/hub/bankroll-manager', 'Track Results'),
      (6, 'feature_personal_assistant', 'Personal Assistant', 'Watches You Play And Finds Your Leaks', '/hub/personal-assistant', 'Meet Yours'),
      (7, 'feature_breaking_news', 'Breaking News', 'Follow The Poker World', '/hub/news', 'Read News'),
      (8, 'feature_social_media', 'Social Media', 'Connect With Poker Players', '/hub/social-media', 'Join In'),
      (9, 'feature_video_library', 'Video Library', 'Watch Strategy And Big Hands', '/hub/video-library', 'Watch Now'),
      (10, 'feature_poker_academy', 'Poker Academy', 'Learn Poker Step By Step', '/hub/training/academy', 'Start Learning'),
      (11, 'feature_preflop_charts', 'Preflop Charts', 'Know What To Play From Every Seat', '/hub/preflop-charts', 'Open Charts'),
      (12, 'feature_home_games', 'Home Games', 'Find Or Host A Game With Friends', '/hub/home-games', 'Find A Game'),
      (13, 'feature_club_commander', 'Club Commander', 'Run Your Own Poker Room', '/hub/commander', 'See How'),
      (14, 'feature_diamond_store', 'Diamond Store', 'Diamonds, VIP And Poker Gear', '/hub/diamond-store', 'Shop Now')
), ad AS (
  INSERT INTO public.ad_catalog
    (ad_key, category, headline, body, target_url, cta_label, priority, approved_at, advertiser_id)
  SELECT ad_key, 'feature', headline, body, target_url, cta_label, 500 - place, now(),
         (SELECT id FROM public.ad_advertiser WHERE kind = 'house' ORDER BY created_at LIMIT 1)
    FROM feature
  RETURNING id
)
INSERT INTO public.ad_placement (ad_id, slot, audience) SELECT id, 'lobby_feature', 'all' FROM ad;

DO $do$
BEGIN
  -- A schema-only copy has no storage.
  IF to_regclass('storage.objects') IS NULL THEN RETURN; END IF;
  EXECUTE $p$CREATE POLICY "ad creatives platform staff insert" ON storage.objects
    FOR INSERT TO authenticated
    WITH CHECK (bucket_id = 'ad-creatives' AND (storage.foldername(name))[1] = 'house'
                AND public.fn_is_platform_admin())$p$;
END $do$;

CREATE FUNCTION public.fn_lobby_ads() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE
  v_user uuid := auth.uid();
  v_today date := (now() AT TIME ZONE 'America/Chicago')::date;
  v_state text;
  v_events integer;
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
                 THEN v_events || ' Tournaments In ' || v_state || ' Today' END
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
COMMENT ON FUNCTION public.fn_lobby_ads() IS
  'The lobby''s rotating Smarter.Poker ads for the signed-in player. Reads only.';
REVOKE ALL ON FUNCTION public.fn_lobby_ads() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_lobby_ads() TO authenticated;

-- @probe-for: public.fn_lobby_ads
DO $probe$
DECLARE
  v_user uuid := COALESCE((SELECT id FROM public.profiles LIMIT 1), gen_random_uuid());
BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_user)::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_user::text, true);
  IF jsonb_array_length(public.fn_lobby_ads()) <> 14 THEN
    RAISE EXCEPTION 'fn_lobby_ads returned % ads, not 14', jsonb_array_length(public.fn_lobby_ads());
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
