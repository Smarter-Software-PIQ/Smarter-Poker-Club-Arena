-- Festival curation is presentation metadata only. No event, registration,
-- schedule, account, ticket or payout changes when publishing or withdrawing.
-- @live-proof: (SELECT relrowsecurity FROM pg_class WHERE oid='smarter_private.mtt_festivals'::regclass) AND NOT has_table_privilege('authenticated','smarter_private.mtt_festivals','SELECT') AND NOT has_table_privilege('service_role','smarter_private.mtt_festivals','UPDATE')
-- @live-proof: has_function_privilege('authenticated','public.mtt_festivals(uuid,uuid,jsonb)','EXECUTE') AND NOT has_function_privilege('anon','public.mtt_festivals(uuid,uuid,jsonb)','EXECUTE') AND NOT has_function_privilege('authenticated','smarter_private.mtt_festival_eligible(public.tournaments,uuid,uuid)','EXECUTE') AND (SELECT prosecdef AND position('smarter_private.mtt_admin_action' in prosrc)>0 FROM pg_proc WHERE oid='public.mtt_festivals(uuid,uuid,jsonb)'::regprocedure)
BEGIN;
SET LOCAL lock_timeout='1s';
SET LOCAL statement_timeout='5s';
CREATE TABLE smarter_private.mtt_festivals (
  id uuid PRIMARY KEY, club_id uuid NOT NULL, union_id uuid,
  version bigint NOT NULL CHECK(version>0),
  title text NOT NULL CHECK(length(title) BETWEEN 1 AND 80),
  trophy text NOT NULL CHECK(length(trophy) BETWEEN 1 AND 80),
  rules text NOT NULL CHECK(length(rules) BETWEEN 1 AND 1000),
  art jsonb NOT NULL, published boolean NOT NULL,
  event_ids uuid[] NOT NULL CHECK(cardinality(event_ids) BETWEEN 1 AND 96),
  CHECK(union_id IS NULL OR union_id=club_id)
);
CREATE INDEX mtt_festival_scope ON smarter_private.mtt_festivals(club_id,union_id);
ALTER TABLE smarter_private.mtt_festivals ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON smarter_private.mtt_festivals FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION smarter_private.mtt_festival_eligible(t public.tournaments, host uuid, league uuid)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $fn$
  SELECT t.club_id=host AND t.union_id IS NOT DISTINCT FROM league
    AND t.is_private IS FALSE AND t.start_time IS NOT NULL AND t.name IS NOT NULL
    AND t.tournament_type::text IN ('MTT','XMTT')
    AND t.format_contract::text IN ('mtt-v1','mtt-v2')
    AND lower(COALESCE(t.variant::text,'')) NOT IN ('satellite','sng','spin')
    AND t.satellite_target_id IS NULL AND t.satellite_target IS NULL
    AND NOT EXISTS (SELECT 1 FROM smarter_private.mtt_entry_keys k WHERE k.tournament_id=t.id)
