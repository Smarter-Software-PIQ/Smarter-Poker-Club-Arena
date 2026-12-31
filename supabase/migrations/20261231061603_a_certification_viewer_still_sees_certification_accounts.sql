-- 20261231061603_a_certification_viewer_still_sees_certification_accounts.sql
--
-- A CERTIFICATION VIEWER STILL SEES CERTIFICATION ACCOUNTS (2026-12-31).
--
-- The post-deploy check "Verify agent bank and private-data boundaries" has
-- failed on every run read since 2026-12-30 19:24Z (alert row 466407 and the
-- failed-release rows before it), at the line asserting that its own reserved
-- account is on the roster it reads. Everything after that line, including the
-- refusals of private club reports, has gone unchecked since.
--
-- 20261112231056 hides certification accounts from every person and shows them
-- to a certification account. 20261230174418 added
-- "AND public.fn_ca_listed_player(...)" beside that rule in the roster, summary
-- and live-seat readers, and the listing rule hides certification accounts from
-- everybody, the certification account itself included.
--
-- WHAT CHANGES: the one listing rule carries the same exception, so its readers
-- agree again. It applies only when the signed-in caller is itself a reserved
-- certification account. A person, a horse, the service role and a signed-out
-- caller get the answers they got before.
--
-- @live-proof: md5(pg_get_functiondef('smarter_private.fn_ca_listed_player(uuid)'::regprocedure)) = '47f841baa1c89253088ff53664fa74bc'
-- @live-proof: NOT has_function_privilege('anon','smarter_private.fn_ca_listed_player(uuid)','EXECUTE') AND has_function_privilege('authenticated','smarter_private.fn_ca_listed_player(uuid)','EXECUTE') AND has_function_privilege('service_role','smarter_private.fn_ca_listed_player(uuid)','EXECUTE')
-- @replaces-md5: smarter_private.fn_ca_listed_player(uuid)=c4603c1e44f2de09c07bdc9430bf91e5

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $guard$
BEGIN
  IF md5(pg_get_functiondef('smarter_private.fn_ca_listed_player(uuid)'::regprocedure))
       IS DISTINCT FROM 'c4603c1e44f2de09c07bdc9430bf91e5' THEN
    RAISE EXCEPTION 'LISTED_PLAYER_PREIMAGE_MISMATCH';
  END IF;
END $guard$;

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
      )
      -- A certification account sees certification accounts, or the release
      -- checks cannot read the rosters they verify. A person never does.
      OR (auth.uid() IS NOT NULL
          AND public.ca_is_reserved_certification_identity(auth.uid())
          AND public.ca_is_reserved_certification_identity(p.id)))
 );
$$;
REVOKE ALL ON FUNCTION smarter_private.fn_ca_listed_player(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION smarter_private.fn_ca_listed_player(uuid) TO authenticated, service_role;

DO $post$
BEGIN
  IF md5(pg_get_functiondef('smarter_private.fn_ca_listed_player(uuid)'::regprocedure))
       IS DISTINCT FROM '47f841baa1c89253088ff53664fa74bc' THEN
    RAISE EXCEPTION 'LISTED_PLAYER_POSTIMAGE_MISMATCH';
  END IF;
  IF smarter_private.fn_ca_listed_player(NULL::uuid) IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'LISTED_PLAYER_NULL_IS_LISTED';
  END IF;
END $post$;

COMMIT;
