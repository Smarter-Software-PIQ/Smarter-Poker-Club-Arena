-- A presentation-only brake. Never read in a hand, payout or settlement transaction.
-- @live-proof: to_regprocedure('public.fn_ca_river_peel_control(boolean,bigint)') IS NOT NULL AND NOT has_function_privilege('anon','public.fn_ca_river_peel_control(boolean,bigint)','EXECUTE') AND EXISTS (SELECT FROM smarter_private.river_peel_control WHERE singleton)
BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='8s';
CREATE TABLE smarter_private.river_peel_control (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 enabled boolean NOT NULL DEFAULT true,
 revision bigint NOT NULL DEFAULT 1 CHECK(revision>0),
 changed_at timestamptz NOT NULL DEFAULT now(),
 changed_by uuid
);
ALTER TABLE smarter_private.river_peel_control ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE smarter_private.river_peel_control FROM PUBLIC,anon,authenticated;
INSERT INTO smarter_private.river_peel_control(singleton) VALUES(true);

CREATE FUNCTION public.fn_ca_river_peel_control(p_enabled boolean DEFAULT NULL, p_revision bigint DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $body$
DECLARE
 actor uuid:=auth.uid();
 current_control smarter_private.river_peel_control%ROWTYPE;
BEGIN
 IF actor IS NULL OR public.fn_caller_session_is_live() IS NOT TRUE THEN
   RAISE EXCEPTION 'Sign In Required' USING ERRCODE='28000';
 END IF;
 IF p_enabled IS NOT NULL THEN
   IF public.fn_is_platform_admin() IS NOT TRUE THEN
     RAISE EXCEPTION 'Platform administrator required' USING ERRCODE='42501';
   END IF;
   UPDATE smarter_private.river_peel_control SET enabled=p_enabled,revision=revision+1,
     changed_by=actor,changed_at=clock_timestamp()
     WHERE singleton AND revision=p_revision RETURNING * INTO current_control;
   IF NOT FOUND THEN RAISE EXCEPTION 'Refresh the current control before changing it' USING ERRCODE='P0001'; END IF;
 ELSE
   SELECT * INTO STRICT current_control FROM smarter_private.river_peel_control WHERE singleton;
 END IF;
 RETURN jsonb_build_object('enabled',current_control.enabled,'revision',current_control.revision);
END $body$;
REVOKE ALL ON FUNCTION public.fn_ca_river_peel_control(boolean,bigint) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_river_peel_control(boolean,bigint) TO authenticated;
-- @probe-for: public.fn_ca_river_peel_control
DO $probe$
BEGIN
 IF has_function_privilege('anon','public.fn_ca_river_peel_control(boolean,bigint)','EXECUTE')
   OR NOT has_function_privilege('authenticated','public.fn_ca_river_peel_control(boolean,bigint)','EXECUTE')
   OR has_table_privilege('authenticated','smarter_private.river_peel_control','UPDATE')
   OR NOT EXISTS(SELECT FROM smarter_private.river_peel_control WHERE enabled AND revision=1)
 THEN RAISE EXCEPTION 'Invalid river presentation control'; END IF;
 -- An unauthenticated caller must not be able to flip the global switch.
 PERFORM set_config('request.jwt.claim.sub','',true);
 PERFORM set_config('request.jwt.claims','{}',true);
 BEGIN
   PERFORM public.fn_ca_river_peel_control(false,1);
   RAISE EXCEPTION 'Anonymous control change accepted';
 EXCEPTION WHEN invalid_authorization_specification THEN
   IF SQLERRM <> 'Sign In Required' THEN RAISE; END IF;
 END;
 RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
 IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
COMMIT;
