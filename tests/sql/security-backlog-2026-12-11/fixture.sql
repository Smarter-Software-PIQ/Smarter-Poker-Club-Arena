-- Scratch database: the surface 20261211141644 touches, as read from
-- production's catalog on 2026-12-11 (storage.buckets columns, the storage
-- UPDATE rule 20261211030014 installed, staff_second_factor_policy as
-- 20261211030036 created it, audit_trail, fn_audit_actor_role).
CREATE ROLE authenticator LOGIN NOINHERIT;
CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS;
GRANT anon, authenticated, service_role TO authenticator;
CREATE SCHEMA auth; CREATE SCHEMA storage;
GRANT USAGE ON SCHEMA public, auth, storage TO anon, authenticated, service_role;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $f$
  SELECT (NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid $f$;
GRANT EXECUTE ON FUNCTION auth.uid() TO PUBLIC;
CREATE FUNCTION storage.foldername(name text) RETURNS text[] LANGUAGE plpgsql IMMUTABLE AS $f$
DECLARE _parts text[];
BEGIN
  SELECT string_to_array(name, '/') INTO _parts;
  RETURN _parts[1:array_length(_parts, 1) - 1];
END $f$;
GRANT EXECUTE ON FUNCTION storage.foldername(text) TO PUBLIC;

CREATE TABLE storage.buckets (id text PRIMARY KEY, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
INSERT INTO storage.buckets VALUES
 ('user-media', 'user-media', true, 53687091200, ARRAY['image/jpeg','image/png','image/gif','image/webp','video/mp4','video/webm','video/quicktime','application/pdf','image/heic','image/heif']),
 ('messenger_media', 'messenger_media', false, 53687091200, ARRAY['image/jpeg','image/png','image/gif','image/webp','video/mp4','video/webm','audio/webm','audio/mp4','audio/mpeg','audio/aac','audio/ogg','audio/wav','application/pdf']);
CREATE TABLE storage.objects (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), bucket_id text, name text, owner uuid, owner_id text,
  UNIQUE (bucket_id, name));
ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON storage.objects TO anon, authenticated;
CREATE FUNCTION public.fn_messenger_media_participant(p_name text) RETURNS boolean LANGUAGE sql STABLE AS 'SELECT false';
GRANT EXECUTE ON FUNCTION public.fn_messenger_media_participant(text) TO authenticated;
-- Production rules that touch the buckets in play (20261211030014).
CREATE POLICY "Authenticated users can list own objects in all buckets" ON storage.objects FOR SELECT TO authenticated USING (owner = auth.uid());
CREATE POLICY user_media_upload_own ON storage.objects FOR INSERT TO authenticated
  WITH CHECK ((bucket_id = 'user-media'::text) AND ((storage.foldername(name))[1] = (auth.uid())::text));
CREATE POLICY authenticated_update_own_objects ON storage.objects FOR UPDATE TO authenticated
  USING (owner = (SELECT auth.uid()))
  WITH CHECK (owner = (SELECT auth.uid()) AND CASE bucket_id
    WHEN 'user-media' THEN (storage.foldername(name))[1] = (SELECT auth.uid())::text
    WHEN 'messenger_media' THEN public.fn_messenger_media_participant(name)
    ELSE false END);
INSERT INTO storage.objects (bucket_id, name, owner) VALUES
 ('user-media', 'a0000000-0000-4000-8000-000000000001/bankroll/old.jpg', 'a0000000-0000-4000-8000-000000000001');

-- Rows the new private bucket will hold once installed (inserted by postgres
-- after the install, see run.sh).

CREATE TABLE public.staff_second_factor_policy (
  scope text PRIMARY KEY CHECK (scope IN ('wh_platform_admin', 'ca_platform_admin', 'ca_club_owner', 'ca_club_co_owner', 'ca_club_admin', 'commander_owner', 'commander_manager')),
  enforce boolean NOT NULL, note text NOT NULL, updated_at timestamptz NOT NULL DEFAULT now());
INSERT INTO public.staff_second_factor_policy (scope, enforce, note) VALUES
 ('wh_platform_admin', true, 'x'), ('commander_owner', false, 'x'), ('commander_manager', false, 'x');

CREATE TABLE public.profiles (id uuid PRIMARY KEY, role text, is_admin boolean);
CREATE TABLE public.clubs (id uuid PRIMARY KEY, owner_id uuid, bbj_enabled boolean DEFAULT false);
CREATE TABLE public.club_members (club_id uuid, user_id uuid, role text);
CREATE TABLE public.unions (id uuid PRIMARY KEY, owner_id uuid);
CREATE TABLE public.union_admins (union_id uuid, user_id uuid);
CREATE TABLE public.audit_trail (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), actor_id uuid NOT NULL,
  actor_role text NOT NULL CHECK (actor_role IN ('owner','co_owner','admin','super_agent','agent','sub_agent','player','host','union_admin','platform_admin','system')),
  action text NOT NULL, target_type text NOT NULL, target_id uuid, club_id uuid, agent_id uuid, amount numeric, currency text,
  before_state jsonb, after_state jsonb, reason text, ip_address inet, user_agent text, request_id text, created_at timestamptz NOT NULL DEFAULT now());
-- Production definition, read 2026-12-11.
CREATE FUNCTION public.fn_audit_actor_role(p_club_id uuid, p_actor uuid) RETURNS text LANGUAGE sql STABLE AS $f$
  SELECT CASE WHEN EXISTS (SELECT 1 FROM public.clubs c WHERE c.id = p_club_id AND c.owner_id = p_actor) THEN 'owner'
    ELSE COALESCE((SELECT CASE cm.role WHEN 'owner' THEN 'owner' WHEN 'co_owner' THEN 'co_owner' WHEN 'admin' THEN 'admin'
      WHEN 'super_agent' THEN 'super_agent' WHEN 'agent' THEN 'agent' WHEN 'sub_agent' THEN 'sub_agent' WHEN 'player' THEN 'player' ELSE 'system' END
      FROM public.club_members cm WHERE cm.club_id = p_club_id AND cm.user_id = p_actor LIMIT 1), 'system') END $f$;
-- Stand-in with production's signature (the real one issues and delivers).
CREATE FUNCTION public.fn_union_issue_weekly_invoices(p_union_id uuid, p_start timestamptz DEFAULT NULL, p_end timestamptz DEFAULT NULL, p_notify boolean DEFAULT true)
RETURNS jsonb LANGUAGE sql AS $f$ SELECT jsonb_build_object('success', true, 'union_id', p_union_id) $f$;

-- A owns club C1 and union U1; G is a platform god; S is a stranger.
INSERT INTO public.profiles VALUES
 ('a0000000-0000-4000-8000-000000000001', 'user', false),
 ('b0000000-0000-4000-8000-000000000002', 'user', false),
 ('90000000-0000-4000-8000-000000000009', 'god', true);
INSERT INTO public.clubs VALUES ('cc000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000001', false);
INSERT INTO public.unions VALUES ('dd000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000001');
