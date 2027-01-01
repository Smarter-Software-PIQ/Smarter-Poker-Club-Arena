-- An active sandbox account can share a real domain. Use its reserved identity
-- and explicit fixture markers, never a substring of a player's chosen name.
-- @live-proof: (SELECT md5(pg_get_functiondef('smarter_private.fn_ca_listed_player(uuid)'::regprocedure)))='c4603c1e44f2de09c07bdc9430bf91e5'
-- @live-proof: (SELECT NOT prosecdef AND provolatile = 's' AND prosrc LIKE '%public.ca_listed_profiles%' FROM pg_proc WHERE oid='public.fn_ca_listed_player(uuid)'::regprocedure)
-- @live-proof: (SELECT prosecdef AND provolatile = 's' FROM pg_proc WHERE oid='smarter_private.fn_ca_listed_player(uuid)'::regprocedure) AND (SELECT 'security_invoker=true'=ANY(reloptions) FROM pg_class WHERE oid='public.ca_listed_profiles'::regclass)
-- @live-proof: NOT has_function_privilege('anon','public.fn_ca_listed_player(uuid)','EXECUTE') AND NOT has_function_privilege('anon','smarter_private.fn_ca_listed_player(uuid)','EXECUTE') AND has_function_privilege('authenticated','public.fn_ca_listed_player(uuid)','EXECUTE') AND has_function_privilege('service_role','public.fn_ca_listed_player(uuid)','EXECUTE')
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $guard$
BEGIN
  IF md5(pg_get_functiondef('smarter_private.fn_ca_listed_player(uuid)'::regprocedure))
       IS DISTINCT FROM '95348ab5b83a1a1dd767107d93945993' THEN
    RAISE EXCEPTION 'Listing policy changed before fixture classification';
  END IF;
END
$guard$;

CREATE OR REPLACE FUNCTION smarter_private.fn_ca_listed_player(p_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
 SELECT EXISTS (
   SELECT 1 FROM public.profiles p JOIN auth.users a ON a.id=p.id
    WHERE p.id=p_id AND p.status IS DISTINCT FROM 'deleted'
      AND a.deleted_at IS NULL AND (a.banned_until IS NULL OR a.banned_until <= now())
      AND NOT EXISTS (
        SELECT 1 FROM unnest(ARRAY[p.username,p.alias,p.display_name]) n
         WHERE btrim(n) ~* '^deleted([ _-]account|[-_][a-f0-9]{8,}|$)'
      )
      AND lower(coalesce(a.email,'')) <> 'demo@clubjaqk.com'
      AND lower(coalesce(a.raw_user_meta_data->>'is_demo_sandbox','false')) <> 'true'
      AND NOT EXISTS (
        SELECT 1 FROM jsonb_each_text(
          CASE WHEN jsonb_typeof(a.raw_app_meta_data)='object'
               THEN a.raw_app_meta_data ELSE '{}'::jsonb END
        ) AS flag(key,value)
         WHERE (flag.key IN ('is_test','is_test_account','qa_account','is_demo_sandbox')
                OR flag.key ~ '(^|_)fixture$')
           AND lower(flag.value)='true'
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

DO $postimage$
BEGIN
  IF md5(pg_get_functiondef('smarter_private.fn_ca_listed_player(uuid)'::regprocedure))
     IS DISTINCT FROM 'c4603c1e44f2de09c07bdc9430bf91e5' THEN
    RAISE EXCEPTION 'Unexpected player eligibility definition';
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
