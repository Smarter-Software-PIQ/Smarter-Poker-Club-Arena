-- 20261231235632_the_club_owner_is_a_transfer_destination
--
-- Dan, 2026-12-31: on a Player Record, "Transfer To Another Agent" did not list
-- his own account (KingFish, the owner of KINGS CLUB). "I NEED TO SOMETIMES BE
-- ABLE TO TRANSFER A PLAYER OR AGENT TO MY ACCOUNT, AND CURRENTLY I CAN NOT DO
-- THIS."
--
-- The cause is one role list. fn_preview_club_assignment accepted a destination
-- only when its club role was super_agent, agent or sub_agent, so the review
-- every move starts with answered agent_not_active_in_club for the owner, and
-- the client offered only what the review accepts. The apply underneath already
-- named the owner as a destination, with two faults of its own:
--   1. it required the owner to hold an active agents row. 150 of 167 clubs
--      have an owner with none, and 10 more have one that is wallet_only;
--   2. it wrote the owner's agents row as the moved agent's parent. No agent on
--      production has a staff parent row (0 of 66 agents who report to an owner;
--      every one is parent_agent_id NULL), and fn_guard_agent_agreement would
--      cap the moved agent's commission at the owner's own wallet rate.
--
-- After this file the owner is a destination in every club: the review accepts
-- the owner on the membership, the apply needs no agents row for the owner, and
-- an agent moved to the owner becomes a top-level agent (parent NULL), which is
-- the shape every existing one has. Co-owner and admin destinations, and every
-- authority, activity, cycle, rank, receipt and audit rule, are unchanged.
--
-- Function bodies only: no table, index or row changes. No money moves.
--
-- @replaces-md5: public.fn_preview_club_assignment(uuid,uuid[],uuid,uuid)=79c7853ebac8a65274905d6bf1d26613
-- @replaces-md5: smarter_private.apply_club_assignment(boolean,uuid,uuid,uuid[],uuid,uuid,uuid)=bd222ebdf8b98b41d46b3621049b5ab0
-- @live-proof: SELECT position('m.role=''owner'' OR (a.status=''active''' in pg_get_functiondef('public.fn_preview_club_assignment(uuid,uuid[],uuid,uuid)'::regprocedure)) > 0 AND position('v_parent:=NULL; v_rank:=public.fn_club_role_rank(''owner'')' in pg_get_functiondef('smarter_private.apply_club_assignment(boolean,uuid,uuid,uuid[],uuid,uuid,uuid)'::regprocedure)) > 0 AND NOT has_function_privilege('authenticated','smarter_private.apply_club_assignment(boolean,uuid,uuid,uuid[],uuid,uuid,uuid)','EXECUTE')
BEGIN;
SET LOCAL lock_timeout = '3s';

