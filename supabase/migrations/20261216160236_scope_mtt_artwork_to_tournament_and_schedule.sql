-- @live-proof: EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid='public.tournaments'::regclass AND attname='mtt_artwork' AND atttypid='jsonb'::regtype AND attnotnull AND NOT attisdropped) AND (SELECT relrowsecurity FROM pg_class WHERE oid='smarter_private.mtt_artwork_changes'::regclass)
-- @live-proof: (SELECT count(*)=3 FROM pg_trigger WHERE tgenabled='O' AND (tgrelid,tgfoid) IN (('public.tournaments'::regclass,'smarter_private.mtt_artwork_write()'::regprocedure),('public.tournament_schedules'::regclass,'smarter_private.mtt_schedule_artwork_write()'::regprocedure),('smarter_private.tournament_create_receipts'::regclass,'smarter_private.accept_mtt_artwork()'::regprocedure)))
-- @live-proof: has_function_privilege('authenticated','public.set_mtt_artwork(uuid,jsonb,jsonb)','EXECUTE') AND has_function_privilege('authenticated','public.set_mtt_schedule_artwork(uuid,jsonb,jsonb)','EXECUTE') AND NOT has_function_privilege('anon','public.set_mtt_artwork(uuid,jsonb,jsonb)','EXECUTE') AND NOT has_function_privilege('anon','public.set_mtt_schedule_artwork(uuid,jsonb,jsonb)','EXECUTE')
-- Presentation only. No rewrite of existing rows, creator, receipt or funding code.
-- Blank artwork resolves from event data. A booking snapshots its own schedule's
-- artwork, so changing the series cannot alter past events.
BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '5s';

CREATE TABLE smarter_private.mtt_artwork_changes (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  actor_id uuid, club_id uuid NOT NULL, union_id uuid,
  entity text NOT NULL, entity_id uuid NOT NULL,
  previous jsonb NOT NULL, artwork jsonb NOT NULL
);
ALTER TABLE smarter_private.mtt_artwork_changes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON smarter_private.mtt_artwork_changes FROM PUBLIC,anon,authenticated,service_role;

ALTER TABLE public.tournaments ADD COLUMN mtt_artwork jsonb NOT NULL DEFAULT '{}'::jsonb;

CREATE FUNCTION smarter_private.check_mtt_artwork(art jsonb, club uuid)
RETURNS void LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $fn$
BEGIN
  IF club IS NULL OR jsonb_typeof(art) IS DISTINCT FROM 'object'
    OR octet_length(art::text)>1024
    OR (art ? 'imageUrl' AND art ? 'theme')
    OR art - ARRAY['theme','imageUrl','includeGuarantee'] <> '{}'
    OR (art ? 'theme' AND (jsonb_typeof(art->'theme') <> 'string'
        OR art->>'theme' !~ '^[a-zA-Z0-9_-]{1,64}$'))
    OR (art ? 'includeGuarantee' AND jsonb_typeof(art->'includeGuarantee') <> 'boolean')
    OR (art ? 'imageUrl' AND (jsonb_typeof(art->'imageUrl') <> 'string'
        OR art->>'imageUrl' !~ ('^https://kuklfnapbkmacvwxktbh[.]supabase[.]co/storage/v1/object/public/club-assets/club-cards/' ||
          club::text || '-banner-[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}[.](jpg|png|webp)$'))) THEN
    RAISE EXCEPTION 'invalid_mtt_artwork' USING ERRCODE='22023';
  END IF;
END $fn$;
REVOKE ALL ON FUNCTION smarter_private.check_mtt_artwork(jsonb,uuid) FROM PUBLIC,anon,authenticated,service_role;

-- Use separate trigger functions so OLD and NEW always have a single row type.
CREATE FUNCTION smarter_private.mtt_schedule_artwork_write() RETURNS trigger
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
  IF NEW.config->>'type'='fixed_board' OR jsonb_typeof(NEW.config->'fixedBoard')='string' THEN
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
  PERFORM smarter_private.check_mtt_artwork(art,NEW.club_id);
  INSERT INTO smarter_private.mtt_artwork_changes(actor_id,club_id,union_id,entity,entity_id,previous,artwork)
  VALUES(actor,NEW.club_id,NEW.union_id,TG_TABLE_NAME,NEW.id,prior,art);
  RETURN NEW;
END $fn$;
REVOKE ALL ON FUNCTION smarter_private.mtt_schedule_artwork_write() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER guard_mtt_schedule_artwork BEFORE INSERT OR UPDATE OF config,club_id,union_id ON public.tournament_schedules
FOR EACH ROW EXECUTE FUNCTION smarter_private.mtt_schedule_artwork_write();

CREATE FUNCTION smarter_private.mtt_artwork_write() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE
  actor uuid := auth.uid();
  prior jsonb := '{}';
  art jsonb;
  inherited boolean := false;
BEGIN
  IF TG_OP='UPDATE' THEN prior := OLD.mtt_artwork; END IF;
  IF TG_OP='INSERT' AND NEW.schedule_id IS NOT NULL AND NEW.tournament_type::text IN ('MTT','XMTT')
     AND NEW.mtt_artwork='{}' THEN
    SELECT s.config->'mttArtwork' INTO art FROM public.tournament_schedules s
      WHERE s.id=NEW.schedule_id AND s.club_id=NEW.club_id AND s.union_id IS NOT DISTINCT FROM NEW.union_id;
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
     AND prior='{}' AND actor IS NOT NULL THEN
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
  PERFORM smarter_private.check_mtt_artwork(art,NEW.club_id);
  INSERT INTO smarter_private.mtt_artwork_changes(actor_id,club_id,union_id,entity,entity_id,previous,artwork)
  VALUES(actor,NEW.club_id,NEW.union_id,TG_TABLE_NAME,NEW.id,prior,art);
  RETURN NEW;
