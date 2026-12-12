-- Fixture for the post-owned social rows proof (20261211235439). Roles as
-- Supabase has them, auth.uid()/auth.role() reading PostgREST's claims, the
-- columns the read policies use, and production's pre-fix read policies on
-- the four child tables (plain true, every role). social_posts carries
-- production's permissive "Audience-aware view" policy and the visibility
-- clauses of its restrictive guard (deleted; private only to the author;
-- audience via fn_can_view_post); the guard's video playback clauses are left
-- out because no post here is a video.
CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN BYPASSRLS;
CREATE ROLE authenticator LOGIN NOINHERIT;
GRANT anon, authenticated, service_role TO authenticator;
CREATE SCHEMA auth; GRANT USAGE ON SCHEMA auth, public TO anon, authenticated, service_role;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claims', true)::jsonb->>'sub','')::uuid $$;
CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$ SELECT current_setting('request.jwt.claims', true)::jsonb->>'role' $$;

CREATE TABLE public.friendships (user_id uuid, friend_id uuid, status text);
CREATE TABLE public.social_posts (id uuid PRIMARY KEY, author_id uuid NOT NULL, visibility text,
  audience_mode text, audience_list text[], is_deleted boolean DEFAULT false);
ALTER TABLE public.social_posts ENABLE ROW LEVEL SECURITY;
CREATE TABLE public.social_media (id uuid PRIMARY KEY, uploader_id uuid NOT NULL, post_id uuid, storage_path text NOT NULL);
CREATE TABLE public.social_post_comments (id uuid PRIMARY KEY, post_id uuid NOT NULL, user_id uuid, content text NOT NULL);
CREATE TABLE public.social_likes (id uuid PRIMARY KEY, post_id uuid, user_id uuid, reaction_type text);
CREATE TABLE public.social_stories (id uuid PRIMARY KEY, author_id uuid);
CREATE TABLE public.social_story_views (id uuid PRIMARY KEY, story_id uuid NOT NULL, viewer_id uuid NOT NULL);
CREATE TABLE public.venue_checkins (id uuid PRIMARY KEY, venue_id text, user_id uuid, message text);
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['social_media','social_post_comments','social_likes','social_stories','social_story_views','venue_checkins','friendships'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
  END LOOP;
END $$;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO anon, authenticated, service_role;

-- Production's read policies before 20261211235439.
CREATE POLICY "Public read access" ON public.social_media FOR SELECT USING (true);
CREATE POLICY social_post_comments_select ON public.social_post_comments FOR SELECT USING (true);
CREATE POLICY "Public read access" ON public.social_likes FOR SELECT USING (true);
CREATE POLICY "Users can see views" ON public.social_story_views FOR SELECT USING (true);
CREATE POLICY stories_read ON public.social_stories FOR SELECT USING (true);
CREATE POLICY venue_checkins_select ON public.venue_checkins FOR SELECT USING (true);
-- friendships as production has it: each side reads its own rows.
CREATE POLICY friendships_select_participant ON public.friendships FOR SELECT TO authenticated
  USING (((SELECT auth.uid()) = user_id) OR ((SELECT auth.uid()) = friend_id));