CREATE OR REPLACE FUNCTION public.fn_preview_club_assignment(p_club_id uuid,p_member_user_ids uuid[],p_agent_user_id uuid,p_expected_agent_user_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE ids uuid[]; snapshot jsonb; fingerprint text; affected integer; destination jsonb;
BEGIN
 IF auth.uid() IS NULL OR NOT COALESCE(public.fn_can_manage_club_assignments(p_club_id),false) THEN
  RAISE EXCEPTION 'not_authorised' USING ERRCODE='42501'; END IF;
 ids:=ARRAY(SELECT DISTINCT x FROM unnest(p_member_user_ids) x WHERE x IS NOT NULL ORDER BY x);
 IF cardinality(ids)<1 OR cardinality(ids)>10000 OR p_agent_user_id IS NULL THEN
  RAISE EXCEPTION 'invalid_assignment_selection' USING ERRCODE='22023'; END IF;
 IF p_agent_user_id=ANY(ids) THEN RAISE EXCEPTION 'agent_cannot_report_to_itself' USING ERRCODE='22023'; END IF;
 SELECT jsonb_build_object('user_id',m.user_id,'name',COALESCE(NULLIF(btrim(p.alias),''),NULLIF(btrim(p.username),''),'Player'),'role',m.role)
 INTO destination FROM public.club_members m LEFT JOIN public.agents a ON a.club_id=m.club_id AND a.user_id=m.user_id
 LEFT JOIN public.profiles p ON p.id=m.user_id
 WHERE m.club_id=p_club_id AND m.user_id=p_agent_user_id
 -- The club owner is a destination on the membership alone (20261231235632):
 -- 150 owners hold no agents row. An agent tier still needs its active row.
 AND (m.role='owner' OR (a.status='active' AND m.role IN ('super_agent','agent','sub_agent')))
 AND public.fn_cashier_member_is_active(m.club_id,m.user_id);
 IF destination IS NULL THEN RAISE EXCEPTION 'agent_not_active_in_club' USING ERRCODE='22023'; END IF;
 IF (SELECT count(*) FROM public.club_members m WHERE m.club_id=p_club_id AND m.user_id=ANY(ids)
  AND public.fn_cashier_member_is_active(m.club_id,m.user_id) AND m.role IN ('member','player','super_agent','agent','sub_agent'))<>cardinality(ids) THEN
  RAISE EXCEPTION 'member_not_active_in_club' USING ERRCODE='22023'; END IF;
 IF p_expected_agent_user_id IS NOT NULL AND EXISTS(SELECT 1 FROM public.club_members m WHERE m.club_id=p_club_id AND m.user_id=ANY(ids)
  AND m.agent_id IS DISTINCT FROM p_expected_agent_user_id) THEN RAISE EXCEPTION 'assignment_changed_reload_members' USING ERRCODE='22023'; END IF;
 IF EXISTS(SELECT 1 FROM unnest(ids) x WHERE public.fn_club_is_in_downline(p_club_id,x,p_agent_user_id)) THEN
  RAISE EXCEPTION 'would_create_cycle' USING ERRCODE='22023'; END IF;
 IF EXISTS(SELECT 1 FROM public.club_members m WHERE m.club_id=p_club_id AND m.user_id=ANY(ids)
  AND m.role IN ('super_agent','agent','sub_agent') AND public.fn_club_role_rank(m.role)>=public.fn_club_role_rank(destination->>'role')) THEN
  RAISE EXCEPTION 'upline_role_must_rank_above_downline' USING ERRCODE='22023'; END IF;
 SELECT jsonb_agg(jsonb_build_object('user_id',m.user_id,'name',COALESCE(NULLIF(btrim(p.alias),''),NULLIF(btrim(p.username),''),'Player'),
  'role',m.role,'source_user_id',m.agent_id,'source_name',COALESCE(NULLIF(btrim(source.alias),''),NULLIF(btrim(source.username),''),'Unassigned')) ORDER BY m.user_id)
 INTO snapshot FROM public.club_members m LEFT JOIN public.profiles p ON p.id=m.user_id LEFT JOIN public.profiles source ON source.id=m.agent_id
 WHERE m.club_id=p_club_id AND m.user_id=ANY(ids);
 WITH RECURSIVE descendants(user_id,path,depth) AS (
  SELECT x,ARRAY[x],0 FROM unnest(ids) x
  UNION ALL
  SELECT m.user_id,d.path||m.user_id,d.depth+1 FROM descendants d JOIN public.club_members m ON m.club_id=p_club_id AND m.agent_id=d.user_id
  WHERE d.depth<20 AND NOT m.user_id=ANY(d.path) AND public.fn_cashier_member_is_active(m.club_id,m.user_id)
 ) SELECT count(DISTINCT user_id) INTO affected FROM descendants;
 -- The token covers what this review showed: the selected members, everyone
 -- beneath them, and the destination with everyone above it. A member outside
 -- that move cannot change its outcome, so cannot refuse it. Chip changes never
 -- participate, and the apply repeats every rule above under its lock.
 WITH RECURSIVE below(user_id,path) AS (
  SELECT x,ARRAY[x] FROM unnest(ids) x
  UNION ALL
  SELECT m.user_id,b.path||m.user_id FROM below b JOIN public.club_members m ON m.club_id=p_club_id AND m.agent_id=b.user_id
  WHERE cardinality(b.path)<=20 AND NOT m.user_id=ANY(b.path)
 ), above(user_id,path) AS (
  SELECT p_agent_user_id,ARRAY[p_agent_user_id]
  UNION ALL
  SELECT m.agent_id,a.path||m.agent_id FROM above a JOIN public.club_members m ON m.club_id=p_club_id AND m.user_id=a.user_id
  WHERE m.agent_id IS NOT NULL AND cardinality(a.path)<=20 AND NOT m.agent_id=ANY(a.path)
 ), involved AS (SELECT user_id FROM below UNION SELECT user_id FROM above)
 SELECT md5(jsonb_build_object('club',p_club_id,'ids',ids,'target',p_agent_user_id,'source',p_expected_agent_user_id,
  'hierarchy',jsonb_agg(jsonb_build_array(m.user_id,m.agent_id,m.role,m.status,a.status,COALESCE(profile_state.status='deleted',false)) ORDER BY m.user_id))::text)
 INTO fingerprint FROM involved i JOIN public.club_members m ON m.club_id=p_club_id AND m.user_id=i.user_id LEFT JOIN public.agents a ON a.club_id=m.club_id AND a.user_id=m.user_id LEFT JOIN public.profiles profile_state ON profile_state.id=m.user_id;
 RETURN jsonb_build_object('club_id',p_club_id,'review_token',fingerprint,'destination',destination,'members',snapshot,'selected_count',cardinality(ids),'affected_count',affected);
END $$;

CREATE OR REPLACE FUNCTION smarter_private.apply_club_assignment(p_system boolean, p_actor uuid, p_club_id uuid, p_member_user_ids uuid[], p_agent_user_id uuid, p_op_id uuid, p_expected_agent_user_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $apply$
DECLARE v_ids uuid[]; v_old record; v_parent uuid; v_rank integer; v_m record; v_count integer; v_owner boolean;
BEGIN
 IF p_op_id IS NULL OR p_agent_user_id IS NULL OR p_club_id IS NULL THEN
  RAISE EXCEPTION 'assignment_identity_required' USING ERRCODE='22023'; END IF;
 v_ids:=ARRAY(SELECT DISTINCT x FROM unnest(p_member_user_ids) x WHERE x IS NOT NULL ORDER BY x);
 IF cardinality(v_ids)=0 OR cardinality(v_ids)>10000 THEN
  RAISE EXCEPTION 'select_between_1_and_10000_members' USING ERRCODE='22023'; END IF;
 -- Same agreement lock as role/rate changes, before any row locks.
 PERFORM pg_advisory_xact_lock(hashtextextended('agent-agreement:'||p_club_id::text,0));
 SELECT * INTO v_old FROM public.club_assignment_operations WHERE id=p_op_id;
 IF FOUND THEN
  IF v_old.club_id<>p_club_id OR v_old.actor_id<>p_actor
    OR v_old.destination_user_id<>p_agent_user_id OR v_old.member_user_ids<>v_ids
    OR v_old.source_user_id IS DISTINCT FROM p_expected_agent_user_id THEN
   RAISE EXCEPTION 'assignment_operation_conflict' USING ERRCODE='22023'; END IF;
  RETURN jsonb_build_object('success',true,'replayed',true,'operation_id',p_op_id,'moved',cardinality(v_ids));
 END IF;
 -- The club owner is the top of the club (20261231235632). Members report to the
 -- owner by club_members.agent_id, an agent directly under the owner carries no
 -- parent agents row (all 66 on production, read 2026-12-31), and the owner
 -- needs no agents row of their own to be reported to.
 SELECT true INTO v_owner FROM public.club_members m
 WHERE m.club_id=p_club_id AND m.user_id=p_agent_user_id AND m.role='owner'
 AND public.fn_cashier_member_is_active(m.club_id,m.user_id) FOR UPDATE OF m;
 IF COALESCE(v_owner,false) THEN
  v_parent:=NULL; v_rank:=public.fn_club_role_rank('owner');
 ELSE
  SELECT a.id,public.fn_club_role_rank(m.role) INTO v_parent,v_rank
  FROM public.agents a JOIN public.club_members m ON m.club_id=a.club_id AND m.user_id=a.user_id
  WHERE a.club_id=p_club_id AND a.user_id=p_agent_user_id AND a.status='active'
  AND m.role IN ('co_owner','admin','super_agent','agent','sub_agent')
  AND public.fn_cashier_member_is_active(m.club_id,m.user_id) FOR UPDATE OF a,m;
  IF v_parent IS NULL THEN RAISE EXCEPTION 'agent_not_active_in_club' USING ERRCODE='22023'; END IF;
 END IF;
 IF p_agent_user_id=ANY(v_ids) THEN RAISE EXCEPTION 'agent_cannot_report_to_itself' USING ERRCODE='22023'; END IF;
 SELECT count(*) INTO v_count FROM public.club_members m WHERE m.club_id=p_club_id
  AND m.user_id=ANY(v_ids) AND public.fn_cashier_member_is_active(m.club_id,m.user_id);
 IF v_count<>cardinality(v_ids) THEN RAISE EXCEPTION 'member_not_active_in_club' USING ERRCODE='22023'; END IF;
 FOR v_m IN SELECT * FROM public.club_members m WHERE m.club_id=p_club_id AND m.user_id=ANY(v_ids)
  ORDER BY m.user_id FOR UPDATE LOOP
  IF v_m.role NOT IN ('member','player','super_agent','agent','sub_agent') THEN
   RAISE EXCEPTION 'staff_cannot_be_assigned_as_downline' USING ERRCODE='22023'; END IF;
  IF p_expected_agent_user_id IS NOT NULL AND v_m.agent_id IS DISTINCT FROM p_expected_agent_user_id THEN
   RAISE EXCEPTION 'assignment_changed_reload_members' USING ERRCODE='P0001'; END IF;
  IF public.fn_club_is_in_downline(p_club_id,v_m.user_id,p_agent_user_id) THEN
   RAISE EXCEPTION 'would_create_cycle' USING ERRCODE='22023'; END IF;
  IF v_m.role IN ('super_agent','agent','sub_agent')
     AND public.fn_club_role_rank(v_m.role)>=v_rank THEN
   RAISE EXCEPTION 'upline_role_must_rank_above_downline' USING ERRCODE='22023'; END IF;
 END LOOP;
 UPDATE public.club_members SET agent_id=p_agent_user_id,updated_at=now()
 WHERE club_id=p_club_id AND user_id=ANY(v_ids);
 -- Both maintained hierarchy representations change in the same transaction.
 UPDATE public.agents SET parent_agent_id=v_parent,updated_at=now()
 WHERE club_id=p_club_id AND user_id=ANY(v_ids);
 UPDATE public.agents a SET total_players=(SELECT count(*) FROM public.club_members m
   WHERE m.club_id=p_club_id AND m.agent_id=a.user_id),updated_at=now() WHERE a.club_id=p_club_id;
 INSERT INTO public.club_assignment_operations(id,club_id,actor_id,destination_user_id,source_user_id,member_user_ids)
 VALUES(p_op_id,p_club_id,p_actor,p_agent_user_id,p_expected_agent_user_id,v_ids);
 INSERT INTO public.audit_trail(actor_id,actor_role,action,target_type,target_id,club_id,reason)
 VALUES(p_actor,CASE WHEN p_system THEN 'system' ELSE COALESCE(public.fn_club_bank_role(p_club_id),'union_overseer') END,
  'reassign_club_downline','club',p_club_id,p_club_id,jsonb_build_object('operation_id',p_op_id,
  'destination',p_agent_user_id,'source',p_expected_agent_user_id,'members',v_ids)::text);
 RETURN jsonb_build_object('success',true,'operation_id',p_op_id,'moved',cardinality(v_ids));
END $apply$;

-- Exactly the access each has live today (read 2026-12-31), restated so a fresh
-- install cannot open one. The apply is reached only through
-- fn_reassign_club_members and the verified-referral promotion.
REVOKE ALL ON FUNCTION public.fn_preview_club_assignment(uuid, uuid[], uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_preview_club_assignment(uuid, uuid[], uuid, uuid) TO authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.apply_club_assignment(boolean, uuid, uuid, uuid[], uuid, uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;

-- The corrected review runs once here against a real club: it only reads. On
-- an empty copy the probe proves the refusal.

-- @probe-for: public.fn_preview_club_assignment
DO $probe$
DECLARE v record; v_out jsonb;
BEGIN
  -- A player who reports to an agent, in a club whose owner is an active member.
  SELECT c.id AS club_id, c.owner_id, m.user_id AS member_id, m.agent_id AS source_id INTO v
    FROM public.clubs c
    JOIN public.club_members om ON om.club_id = c.id AND om.user_id = c.owner_id AND om.role = 'owner'
    JOIN public.club_members m ON m.club_id = c.id AND m.role IN ('member', 'player')
     AND m.agent_id IS NOT NULL AND m.agent_id <> c.owner_id
   WHERE public.fn_cashier_member_is_active(om.club_id, om.user_id)
     AND public.fn_cashier_member_is_active(m.club_id, m.user_id)
   LIMIT 1;
  IF FOUND THEN
    PERFORM set_config('request.jwt.claim.sub', v.owner_id::text, true);
    PERFORM set_config('request.jwt.claims',
      jsonb_build_object('sub', v.owner_id, 'role', 'authenticated')::text, true);
    v_out := public.fn_preview_club_assignment(v.club_id, ARRAY[v.member_id], v.owner_id, v.source_id);
    IF nullif(v_out->>'review_token', '') IS NULL OR v_out#>>'{destination,role}' <> 'owner'
       OR (v_out->>'selected_count')::int <> 1 THEN
      RAISE EXCEPTION 'the review did not accept the club owner as the destination: %', v_out;
    END IF;
  ELSE
    BEGIN
      PERFORM public.fn_preview_club_assignment(gen_random_uuid(), ARRAY[gen_random_uuid()], gen_random_uuid());
      RAISE EXCEPTION 'a signed-out assignment preview succeeded';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- The corrected apply runs once here, always, and writes nothing: it is asked
-- to move a member who does not exist. With a real club it is sent to that
-- club's owner, so it takes the new owner branch and is then refused for the
-- member; on an empty copy it is refused for the destination. A full move to
-- the owner was proved on a local PostgreSQL against production's bodies
-- (docs/changelog/2026-12-31-the-club-owner-is-a-transfer-destination.md).

-- @probe-for: smarter_private.apply_club_assignment
DO $probe$
DECLARE v_club uuid; v_owner uuid; v_reason text; v_expected text := 'agent_not_active_in_club';
BEGIN
  SELECT c.id, c.owner_id INTO v_club, v_owner
    FROM public.clubs c
    JOIN public.club_members om ON om.club_id = c.id AND om.user_id = c.owner_id AND om.role = 'owner'
   WHERE public.fn_cashier_member_is_active(om.club_id, om.user_id)
   ORDER BY c.id
   LIMIT 1;
  IF v_owner IS NULL THEN
    v_club := gen_random_uuid(); v_owner := gen_random_uuid();
  ELSE
    v_expected := 'member_not_active_in_club';
  END IF;
  BEGIN
    PERFORM smarter_private.apply_club_assignment(false, v_owner, v_club,
      ARRAY[gen_random_uuid()], v_owner, gen_random_uuid(), NULL);
    RAISE EXCEPTION 'a move of a member who does not exist was applied';
  EXCEPTION WHEN invalid_parameter_value THEN
    GET STACKED DIAGNOSTICS v_reason = MESSAGE_TEXT;
    IF v_reason <> v_expected THEN
      RAISE EXCEPTION 'the apply refused for the wrong reason: % (expected %)', v_reason, v_expected;
    END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
