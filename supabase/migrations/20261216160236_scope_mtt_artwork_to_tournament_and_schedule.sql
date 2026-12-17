-- @live-proof: (SELECT count(*)=3 FROM pg_trigger WHERE tgenabled='O' AND (tgrelid,tgfoid) IN (('public.tournaments'::regclass,'smarter_private.mtt_artwork_write()'::regprocedure),('public.tournament_schedules'::regclass,'smarter_private.mtt_schedule_artwork_write()'::regprocedure),('smarter_private.tournament_create_receipts'::regclass,'smarter_private.accept_mtt_artwork()'::regprocedure)))
-- @live-proof: has_function_privilege('authenticated','public.set_mtt_artwork(uuid,jsonb,jsonb)','EXECUTE') AND has_function_privilege('authenticated','public.set_mtt_schedule_artwork(uuid,jsonb,jsonb)','EXECUTE') AND NOT has_function_privilege('anon','public.set_mtt_artwork(uuid,jsonb,jsonb)','EXECUTE') AND NOT has_function_privilege('anon','public.set_mtt_schedule_artwork(uuid,jsonb,jsonb)','EXECUTE')
-- @live-proof: (SELECT relrowsecurity FROM pg_class WHERE oid='smarter_private.mtt_designs'::regclass) AND has_function_privilege('authenticated','public.manage_mtt_branding(uuid,uuid,jsonb)','EXECUTE') AND NOT has_function_privilege('anon','public.manage_mtt_branding(uuid,uuid,jsonb)','EXECUTE')
-- @live-proof: EXISTS (SELECT 1 FROM pg_catalog.pg_attribute WHERE attrelid='public.tournaments'::regclass AND attname='mtt_artwork' AND atttypid='jsonb'::regtype AND attnotnull AND NOT attisdropped)
-- @live-proof: (SELECT relrowsecurity FROM pg_catalog.pg_class WHERE oid='smarter_private.mtt_artwork_changes'::regclass) AND NOT has_table_privilege('authenticated','smarter_private.mtt_artwork_changes','SELECT')
-- @live-proof: (SELECT count(*)=3 FROM pg_catalog.pg_trigger WHERE tgenabled IN ('O','A') AND (tgrelid,tgname) IN (('public.tournaments'::regclass,'guard_mtt_artwork'),('public.tournament_schedules'::regclass,'guard_mtt_schedule_artwork'),('smarter_private.tournament_create_receipts'::regclass,'accept_mtt_artwork')))
-- @live-proof: (SELECT count(*)=2 FROM pg_catalog.pg_proc WHERE oid IN ('public.set_mtt_artwork(uuid,jsonb,jsonb)'::regprocedure,'public.set_mtt_schedule_artwork(uuid,jsonb,jsonb)'::regprocedure) AND prosecdef AND has_function_privilege('authenticated',oid,'EXECUTE') AND NOT has_function_privilege('anon',oid,'EXECUTE'))
-- Presentation only. No rewrite of existing rows, creator, receipt or funding code.
-- Blank artwork resolves from event data. A booking snapshots its own schedule's
-- artwork, so changing the series cannot alter past events.
BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '5s';

CREATE TABLE smarter_private.mtt_artwork_changes (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  -- xmin may be a subtransaction. Only the creating transaction may override a default via receipt.
  write_xid xid8 NOT NULL DEFAULT pg_current_xact_id(),
  actor_id uuid, club_id uuid NOT NULL, union_id uuid,
  entity text NOT NULL, entity_id uuid NOT NULL,
  previous jsonb NOT NULL, artwork jsonb NOT NULL
);
ALTER TABLE smarter_private.mtt_artwork_changes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON smarter_private.mtt_artwork_changes FROM PUBLIC,anon,authenticated,service_role;

CREATE INDEX mtt_artwork_scope_history ON smarter_private.mtt_artwork_changes(club_id,union_id,entity,entity_id,id DESC);
CREATE TABLE smarter_private.mtt_designs (
  club_id uuid NOT NULL, union_id uuid, kind text NOT NULL CHECK(kind IN ('design','default')),
  id uuid NOT NULL, name text NOT NULL, artwork jsonb NOT NULL,
  UNIQUE NULLS NOT DISTINCT(club_id,union_id,kind,id)
);
CREATE UNIQUE INDEX mtt_design_names ON smarter_private.mtt_designs(club_id,union_id,kind,lower(name)) NULLS NOT DISTINCT;
ALTER TABLE smarter_private.mtt_designs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON smarter_private.mtt_designs FROM PUBLIC,anon,authenticated,service_role;

