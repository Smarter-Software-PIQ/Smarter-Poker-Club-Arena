-- Roles as on Supabase: postgres owns the functions and is not a superuser.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'postgres') THEN CREATE ROLE postgres LOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN; END IF;
END $$;
GRANT ALL ON SCHEMA public TO postgres;
GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;

SET ROLE postgres;
-- Three of the listed signatures, granted the way production grants them.
CREATE FUNCTION public.fn_ca_club_user_reporting_scope(p_club_id uuid, p_user_id uuid)
  RETURNS text LANGUAGE sql SECURITY DEFINER SET search_path = public AS $f$ SELECT 'club'::text $f$;
REVOKE EXECUTE ON FUNCTION public.fn_ca_club_user_reporting_scope(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.fn_ca_club_user_reporting_scope(uuid, uuid) TO authenticated, service_role;

CREATE FUNCTION public.get_home_group_public_detail(p_slug_or_id text, p_viewer_id uuid, p_inactivity_days integer)
  RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path = public AS $f$ SELECT '{}'::jsonb $f$;
REVOKE EXECUTE ON FUNCTION public.get_home_group_public_detail(text, uuid, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_home_group_public_detail(text, uuid, integer) TO anon, authenticated, service_role;

-- No service_role grant in production: it must stay without one.
CREATE FUNCTION public.ca_gto_v31_revoke_input_bundle(p_bundle uuid, p_reason text)
  RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path = public AS $f$ SELECT '{}'::jsonb $f$;
REVOKE EXECUTE ON FUNCTION public.ca_gto_v31_revoke_input_bundle(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.ca_gto_v31_revoke_input_bundle(uuid, text) TO authenticated;

-- Granted to PUBLIC only (the PostgreSQL default): the revoke must close it too.
CREATE FUNCTION public.fn_spin_owner_kind(p_owner_id uuid)
  RETURNS text LANGUAGE sql SECURITY DEFINER SET search_path = public AS $f$ SELECT 'club'::text $f$;

-- A browser-called definer that is NOT in the list: it must stay open.
CREATE FUNCTION public.fn_batch_club_member_counts(p_club_ids uuid[])
  RETURNS bigint LANGUAGE sql SECURITY DEFINER SET search_path = public AS $f$ SELECT 0::bigint $f$;
GRANT EXECUTE ON FUNCTION public.fn_batch_club_member_counts(uuid[]) TO anon, authenticated, service_role;
RESET ROLE;
