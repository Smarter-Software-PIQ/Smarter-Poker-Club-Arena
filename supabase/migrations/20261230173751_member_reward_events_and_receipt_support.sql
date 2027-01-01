-- Seasonal cosmetic drops and receipt support. Never moves chips or Diamonds.
-- @live-proof: has_function_privilege('authenticated','public.sp_reward_events_v1(text,jsonb)','EXECUTE') AND NOT has_function_privilege('anon','public.sp_reward_events_v1(text,jsonb)','EXECUTE')
-- @live-proof: (SELECT count(*)=4 AND bool_and(relrowsecurity) FROM pg_class WHERE relnamespace='smarter_private'::regnamespace AND relname IN ('reward_events','reward_event_claims','reward_event_audit','reward_receipt_cases'))

BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='10s';

-- A club may propose a branded drop. Only platform staff can release it.
-- No FK to hot club or profile tables. Each request checks current membership.
CREATE TABLE smarter_private.reward_events (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 club_id uuid, author uuid NOT NULL, title text NOT NULL CHECK(length(title) BETWEEN 3 AND 54),
 starts date NOT NULL, ends date NOT NULL CHECK(ends-starts BETWEEN 0 AND 89),
 lane text NOT NULL CHECK(lane IN ('arena','missions')),
 goal integer NOT NULL CHECK(goal BETWEEN 1 AND ends-starts+1),
 item text NOT NULL REFERENCES smarter_private.daily_v1_items(id),
 budget integer NOT NULL CHECK(budget BETWEEN 1 AND 100000),
 issued integer NOT NULL DEFAULT 0 CHECK(issued BETWEEN 0 AND budget),
 active boolean NOT NULL DEFAULT false, revision integer NOT NULL DEFAULT 1,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX reward_events_item ON smarter_private.reward_events(item);
CREATE INDEX reward_events_scope ON smarter_private.reward_events(club_id,ends);
CREATE TABLE smarter_private.reward_event_claims (
 event_id uuid NOT NULL REFERENCES smarter_private.reward_events(id),
 user_id uuid NOT NULL, claimed_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(event_id,user_id)
);
CREATE INDEX reward_event_claims_member ON smarter_private.reward_event_claims(user_id,claimed_at DESC);
CREATE TABLE smarter_private.reward_receipt_cases (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 user_id uuid NOT NULL, lane text NOT NULL CHECK(lane IN ('arena','missions')),
 reward_date date NOT NULL, reason text NOT NULL CHECK(length(reason) BETWEEN 5 AND 300),
 created_at timestamptz NOT NULL DEFAULT now(), closed_by uuid, resolution text, closed_at timestamptz,
 UNIQUE(user_id,lane,reward_date),
 CHECK ((resolution IS NULL AND closed_by IS NULL AND closed_at IS NULL) OR
        (resolution IS NOT NULL AND length(resolution) BETWEEN 5 AND 300 AND closed_by IS NOT NULL AND closed_at IS NOT NULL))
);
CREATE INDEX reward_receipt_cases_open ON smarter_private.reward_receipt_cases(created_at) WHERE closed_at IS NULL;
CREATE TABLE smarter_private.reward_event_audit (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, actor uuid NOT NULL,
 subject uuid NOT NULL, action text NOT NULL, happened_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE smarter_private.reward_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE smarter_private.reward_event_claims ENABLE ROW LEVEL SECURITY;
ALTER TABLE smarter_private.reward_receipt_cases ENABLE ROW LEVEL SECURITY;
ALTER TABLE smarter_private.reward_event_audit ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON smarter_private.reward_events,smarter_private.reward_event_claims,
 smarter_private.reward_receipt_cases,smarter_private.reward_event_audit FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.sp_reward_events_v1(p_action text,p_input jsonb DEFAULT '{}')
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE
 u uuid:=auth.uid(); d date:=(now() AT TIME ZONE 'America/Chicago')::date;
 club uuid:=(p_input->>'club')::uuid; staff boolean; manager boolean; eligible boolean;
 ev smarter_private.reward_events; ticket smarter_private.reward_receipt_cases;
 terms smarter_private.daily_v1_reward_terms; scope_name text; detail jsonb; result jsonb;
BEGIN
 IF u IS NULL THEN RAISE EXCEPTION 'Sign in required' USING ERRCODE='28000'; END IF;
 staff:=public.fn_is_platform_admin() IS TRUE AND public.fn_caller_session_is_live() IS TRUE;
 IF p_action IN ('desk','toggle','resolve') AND NOT staff THEN
   RAISE EXCEPTION 'Platform staff required' USING ERRCODE='42501'; END IF;
 IF p_action='report' THEN
  IF NOT EXISTS(SELECT FROM smarter_private.daily_v1_days j WHERE j.user_id=u AND j.lane=p_input->>'lane'
     AND j.reward_date=(p_input->>'date')::date AND j.lane IN ('arena','missions')) THEN
   RAISE EXCEPTION 'Receipt unavailable' USING ERRCODE='22023'; END IF;
  INSERT INTO smarter_private.reward_receipt_cases(user_id,lane,reward_date,reason)
  VALUES(u,p_input->>'lane',(p_input->>'date')::date,btrim(p_input->>'reason'))
  ON CONFLICT(user_id,lane,reward_date) DO NOTHING RETURNING * INTO ticket;
  IF FOUND THEN
    INSERT INTO smarter_private.reward_event_audit(actor,subject,action) VALUES(u,ticket.id,'report');
  ELSE
    SELECT * INTO STRICT ticket FROM smarter_private.reward_receipt_cases c
    WHERE c.user_id=u AND c.lane=p_input->>'lane' AND c.reward_date=(p_input->>'date')::date;
  END IF;
  RETURN jsonb_build_object('id',ticket.id,'resolution',ticket.resolution);
 ELSIF p_action='resolve' THEN
  UPDATE smarter_private.reward_receipt_cases SET closed_by=u,closed_at=now(),resolution=btrim(p_input->>'resolution')
  WHERE id=(p_input->>'id')::uuid AND closed_at IS NULL AND user_id<>u RETURNING * INTO STRICT ticket;
  INSERT INTO smarter_private.reward_event_audit(actor,subject,action) VALUES(u,ticket.id,'resolve');
  RETURN jsonb_build_object('id',ticket.id);
 ELSIF p_action IN ('toggle','claim') THEN
  IF p_action='claim' THEN
   PERFORM pg_advisory_xact_lock(hashtextextended('sp_daily_reward:'||u::text,0));
  END IF;
  SELECT * INTO STRICT ev FROM smarter_private.reward_events e WHERE e.id=(p_input->>'id')::uuid FOR UPDATE;
  club:=ev.club_id;
 END IF;
 SELECT c.name,c.owner_id=u OR staff INTO scope_name,manager FROM public.clubs c WHERE c.id=club;
 manager:=CASE WHEN club IS NULL THEN staff ELSE coalesce(manager,false) END;
 eligible:=smarter_private.daily_v1_uses_program(u,d) IS TRUE
 AND EXISTS(SELECT FROM smarter_private.daily_v1_rollout WHERE mode='active')
 AND EXISTS(SELECT FROM public.club_members m JOIN public.clubs c ON c.id=m.club_id
   WHERE m.user_id=u AND (club IS NULL OR m.club_id=club)
   AND coalesce(m.is_active,true) AND coalesce(m.status,'active')='active' AND m.departed_at IS NULL);
 IF p_action='create' THEN
  IF NOT manager THEN RAISE EXCEPTION 'Club owner required' USING ERRCODE='42501'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('reward_event:'||coalesce(club::text,'global'),0));
  -- Lost replies may be retried safely. Matching immutable proposals share their budget.
  SELECT * INTO ev FROM smarter_private.reward_events e WHERE e.club_id IS NOT DISTINCT FROM club
    AND e.author=u AND e.title=btrim(p_input->>'title') AND e.starts=(p_input->>'starts')::date
    AND e.ends=(p_input->>'ends')::date AND e.lane=p_input->>'lane' AND e.goal=(p_input->>'goal')::int
    AND e.item=p_input->>'item' AND e.budget=(p_input->>'budget')::int;
  IF FOUND THEN RETURN jsonb_build_object('id',ev.id); END IF;
  IF (SELECT count(*) FROM smarter_private.reward_events e WHERE e.club_id IS NOT DISTINCT FROM club AND e.ends>=d)>=10
    OR (p_input->>'starts')::date NOT BETWEEN d AND d+365
    OR NOT EXISTS(SELECT FROM smarter_private.daily_v1_items i WHERE i.id=p_input->>'item'
      AND i.feature IS NULL AND i.duration_hours IS NULL AND i.kind='Permanent Cosmetic') THEN
    RAISE EXCEPTION 'Invalid date, item or season limit' USING ERRCODE='22023'; END IF;
  INSERT INTO smarter_private.reward_events(club_id,author,title,starts,ends,lane,goal,item,budget)
  VALUES(club,u,btrim(p_input->>'title'),(p_input->>'starts')::date,(p_input->>'ends')::date,
    p_input->>'lane',(p_input->>'goal')::int,p_input->>'item',(p_input->>'budget')::int)
  RETURNING * INTO ev;
  INSERT INTO smarter_private.reward_event_audit(actor,subject,action) VALUES(u,ev.id,'create');
  RETURN jsonb_build_object('id',ev.id);
 ELSIF p_action='toggle' THEN
  UPDATE smarter_private.reward_events SET active=NOT active,revision=revision+1
   WHERE id=ev.id AND ends>=d AND revision=(p_input->>'revision')::int AND manager RETURNING * INTO STRICT ev;
  INSERT INTO smarter_private.reward_event_audit(actor,subject,action) VALUES(u,ev.id,CASE WHEN ev.active THEN 'publish' ELSE 'pause' END);
  RETURN jsonb_build_object('id',ev.id);
 ELSIF p_action='claim' THEN
  IF EXISTS(SELECT FROM smarter_private.reward_event_claims h WHERE h.event_id=ev.id AND h.user_id=u) THEN
   RETURN jsonb_build_object('id',ev.id); END IF;
  IF NOT eligible OR NOT ev.active OR d NOT BETWEEN ev.starts AND ev.ends OR ev.issued>=ev.budget
     OR NOT EXISTS(SELECT FROM smarter_private.daily_v1_items i WHERE i.id=ev.item
         AND i.feature IS NULL AND i.duration_hours IS NULL AND i.kind='Permanent Cosmetic' FOR SHARE)
     OR smarter_private.daily_v1_available(u,ev.item) IS NOT TRUE
     OR (SELECT count(*) FROM smarter_private.daily_v1_days j WHERE j.user_id=u AND j.lane=ev.lane
        AND j.reward_date BETWEEN ev.starts AND d)<ev.goal THEN
   RAISE EXCEPTION 'Reward unavailable' USING ERRCODE='22023'; END IF;
  PERFORM smarter_private.daily_v1_add_item(u,ev.item,d);
  INSERT INTO smarter_private.reward_event_claims(event_id,user_id) VALUES(ev.id,u);
  UPDATE smarter_private.reward_events SET issued=issued+1 WHERE id=ev.id;
  RETURN jsonb_build_object('id',ev.id);
 END IF;
 IF p_action IS NULL OR p_action NOT IN ('desk','list') THEN
   RAISE EXCEPTION 'Unknown action' USING ERRCODE='22023'; END IF;
 result:=jsonb_build_object('today',d,'manage',manager,'scope',CASE WHEN manager THEN scope_name END,
  'catalog',CASE WHEN manager THEN (SELECT jsonb_agg(jsonb_build_object('id',i.id,'label',i.label) ORDER BY i.label)
    FROM smarter_private.daily_v1_items i WHERE i.kind='Permanent Cosmetic' AND i.feature IS NULL AND i.duration_hours IS NULL) END,
  'events',(SELECT coalesce(jsonb_agg(to_jsonb(x)),'[]') FROM (
    SELECT e.id,e.title,c.name AS brand,e.starts,e.ends,e.budget,e.issued,e.lane,e.goal,e.active,e.revision,i.label,
     (SELECT count(*) FROM smarter_private.daily_v1_days j WHERE j.user_id=u AND j.lane=e.lane
       AND j.reward_date BETWEEN e.starts AND least(d,e.ends)) AS progress,
     EXISTS(SELECT FROM smarter_private.reward_event_claims h WHERE h.user_id=u AND h.event_id=e.id) AS claimed,
     eligible AND d BETWEEN e.starts AND e.ends AND e.active AND e.issued<e.budget
      AND smarter_private.daily_v1_available(u,e.item) AS available
    FROM smarter_private.reward_events e JOIN smarter_private.daily_v1_items i ON i.id=e.item
    LEFT JOIN public.clubs c ON e.club_id=c.id
    WHERE e.ends>=d AND (p_action='desk' OR
     (e.club_id IS NOT DISTINCT FROM club AND manager) OR
     (eligible AND e.active AND e.starts<=d AND (e.club_id IS NULL OR e.club_id=club)))
    ORDER BY e.created_at DESC,e.id LIMIT 101
    OFFSET CASE WHEN p_action='desk' THEN greatest(0,(p_input->>'offset')::integer) ELSE 0 END) x));
 IF p_action='list' THEN
   RETURN result||jsonb_build_object('cases',(SELECT coalesce(jsonb_agg(to_jsonb(a)),'[]') FROM (
     SELECT id,lane,reward_date,resolution FROM smarter_private.reward_receipt_cases
     WHERE user_id=u ORDER BY created_at DESC LIMIT 10) a));
 END IF;
 terms:=smarter_private.daily_v1_terms(d);
 SELECT jsonb_build_object(
  'version',terms.version,'free',least(sum(least(free+terms.mission,terms.daily_limit)),terms.window30_limit),
  'vip',least(sum(least(vip+terms.mission_vip,terms.daily_limit_vip)),terms.window30_limit_vip),
  'mission',terms.mission,'missionVip',terms.mission_vip,
  'freeLimit',terms.window30_limit,'vipLimit',terms.window30_limit_vip)
 INTO detail FROM smarter_private.reward_calendar HAVING count(*)=30 AND terms.version>=4;
 RETURN result||jsonb_build_object('terms',detail,
  'totals',(SELECT coalesce(jsonb_agg(to_jsonb(a)),'[]') FROM (
   SELECT j.lane,count(*) AS claims,count(DISTINCT j.user_id) AS members,sum(j.diamonds) AS paid,
    count(*) FILTER (WHERE j.funding_reason='issuer_unavailable') AS unavailable,
    count(*) FILTER (WHERE j.funding_reason='rolling_cap') AS capped
   FROM smarter_private.daily_v1_days j WHERE j.reward_date BETWEEN d-29 AND d GROUP BY j.lane ORDER BY j.lane) a),
  'cases',(SELECT coalesce(jsonb_agg(to_jsonb(a)),'[]') FROM (
   SELECT b.*,j.diamonds,j.items,j.funding_reason,
    (SELECT coalesce(sum(t.amount),0) FROM public.diamond_transactions t
      WHERE t.user_id=b.user_id AND t.amount>0
      AND (t.reference_id=CASE WHEN b.lane='missions' THEN 'challenge_claim:daily_v1_mission:' ELSE 'daily_v1_checkin:' END
          ||b.user_id||':'||b.reward_date OR
       (j.funding_reason='staff_correction' AND b.lane='missions' AND EXISTS(
        SELECT FROM smarter_private.daily_v1_recovery_cases r JOIN public.ca_mint_ledger l
        ON l.op_id='diamond-adjustment:'||r.adjustment_id||':mint:player'
        WHERE r.user_id=b.user_id AND r.reward_date=b.reward_date AND l.diamond_tx_id=t.id)))) AS wallet,
    (SELECT sum(k.diamonds) FROM smarter_private.daily_v1_days k WHERE k.user_id=b.user_id AND k.reward_date=b.reward_date
      AND (k.lane='missions')=(b.lane='missions')) AS journal
   FROM (SELECT * FROM smarter_private.reward_receipt_cases WHERE closed_at IS NULL ORDER BY created_at,id LIMIT 30) b
   JOIN smarter_private.daily_v1_days j ON j.user_id=b.user_id AND j.reward_date=b.reward_date AND j.lane=b.lane
   ORDER BY b.created_at,b.id) a),
  'audit',(SELECT coalesce(jsonb_agg(to_jsonb(a)),'[]') FROM (
    SELECT h.actor,h.subject,h.action,h.happened_at,e.title,c.resolution
    FROM smarter_private.reward_event_audit h LEFT JOIN smarter_private.reward_events e ON e.id=h.subject
    LEFT JOIN smarter_private.reward_receipt_cases c ON c.id=h.subject AND h.action='resolve'
    ORDER BY h.id DESC LIMIT 50) a));
END $fn$;

REVOKE ALL ON FUNCTION public.sp_reward_events_v1(text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.sp_reward_events_v1(text,jsonb) TO authenticated;
-- @probe-for: public.sp_reward_events_v1
DO $probe$
DECLARE nobody uuid:=gen_random_uuid();
BEGIN
 PERFORM set_config('request.jwt.claims',jsonb_build_object('role','authenticated','sub',nobody)::text,true),
  set_config('request.jwt.claim.sub',nobody::text,true);
 IF (public.sp_reward_events_v1('list')->>'manage')::boolean IS DISTINCT FROM false THEN
  RAISE EXCEPTION 'Nonmember must not manage events';
 END IF;
 BEGIN
  PERFORM public.sp_reward_events_v1('desk');
  RAISE EXCEPTION 'Nonmember accessed staff reports';
 EXCEPTION WHEN insufficient_privilege THEN NULL;
 END;
 RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
 IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
COMMIT;
