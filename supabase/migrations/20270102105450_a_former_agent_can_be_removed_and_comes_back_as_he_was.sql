-- 20270102105450_a_former_agent_can_be_removed_and_comes_back_as_he_was.sql
--
-- A FORMER AGENT CAN BE REMOVED, AND COMES BACK AS HE WAS (2027-01-02).
--
-- WHY. Two doors asked whether a record exists where they meant whether anything is still open on it.
--   1. fn_remove_settled_club_member refused anybody with a row in agents. The club keeps that row for
--      good, so whoever was an agent for one hour could never be removed from the club again.
--   2. apply_club_role counted every membership under an agent, ended ones too. A removed player is on
--      no list and cannot be moved, so the agent above him could never be made a player.
--
-- WHAT. One count, smarter_private.members_in_force_under, for both: a membership counts only while it
-- is in force. Removing an agent is refused for what is still open, and each is named: chips, promo
-- chips, credit, commission the club still owes him, players under him. The agent record is suspended
-- while he is away and nothing of it is deleted; Bring Back makes him an agent again on the terms he
-- had. One who joins again by himself is a player: an agency is given by the club.
--
-- Because an agent may now change while somebody under him is away, a member whose membership comes
-- into force again under somebody who leads nobody stands under the club's owner (owner, 2026-10-25).
-- Becoming a player is now refused for chips in the promo wallet too; they would have been stranded.
-- Commission does not refuse it, as before (tests/a-demotion-closes-the-books.law.test.ts): he stays a
-- member and the weekly close pays him.
--
-- No chips move here, and no row is changed by installing it.
--
-- @replaces-md5: public.fn_guard_membership_lifecycle_write()=8a72d76f51c5fc08e5424eb5b0db1493
-- @replaces-md5: public.fn_remove_settled_club_member(uuid,uuid)=768427efa6043411d19481bc0b260607
-- @replaces-md5: public.fn_bring_back_club_member(uuid,uuid)=cc2687069b234bcdde3f5d688f7ae546
-- @replaces-md5: smarter_private.apply_club_role(boolean,uuid,uuid,text,uuid,numeric,numeric,boolean,numeric)=599a2d000989ecc68536b365aa22e4ae
-- @replaces-md5: smarter_private.members_in_force_under(uuid,uuid)=none
-- @replaces-md5: smarter_private.leads_members(uuid,uuid)=none
-- @live-proof: md5(pg_get_functiondef('public.fn_guard_membership_lifecycle_write()'::regprocedure)) = 'bd58d15ee8d391133e2d06895fd562d9'
-- @live-proof: md5(pg_get_functiondef('public.fn_remove_settled_club_member(uuid,uuid)'::regprocedure)) = 'afd2e5913fff2afc0efc5abda542d62a'
-- @live-proof: md5(pg_get_functiondef('public.fn_bring_back_club_member(uuid,uuid)'::regprocedure)) = '1caa92a1e8158d0a6c5e432a1469d4c2'
-- @live-proof: md5(pg_get_functiondef('smarter_private.apply_club_role(boolean,uuid,uuid,text,uuid,numeric,numeric,boolean,numeric)'::regprocedure)) = '6695ce958e40bc212d6c983a3040513c'
-- @live-proof: NOT has_function_privilege('authenticated','smarter_private.members_in_force_under(uuid,uuid)','EXECUTE') AND NOT has_function_privilege('anon','smarter_private.leads_members(uuid,uuid)','EXECUTE')

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

-- Who stands under a member now. In force is what can be moved: the question apply_club_assignment asks.
CREATE FUNCTION smarter_private.members_in_force_under(p_club_id uuid, p_user_id uuid)
RETURNS integer
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'pg_temp'
AS $$
  SELECT count(*)::integer FROM public.club_members m
   WHERE m.club_id = p_club_id AND m.user_id <> p_user_id
     AND (m.agent_id = p_user_id OR m.parent_agent_id = p_user_id)
     AND m.membership_lifecycle_status = 'active'
     AND public.fn_cashier_member_is_active(m.club_id, m.user_id)
