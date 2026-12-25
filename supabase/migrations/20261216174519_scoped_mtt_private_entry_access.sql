-- @live-proof: EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid='public.tournament_stage_plans'::regclass AND tgfoid='smarter_private.guard_mtt_entry_stage_plan()'::regprocedure AND tgname='guard_mtt_entry_stage_plan' AND tgenabled='O') AND NOT has_function_privilege('authenticated','smarter_private.guard_mtt_entry_stage_plan()','EXECUTE') AND (SELECT prosrc LIKE '%NEW.payload ? ''stagePlan''%public.tournament_stage_plans%' FROM pg_proc WHERE oid='smarter_private.seal_mtt_entry_code()'::regprocedure)
-- @live-proof: (SELECT count(*)=2 FROM pg_class WHERE oid IN ('smarter_private.mtt_entry_keys'::regclass,'smarter_private.mtt_entry_grants'::regclass) AND relrowsecurity)
-- @live-proof: (SELECT count(*)=3 FROM pg_trigger WHERE tgenabled='O' AND (tgrelid,tgfoid) IN (('public.tournament_players'::regclass,'smarter_private.require_mtt_entry_access()'::regprocedure),('public.tournaments'::regclass,'smarter_private.guard_mtt_entry_destination()'::regprocedure),('smarter_private.tournament_create_receipts'::regclass,'smarter_private.seal_mtt_entry_code()'::regprocedure)))
-- @live-proof: has_function_privilege('authenticated','public.mtt_entry_access(uuid,text)','EXECUTE') AND NOT has_function_privilege('anon','public.mtt_entry_access(uuid,text)','EXECUTE') AND has_function_privilege('authenticated','public.create_private_mtt_request(uuid,jsonb,uuid,uuid)','EXECUTE') AND NOT has_function_privilege('anon','public.create_private_mtt_request(uuid,jsonb,uuid,uuid)','EXECUTE')
-- Only explicit new private events. The code is a random 128-bit bearer secret.
-- An access grant never supplies membership, pays a fee, or creates a seat.
BEGIN;
SET LOCAL lock_timeout='1s';
SET LOCAL statement_timeout='5s';
CREATE TABLE smarter_private.mtt_entry_keys(
  tournament_id uuid PRIMARY KEY, code_hash bytea NOT NULL CHECK(octet_length(code_hash)=32),
  actor_id uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE smarter_private.mtt_entry_grants(
  tournament_id uuid NOT NULL REFERENCES smarter_private.mtt_entry_keys(tournament_id),
  user_id uuid NOT NULL, admitted_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(tournament_id,user_id)
);
ALTER TABLE smarter_private.mtt_entry_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE smarter_private.mtt_entry_grants ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON smarter_private.mtt_entry_keys,smarter_private.mtt_entry_grants FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION smarter_private.seal_mtt_entry_code() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $fn$
BEGIN
  IF auth.uid() IS NULL OR auth.uid() IS DISTINCT FROM NEW.actor_id OR public.fn_caller_session_is_live() IS NOT TRUE
    OR COALESCE(NEW.payload->>'mttEntryHash','') !~ '^[a-f0-9]{64}$'
    OR public.fn_ca_house_board_allows_automation(NEW.club_id) IS NOT FALSE
    OR NEW.payload ? 'stagePlan'
    THEN RAISE EXCEPTION 'private_mtt_creation_unavailable' USING ERRCODE='42501'; END IF;
  -- Only a fresh receipt fires this trigger. Take the event lock before
  -- checking the reciprocal stage exclusion, as the stage writer does.
  PERFORM 1 FROM public.tournaments t
    WHERE t.id=NEW.tournament_id AND t.club_id=NEW.club_id AND t.is_private IS TRUE
      AND t.union_id IS NULL AND t.schedule_id IS NULL AND t.tournament_type::text='MTT'
      AND t.is_multi_day IS NOT TRUE AND t.satellite_target_id IS NULL AND t.satellite_target IS NULL
    FOR NO KEY UPDATE;
  IF NOT FOUND OR EXISTS(SELECT 1 FROM public.tournament_stage_plans s WHERE s.tournament_id=NEW.tournament_id)
    OR EXISTS(SELECT 1 FROM public.tournament_players p WHERE p.tournament_id=NEW.tournament_id)
    THEN RAISE EXCEPTION 'private_mtt_creation_unavailable' USING ERRCODE='42501'; END IF;
  INSERT INTO smarter_private.mtt_entry_keys(tournament_id,code_hash,actor_id)
    VALUES(NEW.tournament_id,decode(NEW.payload->>'mttEntryHash','hex'),NEW.actor_id);
  RETURN NEW;
END $fn$;
REVOKE ALL ON FUNCTION smarter_private.seal_mtt_entry_code() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER seal_mtt_entry_code AFTER INSERT ON smarter_private.tournament_create_receipts
FOR EACH ROW WHEN (NEW.payload ? 'mttEntryHash') EXECUTE FUNCTION smarter_private.seal_mtt_entry_code();

-- The operator can also seal an existing tournament independently of
-- creation. Match the code writer on the event row, without changing the
-- stage RPC, capability gate or replay of an already sealed plan.
CREATE FUNCTION smarter_private.guard_mtt_entry_stage_plan() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $fn$
BEGIN
  PERFORM 1 FROM public.tournaments t WHERE t.id=NEW.tournament_id FOR NO KEY UPDATE;
  IF EXISTS (SELECT 1 FROM smarter_private.mtt_entry_keys k WHERE k.tournament_id=NEW.tournament_id) THEN
    RAISE EXCEPTION 'private_mtt_cannot_add_stages' USING ERRCODE='22023';
  END IF;
  RETURN NEW;
END $fn$;
REVOKE ALL ON FUNCTION smarter_private.guard_mtt_entry_stage_plan() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER guard_mtt_entry_stage_plan BEFORE INSERT ON public.tournament_stage_plans
FOR EACH ROW EXECUTE FUNCTION smarter_private.guard_mtt_entry_stage_plan();

-- Separate entry point so a client ahead of the migration cannot silently
-- publish a tournament that appears to require a password but accepts anyone.
CREATE FUNCTION public.create_private_mtt_request(p_club_id uuid,p_config jsonb,p_request_id uuid,p_actor_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE receipt jsonb;
BEGIN
  IF auth.uid() IS NULL OR auth.uid() IS DISTINCT FROM p_actor_id OR public.fn_caller_session_is_live() IS NOT TRUE
    OR COALESCE(p_config->>'mttEntryHash','') !~ '^[a-f0-9]{64}$'
    OR p_config->'isPrivate' IS DISTINCT FROM 'true'::jsonb THEN
    RAISE EXCEPTION 'private_mtt_invalid_request' USING ERRCODE='42501';
  END IF;
  receipt:=public.fn_create_tournament_request(p_club_id,p_config,p_request_id,p_actor_id);
  IF receipt->'success'='true'::jsonb AND NOT EXISTS (
    SELECT 1 FROM smarter_private.mtt_entry_keys k WHERE k.tournament_id=(receipt->>'tournament_id')::uuid
      AND k.actor_id=p_actor_id AND k.code_hash=decode(p_config->>'mttEntryHash','hex')
  ) THEN RAISE EXCEPTION 'private_mtt_creation_unconfirmed'; END IF;
  RETURN receipt;
END $fn$;
REVOKE ALL ON FUNCTION public.create_private_mtt_request(uuid,jsonb,uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.create_private_mtt_request(uuid,jsonb,uuid,uuid) TO authenticated;

CREATE FUNCTION public.mtt_entry_access(p_tournament_id uuid,p_code text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE actor uuid:=auth.uid(); expected bytea;
BEGIN
  IF actor IS NULL OR public.fn_caller_session_is_live() IS NOT TRUE THEN
    RAISE EXCEPTION 'not_authenticated' USING ERRCODE='42501'; END IF;
  SELECT k.code_hash INTO expected FROM smarter_private.mtt_entry_keys k WHERE k.tournament_id=p_tournament_id;
  IF NOT FOUND THEN RETURN jsonb_build_object('required',false,'admitted',true); END IF;
  IF p_code ~ '^[0-9A-F]{32}$' AND sha256(convert_to(p_code,'UTF8'))=expected THEN
    INSERT INTO smarter_private.mtt_entry_grants(tournament_id,user_id)
      VALUES(p_tournament_id,actor) ON CONFLICT DO NOTHING;
  END IF;
  RETURN jsonb_build_object('required',true,'admitted',EXISTS(
    SELECT 1 FROM smarter_private.mtt_entry_grants g WHERE g.tournament_id=p_tournament_id AND g.user_id=actor));
END $fn$;
REVOKE ALL ON FUNCTION public.mtt_entry_access(uuid,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.mtt_entry_access(uuid,text) TO authenticated;

CREATE FUNCTION smarter_private.require_mtt_entry_access() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $fn$
BEGIN
  IF TG_OP='UPDATE' AND OLD.user_id IS NOT DISTINCT FROM NEW.user_id
    AND OLD.tournament_id IS NOT DISTINCT FROM NEW.tournament_id THEN RETURN NEW; END IF;
  IF EXISTS (SELECT 1 FROM smarter_private.mtt_entry_keys k WHERE k.tournament_id=NEW.tournament_id)
     AND NOT EXISTS (SELECT 1 FROM smarter_private.mtt_entry_grants g WHERE g.tournament_id=NEW.tournament_id AND g.user_id=NEW.user_id)
    THEN RAISE EXCEPTION 'mtt_entry_code_required' USING ERRCODE='42501'; END IF;
  RETURN NEW;
END $fn$;
REVOKE ALL ON FUNCTION smarter_private.require_mtt_entry_access() FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION smarter_private.guard_mtt_entry_destination() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $fn$
BEGIN
  IF (NEW.satellite_target_id IS NOT NULL OR NEW.satellite_target IS NOT NULL)
    AND EXISTS(SELECT 1 FROM smarter_private.mtt_entry_keys k WHERE k.tournament_id IN (NEW.satellite_target_id,NEW.satellite_target))
    THEN RAISE EXCEPTION 'private_mtt_cannot_receive_satellites' USING ERRCODE='22023'; END IF;
  IF TG_OP='UPDATE' AND NEW.is_private IS NOT TRUE AND OLD.is_private IS TRUE
    AND EXISTS(SELECT 1 FROM smarter_private.mtt_entry_keys k WHERE k.tournament_id=NEW.id)
    THEN RAISE EXCEPTION 'private_mtt_visibility_locked' USING ERRCODE='42501'; END IF;
  RETURN NEW;
END $fn$;
REVOKE ALL ON FUNCTION smarter_private.guard_mtt_entry_destination() FROM PUBLIC,anon,authenticated,service_role;
INSERT INTO public.ca_declared_money_triggers(table_name,trigger_name,note) VALUES
 ('tournament_players','require_mtt_entry_access','Refusal only for entrants without an event-scoped code grant on a new protected private MTT. No writes to entries or money.'),
 ('tournaments','guard_mtt_entry_destination','Refuse satellite seats into password-protected private events or removal of their private designation. No economic mutations.');
CREATE TRIGGER guard_mtt_entry_destination BEFORE INSERT OR UPDATE OF satellite_target_id,satellite_target,is_private ON public.tournaments
FOR EACH ROW EXECUTE FUNCTION smarter_private.guard_mtt_entry_destination();
CREATE TRIGGER require_mtt_entry_access BEFORE INSERT OR UPDATE OF user_id,tournament_id ON public.tournament_players
FOR EACH ROW EXECUTE FUNCTION smarter_private.require_mtt_entry_access();
-- @probe-for: public.create_private_mtt_request
DO $probe$
BEGIN
  BEGIN
    PERFORM public.create_private_mtt_request(gen_random_uuid(),'{}'::jsonb,gen_random_uuid(),gen_random_uuid());
    RAISE EXCEPTION 'unauthenticated operation accepted';
  EXCEPTION WHEN insufficient_privilege THEN
    IF SQLERRM <> 'private_mtt_invalid_request' THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
-- @probe-for: public.mtt_entry_access
DO $probe$
BEGIN
  BEGIN
    PERFORM public.mtt_entry_access(gen_random_uuid(),NULL);
    RAISE EXCEPTION 'unauthenticated operation accepted';
  EXCEPTION WHEN insufficient_privilege THEN
    IF SQLERRM <> 'not_authenticated' THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
COMMIT;
