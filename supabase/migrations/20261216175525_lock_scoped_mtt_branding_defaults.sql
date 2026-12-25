-- @live-proof: (SELECT relrowsecurity FROM pg_class WHERE oid='smarter_private.mtt_branding_policies'::regclass) AND NOT has_table_privilege('authenticated','smarter_private.mtt_branding_policies','SELECT') AND has_function_privilege('authenticated','public.mtt_branding_policy(uuid,uuid,jsonb)','EXECUTE') AND NOT has_function_privilege('anon','public.mtt_branding_policy(uuid,uuid,jsonb)','EXECUTE')
-- @live-proof: (SELECT count(*)=1 FROM pg_trigger WHERE tgrelid='smarter_private.mtt_designs'::regclass AND tgname='mtt_design_policy' AND tgenabled='O') AND (SELECT count(*)=2 FROM pg_proc WHERE oid IN ('smarter_private.mtt_artwork_write()'::regprocedure,'smarter_private.mtt_schedule_artwork_write()'::regprocedure) AND position('smarter_private.enforce_mtt_branding' in prosrc)>0)
-- Only additional restrictions. Neither editor selection nor default inheritance
-- gives a user schedule management privileges or access to a money operation.
BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '5s';
CREATE TABLE smarter_private.mtt_branding_policies (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 club_id uuid NOT NULL, union_id uuid, actor_id uuid NOT NULL,
 changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 previous jsonb NOT NULL, locked boolean NOT NULL,
 -- NULL retains the existing authority. An empty array restricts to the owner.
 editors uuid[], default_version bigint NOT NULL
);
CREATE INDEX mtt_branding_policy_scope ON smarter_private.mtt_branding_policies(club_id,union_id,id DESC);
ALTER TABLE smarter_private.mtt_branding_policies ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON smarter_private.mtt_branding_policies FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION smarter_private.mtt_branding_owner(p_club uuid,p_union uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $fn$
 SELECT CASE WHEN p_union IS NULL THEN (SELECT c.owner_id FROM public.clubs c WHERE c.id=p_club)
   ELSE (SELECT u.owner_id FROM public.unions u WHERE u.id=p_union) END
$fn$;
REVOKE ALL ON FUNCTION smarter_private.mtt_branding_owner(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.mtt_branding_policy(p_club uuid,p_union uuid,p_change jsonb DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE
 actor uuid := auth.uid();
 proprietor uuid;
 state smarter_private.mtt_branding_policies%ROWTYPE;
 roster jsonb := '[]';
 selected uuid[];
 locked_next boolean;
 default_id bigint;
 has_default boolean;
 audit jsonb := '[]';
BEGIN
 IF actor IS NULL OR NOT COALESCE(public.fn_caller_session_is_live(),false) THEN
   RAISE EXCEPTION 'not_authenticated' USING ERRCODE='42501';
 END IF;
 IF p_club IS NULL OR NOT COALESCE(public.fn_can_manage_tournament_schedule(p_union,p_club,actor),false)
   OR (p_union IS NOT NULL AND NOT CASE WHEN p_union=p_club THEN
     EXISTS(SELECT 1 FROM public.clubs c WHERE c.id=p_club AND c.union_id=p_union AND c.is_union IS TRUE)
   ELSE EXISTS(SELECT 1 FROM public.union_clubs m WHERE m.union_id=p_union AND m.club_id=p_club) END)
 THEN RAISE EXCEPTION 'not_authorised' USING ERRCODE='42501'; END IF;
 IF p_change IS NOT NULL THEN
   PERFORM pg_advisory_xact_lock(hashtextextended('mtt-brand:'||p_club::text||':'||COALESCE(p_union::text,''),0));
   IF p_union IS NULL THEN
     SELECT c.owner_id INTO proprietor FROM public.clubs c WHERE c.id=p_club FOR SHARE;
   ELSE
     SELECT u.owner_id INTO proprietor FROM public.unions u WHERE u.id=p_union FOR SHARE;
   END IF;
   IF actor IS DISTINCT FROM proprietor THEN RAISE EXCEPTION 'owner_only' USING ERRCODE='42501'; END IF;
 ELSE
   proprietor := smarter_private.mtt_branding_owner(p_club,p_union);
 END IF;
 SELECT * INTO state FROM smarter_private.mtt_branding_policies b
   WHERE b.club_id=p_club AND b.union_id IS NOT DISTINCT FROM p_union ORDER BY b.id DESC LIMIT 1;
 SELECT COALESCE(max(c.id),0) INTO default_id FROM smarter_private.mtt_artwork_changes c
   WHERE c.club_id=p_club AND c.union_id IS NOT DISTINCT FROM p_union AND c.entity='default' AND c.entity_id=p_club;
 SELECT EXISTS(SELECT 1 FROM smarter_private.mtt_designs d WHERE d.club_id=p_club
   AND d.union_id IS NOT DISTINCT FROM p_union AND d.kind='default' AND d.artwork<>'{}') INTO has_default;
 IF actor=proprietor THEN
   SELECT COALESCE(jsonb_agg(jsonb_build_object('id',m.user_id,'name',
     COALESCE(NULLIF(trim(p.display_name),''),NULLIF(trim(p.username),''),'Manager')) ORDER BY m.user_id),'[]')
   INTO roster FROM (
     SELECT cm.user_id FROM public.club_members cm WHERE p_union IS NULL AND cm.club_id=p_club
       AND cm.role IN ('owner','co_owner','admin') AND cm.status='active'
     UNION
     SELECT ua.user_id FROM public.union_admins ua WHERE ua.union_id=p_union
   ) m LEFT JOIN public.profiles p ON p.id=m.user_id
   WHERE m.user_id<>proprietor AND public.fn_can_manage_tournament_schedule(p_union,p_club,m.user_id);
 END IF;
 IF p_change IS NOT NULL THEN
   IF p_change->>'version' IS DISTINCT FROM COALESCE(state.id,0)::text OR
      p_change->>'defaultVersion' IS DISTINCT FROM default_id::text THEN
     RAISE EXCEPTION 'branding_policy_stale';
   END IF;
   IF jsonb_typeof(p_change->'locked') IS DISTINCT FROM 'boolean'
      OR COALESCE(jsonb_typeof(p_change->'editors'),'') NOT IN ('array','null')
      OR (p_change->>'locked'='true' AND NOT has_default) THEN
     RAISE EXCEPTION 'invalid_branding_policy' USING ERRCODE='22023';
   END IF;
   locked_next := (p_change->>'locked')::boolean;
   IF jsonb_typeof(p_change->'editors')='array' THEN
     IF jsonb_array_length(p_change->'editors')>jsonb_array_length(roster)
       OR EXISTS(SELECT 1 FROM jsonb_array_elements(p_change->'editors') e
           WHERE jsonb_typeof(e)<>'string' OR NOT roster @> jsonb_build_array(jsonb_build_object('id',e))) THEN
       RAISE EXCEPTION 'invalid_branding_editor' USING ERRCODE='22023';
     END IF;
     SELECT ARRAY(SELECT DISTINCT e::uuid FROM jsonb_array_elements_text(p_change->'editors') e ORDER BY 1) INTO selected;
   END IF;
   INSERT INTO smarter_private.mtt_branding_policies(club_id,union_id,actor_id,previous,locked,editors,default_version)
   VALUES(p_club,p_union,actor,jsonb_build_object('locked',COALESCE(state.locked,false),'editors',state.editors),
     locked_next,selected,default_id) RETURNING * INTO state;
 END IF;
 IF actor=proprietor THEN
   SELECT COALESCE(jsonb_agg(jsonb_build_object('actorId',h.actor_id,'at',h.changed_at,'previous',h.previous,
      'locked',h.locked,'editors',h.editors,'defaultVersion',h.default_version::text) ORDER BY h.id DESC),'[]')
   INTO audit FROM (SELECT * FROM smarter_private.mtt_branding_policies b
     WHERE b.club_id=p_club AND b.union_id IS NOT DISTINCT FROM p_union ORDER BY b.id DESC LIMIT 20) h;
 END IF;
 RETURN jsonb_build_object('version',COALESCE(state.id,0)::text,'defaultVersion',default_id::text,
   'owner',COALESCE(actor=proprietor,false),'locked',COALESCE(state.locked,false),'hasDefault',has_default,
   'canEdit',COALESCE(actor=proprietor,false) OR state.editors IS NULL OR actor=ANY(state.editors),
   'editors',CASE WHEN actor=proprietor THEN state.editors END,'staff',roster,'history',audit);
END $fn$;
REVOKE ALL ON FUNCTION public.mtt_branding_policy(uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.mtt_branding_policy(uuid,uuid,jsonb) TO authenticated;
-- @probe-for: public.mtt_branding_policy
DO $probe$
BEGIN
 BEGIN
   PERFORM public.mtt_branding_policy(gen_random_uuid(),NULL,NULL);
   RAISE EXCEPTION 'anonymous policy read accepted';
 EXCEPTION WHEN insufficient_privilege THEN IF SQLERRM<>'not_authenticated' THEN RAISE; END IF;
 END;
 RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- Share-lock the scoped policy for the full artwork transaction. A simultaneous
-- lock or editor change cannot slip between validation and the audit receipt.
CREATE FUNCTION smarter_private.enforce_mtt_branding(p_club uuid,p_union uuid,p_kind text,p_art jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE
 state smarter_private.mtt_branding_policies%ROWTYPE;
 current_default jsonb;
 actor uuid := auth.uid();
BEGIN
 PERFORM pg_advisory_xact_lock_shared(hashtextextended('mtt-brand:'||p_club::text||':'||COALESCE(p_union::text,''),0));
 SELECT * INTO state FROM smarter_private.mtt_branding_policies b
   WHERE b.club_id=p_club AND b.union_id IS NOT DISTINCT FROM p_union ORDER BY b.id DESC LIMIT 1;
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF p_kind<>'inherit' AND state.editors IS NOT NULL AND
    (actor IS NULL OR (actor IS DISTINCT FROM smarter_private.mtt_branding_owner(p_club,p_union)
      AND (NOT actor=ANY(state.editors) OR NOT COALESCE(public.fn_can_manage_tournament_schedule(p_union,p_club,actor),false)))) THEN
   RAISE EXCEPTION 'branding_editor_restricted' USING ERRCODE='42501';
 END IF;
 IF state.locked AND p_kind<>'design' THEN
   SELECT d.artwork INTO STRICT current_default FROM smarter_private.mtt_designs d
     WHERE d.club_id=p_club AND d.union_id IS NOT DISTINCT FROM p_union AND d.kind='default';
   IF p_kind='default' OR (p_kind<>'inherit' AND p_art IS DISTINCT FROM current_default) THEN
     RAISE EXCEPTION 'branding_default_locked' USING ERRCODE='42501';
   END IF;
   RETURN current_default;
 END IF;
 RETURN NULL;
END $fn$;
REVOKE ALL ON FUNCTION smarter_private.enforce_mtt_branding(uuid,uuid,text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION smarter_private.guard_mtt_design() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $fn$
BEGIN
 PERFORM smarter_private.enforce_mtt_branding(NEW.club_id,NEW.union_id,NEW.kind,NEW.artwork);
 RETURN NEW;
END $fn$;
REVOKE ALL ON FUNCTION smarter_private.guard_mtt_design() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER mtt_design_policy BEFORE INSERT OR UPDATE ON smarter_private.mtt_designs
 FOR EACH ROW EXECUTE FUNCTION smarter_private.guard_mtt_design();

CREATE OR REPLACE FUNCTION smarter_private.mtt_schedule_artwork_write() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE
  actor uuid := auth.uid();
  prior jsonb := '{}';
  art jsonb;
BEGIN
  IF TG_OP='UPDATE' THEN
    prior := COALESCE(OLD.config->'mttArtwork','{}'::jsonb);
    -- Older editors omit unknown keys. Only an explicit {} resets to auto.
    IF prior <> '{}' AND NOT COALESCE(NEW.config ? 'mttArtwork',false) THEN
      NEW.config := jsonb_set(NEW.config,'{mttArtwork}',prior);
    END IF;
  END IF;
  art := COALESCE(NEW.config->'mttArtwork','{}'::jsonb);
  IF prior = art AND art = '{}' THEN RETURN NEW; END IF;
  IF prior = art AND TG_OP='UPDATE' AND OLD.club_id IS NOT DISTINCT FROM NEW.club_id
      -- A governance detach leaves the same club artwork intact, including history.
      AND (NEW.union_id IS NULL OR OLD.union_id=NEW.union_id) THEN RETURN NEW; END IF;
  IF smarter_private.mtt_schedule_artwork_allowed(NEW.config) IS NOT TRUE THEN
    RAISE EXCEPTION 'fixed_board_artwork_locked' USING ERRCODE='42501';
  END IF;

  IF TG_OP='UPDATE' AND prior <> '{}' AND
    (OLD.club_id IS DISTINCT FROM NEW.club_id OR OLD.union_id IS DISTINCT FROM NEW.union_id) THEN
    RAISE EXCEPTION 'mtt_artwork_scope_changed' USING ERRCODE='42501';
  END IF;
  IF actor IS NULL OR NOT COALESCE(public.fn_caller_session_is_live(),false)
      OR NOT COALESCE(public.fn_can_manage_tournament_schedule(NEW.union_id,NEW.club_id,actor),false) THEN
    RAISE EXCEPTION 'not_authorised' USING ERRCODE='42501';
  END IF;
  PERFORM smarter_private.enforce_mtt_branding(NEW.club_id,NEW.union_id,'schedule',art);
  PERFORM smarter_private.check_mtt_artwork(art,NEW.club_id);
  INSERT INTO smarter_private.mtt_artwork_changes(actor_id,club_id,union_id,entity,entity_id,previous,artwork)
  VALUES(actor,NEW.club_id,NEW.union_id,TG_TABLE_NAME,NEW.id,prior,art);
  RETURN NEW;
END $fn$;

CREATE OR REPLACE FUNCTION smarter_private.mtt_artwork_write() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE
  actor uuid := auth.uid();
  prior jsonb := '{}';
  art jsonb;
  inherited boolean := false;
BEGIN
  IF TG_OP='UPDATE' THEN prior := OLD.mtt_artwork; END IF;
  -- Only automatic, newly created bookings use the locked default ahead of
  -- any retained series artwork. Existing cards remain historical snapshots.
  IF TG_OP='INSERT' AND NEW.tournament_type::text IN ('MTT','XMTT') AND NEW.mtt_artwork='{}'
     AND upper(NEW.status::text) IN ('REGISTERING','ANNOUNCED','SCHEDULED','UPCOMING') THEN
    art := smarter_private.enforce_mtt_branding(NEW.club_id,NEW.union_id,'inherit',NULL);
    IF art IS NOT NULL THEN
      NEW.mtt_artwork := art;
      inherited := true;
    END IF;
  END IF;
  IF TG_OP='INSERT' AND NEW.schedule_id IS NOT NULL AND NEW.tournament_type::text IN ('MTT','XMTT')
     AND NEW.mtt_artwork='{}' THEN
    SELECT s.config->'mttArtwork' INTO art FROM public.tournament_schedules s
      WHERE s.id=NEW.schedule_id AND s.club_id=NEW.club_id AND s.union_id IS NOT DISTINCT FROM NEW.union_id
        AND smarter_private.mtt_schedule_artwork_allowed(s.config);
    IF art IS NOT NULL THEN
      NEW.mtt_artwork := art;
      inherited := true;
    END IF;
  END IF;
  -- Snapshot defaults only at creation, never at read time or on closed history.
  IF TG_OP='INSERT' AND NEW.tournament_type::text IN ('MTT','XMTT') AND NEW.mtt_artwork='{}'
     AND upper(NEW.status::text) IN ('REGISTERING','ANNOUNCED','SCHEDULED','UPCOMING') THEN
    SELECT d.artwork INTO art FROM smarter_private.mtt_designs d
      WHERE d.club_id=NEW.club_id AND d.union_id IS NOT DISTINCT FROM NEW.union_id AND d.kind='default';
    IF art IS NOT NULL THEN
      NEW.mtt_artwork := art;
      inherited := true;
    END IF;
  END IF;
  art := NEW.mtt_artwork;
  IF prior = art AND art = '{}' THEN RETURN NEW; END IF;
  IF prior = art AND TG_OP='UPDATE' AND OLD.club_id IS NOT DISTINCT FROM NEW.club_id
      -- A governance detach leaves the same club artwork intact, including history.
      AND (NEW.union_id IS NULL OR OLD.union_id=NEW.union_id) THEN RETURN NEW; END IF;
  IF COALESCE(NEW.tournament_type::text,'') NOT IN ('MTT','XMTT') OR NEW.status IS NULL OR upper(NEW.status::text) NOT IN ('REGISTERING','ANNOUNCED','SCHEDULED','UPCOMING') THEN
    RAISE EXCEPTION 'mtt_artwork_locked' USING ERRCODE='42501';
  END IF;

  IF TG_OP='UPDATE' AND prior <> '{}' AND
    (OLD.club_id IS DISTINCT FROM NEW.club_id OR OLD.union_id IS DISTINCT FROM NEW.union_id) THEN
    RAISE EXCEPTION 'mtt_artwork_scope_changed' USING ERRCODE='42501';
  END IF;
  -- A creator may be club staff without ongoing schedule-edit privileges.
  -- Only the nested insert of this exact actor's immutable creation receipt
  -- can take that narrower route. All later edits need management authority.
  IF TG_OP='UPDATE' AND pg_trigger_depth()=2
     AND actor IS NOT NULL AND (prior='{}' OR EXISTS (
       SELECT 1 FROM smarter_private.mtt_artwork_changes c
       WHERE c.entity='tournaments' AND c.entity_id=NEW.id AND c.club_id=NEW.club_id
         AND c.union_id IS NOT DISTINCT FROM NEW.union_id AND c.previous='{}'
         AND c.artwork=prior AND c.write_xid=pg_current_xact_id()
     )) THEN
    inherited := EXISTS (
      SELECT 1 FROM smarter_private.tournament_create_receipts r
      WHERE r.tournament_id=NEW.id AND r.club_id=NEW.club_id
        AND r.actor_id=actor AND r.payload->'mttArtwork'=art
        AND public.fn_caller_session_is_live() AND public.fn_can_create_games(NEW.club_id,actor)
    );
  END IF;
  IF NOT inherited AND (actor IS NULL OR NOT COALESCE(public.fn_caller_session_is_live(),false)
      OR NOT COALESCE(public.fn_can_manage_tournament_schedule(NEW.union_id,NEW.club_id,actor),false)) THEN
    RAISE EXCEPTION 'not_authorised' USING ERRCODE='42501';
  END IF;
  IF TG_OP='UPDATE' OR NOT inherited THEN
    PERFORM smarter_private.enforce_mtt_branding(NEW.club_id,NEW.union_id,'event',art);
  END IF;
  PERFORM smarter_private.check_mtt_artwork(art,NEW.club_id);
  INSERT INTO smarter_private.mtt_artwork_changes(actor_id,club_id,union_id,entity,entity_id,previous,artwork)
  VALUES(actor,NEW.club_id,NEW.union_id,TG_TABLE_NAME,NEW.id,prior,art);
  RETURN NEW;
END $fn$;

REVOKE ALL ON FUNCTION smarter_private.mtt_schedule_artwork_write() FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION smarter_private.mtt_artwork_write() FROM PUBLIC,anon,authenticated,service_role;
-- @probe-for: smarter_private.enforce_mtt_branding
DO $probe$
BEGIN
  IF smarter_private.enforce_mtt_branding(gen_random_uuid(),NULL,'inherit','{}') IS NOT NULL THEN
    RAISE EXCEPTION 'unexpected branding without a policy';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
COMMIT;