$$;
REVOKE ALL ON FUNCTION smarter_private.members_in_force_under(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON FUNCTION smarter_private.members_in_force_under(uuid, uuid) IS
  'How many members whose membership is in force stand under this one.';

CREATE FUNCTION smarter_private.leads_members(p_club_id uuid, p_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'pg_temp'
AS $$
  SELECT EXISTS (SELECT 1 FROM public.club_members m
    WHERE m.club_id = p_club_id AND m.user_id = p_user_id
      AND m.role IN ('owner', 'co_owner', 'admin', 'super_agent', 'agent', 'sub_agent')
      AND m.membership_lifecycle_status = 'active'
      AND public.fn_cashier_member_is_active(m.club_id, m.user_id))
$$;
REVOKE ALL ON FUNCTION smarter_private.leads_members(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON FUNCTION smarter_private.leads_members(uuid, uuid) IS
  'True while this member may have members under them: an owner, staff or agent whose membership is in force.';

-- It writes the club_members row it guards and, now, one link in agents; the guard on new money functions
-- asks for a row first.
INSERT INTO public.ca_money_rpc_registry (proname, status, notes) VALUES
  ('fn_guard_membership_lifecycle_write', 'system', 'Trigger on club_members. Moves no chips: it reads the balances only to refuse an ending membership that still holds some, and writes the role, agent_id and agents.parent_agent_id of a member coming back.')
ON CONFLICT (proname) DO NOTHING;

DO $patch$
DECLARE
  c_fn constant regprocedure := 'public.fn_guard_membership_lifecycle_write()'::regprocedure;
  v_def text := pg_get_functiondef(c_fn);
  v_acl aclitem[] := (SELECT proacl FROM pg_proc WHERE oid = c_fn);
  r record;
BEGIN
  IF md5(v_def) IS DISTINCT FROM '8a72d76f51c5fc08e5424eb5b0db1493' THEN
    RAISE EXCEPTION 'FORMER_AGENT: fn_guard_membership_lifecycle_write is not the definition this was proved against';
  END IF;
  FOR r IN SELECT * FROM (VALUES
    ($o0$  v_refusal text;
BEGIN
$o0$, $n0$  v_refusal text;
  v_was_in_force boolean;
BEGIN
$n0$),
    ($o1$  RETURN NEW;
END
$o1$, $n1$
  -- COMING BACK (20270102105450). An agency is given by the club: a removed agent who joins again by
  -- himself is a player. Club staff bring him back as he was (fn_bring_back_club_member).
  IF OLD.membership_lifecycle_status = 'departed' AND NEW.membership_lifecycle_status = 'active'
     AND NEW.role IN ('super_agent', 'agent', 'sub_agent') AND auth.uid() = NEW.user_id THEN
    NEW.role := 'player';
  END IF;

  -- His agent was free to change while this membership was out of force. If he leads nobody now, the
  -- member stands under the club's owner, as one with no agent does (owner, 2026-10-25).
  v_was_in_force := OLD.membership_lifecycle_status = 'active' AND COALESCE(OLD.status, 'active') IN ('active', 'approved');
  IF NOT COALESCE(v_was_in_force, false) AND NEW.membership_lifecycle_status = 'active'
     AND COALESCE(NEW.status, 'active') IN ('active', 'approved') AND NEW.agent_id IS NOT NULL
     AND NOT smarter_private.leads_members(NEW.club_id, NEW.agent_id) THEN
    NEW.agent_id := (SELECT nullif(c.owner_id, NEW.user_id) FROM public.clubs c WHERE c.id = NEW.club_id);
    UPDATE public.agents a SET parent_agent_id = NULL, updated_at = now()
     WHERE a.club_id = NEW.club_id AND a.user_id = NEW.user_id AND a.parent_agent_id IS NOT NULL;
  END IF;
  RETURN NEW;
END
$n1$)
  ) AS x(was, now_is) LOOP
    IF (length(v_def) - length(replace(v_def, r.was, ''))) / length(r.was) <> 1 THEN
      RAISE EXCEPTION 'FORMER_AGENT: a part of fn_guard_membership_lifecycle_write did not match exactly once: %', left(r.was, 80);
    END IF;
    v_def := replace(v_def, r.was, r.now_is);
  END LOOP;
  EXECUTE v_def;
  IF (SELECT proacl FROM pg_proc WHERE oid = c_fn) IS DISTINCT FROM v_acl THEN
    RAISE EXCEPTION 'FORMER_AGENT: fn_guard_membership_lifecycle_write changed who may call it';
  END IF;
  IF md5(pg_get_functiondef(c_fn)) IS DISTINCT FROM 'bd58d15ee8d391133e2d06895fd562d9' THEN
    RAISE EXCEPTION 'FORMER_AGENT: fn_guard_membership_lifecycle_write post-image mismatch: %', md5(pg_get_functiondef(c_fn));
  END IF;
END $patch$;

DO $patch$
DECLARE
  c_fn constant regprocedure := 'public.fn_remove_settled_club_member(uuid,uuid)'::regprocedure;
  v_def text := pg_get_functiondef(c_fn);
  v_acl aclitem[] := (SELECT proacl FROM pg_proc WHERE oid = c_fn);
  r record;
BEGIN
  IF md5(v_def) IS DISTINCT FROM '768427efa6043411d19481bc0b260607' THEN
    RAISE EXCEPTION 'FORMER_AGENT: fn_remove_settled_club_member is not the definition this was proved against';
  END IF;
  FOR r IN SELECT * FROM (VALUES
    ($o2$  v_changed integer := 0;
BEGIN
$o2$, $n2$  v_changed integer := 0;
  v_agent public.agents%ROWTYPE;
  v_under integer;
  v_owed numeric;
  v_left text[] := '{}';
BEGIN
$n2$),
    ($o3$  PERFORM pg_advisory_xact_lock(hashtextextended('cashier-hierarchy:' || p_club_id::text, 0));
$o3$, $n3$  -- The agreement first, then the hierarchy: the order of a role change and of a move.
  PERFORM pg_advisory_xact_lock(hashtextextended('agent-agreement:' || p_club_id::text, 0));
  PERFORM pg_advisory_xact_lock(hashtextextended('cashier-hierarchy:' || p_club_id::text, 0));
$n3$),
    ($o4$  IF EXISTS (
    SELECT 1 FROM public.agents a
     WHERE a.club_id = p_club_id AND a.user_id = p_user_id
     FOR UPDATE
  ) THEN
    RETURN jsonb_build_object(
      'success', false,
      'error', 'Demote And Settle This Agent Wallet Before Removing The Membership'
    );
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.club_members cm
     WHERE cm.club_id = p_club_id
       AND cm.user_id <> p_user_id
       AND cm.membership_lifecycle_status = 'active'
       AND (
         cm.agent_id = p_user_id
         OR cm.parent_agent_id = p_user_id
       )
  ) THEN
    RETURN jsonb_build_object(
      'success', false,
      'error', 'Reassign This Member''s Downline Before Removing Them'
    );
  END IF;
$o4$, $n4$  -- The club keeps the record of everybody who was ever an agent (20270102105450). Having the record
  -- is no reason to refuse; what is still open on it is, and each is named.
  SELECT * INTO v_agent FROM public.agents a
   WHERE a.club_id = p_club_id AND a.user_id = p_user_id FOR UPDATE;
  IF FOUND THEN
    IF COALESCE(v_agent.agent_wallet_balance, 0) <> 0 THEN
      v_left := v_left || format('%s Chips In Their Agent Wallet', trim(to_char(v_agent.agent_wallet_balance, 'FM999,999,999,990.00')));
    END IF;
    IF COALESCE(v_agent.promo_wallet_balance, 0) <> 0 THEN
      v_left := v_left || format('%s Promo Chips', trim(to_char(v_agent.promo_wallet_balance, 'FM999,999,999,990.00')));
    END IF;
    v_owed := greatest(COALESCE(v_agent.credit_used, 0), CASE WHEN NOT COALESCE(v_agent.is_prepaid, false)
      THEN COALESCE(v_agent.credit_limit, 0) - COALESCE(v_agent.agent_wallet_balance, 0) ELSE 0 END);
    IF v_owed > 0 THEN
      v_left := v_left || format('%s Credit Owed', trim(to_char(v_owed, 'FM999,999,999,990.00')));
    END IF;
    v_owed := public.fn_agent_unsettled_commission(p_club_id, p_user_id);
    IF v_owed <> 0 THEN
      v_left := v_left || format('%s Commission Unpaid', trim(to_char(v_owed, 'FM999,999,999,990.00')));
    END IF;
  END IF;
  v_under := smarter_private.members_in_force_under(p_club_id, p_user_id);
  IF v_under > 0 THEN
    v_left := v_left || CASE WHEN v_under = 1 THEN '1 Player Under Them' ELSE v_under || ' Players Under Them' END;
  END IF;
  IF cardinality(v_left) > 0 THEN
    RETURN jsonb_build_object('success', false, 'error', 'Settle First: ' || array_to_string(v_left, ', ') || '.');
  END IF;
$n4$),
    ($o5$      'membership_lifecycle_status', v_target.membership_lifecycle_status
    ),
$o5$, $n5$      'membership_lifecycle_status', v_target.membership_lifecycle_status,
      'agent_status', v_agent.status
    ),
$n5$),
    ($o6$  RETURN jsonb_build_object(
    'success', true, 'already_departed', false, 'user_id', p_user_id,
$o6$, $n6$  -- He runs nothing while he is away. The record itself stays as it is.
  UPDATE public.agents a SET status = 'suspended', updated_at = now()
   WHERE a.club_id = p_club_id AND a.user_id = p_user_id AND a.status = 'active';

  RETURN jsonb_build_object(
    'success', true, 'already_departed', false, 'user_id', p_user_id,
$n6$)
  ) AS x(was, now_is) LOOP
    IF (length(v_def) - length(replace(v_def, r.was, ''))) / length(r.was) <> 1 THEN
      RAISE EXCEPTION 'FORMER_AGENT: a part of fn_remove_settled_club_member did not match exactly once: %', left(r.was, 80);
    END IF;
    v_def := replace(v_def, r.was, r.now_is);
  END LOOP;
  EXECUTE v_def;
  IF (SELECT proacl FROM pg_proc WHERE oid = c_fn) IS DISTINCT FROM v_acl THEN
    RAISE EXCEPTION 'FORMER_AGENT: fn_remove_settled_club_member changed who may call it';
  END IF;
  IF md5(pg_get_functiondef(c_fn)) IS DISTINCT FROM 'afd2e5913fff2afc0efc5abda542d62a' THEN
    RAISE EXCEPTION 'FORMER_AGENT: fn_remove_settled_club_member post-image mismatch: %', md5(pg_get_functiondef(c_fn));
  END IF;
END $patch$;

DO $patch$
DECLARE
  c_fn constant regprocedure := 'public.fn_bring_back_club_member(uuid,uuid)'::regprocedure;
  v_def text := pg_get_functiondef(c_fn);
  v_acl aclitem[] := (SELECT proacl FROM pg_proc WHERE oid = c_fn);
  r record;
BEGIN
  IF md5(v_def) IS DISTINCT FROM 'cc2687069b234bcdde3f5d688f7ae546' THEN
    RAISE EXCEPTION 'FORMER_AGENT: fn_bring_back_club_member is not the definition this was proved against';
  END IF;
  FOR r IN SELECT * FROM (VALUES
    ($o7$  v_status text;
  v_admission jsonb;
$o7$, $n7$  v_status text;
  v_agent_status text;
  v_admission jsonb;
$n7$),
    ($o8$  PERFORM pg_advisory_xact_lock(hashtextextended('cashier-hierarchy:' || p_club_id::text, 0));
$o8$, $n8$  PERFORM pg_advisory_xact_lock(hashtextextended('agent-agreement:' || p_club_id::text, 0));
  PERFORM pg_advisory_xact_lock(hashtextextended('cashier-hierarchy:' || p_club_id::text, 0));
$n8$),
    ($o9$  SELECT a.before_state ->> 'status' INTO v_status FROM public.audit_trail a
$o9$, $n9$  SELECT a.before_state ->> 'status', a.before_state ->> 'agent_status' INTO v_status, v_agent_status
    FROM public.audit_trail a
$n9$),
    ($o10$  RETURN jsonb_build_object('success', true, 'already_back', false, 'user_id', p_user_id,
$o10$, $n10$  -- An agent when he was removed is an agent again, on the terms he had.
  IF v_agent_status = 'active' AND v_target.role IN ('super_agent', 'agent', 'sub_agent') THEN
    UPDATE public.agents a SET status = 'active', updated_at = now()
     WHERE a.club_id = p_club_id AND a.user_id = p_user_id AND a.status = 'suspended';
  END IF;

  RETURN jsonb_build_object('success', true, 'already_back', false, 'user_id', p_user_id,
$n10$)
  ) AS x(was, now_is) LOOP
    IF (length(v_def) - length(replace(v_def, r.was, ''))) / length(r.was) <> 1 THEN
      RAISE EXCEPTION 'FORMER_AGENT: a part of fn_bring_back_club_member did not match exactly once: %', left(r.was, 80);
    END IF;
    v_def := replace(v_def, r.was, r.now_is);
  END LOOP;
  EXECUTE v_def;
  IF (SELECT proacl FROM pg_proc WHERE oid = c_fn) IS DISTINCT FROM v_acl THEN
    RAISE EXCEPTION 'FORMER_AGENT: fn_bring_back_club_member changed who may call it';
  END IF;
  IF md5(pg_get_functiondef(c_fn)) IS DISTINCT FROM '1caa92a1e8158d0a6c5e432a1469d4c2' THEN
    RAISE EXCEPTION 'FORMER_AGENT: fn_bring_back_club_member post-image mismatch: %', md5(pg_get_functiondef(c_fn));
  END IF;
END $patch$;

DO $patch$
DECLARE
  c_fn constant regprocedure := 'smarter_private.apply_club_role(boolean,uuid,uuid,text,uuid,numeric,numeric,boolean,numeric)'::regprocedure;
  v_def text := pg_get_functiondef(c_fn);
  v_acl aclitem[] := (SELECT proacl FROM pg_proc WHERE oid = c_fn);
  r record;
BEGIN
  IF md5(v_def) IS DISTINCT FROM '599a2d000989ecc68536b365aa22e4ae' THEN
    RAISE EXCEPTION 'FORMER_AGENT: apply_club_role is not the definition this was proved against';
  END IF;
  FOR r IN SELECT * FROM (VALUES
    ($o11$  SELECT role INTO v_old_role FROM club_members
   WHERE club_id = p_club_id AND user_id = p_user_id
     AND status IN ('active','approved')
   FOR UPDATE;
$o11$, $n11$  -- Nobody joins or comes back under this member between the count below and the change.
  PERFORM pg_advisory_xact_lock(hashtextextended('cashier-hierarchy:' || p_club_id::text, 0));
  SELECT role INTO v_old_role FROM club_members
   WHERE club_id = p_club_id AND user_id = p_user_id
     AND status IN ('active','approved')
   FOR UPDATE;
$n11$),
    ($o12$    SELECT count(*) INTO v_downline FROM club_members
     WHERE club_id = p_club_id AND agent_id = p_user_id;
$o12$, $n12$    -- Memberships in force only (20270102105450). It counted players who had left, and nobody can move those.
    v_downline := smarter_private.members_in_force_under(p_club_id, p_user_id);
$n12$),
    ($o13$    IF COALESCE(v_float, 0) > 0 OR COALESCE(v_owed, 0) > 0 THEN
$o13$, $n13$    IF EXISTS (SELECT 1 FROM agents a WHERE a.club_id = p_club_id AND a.user_id = p_user_id AND a.promo_wallet_balance > 0) THEN
      RETURN jsonb_build_object('success', false, 'needs_settlement', true,
        'error', 'this member cannot become a player yet: their promo wallet still holds '
                 || (SELECT trim(to_char(a.promo_wallet_balance, 'FM999,999,999,990.00')) FROM agents a WHERE a.club_id = p_club_id AND a.user_id = p_user_id)
                 || ' chips. Claim them back first, because a player cannot spend an agent''s promo wallet.');
    END IF;

    IF COALESCE(v_float, 0) > 0 OR COALESCE(v_owed, 0) > 0 THEN
$n13$)
  ) AS x(was, now_is) LOOP
    IF (length(v_def) - length(replace(v_def, r.was, ''))) / length(r.was) <> 1 THEN
      RAISE EXCEPTION 'FORMER_AGENT: a part of apply_club_role did not match exactly once: %', left(r.was, 80);
    END IF;
    v_def := replace(v_def, r.was, r.now_is);
  END LOOP;
  EXECUTE v_def;
  IF (SELECT proacl FROM pg_proc WHERE oid = c_fn) IS DISTINCT FROM v_acl THEN
    RAISE EXCEPTION 'FORMER_AGENT: apply_club_role changed who may call it';
  END IF;
  IF md5(pg_get_functiondef(c_fn)) IS DISTINCT FROM '6695ce958e40bc212d6c983a3040513c' THEN
    RAISE EXCEPTION 'FORMER_AGENT: apply_club_role post-image mismatch: %', md5(pg_get_functiondef(c_fn));
  END IF;
END $patch$;

-- A removal, a return and a role change each need somebody's live sign-in, so this proves that the
-- bodies run and refuse a stranger; tests/unit/aFormerAgentCanBeRemoved.pg.test.ts runs every path.
-- @probe-exempt: public.fn_guard_membership_lifecycle_write is a trigger on club_members; the PostgreSQL test drives it through both doors
-- @probe-exempt: smarter_private.apply_club_role changes a member's role; exact post-image compared above, its changed lines run on PostgreSQL in the test
-- @probe-for: smarter_private.members_in_force_under, smarter_private.leads_members, public.fn_remove_settled_club_member, public.fn_bring_back_club_member
DO $probe$
DECLARE v_nobody uuid := gen_random_uuid(); v_answer jsonb;
BEGIN
  IF smarter_private.members_in_force_under(v_nobody, v_nobody) <> 0 OR smarter_private.leads_members(v_nobody, v_nobody) THEN
    RAISE EXCEPTION 'FORMER_AGENT: nobody leads somebody';
  END IF;
  PERFORM set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-000000000001","role":"authenticated"}', true);
  BEGIN
    v_answer := public.fn_remove_settled_club_member(v_nobody, v_nobody);
    IF v_answer ->> 'success' IS DISTINCT FROM 'false' THEN RAISE EXCEPTION 'FORMER_AGENT: a stranger removed somebody'; END IF;
  EXCEPTION WHEN invalid_authorization_specification THEN NULL; -- signed out is refused first
  END;
  BEGIN
    v_answer := public.fn_bring_back_club_member(v_nobody, v_nobody);
    IF v_answer ->> 'success' IS DISTINCT FROM 'false' THEN RAISE EXCEPTION 'FORMER_AGENT: a stranger brought somebody back'; END IF;
  EXCEPTION WHEN invalid_authorization_specification THEN NULL;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
