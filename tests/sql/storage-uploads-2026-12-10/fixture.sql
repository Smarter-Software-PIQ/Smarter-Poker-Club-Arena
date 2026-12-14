-- Scratch database: the storage surface 20261211030014 touches, as read from
-- production's catalog on 2026-12-10 (storage.buckets and every policy on
-- storage.objects that names a bucket this migration changes).
CREATE ROLE authenticator LOGIN NOINHERIT;
CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS;
GRANT anon, authenticated, service_role TO authenticator;
CREATE SCHEMA auth; CREATE SCHEMA storage;
GRANT USAGE ON SCHEMA public, auth, storage TO anon, authenticated, service_role;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $f$
  SELECT (NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid $f$;
GRANT EXECUTE ON FUNCTION auth.uid() TO PUBLIC;
-- Supabase's own definition.
CREATE FUNCTION storage.foldername(name text) RETURNS text[] LANGUAGE plpgsql IMMUTABLE AS $f$
DECLARE _parts text[];
BEGIN
  SELECT string_to_array(name, '/') INTO _parts;
  RETURN _parts[1:array_length(_parts, 1) - 1];
END $f$;
GRANT EXECUTE ON FUNCTION storage.foldername(text) TO PUBLIC;

CREATE TABLE storage.buckets (id text PRIMARY KEY, public boolean, file_size_limit bigint, allowed_mime_types text[]);
INSERT INTO storage.buckets VALUES
 ('avatars', true, 10485760, NULL),
 ('live-recordings', true, 53687091200, ARRAY['video/mp4','video/webm','video/quicktime','image/jpeg','image/png','image/webp']),
 ('social-media', true, 53687091200, ARRAY['image/jpeg','image/png','image/gif','image/webp','image/svg+xml','video/mp4','video/webm','video/quicktime','video/x-msvideo','video/x-m4v','video/3gpp','video/3gpp2','video/hevc','video/x-matroska','image/heic','image/heif','text/vtt','application/pdf','text/csv','text/plain']),
 ('stories', true, 53687091200, ARRAY['image/jpeg','image/png','image/gif','image/webp','video/mp4','video/webm','video/quicktime','video/x-m4v','video/3gpp','video/3gpp2','video/x-msvideo','video/hevc','video/x-matroska','image/heic','image/heif']),
 ('uploads', true, 26214400, ARRAY['image/png','image/jpeg','image/jpg','image/gif','image/webp']),
 ('user-media', true, 53687091200, ARRAY['image/jpeg','image/png','image/gif','image/webp','video/mp4','video/webm','video/quicktime','application/pdf','image/heic','image/heif']),
 ('messenger_media', false, 53687091200, ARRAY['image/jpeg','image/png','image/gif','image/webp','video/mp4','video/webm','audio/webm','audio/mp4','audio/mpeg','application/pdf']),
 ('club-assets', true, 2097152, ARRAY['image/png','image/jpeg','image/webp','image/gif']),
 ('magazine-assets', true, 26214400, ARRAY['image/jpeg','image/png','image/webp','image/svg+xml','application/pdf']),
 ('ad-creatives', true, 614400, ARRAY['image/webp','image/png','image/jpeg']);

CREATE TABLE storage.objects (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), bucket_id text, name text, owner uuid, owner_id text,
  UNIQUE (bucket_id, name));
ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON storage.objects TO anon, authenticated;

CREATE TABLE public.clubs (id uuid PRIMARY KEY, owner_id uuid);
CREATE TABLE public.club_members (club_id uuid, user_id uuid, role text, status text);
-- Production's definition, read 2026-12-10.
CREATE FUNCTION public.fn_club_is_staff(p_club_id uuid, p_user_id uuid DEFAULT NULL::uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $function$
  SELECT EXISTS (SELECT 1 FROM public.clubs c WHERE c.id = p_club_id AND c.owner_id = COALESCE(p_user_id, auth.uid()))
      OR EXISTS (SELECT 1 FROM public.club_members cm WHERE cm.club_id = p_club_id AND cm.user_id = COALESCE(p_user_id, auth.uid())
                  AND cm.role IN ('owner', 'co_owner', 'admin') AND COALESCE(cm.status, 'active') IN ('active', 'approved'));
$function$;
GRANT EXECUTE ON FUNCTION public.fn_club_is_staff(uuid, uuid) TO authenticated;

-- Club C1 is owned by user A; user B is a plain member.
INSERT INTO public.clubs VALUES ('cc000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000001');
INSERT INTO public.club_members VALUES ('cc000000-0000-4000-8000-000000000001', 'b0000000-0000-4000-8000-000000000002', 'member', 'active');

-- The production policies (pg_policies, 2026-12-10).
CREATE POLICY "Authenticated users can list own objects in all buckets" ON storage.objects FOR SELECT TO authenticated USING (owner = auth.uid());
CREATE POLICY authenticated_update_own_objects ON storage.objects FOR UPDATE TO authenticated USING (owner = auth.uid()) WITH CHECK (owner = auth.uid());
CREATE POLICY "Authenticated upload to allowlisted buckets" ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = ANY (ARRAY['avatars'::text, 'live-recordings'::text, 'social-media'::text, 'stories'::text, 'uploads'::text, 'user-media'::text]));
CREATE POLICY "Broadcasters can upload recordings" ON storage.objects FOR INSERT TO authenticated
  WITH CHECK ((bucket_id = 'live-recordings'::text) AND ((storage.foldername(name))[1] = (auth.uid())::text));