ALTER TABLE public.tournaments ADD COLUMN mtt_artwork jsonb NOT NULL DEFAULT '{}'::jsonb;

CREATE FUNCTION smarter_private.check_mtt_artwork(art jsonb, club uuid)
RETURNS void LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $fn$
BEGIN
  IF club IS NULL OR jsonb_typeof(art) IS DISTINCT FROM 'object'
    OR octet_length(art::text)>2048
    OR (art ? 'imageUrl' AND art ? 'theme')
    OR art - ARRAY['theme','imageUrl','includeGuarantee','accent','frame','light','motion','typeface','focal',
       'scale','logoUrl','sponsorUrl','rotation','feature'] <> '{}'
    OR (art ? 'accent' AND COALESCE(art->>'accent','') NOT IN
        ('ice','royal','steel','emerald','bronze','violet','navy','ruby','ocean','pearl','gold','midnight'))
    OR (art ? 'rotation' AND COALESCE(art->>'rotation','') NOT IN ('fixed','day','season','rotate'))
    OR EXISTS (SELECT 1 FROM (VALUES ('frame',1,20),('light',1,25),('motion',0,30),('typeface',1,15),
        ('focal',0,100),('scale',80,110),('feature',1,100)) AS bounds(k,lo,hi)
        WHERE art ? k AND CASE WHEN jsonb_typeof(art->k)='number' AND art->>k ~ '^[0-9]{1,3}$'
          THEN (art->>k)::integer NOT BETWEEN lo AND hi ELSE true END)
    OR (art ? 'theme' AND (jsonb_typeof(art->'theme') <> 'string'
        OR art->>'theme' !~ '^[a-zA-Z0-9_-]{1,64}$'))
    OR (art ? 'includeGuarantee' AND jsonb_typeof(art->'includeGuarantee') <> 'boolean')
    OR EXISTS (SELECT 1 FROM (VALUES ('imageUrl'),('logoUrl'),('sponsorUrl')) AS images(k)
        WHERE art ? k AND (jsonb_typeof(art->k) <> 'string' OR art->>k !~ ('^https://kuklfnapbkmacvwxktbh[.]supabase[.]co/storage/v1/object/public/club-assets/club-cards/' ||
          club::text || '-banner-[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}[.](jpg|png|webp)$'))) THEN
    RAISE EXCEPTION 'invalid_mtt_artwork' USING ERRCODE='22023';
  END IF;
END $fn$;
REVOKE ALL ON FUNCTION smarter_private.check_mtt_artwork(jsonb,uuid) FROM PUBLIC,anon,authenticated,service_role;

-- Match MTT_TYPES in server/src/tournament/tournamentEntryCapacity.ts. Schedule
-- types describe the format, while the spawner writes MTT for a satellite booking.
CREATE FUNCTION smarter_private.mtt_schedule_artwork_allowed(cfg jsonb)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = pg_catalog,pg_temp AS $fn$
  SELECT jsonb_typeof(cfg)='object' AND NOT (cfg ? 'fixedBoard')
    AND lower(btrim(COALESCE(cfg->>'type','mtt'))) IN (
      'mtt','xmtt','satellite','freezeout','bounty','progressive','progressive_bounty',
      'pko','mystery','mystery_bounty','rebuy','reentry','mtt_freezeout','mtt_free_buy','mtt_rebuy','mtt_reentry'
    )
