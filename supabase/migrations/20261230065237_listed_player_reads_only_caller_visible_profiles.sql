-- The public listing predicate used to execute with its owner's access to auth.users.
-- Keep the exact eligibility logic behind the caller's RLS-filtered profile view.
-- @live-proof: (SELECT NOT prosecdef AND provolatile = 's' AND prosrc LIKE '%public.ca_listed_profiles%' FROM pg_proc WHERE oid='public.fn_ca_listed_player(uuid)'::regprocedure)
-- @live-proof: (SELECT prosecdef AND provolatile = 's' FROM pg_proc WHERE oid='smarter_private.fn_ca_listed_player(uuid)'::regprocedure) AND (SELECT 'security_invoker=true'=ANY(reloptions) FROM pg_class WHERE oid='public.ca_listed_profiles'::regclass)
-- @live-proof: NOT has_function_privilege('anon','public.fn_ca_listed_player(uuid)','EXECUTE') AND NOT has_function_privilege('anon','smarter_private.fn_ca_listed_player(uuid)','EXECUTE') AND has_function_privilege('authenticated','public.fn_ca_listed_player(uuid)','EXECUTE') AND has_function_privilege('service_role','public.fn_ca_listed_player(uuid)','EXECUTE')
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $guard$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_listed_player(uuid)'::regprocedure))
     IS DISTINCT FROM 'a7e330806ab3be8cdeab0b26c13d6505' THEN
    RAISE EXCEPTION 'Review changed listing predicate before moving it';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_class c JOIN pg_rewrite r ON r.ev_class=c.oid
    JOIN pg_depend d ON d.classid='pg_rewrite'::regclass AND d.objid=r.oid
    WHERE c.oid='public.ca_listed_profiles'::regclass AND 'security_invoker=true'=ANY(c.reloptions)
      AND d.refclassid='pg_proc'::regclass AND d.refobjid='public.fn_ca_listed_player(uuid)'::regprocedure
  ) THEN
    RAISE EXCEPTION 'Expected caller-scoped listing view dependency is missing';
  END IF;
END
$guard$;

-- Keep both public object identities, existing dependencies and view ACLs.
-- Only the internal predicate reads auth.users. The view still applies caller RLS.
CREATE FUNCTION smarter_private.fn_ca_listed_player(p_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
 SELECT EXISTS (
   SELECT 1 FROM public.profiles p JOIN auth.users a ON a.id=p.id
    WHERE p.id=p_id AND p.status IS DISTINCT FROM 'deleted'
      AND a.deleted_at IS NULL AND (a.banned_until IS NULL OR a.banned_until <= now())
      AND NOT EXISTS (
        SELECT 1 FROM unnest(ARRAY[p.username,p.alias,p.display_name]) n
         WHERE btrim(n) ~* '^deleted([ _-]account|[-_][a-f0-9]{8,}|$)'
      )
      AND (coalesce(p.is_horse,false) OR (
        NOT public.is_system_user(lower(a.email))
        AND lower(a.email) NOT IN ('reels-qa@smarter.poker','reels-qa-target@smarter.poker',
                                   'system@smarter.poker','developer@smarter.poker')
        AND NOT public.fn_ca_reserved_certification_identity(p.id)
      ))
 );
$$;
REVOKE ALL ON FUNCTION smarter_private.fn_ca_listed_player(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION smarter_private.fn_ca_listed_player(uuid) TO authenticated, service_role;

CREATE OR REPLACE VIEW public.ca_listed_profiles WITH (security_invoker=true) AS
 SELECT id, username, display_name, alias, display_name_preference, use_real_name, arena_avatar_url,
        status, created_at, avatar_url, level, is_vip, vip_tier, vip_expires_at
 FROM public.profiles WHERE smarter_private.fn_ca_listed_player(id);
REVOKE ALL ON public.ca_listed_profiles FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.ca_listed_profiles TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_ca_listed_player(p_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM public.ca_listed_profiles AS visible WHERE visible.id=p_id);
$$;
REVOKE ALL ON FUNCTION public.fn_ca_listed_player(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_ca_listed_player(uuid) TO authenticated, service_role;

DO $postimage$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_listed_player(uuid)'::regprocedure)) IS DISTINCT FROM '81665373ae96277b7505bd3f124caf34'
     OR md5(pg_get_functiondef('smarter_private.fn_ca_listed_player(uuid)'::regprocedure)) IS DISTINCT FROM '95348ab5b83a1a1dd767107d93945993' THEN
    RAISE EXCEPTION 'Unexpected listed player post-image';
  END IF;
END
$postimage$;

DO $verify$
BEGIN
  IF smarter_private.fn_ca_listed_player(NULL::uuid) IS DISTINCT FROM false
     OR public.fn_ca_listed_player(NULL::uuid) IS DISTINCT FROM false
     OR has_function_privilege('anon','public.fn_ca_listed_player(uuid)','EXECUTE')
     OR NOT has_function_privilege('authenticated','smarter_private.fn_ca_listed_player(uuid)','EXECUTE')
     OR NOT has_function_privilege('service_role','smarter_private.fn_ca_listed_player(uuid)','EXECUTE') THEN
    RAISE EXCEPTION 'Listing predicate role contract failed';
  END IF;
END
$verify$;
COMMIT;