CREATE POLICY "Users can upload own avatar" ON storage.objects FOR INSERT TO public
  WITH CHECK ((bucket_id = 'avatars'::text) AND ((auth.uid())::text = (storage.foldername(name))[1]));
CREATE POLICY social_media_upload_own ON storage.objects FOR INSERT TO authenticated WITH CHECK (bucket_id = 'social-media'::text);
CREATE POLICY owned_reel_caption_service_insert ON storage.objects AS RESTRICTIVE FOR INSERT TO anon, authenticated
  WITH CHECK (NOT ((bucket_id = 'social-media'::text) AND (name ~~ 'reels/%/caption-%.vtt'::text)));
CREATE POLICY stories_upload_own ON storage.objects FOR INSERT TO authenticated
  WITH CHECK ((bucket_id = 'stories'::text) AND ((storage.foldername(name))[1] = 'stories'::text) AND ((storage.foldername(name))[2] = (auth.uid())::text));
CREATE POLICY uploads_authenticated_insert ON storage.objects FOR INSERT TO authenticated WITH CHECK (bucket_id = 'uploads'::text);
CREATE POLICY user_media_upload_own ON storage.objects FOR INSERT TO authenticated
  WITH CHECK ((bucket_id = 'user-media'::text) AND ((storage.foldername(name))[1] = (auth.uid())::text));
CREATE POLICY "club logos authenticated insert" ON storage.objects FOR INSERT TO authenticated
  WITH CHECK ((bucket_id = 'club-assets'::text) AND (name ~~ 'club-logos/%'::text));
CREATE POLICY "club logos owner update" ON storage.objects FOR UPDATE TO authenticated
  USING ((bucket_id = 'club-assets'::text) AND (owner = auth.uid())) WITH CHECK ((bucket_id = 'club-assets'::text) AND (name ~~ 'club-logos/%'::text));
CREATE POLICY "club assets public read" ON storage.objects FOR SELECT TO public USING (bucket_id = 'club-assets'::text);
CREATE POLICY magazine_assets_public_read ON storage.objects FOR SELECT TO public USING (bucket_id = 'magazine-assets'::text);
CREATE POLICY "ad creatives public read" ON storage.objects FOR SELECT TO public USING (bucket_id = 'ad-creatives'::text);

-- Existing objects (service-written, owner NULL) and one logo user A owns.
INSERT INTO storage.objects (bucket_id, name, owner) VALUES
 ('magazine-assets', '2026-12/unpublished-master.jpg', NULL),
 ('magazine-assets', '2026-12/issue.pdf', NULL),
 ('ad-creatives', 'club/cc000000-0000-4000-8000-000000000001/pending-1.webp', NULL),
 ('club-assets', 'club-cards/111-card-v2.webp', NULL),
 ('club-assets', 'club-logos/a0000000-0000-4000-8000-000000000001/req-1.png', 'a0000000-0000-4000-8000-000000000001');
CREATE POLICY uploads_authenticated_update ON storage.objects FOR UPDATE TO authenticated
  USING ((bucket_id = 'uploads'::text) AND (owner = auth.uid()));
CREATE POLICY "Users can update own avatar" ON storage.objects FOR UPDATE TO public
  USING ((bucket_id = 'avatars'::text) AND ((auth.uid())::text = (storage.foldername(name))[1]));
-- Helpers the new UPDATE rule names (production definitions are SECURITY
-- DEFINER; here: no conversation and no club card is writable).
CREATE FUNCTION public.fn_messenger_media_participant(p_name text) RETURNS boolean LANGUAGE sql STABLE AS 'SELECT false';
CREATE FUNCTION public.fn_ca_can_write_club_art(p_object_name text) RETURNS boolean LANGUAGE sql STABLE AS 'SELECT false';
GRANT EXECUTE ON FUNCTION public.fn_messenger_media_participant(text), public.fn_ca_can_write_club_art(text) TO authenticated;
INSERT INTO storage.objects (bucket_id, name, owner) VALUES
 ('avatars', 'a0000000-0000-4000-8000-000000000001/me.png', 'a0000000-0000-4000-8000-000000000001'),
 ('uploads', 'messenger/a0000000-0000-4000-8000-000000000001/m.png', 'a0000000-0000-4000-8000-000000000001');