END $fn$;
REVOKE ALL ON FUNCTION smarter_private.mtt_artwork_write() FROM PUBLIC,anon,authenticated,service_role;
INSERT INTO public.ca_declared_money_triggers (table_name,trigger_name,note)
VALUES ('tournaments','guard_mtt_artwork',
        'Snapshots and validates scoped MTT presentation artwork and records private audit history. No changes to registration, funding, fees or payouts.');
CREATE TRIGGER guard_mtt_artwork BEFORE INSERT OR UPDATE OF mtt_artwork,club_id,union_id ON public.tournaments
FOR EACH ROW EXECUTE FUNCTION smarter_private.mtt_artwork_write();

-- Applies only once, after an accepted, authenticated request. Replaying an
-- existing receipt does not overwrite later edits.
CREATE FUNCTION smarter_private.accept_mtt_artwork() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
BEGIN
  UPDATE public.tournaments SET mtt_artwork=NEW.payload->'mttArtwork'
    WHERE id=NEW.tournament_id AND club_id=NEW.club_id AND tournament_type::text IN ('MTT','XMTT');
  IF NOT FOUND THEN RAISE EXCEPTION 'invalid_mtt_artwork_scope'; END IF;
  RETURN NEW;
END $fn$;
REVOKE ALL ON FUNCTION smarter_private.accept_mtt_artwork() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER accept_mtt_artwork AFTER INSERT ON smarter_private.tournament_create_receipts
FOR EACH ROW WHEN (NEW.payload ? 'mttArtwork' AND NEW.payload->'mttArtwork' <> '{}'::jsonb)
EXECUTE FUNCTION smarter_private.accept_mtt_artwork();

CREATE FUNCTION public.set_mtt_artwork(p_tournament_id uuid,p_artwork jsonb,p_expected jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE saved jsonb;
BEGIN
  IF auth.uid() IS NULL OR NOT COALESCE(public.fn_caller_session_is_live(),false) THEN
    RAISE EXCEPTION 'not_authenticated' USING ERRCODE='42501';
  END IF;
  UPDATE public.tournaments SET mtt_artwork=p_artwork
  WHERE id=p_tournament_id AND tournament_type::text IN ('MTT','XMTT') AND mtt_artwork=p_expected
    AND upper(status::text) IN ('REGISTERING','ANNOUNCED','SCHEDULED','UPCOMING')
    AND public.fn_can_manage_tournament_schedule(union_id,club_id,auth.uid())
  RETURNING mtt_artwork INTO saved;
  IF NOT FOUND THEN RAISE EXCEPTION 'mtt_artwork_stale_or_unavailable'; END IF;
  RETURN saved;
END $fn$;
REVOKE ALL ON FUNCTION public.set_mtt_artwork(uuid,jsonb,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.set_mtt_artwork(uuid,jsonb,jsonb) TO authenticated;

CREATE FUNCTION public.set_mtt_schedule_artwork(p_schedule_id uuid,p_artwork jsonb,p_expected jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $fn$
DECLARE saved jsonb;
BEGIN
  IF auth.uid() IS NULL OR NOT COALESCE(public.fn_caller_session_is_live(),false) THEN
    RAISE EXCEPTION 'not_authenticated' USING ERRCODE='42501';
  END IF;
  IF p_artwork IS NULL THEN RAISE EXCEPTION 'invalid_mtt_artwork'; END IF;
  UPDATE public.tournament_schedules SET config=jsonb_set(config,'{mttArtwork}',p_artwork)
  WHERE id=p_schedule_id AND COALESCE(config->'mttArtwork','{}'::jsonb)=p_expected
    AND jsonb_typeof(config)='object' AND config->>'type' IS DISTINCT FROM 'fixed_board'
    AND jsonb_typeof(config->'fixedBoard') IS DISTINCT FROM 'string'
    AND public.fn_can_manage_tournament_schedule(union_id,club_id,auth.uid())
  RETURNING config->'mttArtwork' INTO saved;
  IF NOT FOUND THEN RAISE EXCEPTION 'mtt_artwork_stale_or_unavailable'; END IF;
  RETURN saved;
END $fn$;
REVOKE ALL ON FUNCTION public.set_mtt_schedule_artwork(uuid,jsonb,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.set_mtt_schedule_artwork(uuid,jsonb,jsonb) TO authenticated;
-- Installation runs without a player identity. Require an explicit rejection
-- of the write before either definer can use elevated privileges.
-- @probe-for: public.set_mtt_artwork
DO $probe$
BEGIN
  BEGIN
    PERFORM public.set_mtt_artwork(gen_random_uuid(),'{"theme":"nightly"}'::jsonb,'{}'::jsonb);
    RAISE EXCEPTION 'unauthenticated artwork edit accepted';
  EXCEPTION WHEN insufficient_privilege THEN
    IF SQLERRM <> 'not_authenticated' THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
-- @probe-for: public.set_mtt_schedule_artwork
DO $probe$
BEGIN
  BEGIN
    PERFORM public.set_mtt_schedule_artwork(gen_random_uuid(),'{"theme":"nightly"}'::jsonb,'{}'::jsonb);
    RAISE EXCEPTION 'unauthenticated artwork edit accepted';
  EXCEPTION WHEN insufficient_privilege THEN
    IF SQLERRM <> 'not_authenticated' THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
COMMIT;