$fn$;
REVOKE ALL ON FUNCTION smarter_private.mtt_schedule_artwork_allowed(jsonb) FROM PUBLIC,anon,authenticated,service_role;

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
    AND smarter_private.mtt_schedule_artwork_allowed(config)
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
-- Designs are private metadata. Public club banner URLs never confer library access.
CREATE FUNCTION public.manage_mtt_branding(p_club uuid,p_union uuid,p_request jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog,pg_temp AS $fn$
DECLARE
  actor uuid := auth.uid();
  command text := p_request->>'action';
  target jsonb;
  entry_id uuid;
  category text;
  label text;
  saved jsonb;
  art jsonb := p_request->'art';
  latest text;
  changed integer := 0;
  health jsonb;
BEGIN
  IF actor IS NULL OR NOT COALESCE(public.fn_caller_session_is_live(),false) THEN
    RAISE EXCEPTION 'not_authenticated' USING ERRCODE='42501';
  END IF;
  IF p_club IS NULL OR NOT COALESCE(public.fn_can_manage_tournament_schedule(p_union,p_club,actor),false)
     OR (p_union IS NOT NULL AND NOT CASE WHEN p_club=p_union THEN
       -- A union home hosts directly, without a self-membership row.
       EXISTS (SELECT 1 FROM public.clubs c WHERE c.id=p_club AND c.union_id=p_union AND c.is_union IS TRUE)
     ELSE
       EXISTS (SELECT 1 FROM public.union_clubs uc WHERE uc.club_id=p_club AND uc.union_id=p_union)
     END) THEN
    RAISE EXCEPTION 'not_authorised' USING ERRCODE='42501';
  END IF;
  IF command='load' THEN
    -- Aggregate existing linked alerts only. Never expose alert payloads or run
    -- settlement/reconciliation from a presentation request. Non-staff get null.
    IF public.fn_is_platform_admin() IS TRUE THEN
      -- Some detectors publish only a sample of affected games. Match each
      -- reference to the authoritative event before counting the alert once.
      -- Never use the alert's global totals or a submitted club as scope.
      WITH candidates AS (
        SELECT a.id,a.source,a.context,
          CASE
            WHEN a.source='fn_uncollected_entry_check' THEN a.context->'worst'
            WHEN a.source='fn_tournament_rake_settlement_check' THEN a.context->'sample_games'
            WHEN a.source IN ('FeeReconciler.double_paid_obligation','FeeReconciler.prize_disbursement')
              THEN a.context->'rows'
          END AS sample_rows
        FROM public.financial_alerts a
        WHERE NOT a.resolved AND (a.context ? 'tournament_id' OR a.source IN (
          'fn_uncollected_entry_check','fn_tournament_rake_settlement_check',
          'FeeReconciler.double_paid_obligation','FeeReconciler.prize_disbursement',
          'FeeReconciler.queue_failed','FeeReconciler.exhausted','FeeReconciler.satellite_conservation'))
          -- Escrow has a durable incident and an optional alert mirror.
          AND a.source NOT IN ('drift_incident:fn_ca_escrow_balance_drift',
                               'drift_incident:fn_ca_escrow_vs_counter_check')
      ), linked AS (
        SELECT DISTINCT a.id,a.source
        FROM candidates a
        CROSS JOIN LATERAL (
          SELECT CASE
            WHEN a.source IN ('FeeReconciler.queue_failed','FeeReconciler.exhausted')
              THEN COALESCE(a.context->>'tournamentId',a.context->>'tournament_id')
            WHEN a.source='FeeReconciler.satellite_conservation'
              THEN COALESCE(a.context->>'satellite_id',a.context->>'tournament_id')
            ELSE a.context->>'tournament_id'
          END AS ref
          UNION ALL
          SELECT CASE WHEN a.source='fn_tournament_rake_settlement_check'
            THEN r.value #>> '{}' ELSE r.value->>'tournament_id' END
          FROM jsonb_array_elements(CASE WHEN jsonb_typeof(a.sample_rows)='array'
            THEN a.sample_rows ELSE '[]'::jsonb END) r
        ) refs
        JOIN public.tournaments t ON t.id=CASE
          WHEN refs.ref ~* '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$' THEN refs.ref::uuid END
        WHERE t.club_id=p_club AND t.union_id IS NOT DISTINCT FROM p_union
          AND t.tournament_type::text IN ('MTT','XMTT')
      )
      SELECT jsonb_build_object('asOf',statement_timestamp(),
        'openTournamentAlerts',count(*),
        'entryAlerts',count(*) FILTER(WHERE a.source ~* '(registration|register|(^|[._:])entry([._:]|$))'),
        'overlayAlerts',count(*) FILTER(WHERE a.source LIKE 'HorseOverlayGuard.%'),
        'payoutAlerts',count(*) FILTER(WHERE a.source IN ('fn_tournament_payout_reconcile',
          'Tournament.guarantee_not_met','FeeReconciler.double_paid_obligation',
          'FeeReconciler.prize_disbursement','FeeReconciler.satellite_conservation')),
        'feeAlerts',count(*) FILTER(WHERE a.source IN ('fn_tournament_rake_settlement_check',
          'FeeReconciler.queue_failed','FeeReconciler.exhausted')),
        'conservationAlerts',count(*) FILTER(WHERE a.source='fn_tournament_money_conservation'),
        'escrowIncidents',(
          SELECT count(*) FROM public.ca_drift_incidents i
          JOIN public.tournaments t ON t.id=i.tournament_id
          WHERE i.status<>'resolved' AND i.source IN ('fn_ca_escrow_vs_counter_check','fn_ca_escrow_balance_drift')
            AND i.entity_type='tournament' AND i.entity_id=t.id
            AND (i.club_id IS NULL OR i.club_id=t.club_id)
            AND (i.union_id IS NULL OR i.union_id=t.union_id)
            AND t.club_id=p_club AND t.union_id IS NOT DISTINCT FROM p_union
            AND t.tournament_type::text IN ('MTT','XMTT')),
        'missedScheduleAlerts',(
          SELECT count(*) FROM public.financial_alerts f
          JOIN public.tournament_schedules s ON s.id=CASE
            WHEN f.context->>'schedule_id' ~* '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$'
              THEN (f.context->>'schedule_id')::uuid END
          WHERE NOT f.resolved AND f.source='ScheduledTournaments.occurrence_not_created'
            AND s.club_id=p_club AND s.union_id IS NOT DISTINCT FROM p_union
            AND smarter_private.mtt_schedule_artwork_allowed(s.config)))
      INTO health FROM linked a;
    END IF;
    RETURN (
      WITH items(kind,id,name,artwork,schedule_id,start_time,facts) AS (
        SELECT 'event',t.id,t.name,t.mtt_artwork,t.schedule_id,t.start_time,
          jsonb_build_object('guaranteedPrize',t.guaranteed_prize,'buyInAmount',t.buy_in_amount,
            'buyInFee',t.buy_in_fee,'gameType',t.game_type,
            -- Never disclose a different scope's target identity or its state.
            'satelliteLink',CASE WHEN t.satellite_target_id IS NOT NULL OR t.satellite_target IS NOT NULL
                OR lower(t.variant::text)='satellite' OR t.format_contract::text='seat-first-satellite-v1' THEN
              CASE WHEN t.satellite_target_id IS NOT NULL AND t.satellite_target IS NOT NULL
                  AND t.satellite_target_id<>t.satellite_target THEN 'conflict'
              WHEN EXISTS(SELECT 1 FROM public.tournaments dest WHERE dest.id=COALESCE(t.satellite_target_id,t.satellite_target)
                AND dest.id<>t.id AND dest.club_id=p_club AND dest.union_id IS NOT DISTINCT FROM p_union
                AND upper(dest.status::text) NOT IN ('CANCELLED','CANCELED','ABORTED','COMPLETED','COMPLETING')
                AND dest.start_time>t.start_time) THEN 'linked'
              ELSE 'review' END END,
            'isPrivate',t.is_private,'status',t.status,'active',true)
        FROM public.tournaments t
        WHERE t.club_id=p_club AND t.union_id IS NOT DISTINCT FROM p_union
          AND t.tournament_type::text IN ('MTT','XMTT')
          AND upper(t.status::text) IN ('REGISTERING','ANNOUNCED','SCHEDULED','UPCOMING')
        UNION ALL
        SELECT 'schedule',s.id,s.name,COALESCE(s.config->'mttArtwork','{}'),NULL,NULL,
          jsonb_build_object('daysOfWeek',s.days_of_week,'wallTimes',s.start_times_utc,
            'timeZone',COALESCE(s.time_zone,'UTC'),'intervalMinutes',s.interval_minutes,
            'active',s.active,'status','SCHEDULED','gameType',s.config->>'gameVariant',
            -- Do not estimate fee policy from a schedule. Only materialized events carry the fee.
            'buyInFee',NULL,
            'guaranteedPrize',CASE WHEN COALESCE(s.config->>'guaranteedPrize',s.config->>'guarantee') ~ '^[0-9]{1,14}([.][0-9]{1,2})?$'
              THEN COALESCE(s.config->>'guaranteedPrize',s.config->>'guarantee')::numeric END,
            'buyInAmount',CASE WHEN s.config->>'buyIn' ~ '^[0-9]{1,14}([.][0-9]{1,2})?$'
              THEN (s.config->>'buyIn')::numeric END)
        FROM public.tournament_schedules s
        WHERE s.club_id=p_club AND s.union_id IS NOT DISTINCT FROM p_union AND s.active
          AND smarter_private.mtt_schedule_artwork_allowed(s.config)
        UNION ALL
        SELECT 'design',d.id,d.name,d.artwork,NULL,NULL,'{}'::jsonb FROM smarter_private.mtt_designs d
        WHERE d.club_id=p_club AND d.union_id IS NOT DISTINCT FROM p_union AND d.kind='design'
        UNION ALL
        SELECT 'default',p_club,'Default',COALESCE((
          SELECT d.artwork FROM smarter_private.mtt_designs d
          WHERE d.club_id=p_club AND d.union_id IS NOT DISTINCT FROM p_union AND d.kind='default'
        ),'{}'),NULL,NULL,'{}'::jsonb
      ), revisions AS (
        SELECT c.*,CASE c.entity WHEN 'tournaments' THEN 'event' WHEN 'tournament_schedules' THEN 'schedule'
          ELSE c.entity END AS kind
        FROM smarter_private.mtt_artwork_changes c
        WHERE c.club_id=p_club AND c.union_id IS NOT DISTINCT FROM p_union
      )
      SELECT jsonb_build_object(
        'health',health,
        'items',(SELECT jsonb_agg(i.facts || jsonb_build_object('kind',i.kind,'id',i.id,'name',i.name,'art',i.artwork,
          'scheduleId',i.schedule_id,'startTime',i.start_time,
          'version',COALESCE(rev.latest,'0')) ORDER BY i.start_time,i.name,i.id)
          FROM items i LEFT JOIN (
            SELECT kind,entity_id,max(id)::text AS latest FROM revisions GROUP BY kind,entity_id
          ) rev ON rev.kind=i.kind AND rev.entity_id=i.id),
        'history',COALESCE((SELECT jsonb_agg(jsonb_build_object('kind',h.kind,'id',h.entity_id,'actorId',h.actor_id,
          'art',h.artwork,'previous',h.previous,'changedAt',h.changed_at,'version',h.id::text) ORDER BY h.id DESC)
          FROM (SELECT * FROM revisions ORDER BY id DESC LIMIT 200) h),'[]')
      )
    );
  END IF;
  PERFORM smarter_private.check_mtt_artwork(art,p_club);
  IF command='save' THEN
    category := p_request->>'kind';
    entry_id := (p_request->>'id')::uuid;
    label := btrim(p_request->>'name');
    IF category IS NULL OR category NOT IN ('default','design') OR entry_id IS NULL
      OR label IS NULL OR length(label) NOT BETWEEN 1 AND 80 OR label ~ '[[:cntrl:]]'
      OR (category='default' AND (entry_id<>p_club OR label<>'Default')) THEN
      RAISE EXCEPTION 'invalid_design' USING ERRCODE='22023';
    END IF;
    SELECT d.artwork INTO saved FROM smarter_private.mtt_designs d
      WHERE d.club_id=p_club AND d.union_id IS NOT DISTINCT FROM p_union
        AND d.id=entry_id AND d.kind=category AND d.name=label FOR UPDATE;
    SELECT COALESCE(max(c.id)::text,'0') INTO latest FROM smarter_private.mtt_artwork_changes c
      WHERE c.club_id=p_club AND c.union_id IS NOT DISTINCT FROM p_union
        AND c.entity=category AND c.entity_id=entry_id;
    IF latest IS DISTINCT FROM p_request->>'version' OR (saved IS NULL AND latest<>'0') THEN
      RAISE EXCEPTION 'mtt_artwork_stale_or_unavailable';
    END IF;
    IF saved IS NULL THEN
      INSERT INTO smarter_private.mtt_designs(club_id,union_id,kind,id,name,artwork)
      VALUES(p_club,p_union,category,entry_id,label,art);
    ELSE
      UPDATE smarter_private.mtt_designs d SET artwork=art
        WHERE d.club_id=p_club AND d.union_id IS NOT DISTINCT FROM p_union AND d.id=entry_id AND d.kind=category;
    END IF;
    INSERT INTO smarter_private.mtt_artwork_changes(actor_id,club_id,union_id,entity,entity_id,previous,artwork)
      VALUES(actor,p_club,p_union,category,entry_id,COALESCE(saved,'{}'),art);
    RETURN jsonb_build_object('updated',1);
  END IF;
  IF command IS DISTINCT FROM 'apply' OR jsonb_typeof(p_request->'targets') IS DISTINCT FROM 'array'
    OR jsonb_array_length(p_request->'targets') NOT BETWEEN 1 AND 250
    OR (SELECT count(DISTINCT (v->>'kind',(v->>'id')::uuid)) FROM jsonb_array_elements(p_request->'targets') v)
       <>jsonb_array_length(p_request->'targets') THEN
    RAISE EXCEPTION 'invalid_selection' USING ERRCODE='22023';
  END IF;
  -- Lock schedules before bookings, in a canonical order. Re-read the version after
  -- acquiring each lock, including A→B→A edits. Any rejection unwinds the entire batch.
  FOR target IN SELECT v FROM jsonb_array_elements(p_request->'targets') v
                ORDER BY v->>'kind' DESC,(v->>'id')::uuid LOOP
    entry_id := (target->>'id')::uuid;
    IF target->>'kind'='schedule' THEN
      category := 'tournament_schedules';
      SELECT COALESCE(s.config->'mttArtwork','{}') INTO saved FROM public.tournament_schedules s
        WHERE s.id=entry_id AND s.club_id=p_club AND s.union_id IS NOT DISTINCT FROM p_union AND s.active
          AND smarter_private.mtt_schedule_artwork_allowed(s.config) FOR UPDATE;
    ELSIF target->>'kind'='event' THEN
      category := 'tournaments';
      SELECT t.mtt_artwork INTO saved FROM public.tournaments t
        WHERE t.id=entry_id AND t.club_id=p_club AND t.union_id IS NOT DISTINCT FROM p_union FOR NO KEY UPDATE;
    ELSE
      RAISE EXCEPTION 'invalid_selection' USING ERRCODE='22023';
    END IF;
    SELECT COALESCE(max(c.id)::text,'0') INTO latest FROM smarter_private.mtt_artwork_changes c
      WHERE c.club_id=p_club AND c.union_id IS NOT DISTINCT FROM p_union
        AND c.entity=category AND c.entity_id=entry_id;
    IF saved IS NULL OR latest IS DISTINCT FROM target->>'version' THEN
      RAISE EXCEPTION 'mtt_artwork_stale_or_unavailable';
    END IF;
    IF category='tournaments' THEN
      PERFORM public.set_mtt_artwork(entry_id,art,saved);
    ELSE
      PERFORM public.set_mtt_schedule_artwork(entry_id,art,saved);
    END IF;
    changed := changed+1;
  END LOOP;
  RETURN jsonb_build_object('updated',changed);
END $fn$;
REVOKE ALL ON FUNCTION public.manage_mtt_branding(uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.manage_mtt_branding(uuid,uuid,jsonb) TO authenticated;

-- @probe-for: public.manage_mtt_branding
DO $probe$
BEGIN
  BEGIN
    PERFORM public.manage_mtt_branding(gen_random_uuid(),NULL,'{"action":"load"}');
    RAISE EXCEPTION 'unauthenticated branding access accepted';
  EXCEPTION WHEN insufficient_privilege THEN
    IF SQLERRM <> 'not_authenticated' THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
COMMIT;
