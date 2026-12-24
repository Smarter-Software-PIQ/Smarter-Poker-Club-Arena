-- 20261224001416_lightning_readiness_recognizes_the_two_person_pair_scan.sql
--
-- WHY (Production Alerts row 463404, 2026-12-24). Since 20261223142320 (#14159)
-- fn_lightning_integrity_scan reads is_horse, to leave every pair that includes
-- a Horse out of the pair findings (owner ruling, Dan, 2026-12-22: "there can
-- never be collusion if its against a horse"). fn_lightning_rollout_readiness
-- refuses any fn_lightning_* function that reads horse identity unless it knows
-- it by exact identity, and nobody told it. So law_10_5 reads false, the
-- operator page answers no_go for every Cluster, and every Post-Deploy E2E run
-- fails "Certify the authenticated Lightning operator cold loads".
--
-- WHAT. One more recognised identity, as 20261112135242 did: exact signature,
-- installed definition (md5 97ec3915434e070e238e558f9a49560c), owner postgres,
-- EXECUTE for service_role only. A later change to that function, its owner or
-- its grants is refused again until a reviewed migration recognises it.
-- Nothing else in the readiness function changes; no row is written.
--
-- Read-only probe against production, 2026-12-24 00:14Z: the anchor occurs once
-- in the predecessor (md5 5b438614b3037c834b28af15d9cf0f82), the replacement
-- reverses byte for byte, and the installed scan satisfies the new predicate.
-- @live-proof: (SELECT md5(pg_get_functiondef('public.fn_lightning_rollout_readiness(uuid)'::regprocedure))='667232bfe5b1c37a5d8cea91306498ea')
BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';
DO $repair$
DECLARE
  v_oid oid := 'public.fn_lightning_rollout_readiness(uuid)'::regprocedure;
  v_scan oid := 'public.fn_lightning_integrity_scan(uuid,timestamp with time zone,timestamp with time zone)'::regprocedure;
  v_before text;
  v_after text;
  v_catalog record;
  v_old text := $old$                            AND NOT EXISTS (SELECT 1 FROM aclexplode(coalesce(p.proacl, acldefault('f',p.proowner))) a
                                            WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE')));$old$;
  v_new text := $new$                            AND NOT EXISTS (SELECT 1 FROM aclexplode(coalesce(p.proacl, acldefault('f',p.proowner))) a
                                            WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE'))
                          AND NOT (p.oid = to_regprocedure('public.fn_lightning_integrity_scan(uuid,timestamp with time zone,timestamp with time zone)')
                            AND md5(pg_get_functiondef(p.oid)) = '97ec3915434e070e238e558f9a49560c'
                            AND pg_get_userbyid(p.proowner) = 'postgres'
                            AND has_function_privilege('service_role', p.oid, 'EXECUTE')
                            AND NOT has_function_privilege('authenticated', p.oid, 'EXECUTE')
                            AND NOT has_function_privilege('anon', p.oid, 'EXECUTE')
                            AND NOT EXISTS (SELECT 1 FROM aclexplode(coalesce(p.proacl, acldefault('f',p.proowner))) a
                                            WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE')));$new$;
BEGIN
  -- The function being recognised must be exactly the reviewed one.
  IF md5(pg_get_functiondef(v_scan)) <> '97ec3915434e070e238e558f9a49560c'
     OR pg_get_userbyid((SELECT proowner FROM pg_proc WHERE oid = v_scan)) <> 'postgres'
     OR NOT has_function_privilege('service_role', v_scan, 'EXECUTE')
     OR has_function_privilege('authenticated', v_scan, 'EXECUTE')
     OR has_function_privilege('anon', v_scan, 'EXECUTE') THEN
    RAISE EXCEPTION 'The Lightning pair scan is not the reviewed definition or authority';
  END IF;

  SELECT pg_get_functiondef(v_oid) INTO v_before;
  SELECT proowner, proacl, proconfig, prosecdef, provolatile INTO v_catalog FROM pg_proc WHERE oid = v_oid;
  IF md5(v_before) <> '5b438614b3037c834b28af15d9cf0f82'
     OR pg_get_userbyid(v_catalog.proowner) <> 'postgres'
     OR NOT v_catalog.prosecdef OR v_catalog.provolatile <> 's'
     OR v_catalog.proconfig IS DISTINCT FROM ARRAY['search_path=public, pg_temp'] THEN
    RAISE EXCEPTION 'Lightning readiness pair scan boundary predecessor mismatch';
  END IF;
  IF (length(v_before) - length(replace(v_before, v_old, ''))) / length(v_old) <> 1 THEN
    RAISE EXCEPTION 'Lightning readiness law predicate occurrence mismatch';
  END IF;

  v_after := replace(v_before, v_old, v_new);
  EXECUTE v_after;

  IF replace(pg_get_functiondef(v_oid), v_new, v_old) <> v_before
     OR EXISTS (SELECT 1 FROM pg_proc WHERE oid = v_oid AND
       (proowner IS DISTINCT FROM v_catalog.proowner OR proacl IS DISTINCT FROM v_catalog.proacl
        OR proconfig IS DISTINCT FROM v_catalog.proconfig OR prosecdef IS DISTINCT FROM v_catalog.prosecdef
        OR provolatile IS DISTINCT FROM v_catalog.provolatile)) THEN
    RAISE EXCEPTION 'Lightning readiness pair scan boundary changed unrelated source or authority';
  END IF;

  -- The scan the readiness read performs now finds nothing it does not recognise.
  IF EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
              WHERE n.nspname = 'public' AND p.prokind = 'f' AND p.proname LIKE 'fn\_lightning\_%'
                AND regexp_replace(pg_get_functiondef(p.oid), '--[^' || chr(10) || ']*', '', 'g') ~ ('is_' || 'horse|horse_' || 'id')
                AND p.oid NOT IN (to_regprocedure('public.fn_lightning_auto_rebuy(uuid,uuid,timestamp with time zone)'),
                                  to_regprocedure('public.fn_lightning_horse_admit_paced(uuid,uuid,timestamp with time zone)'), v_scan)) THEN
    RAISE EXCEPTION 'Lightning readiness law scan still finds an unrecognised horse-reading function';
  END IF;
END $repair$;
COMMIT;
