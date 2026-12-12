-- 20261211235439_a_private_post_s_media_comments_likes_and_story_views_follow.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- @live-proof: (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND policyname IN ('social_media_follows_its_post', 'social_post_comments_follow_their_post', 'social_likes_follow_their_post', 'social_story_views_author_and_viewer', 'venue_checkins_owner_and_friends')) = 5
--
-- WHAT THIS CHANGES, AND WHY:
--
-- Security attack-copy scan, 2026-12-11. social_posts hides a post from anyone
-- its audience excludes (the "Audience-aware view" policy plus the restrictive
-- video_posts_public_select_guard: only_me, friends, friends_except, private,
-- deleted). Four tables that hang off a post did not ask that question; each
-- had a SELECT policy of plain `true` for every role, anon included:
--
--   social_media          storage_path, file name, size and uploader of every
--                         attachment, so an only_me post's photo path (in a
--                         public bucket) was readable with the anon key;
--   social_post_comments  the text of every comment on a private post;
--   social_likes          who reacted to a private post;
--   social_story_views    who viewed whose story, for every story.
--
-- The same scan found venue_checkins (user, venue, time, message: a player's
-- location history) readable the same way, although every World Hub route
-- that serves check-ins of another player answers only the owner or an
-- accepted friend ("Security check for check-ins (owner or friend)" in
-- pages/api/poker/profile-aggregate.js). Its read policy now says the same.
--
-- Shown on a local copy of production's schema: a player and a signed-out
-- caller read the media row of another player's only_me post that social_posts
-- itself refused them.
--
-- After this file a row that belongs to a post is visible exactly when the
-- caller may see that post. The EXISTS below runs under the caller's own RLS,
-- so it asks social_posts' real policies instead of copying them. A caller
-- always sees their own rows (their uploads, comments and reactions: the
-- reaction and reel hydration readers filter on user_id = self). Media not yet
-- attached to any post is visible only to its uploader. A story's viewer list
-- is visible to the story's author and to each viewer for their own row.
-- service_role bypasses RLS, so the World Hub API routes are unchanged.
-- No INSERT, UPDATE or DELETE policy changes. No hot table is touched.

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DROP POLICY IF EXISTS "Public read access" ON public.social_media;
DROP POLICY IF EXISTS social_media_follows_its_post ON public.social_media;
CREATE POLICY social_media_follows_its_post ON public.social_media
  FOR SELECT TO anon, authenticated
  USING (
    uploader_id = (SELECT auth.uid())
    OR (
      post_id IS NOT NULL
      AND EXISTS (SELECT 1 FROM public.social_posts p WHERE p.id = social_media.post_id)
    )
  );

DROP POLICY IF EXISTS social_post_comments_select ON public.social_post_comments;
DROP POLICY IF EXISTS social_post_comments_follow_their_post ON public.social_post_comments;
CREATE POLICY social_post_comments_follow_their_post ON public.social_post_comments
  FOR SELECT TO anon, authenticated
  USING (
    user_id = (SELECT auth.uid())
    OR EXISTS (SELECT 1 FROM public.social_posts p WHERE p.id = social_post_comments.post_id)
  );

DROP POLICY IF EXISTS "Public read access" ON public.social_likes;
DROP POLICY IF EXISTS social_likes_follow_their_post ON public.social_likes;
CREATE POLICY social_likes_follow_their_post ON public.social_likes
  FOR SELECT TO anon, authenticated
  USING (
    user_id = (SELECT auth.uid())
    OR (
      post_id IS NOT NULL
      AND EXISTS (SELECT 1 FROM public.social_posts p WHERE p.id = social_likes.post_id)
    )
  );

DROP POLICY IF EXISTS "Users can see views" ON public.social_story_views;
DROP POLICY IF EXISTS social_story_views_author_and_viewer ON public.social_story_views;
CREATE POLICY social_story_views_author_and_viewer ON public.social_story_views
  FOR SELECT TO authenticated
  USING (
    viewer_id = (SELECT auth.uid())
    OR EXISTS (
      SELECT 1 FROM public.social_stories s
       WHERE s.id = social_story_views.story_id
         AND s.author_id = (SELECT auth.uid())
    )
  );

DROP POLICY IF EXISTS venue_checkins_select ON public.venue_checkins;
DROP POLICY IF EXISTS venue_checkins_owner_and_friends ON public.venue_checkins;
CREATE POLICY venue_checkins_owner_and_friends ON public.venue_checkins
  FOR SELECT TO authenticated
  USING (
    user_id = (SELECT auth.uid())
    OR EXISTS (
      SELECT 1 FROM public.friendships f
       WHERE f.status = 'accepted'
         AND ((f.user_id = (SELECT auth.uid()) AND f.friend_id = venue_checkins.user_id)
           OR (f.friend_id = (SELECT auth.uid()) AND f.user_id = venue_checkins.user_id))
    )
  );

-- Probe: the five plain-true read policies are gone and the new ones exist.
DO $probe$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_policies
     WHERE schemaname = 'public'
       AND tablename IN ('social_media', 'social_post_comments', 'social_likes', 'social_story_views', 'venue_checkins')
       AND cmd IN ('SELECT', 'ALL') AND qual = 'true'
       AND roles && ARRAY['public', 'anon', 'authenticated']::name[]
  ) THEN
    RAISE EXCEPTION 'a plain-true read policy is still on a post-owned social table or venue_checkins';
  END IF;
  IF (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND policyname IN (
        'social_media_follows_its_post', 'social_post_comments_follow_their_post',
        'social_likes_follow_their_post', 'social_story_views_author_and_viewer',
        'venue_checkins_owner_and_friends')) <> 5 THEN
    RAISE EXCEPTION 'post-owned social read policies missing';
  END IF;
END
$probe$;

COMMIT;