$fn$;
REVOKE ALL ON FUNCTION smarter_private.mtt_festival_eligible(public.tournaments,uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.mtt_festivals(p_club uuid,p_union uuid,p_request jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE
  actor uuid:=auth.uid();
  command text:=p_request->>'action';
  proprietor uuid;
  target uuid;
  selected uuid[];
  prior smarter_private.mtt_festivals%ROWTYPE;
  saved smarter_private.mtt_festivals%ROWTYPE;
  response jsonb;
  visible_count integer;
BEGIN
  IF actor IS NULL OR public.fn_caller_session_is_live() IS NOT TRUE THEN
    RAISE EXCEPTION 'not_authenticated' USING ERRCODE='42501';
  END IF;
  IF command IS NULL OR command NOT IN ('event','list','save','withdraw') OR octet_length(p_request::text)>16384 THEN
    RAISE EXCEPTION 'invalid_festival_request' USING ERRCODE='22023';
  END IF;
  IF command IN ('save','withdraw') THEN
    -- Serialize overlapping publications within the exact owner namespace.
    PERFORM pg_advisory_xact_lock(hashtextextended('mtt-festival:'||p_club::text,0));
    PERFORM 1 FROM public.clubs c WHERE c.id=p_club FOR SHARE;
    IF p_union IS NOT NULL THEN PERFORM 1 FROM public.unions u WHERE u.id=p_union FOR SHARE; END IF;
  END IF;
  proprietor:=smarter_private.mtt_branding_owner(p_club,p_union);
  IF proprietor IS NULL OR p_club IS DISTINCT FROM COALESCE(p_union,p_club)
    OR NOT EXISTS(SELECT 1 FROM public.fn_club_union_context(p_club) c
      WHERE c.own_union_id IS NOT DISTINCT FROM p_union AND c.member_union_id IS NULL)
    OR NOT EXISTS(SELECT 1 FROM public.clubs c WHERE c.id=p_club AND c.lifecycle_status='active'
      AND c.asset::text IS DISTINCT FROM 'diamonds')
    THEN RAISE EXCEPTION 'not_authorised' USING ERRCODE='42501'; END IF;
  IF command='event' THEN
    IF actor<>proprietor AND NOT EXISTS (
      SELECT 1 FROM public.club_members m JOIN public.clubs c ON c.id=m.club_id
      WHERE m.user_id=actor AND m.status IN ('active','approved') AND c.lifecycle_status='active'
        AND (c.id=p_club OR (p_union IS NOT NULL AND EXISTS (
          SELECT 1 FROM public.fn_club_union_context(c.id) u WHERE u.member_union_id=p_union))))
      THEN RAISE EXCEPTION 'not_authorised' USING ERRCODE='42501'; END IF;
    target:=(p_request->>'event')::uuid;
    IF target IS NULL THEN RAISE EXCEPTION 'missing_event' USING ERRCODE='22023'; END IF;
  ELSIF actor<>proprietor OR public.fn_can_manage_tournament_schedule(p_union,p_club,actor) IS NOT TRUE THEN
    RAISE EXCEPTION 'owner_only' USING ERRCODE='42501';
  END IF;
  IF command='withdraw' THEN
    -- Unpublishing must also work after the last public event disappears
    -- or a locked default changes. It never republishes or changes artwork.
    SELECT * INTO prior FROM smarter_private.mtt_festivals f WHERE f.id=(p_request->>'id')::uuid
      AND f.club_id=p_club AND f.union_id IS NOT DISTINCT FROM p_union AND f.published FOR UPDATE;
    IF NOT FOUND OR prior.version::text IS DISTINCT FROM p_request->>'version' THEN
      RAISE EXCEPTION 'festival_changed';
    END IF;
    UPDATE smarter_private.mtt_festivals SET published=false,version=version+1
      WHERE id=prior.id RETURNING * INTO saved;
    PERFORM smarter_private.mtt_admin_action(p_club,p_union,saved.id,ARRAY['recurring','publish'],to_jsonb(prior),to_jsonb(saved));
    RETURN jsonb_build_object('id',saved.id,'version',saved.version::text,'published',false);
  END IF;
  IF command='save' THEN
    IF jsonb_typeof(p_request->'events') IS DISTINCT FROM 'array'
      OR jsonb_typeof(p_request->'title') IS DISTINCT FROM 'string'
      OR jsonb_typeof(p_request->'trophy') IS DISTINCT FROM 'string'
      OR jsonb_typeof(p_request->'rules') IS DISTINCT FROM 'string'
      OR jsonb_typeof(p_request->'published') IS DISTINCT FROM 'boolean'
      OR COALESCE(p_request->>'version','') !~ '^(0|[1-9][0-9]{0,17})$'
      OR p_request->>'id' IS NULL OR p_request-ARRAY['id','version','action','title','trophy','rules','art','events','published']<>'{}'
      OR length(btrim(p_request->>'title')) NOT BETWEEN 1 AND 80
      OR length(btrim(p_request->>'trophy')) NOT BETWEEN 1 AND 80
      OR length(btrim(p_request->>'rules')) NOT BETWEEN 1 AND 1000
      OR (p_request->>'title') ~ '[[:cntrl:]]' OR (p_request->>'trophy') ~ '[[:cntrl:]]'
      OR (p_request->>'rules') !~ '[^[:space:]]'
      THEN RAISE EXCEPTION 'invalid_festival' USING ERRCODE='22023'; END IF;
    target:=(p_request->>'id')::uuid;
    SELECT * INTO prior FROM smarter_private.mtt_festivals f WHERE f.id=target
      AND f.club_id=p_club AND f.union_id IS NOT DISTINCT FROM p_union FOR UPDATE;
    IF COALESCE(prior.version,0)::text IS DISTINCT FROM p_request->>'version' THEN
      RAISE EXCEPTION 'festival_changed';
    END IF;
    PERFORM smarter_private.check_mtt_artwork(p_request->'art',p_club);
    PERFORM smarter_private.enforce_mtt_branding(p_club,p_union,'festival',p_request->'art');
    selected:=ARRAY(SELECT value::uuid FROM jsonb_array_elements_text(p_request->'events') WITH ORDINALITY ORDER BY ordinality);
    IF cardinality(selected) NOT BETWEEN 1 AND 96 THEN
      RAISE EXCEPTION 'invalid_event_count' USING ERRCODE='22023';
    END IF;
    PERFORM 1 FROM public.tournaments t WHERE t.id=ANY(selected)
      AND smarter_private.mtt_festival_eligible(t,p_club,p_union) ORDER BY t.id FOR NO KEY UPDATE NOWAIT;
    GET DIAGNOSTICS visible_count=ROW_COUNT;
    IF visible_count<>cardinality(selected) THEN RAISE EXCEPTION 'festival_events_changed'; END IF;
    IF (p_request->>'published')::boolean AND EXISTS (
      SELECT 1 FROM smarter_private.mtt_festivals f WHERE f.club_id=p_club AND f.union_id IS NOT DISTINCT FROM p_union
        AND f.published AND f.id<>target AND f.event_ids && selected
    ) THEN RAISE EXCEPTION 'event_in_published_festival'; END IF;
    INSERT INTO smarter_private.mtt_festivals AS f(id,club_id,union_id,version,title,trophy,rules,art,published,event_ids)
    VALUES(target,p_club,p_union,1,btrim(p_request->>'title'),btrim(p_request->>'trophy'),btrim(p_request->>'rules'),
      p_request->'art',(p_request->>'published')::boolean,selected)
    ON CONFLICT(id) DO UPDATE SET title=EXCLUDED.title,trophy=EXCLUDED.trophy,rules=EXCLUDED.rules,
      art=EXCLUDED.art,published=EXCLUDED.published,event_ids=EXCLUDED.event_ids,version=f.version+1
      WHERE f.club_id=p_club AND f.union_id IS NOT DISTINCT FROM p_union AND f.version=prior.version
    RETURNING * INTO saved;
    IF NOT FOUND THEN RAISE EXCEPTION 'festival_changed'; END IF;
    PERFORM smarter_private.mtt_admin_action(p_club,p_union,target,
      CASE WHEN saved.published OR prior.published THEN ARRAY['recurring','artwork','publish'] ELSE ARRAY['recurring','artwork'] END,
      CASE WHEN prior.id IS NOT NULL THEN to_jsonb(prior) END,to_jsonb(saved));
    RETURN jsonb_build_object('id',saved.id,'version',saved.version::text,'published',saved.published);
  END IF;
  -- A single snapshot rechecks ALL linked rows. No IDs or titles from a
  -- withdrawn/private event leave this function. Owners can repair a lineup.
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id',f.id,'title',f.title,'rules',f.rules,
       'trophy',f.trophy,'art',f.art,'published',f.published,'version',f.version::text,
       'clubId',f.club_id,'unionId',f.union_id,'events',v.events,
       'unavailable',cardinality(f.event_ids)-v.total) ORDER BY f.title,f.id),'[]')
    INTO response FROM smarter_private.mtt_festivals f
    CROSS JOIN LATERAL (
      SELECT count(*) AS total,COALESCE(jsonb_agg(jsonb_build_object('id',t.id,'name',t.name,'start',t.start_time)
        ORDER BY e.n),'[]') AS events
      FROM unnest(f.event_ids) WITH ORDINALITY AS e(id,n)
      JOIN public.tournaments t ON t.id=e.id WHERE smarter_private.mtt_festival_eligible(t,p_club,p_union)
    ) v
    WHERE f.club_id=p_club AND f.union_id IS NOT DISTINCT FROM p_union
      AND (command='list' OR (f.published AND target=ANY(f.event_ids) AND v.total=cardinality(f.event_ids)));
  RETURN response;
END
$fn$;
REVOKE ALL ON FUNCTION public.mtt_festivals(uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.mtt_festivals(uuid,uuid,jsonb) TO authenticated;

-- @probe-for: public.mtt_festivals
DO $probe$
BEGIN
  BEGIN
    PERFORM public.mtt_festivals(gen_random_uuid(),NULL,'{"action":"list"}');
    RAISE EXCEPTION 'Anonymous festival access accepted';
  EXCEPTION WHEN insufficient_privilege THEN IF SQLERRM<>'not_authenticated' THEN RAISE; END IF; END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'probe-unwind' THEN RAISE; END IF;
END $probe$;
COMMIT;
