-- The listing rule keeps its plan, so sixty readers stop paying for it.
--
-- WHAT BROKE. The rule that hides test and deleted accounts was put into about
-- sixty readers on 2026-12-29 and 12-30. It was a SQL function, reached through a
-- view and a second SQL function, and PostgreSQL plans a nested SQL function again
-- on every call. One ask cost 0.7 ms, nearly all of it planning. The VPIP, PFR and
-- Spin leaderboards ask once per member per day or per entry, so they passed the
-- eight-second limit and stopped loading; every other reader was slower than it
-- had to be.
--
-- WHAT CHANGES. Only how the rule is run. In PL/pgSQL each statement is planned
-- once per connection. The conditions, the certification viewer's exception, the
-- grants and the caller-visible view in front of it are the same.
--
-- MEASURED on production, read only, 2026-12-31: 2,000 asks took 1,434 ms before
-- and 60 ms after. All 11,472 accounts got the same answer from both, signed out
-- and as a certification account (0 differences each).
--
-- @live-proof: md5(pg_get_functiondef('smarter_private.fn_ca_listed_player(uuid)'::regprocedure)) = '858b60d25a5494534a10fe766c08d9b1'
-- @live-proof: (SELECT l.lanname = 'plpgsql' AND p.prosecdef AND p.provolatile = 's' FROM pg_proc p JOIN pg_language l ON l.oid = p.prolang WHERE p.oid = 'smarter_private.fn_ca_listed_player(uuid)'::regprocedure)
-- @live-proof: NOT has_function_privilege('anon','smarter_private.fn_ca_listed_player(uuid)','EXECUTE') AND has_function_privilege('authenticated','smarter_private.fn_ca_listed_player(uuid)','EXECUTE') AND has_function_privilege('service_role','smarter_private.fn_ca_listed_player(uuid)','EXECUTE')
BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='8s';
DO $guard$
BEGIN
  IF md5(pg_get_functiondef('smarter_private.fn_ca_listed_player(uuid)'::regprocedure)) <> '47f841baa1c89253088ff53664fa74bc' THEN
    RAISE EXCEPTION 'LISTING_RULE_PREIMAGE_MISMATCH';
  END IF;
END $guard$;

CREATE OR REPLACE FUNCTION smarter_private.fn_ca_listed_player(p_id uuid)
RETURNS boolean
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'pg_temp'
AS $$
DECLARE
  p record;
  a record;
BEGIN
  SELECT x.id, x.username, x.alias, x.display_name, x.status, x.is_horse
    INTO p FROM public.profiles x WHERE x.id = p_id;
  IF NOT FOUND OR p.status = 'deleted' THEN RETURN false; END IF;
  SELECT u.email, u.deleted_at, u.banned_until, u.raw_app_meta_data AS app, u.raw_user_meta_data AS own
    INTO a FROM auth.users u WHERE u.id = p_id;
  IF NOT FOUND OR a.deleted_at IS NOT NULL OR a.banned_until > now() THEN RETURN false; END IF;
  IF btrim(p.username) ~* '^deleted([ _-]account|[-_][a-f0-9]{8,}|$)'
     OR btrim(p.alias) ~* '^deleted([ _-]account|[-_][a-f0-9]{8,}|$)'
     OR btrim(p.display_name) ~* '^deleted([ _-]account|[-_][a-f0-9]{8,}|$)' THEN RETURN false; END IF;
  IF lower(COALESCE(a.email, '')) = 'demo@clubjaqk.com'
     OR lower(COALESCE(a.own->>'is_demo_sandbox', 'false')) = 'true' THEN RETURN false; END IF;
  -- Only an account whose flags hold a true value is worth opening key by key.
  IF jsonb_typeof(a.app) = 'object' AND a.app::text ~* 'true' AND EXISTS (
       SELECT 1 FROM jsonb_each_text(a.app) AS flag(key, value)
        WHERE (flag.key IN ('is_test','is_test_account','qa_account','is_demo_sandbox')
               OR flag.key ~ '(^|_)fixture$')
          AND lower(flag.value) = 'true') THEN RETURN false; END IF;
  RETURN COALESCE(COALESCE(p.is_horse, false) OR (
      a.email IS NOT NULL
      AND NOT public.is_system_user(lower(a.email))
      AND lower(a.email) NOT IN ('reels-qa@smarter.poker','reels-qa-target@smarter.poker',
                                 'system@smarter.poker','developer@smarter.poker')
      AND NOT public.fn_ca_reserved_certification_identity(p.id)
    )
    -- A certification account sees certification accounts, or the release
    -- checks cannot read the rosters they verify. A person never does.
    OR (auth.uid() IS NOT NULL
        AND public.ca_is_reserved_certification_identity(auth.uid())
        AND public.ca_is_reserved_certification_identity(p.id)), false);
END
$$;
REVOKE ALL ON FUNCTION smarter_private.fn_ca_listed_player(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION smarter_private.fn_ca_listed_player(uuid) TO authenticated, service_role;

-- @probe-for: smarter_private.fn_ca_listed_player
DO $probe$
BEGIN
  PERFORM smarter_private.fn_ca_listed_player(x.id) FROM (SELECT id FROM public.profiles LIMIT 25) x;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
COMMIT;
