-- 20270102132029_an_account_closes_once_nothing_is_open_on_its_agent_record.sql
--
-- AN ACCOUNT CLOSES ONCE NOTHING IS OPEN ON ITS AGENT RECORD (2027-01-02).
--
-- WHY. fn_close_account refused anybody with a row in agents, in any club. The club keeps that row for good,
-- so whoever was an agent once could never close the account, and was told to have the agent role removed,
-- which had long been done. It is the fault 20270102105450 took out of removing a member.
--
-- WHAT. One list of what is still open on an agent record, smarter_private.agent_record_open, asked by the
-- removal and by the closing, in the same words: chips, promo chips, credit, commission unpaid. Players under
-- them still refuse, as before, and now only members in force count, as for a removal. The record is suspended
-- and kept.
--
-- ALSO. Commission unpaid was read by asking two questions of every commission row. Paid weeks keep their rows
-- open (settled_at is null), so a person with 271,938 rows waited 13 seconds and an API call gives up at 8.
-- smarter_private.agent_commission_open reads only the time no paid week covers: 2 milliseconds for 1,954,591
-- rows. Compared on production for the 78 agents with up to 20,000 open rows: the same answer for all 78.
-- The financial check before a closing now asks it too. It counted commission from before a club's launch,
-- which the club's books leave out and nobody can ever be paid.
--
-- AND A CASH OUT THAT IS FINISHED. Removing a member also refused whoever had an approved cash out, and the agent
-- who approved it. Approving is the end of one: the chips have moved. On production 37 were approved and none of
-- them was open, so those members could never be removed (the morning certificate of January 2 met it). Only a
-- cash out that is open refuses now, and only an entry of an event that is not over, as in closing an account.
--
-- No chips move here, and no row is changed by installing it.
--
-- @replaces-md5: public.fn_close_account(uuid)=2209e8d64aff6ba4650c9a42ffc7dbd1
-- @replaces-md5: public.fn_remove_settled_club_member(uuid,uuid)=afd2e5913fff2afc0efc5abda542d62a
-- @replaces-md5: public.fn_agent_unsettled_commission(uuid,uuid)=bde8e6d704d903436b695dd303d2cd49
-- @replaces-md5: public.fn_ca_gdpr_financial_precheck(uuid)=d2ddae3b6a49bddd66d6670811d17182
-- @replaces-md5: smarter_private.agent_commission_open(uuid,uuid)=none
-- @replaces-md5: smarter_private.agent_record_open(uuid,uuid,boolean)=none
-- @live-proof: md5(pg_get_functiondef('public.fn_close_account(uuid)'::regprocedure)) = '7e4adc59a6738cd4b4f3fca98be38ee2'
-- @live-proof: md5(pg_get_functiondef('public.fn_remove_settled_club_member(uuid,uuid)'::regprocedure)) = '96e4bbbf3e6995cfb8b17a28115c6896'
-- @live-proof: md5(pg_get_functiondef('public.fn_agent_unsettled_commission(uuid,uuid)'::regprocedure)) = '817dc8121ac16a5bdc756a226488b0bb'
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_gdpr_financial_precheck(uuid)'::regprocedure)) = 'cbe98b8c57741153b8e832ae0542eeda'
-- @live-proof: NOT has_function_privilege('authenticated','smarter_private.agent_commission_open(uuid,uuid)','EXECUTE') AND NOT has_function_privilege('service_role','smarter_private.agent_record_open(uuid,uuid,boolean)','EXECUTE')

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

-- Commission earned, not yet paid and covered by no paid week. Who may ask is decided by the callers.
CREATE FUNCTION smarter_private.agent_commission_open(p_club_id uuid, p_user_id uuid)
RETURNS numeric
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'pg_temp'
AS $$
  SELECT COALESCE(sum(ac.amount), 0)::numeric
    FROM unnest(
           tstzmultirange(tstzrange(public.fn_ca_launch_accounting_cutoff('club', p_club_id), NULL))
           - COALESCE((SELECT range_agg(tstzrange(s.period_start, s.period_end))
                         FROM public.agent_commission_settlements s
                        WHERE s.club_id = p_club_id AND s.user_id = p_user_id), '{}'::tstzmultirange)) AS gap
    JOIN public.agent_commissions ac
      ON ac.club_id = p_club_id AND ac.user_id = p_user_id AND ac.settled_at IS NULL
     AND ac.created_at >= COALESCE(lower(gap), '-infinity') AND ac.created_at < COALESCE(upper(gap), 'infinity')
$$;
REVOKE ALL ON FUNCTION smarter_private.agent_commission_open(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON FUNCTION smarter_private.agent_commission_open(uuid, uuid) IS
  'Commission a member earned in a club that no paid week covers.';

-- What is still open on the record a club keeps of an agent, in words. Empty when there is no record.
CREATE FUNCTION smarter_private.agent_record_open(p_club_id uuid, p_user_id uuid, p_to_themselves boolean DEFAULT false)
RETURNS text[]
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  v_agent public.agents%ROWTYPE;
  v_owed numeric;
  v_left text[] := '{}';
BEGIN
  SELECT * INTO v_agent FROM public.agents a
   WHERE a.club_id = p_club_id AND a.user_id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN RETURN v_left; END IF;
  IF COALESCE(v_agent.agent_wallet_balance, 0) <> 0 THEN
    v_left := v_left || format('%s Chips In %s Agent Wallet', trim(to_char(v_agent.agent_wallet_balance, 'FM999,999,999,990.00')),
      CASE WHEN p_to_themselves THEN 'Your' ELSE 'Their' END);
  END IF;
  IF COALESCE(v_agent.promo_wallet_balance, 0) <> 0 THEN
    v_left := v_left || format('%s Promo Chips', trim(to_char(v_agent.promo_wallet_balance, 'FM999,999,999,990.00')));
  END IF;
  v_owed := greatest(COALESCE(v_agent.credit_used, 0), CASE WHEN NOT COALESCE(v_agent.is_prepaid, false)
    THEN COALESCE(v_agent.credit_limit, 0) - COALESCE(v_agent.agent_wallet_balance, 0) ELSE 0 END);
  IF v_owed > 0 THEN
    v_left := v_left || format('%s Credit Owed', trim(to_char(v_owed, 'FM999,999,999,990.00')));
  END IF;
  v_owed := smarter_private.agent_commission_open(p_club_id, p_user_id);
  IF v_owed <> 0 THEN
    v_left := v_left || format('%s Commission Unpaid', trim(to_char(v_owed, 'FM999,999,999,990.00')));
  END IF;
  RETURN v_left;
END
$function$;
REVOKE ALL ON FUNCTION smarter_private.agent_record_open(uuid, uuid, boolean) FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON FUNCTION smarter_private.agent_record_open(uuid, uuid, boolean) IS
  'What is still open on the record a club keeps of an agent, each in words: chips, promo chips, credit, commission.';

DO $patch$
DECLARE
  c_fn constant regprocedure := 'public.fn_agent_unsettled_commission(uuid,uuid)'::regprocedure;
  v_def text := pg_get_functiondef(c_fn);
  v_acl aclitem[] := (SELECT proacl FROM pg_proc WHERE oid = c_fn);
  r record;
BEGIN
  IF md5(v_def) IS DISTINCT FROM 'bde8e6d704d903436b695dd303d2cd49' THEN
    RAISE EXCEPTION 'CLOSE_ACCOUNT: fn_agent_unsettled_commission is not the definition this was proved against';
  END IF;
  FOR r IN SELECT * FROM (VALUES
    ($o4$  RETURN (
    SELECT COALESCE(SUM(ac.amount), 0)::numeric
      FROM public.agent_commissions ac
     WHERE ac.club_id = p_club_id
       AND ac.user_id = p_user_id
       AND ac.settled_at IS NULL
       AND public.fn_ca_launch_accounting_accepts(ac.club_id,ac.created_at)
       AND NOT EXISTS (SELECT 1 FROM public.agent_commission_settlements s
                        WHERE s.club_id = ac.club_id AND s.user_id = ac.user_id
                          AND ac.created_at >= s.period_start AND ac.created_at < s.period_end));
$o4$, $n4$  RETURN smarter_private.agent_commission_open(p_club_id, p_user_id);
$n4$)
  ) AS x(was, now_is) LOOP
    IF (length(v_def) - length(replace(v_def, r.was, ''))) / length(r.was) <> 1 THEN
      RAISE EXCEPTION 'CLOSE_ACCOUNT: a part of fn_agent_unsettled_commission did not match exactly once: %', left(r.was, 80);
    END IF;
    v_def := replace(v_def, r.was, r.now_is);
  END LOOP;
  EXECUTE v_def;
  IF (SELECT proacl FROM pg_proc WHERE oid = c_fn) IS DISTINCT FROM v_acl THEN
    RAISE EXCEPTION 'CLOSE_ACCOUNT: fn_agent_unsettled_commission changed who may call it';
  END IF;
  IF md5(pg_get_functiondef(c_fn)) IS DISTINCT FROM '817dc8121ac16a5bdc756a226488b0bb' THEN
    RAISE EXCEPTION 'CLOSE_ACCOUNT: fn_agent_unsettled_commission post-image mismatch: %', md5(pg_get_functiondef(c_fn));
  END IF;
END $patch$;

DO $patch$
DECLARE
  c_fn constant regprocedure := 'public.fn_ca_gdpr_financial_precheck(uuid)'::regprocedure;
  v_def text := pg_get_functiondef(c_fn);
  v_acl aclitem[] := (SELECT proacl FROM pg_proc WHERE oid = c_fn);
  r record;
BEGIN
  IF md5(v_def) IS DISTINCT FROM 'd2ddae3b6a49bddd66d6670811d17182' THEN
    RAISE EXCEPTION 'CLOSE_ACCOUNT: fn_ca_gdpr_financial_precheck is not the definition this was proved against';
  END IF;
  FOR r IN SELECT * FROM (VALUES
    ($o5$    SELECT 'club ' || ac.club_id || ': unclaimed commission '
           || trim(to_char(SUM(ac.amount), 'FM999,999,999,990.00'))
           || ' chips, claimable but not yet claimed'
      FROM public.agent_commissions ac
     WHERE ac.user_id = p_user_id AND ac.settled_at IS NULL AND NOT public.fn_agent_commission_paid_by_period(ac.club_id, ac.user_id, ac.created_at)
     GROUP BY ac.club_id
    HAVING round(SUM(ac.amount), 2) <> 0
$o5$, $n5$    SELECT 'club ' || c.id || ': unclaimed commission '
           || trim(to_char(o.amount, 'FM999,999,999,990.00'))
           || ' chips, claimable but not yet claimed'
      FROM public.clubs c
     CROSS JOIN LATERAL (SELECT smarter_private.agent_commission_open(c.id, p_user_id) AS amount OFFSET 0) o
     WHERE round(o.amount, 2) <> 0
$n5$)
  ) AS x(was, now_is) LOOP
    IF (length(v_def) - length(replace(v_def, r.was, ''))) / length(r.was) <> 1 THEN
      RAISE EXCEPTION 'CLOSE_ACCOUNT: a part of fn_ca_gdpr_financial_precheck did not match exactly once: %', left(r.was, 80);
    END IF;
    v_def := replace(v_def, r.was, r.now_is);
  END LOOP;
  EXECUTE v_def;
  IF (SELECT proacl FROM pg_proc WHERE oid = c_fn) IS DISTINCT FROM v_acl THEN
    RAISE EXCEPTION 'CLOSE_ACCOUNT: fn_ca_gdpr_financial_precheck changed who may call it';
  END IF;
  IF md5(pg_get_functiondef(c_fn)) IS DISTINCT FROM 'cbe98b8c57741153b8e832ae0542eeda' THEN
    RAISE EXCEPTION 'CLOSE_ACCOUNT: fn_ca_gdpr_financial_precheck post-image mismatch: %', md5(pg_get_functiondef(c_fn));
  END IF;
END $patch$;

DO $patch$
DECLARE
  c_fn constant regprocedure := 'public.fn_remove_settled_club_member(uuid,uuid)'::regprocedure;
  v_def text := pg_get_functiondef(c_fn);
  v_acl aclitem[] := (SELECT proacl FROM pg_proc WHERE oid = c_fn);
  r record;
BEGIN
  IF md5(v_def) IS DISTINCT FROM 'afd2e5913fff2afc0efc5abda542d62a' THEN
    RAISE EXCEPTION 'CLOSE_ACCOUNT: fn_remove_settled_club_member is not the definition this was proved against';
  END IF;
  FOR r IN SELECT * FROM (VALUES
    ($o0$  v_owed numeric;
  v_left text[] := '{}';
$o0$, $n0$  v_left text[] := '{}';
$n0$),
    ($o1$  IF FOUND THEN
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
$o1$, $n1$  v_left := smarter_private.agent_record_open(p_club_id, p_user_id);
$n1$),
    ($o2$       AND lower(coalesce(tp.status::text, '')) IN ('registered', 'playing')
$o2$, $n2$       AND lower(coalesce(tp.status::text, '')) IN ('registered', 'playing')
       -- An entry of an event that is over holds nobody, whatever its row still says.
       AND upper(coalesce(tr.status::text, '')) NOT IN ('COMPLETED', 'CANCELLED')
$n2$),
    ($o3$       AND cr.status IN ('pending', 'approved')
$o3$, $n3$       -- An approved cash out is finished: its chips moved when it was approved. Only what is open refuses.
       AND (cr.status IN ('pending', 'cancelling', 'completing')
         OR (cr.status = 'approved' AND cr.completed_at IS NULL))
$n3$)
  ) AS x(was, now_is) LOOP
    IF (length(v_def) - length(replace(v_def, r.was, ''))) / length(r.was) <> 1 THEN
      RAISE EXCEPTION 'CLOSE_ACCOUNT: a part of fn_remove_settled_club_member did not match exactly once: %', left(r.was, 80);
    END IF;
    v_def := replace(v_def, r.was, r.now_is);
  END LOOP;
  EXECUTE v_def;
  IF (SELECT proacl FROM pg_proc WHERE oid = c_fn) IS DISTINCT FROM v_acl THEN
    RAISE EXCEPTION 'CLOSE_ACCOUNT: fn_remove_settled_club_member changed who may call it';
  END IF;
  IF md5(pg_get_functiondef(c_fn)) IS DISTINCT FROM '96e4bbbf3e6995cfb8b17a28115c6896' THEN
    RAISE EXCEPTION 'CLOSE_ACCOUNT: fn_remove_settled_club_member post-image mismatch: %', md5(pg_get_functiondef(c_fn));
  END IF;
END $patch$;

DO $preimage$
BEGIN
  IF md5(pg_get_functiondef('public.fn_close_account(uuid)'::regprocedure)) IS DISTINCT FROM '2209e8d64aff6ba4650c9a42ffc7dbd1' THEN
    RAISE EXCEPTION 'CLOSE_ACCOUNT: fn_close_account is not the definition this was proved against';
  END IF;
END $preimage$;

INSERT INTO public.ca_money_rpc_registry (proname, status, notes) VALUES
  ('fn_close_account', 'system', 'Closes an account. Moves no money: it reads every balance only to refuse while one remains.')
ON CONFLICT (proname) DO NOTHING;

CREATE OR REPLACE FUNCTION public.fn_close_account(p_user_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET lock_timeout TO '5s'
AS $function$
DECLARE
  v_status text;
  v_club uuid;
  v_precheck jsonb;
  v_tombstone text;
  v_departed integer := 0;
  v_n integer;
  v_deleted jsonb := '{}'::jsonb;
  v_request_id uuid;
  v_open text[];
BEGIN
  IF p_user_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'no_user');
  END IF;

  -- @lifecycle-exclusive-lock: closing ends the account, so anything that would give this person a new club, seat or wallet waits here and then meets a closed account.
  SELECT p.status INTO v_status FROM public.profiles p WHERE p.id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'profile_not_found');
  END IF;
  IF v_status = 'deleted' THEN
    SELECT g.id INTO v_request_id
      FROM public.gdpr_deletion_requests g
     WHERE g.user_id = p_user_id AND g.status = 'anonymized'
     ORDER BY g.created_at DESC
     LIMIT 1;
    RETURN jsonb_build_object('ok', true, 'already_closed', true, 'request_id', v_request_id);
  END IF;

  -- Serialise with every cashier writer the way the club's departure path
  -- does: the agreement and hierarchy locks of each club (in one order), then the rows.
  FOR v_club IN
    SELECT cm.club_id FROM public.club_members cm WHERE cm.user_id = p_user_id
    UNION SELECT a.club_id FROM public.agents a WHERE a.user_id = p_user_id
     ORDER BY 1
  LOOP
    PERFORM pg_advisory_xact_lock(hashtextextended('agent-agreement:' || v_club::text, 0));
    PERFORM pg_advisory_xact_lock(hashtextextended('cashier-hierarchy:' || v_club::text, 0));
  END LOOP;
  PERFORM 1 FROM public.club_members cm
   WHERE cm.user_id = p_user_id
   ORDER BY cm.club_id
   FOR UPDATE;

  -- Money and authority first: the player settles, then closes.
  IF EXISTS (SELECT 1 FROM public.table_seats ts
              WHERE ts.user_id = p_user_id AND ts.left_at IS NULL) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'seated');
  END IF;
  IF EXISTS (SELECT 1 FROM public.tournament_players tp
               JOIN public.tournaments tr ON tr.id = tp.tournament_id
              WHERE tp.user_id = p_user_id
                AND tp.status IN ('registered', 'playing')
                AND tr.status NOT IN ('COMPLETED', 'CANCELLED')) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'tournament_entry');
  END IF;
  IF EXISTS (SELECT 1 FROM public.cashout_requests cr
              WHERE (cr.player_id = p_user_id OR cr.agent_id = p_user_id)
                AND (cr.status IN ('pending', 'cancelling', 'completing')
                  OR (cr.status = 'approved' AND cr.completed_at IS NULL))) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'pending_cashout');
  END IF;
  IF EXISTS (SELECT 1 FROM public.chip_escrow ce
              WHERE ce.player_id = p_user_id AND ce.released_at IS NULL)
     OR EXISTS (SELECT 1 FROM public.chip_escrow_holds h
                 WHERE h.user_id = p_user_id AND h.status = 'held') THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'escrow');
  END IF;
  IF EXISTS (SELECT 1 FROM public.chip_requests r
              WHERE (r.requester_id = p_user_id OR r.approver_id = p_user_id)
                AND r.status = 'pending') THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'chip_request');
  END IF;
  IF EXISTS (SELECT 1 FROM public.club_members cm
              WHERE cm.user_id = p_user_id
                AND abs(COALESCE(cm.chip_balance, 0)) + abs(COALESCE(cm.held_chips, 0))
                  + abs(COALESCE(cm.locked_chips, 0)) + abs(COALESCE(cm.promo_balance, 0))
                  + abs(COALESCE(cm.credit_used, 0)) + abs(COALESCE(cm.diamonds, 0)) <> 0) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'club_chips');
  END IF;
  IF EXISTS (SELECT 1 FROM public.wallets w
              WHERE w.user_id = p_user_id
                AND (COALESCE(w.balance, 0) <> 0 OR COALESCE(w.locked_balance, 0) <> 0)) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'wallet_balance');
  END IF;
  IF EXISTS (SELECT 1 FROM public.tournament_tickets t
              WHERE t.holder_id = p_user_id AND t.status = 'issued') THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'open_ticket');
  END IF;
  -- A club keeps the record of everybody who was ever an agent (20270102132029). Having the record
  -- refuses nothing; what is still open on it does, and is named as a removal from the club names it.
  FOR v_club IN SELECT a.club_id FROM public.agents a WHERE a.user_id = p_user_id ORDER BY 1 LOOP
    v_open := smarter_private.agent_record_open(v_club, p_user_id, true);
    IF cardinality(v_open) > 0 THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'club_agent', 'open', array_to_string(v_open, ', '),
        'club', (SELECT c.name FROM public.clubs c WHERE c.id = v_club));
    END IF;
  END LOOP;
  -- A removed player is on no list and cannot be moved: only members in force count.
  IF EXISTS (SELECT 1 FROM (SELECT DISTINCT cm.club_id FROM public.club_members cm
                             WHERE cm.user_id <> p_user_id
                               AND (cm.agent_id = p_user_id OR cm.parent_agent_id = p_user_id)) c
              WHERE smarter_private.members_in_force_under(c.club_id, p_user_id) > 0) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'downline');
  END IF;
  IF EXISTS (SELECT 1 FROM public.clubs c
              WHERE c.owner_id = p_user_id AND c.lifecycle_status = 'active') THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'club_owner');
  END IF;
  IF EXISTS (SELECT 1 FROM public.club_members cm
               JOIN public.clubs c ON c.id = cm.club_id
              WHERE cm.user_id = p_user_id
                AND cm.membership_lifecycle_status = 'active'
                AND c.lifecycle_status = 'active'
                AND cm.role IN ('owner', 'club_owner', 'co_owner', 'admin', 'club_admin')) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'club_staff');
  END IF;
  IF EXISTS (SELECT 1 FROM public.unions u WHERE u.owner_id = p_user_id) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'union_owner');
  END IF;
  v_precheck := public.fn_ca_gdpr_financial_precheck(p_user_id);
  IF NOT COALESCE((v_precheck ->> 'clear')::boolean, false) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'financial',
                              'blockers', v_precheck -> 'blockers');
  END IF;

  -- Leave every club the way the club's departure path does. The row stays.
  INSERT INTO public.audit_trail(
    actor_id, actor_role, action, target_type, target_id, club_id,
    before_state, after_state, reason
  )
  SELECT p_user_id, 'player', 'depart_club_member', 'membership', cm.user_id, cm.club_id,
         jsonb_build_object('user_id', cm.user_id, 'role', cm.role,
                            'status', cm.status::text,
                            'membership_lifecycle_status', cm.membership_lifecycle_status,
                            'agent_status', (SELECT a.status FROM public.agents a
                                              WHERE a.club_id = cm.club_id AND a.user_id = cm.user_id)),
         jsonb_build_object('departed', true, 'is_active', false,
                            'membership_lifecycle_status', 'departed',
                            'user_id', cm.user_id),
         'Account Closed'
    FROM public.club_members cm
    JOIN public.clubs c ON c.id = cm.club_id
   WHERE cm.user_id = p_user_id
     AND cm.membership_lifecycle_status = 'active'
     AND c.lifecycle_status = 'active';

  PERFORM set_config('app.club_membership_lifecycle_write', 'depart', true);
  UPDATE public.club_members cm
     SET status = CASE WHEN c.asset = 'diamonds' THEN cm.status ELSE 'suspended' END,
         is_active = false,
         membership_lifecycle_status = 'departed',
         departed_at = clock_timestamp(),
         departed_by = p_user_id,
         departure_reason = 'Account Closed',
         display_name = NULL,
         updated_at = clock_timestamp()
    FROM public.clubs c
   WHERE c.id = cm.club_id
     AND cm.user_id = p_user_id
     AND cm.membership_lifecycle_status = 'active'
     AND c.lifecycle_status = 'active';
  GET DIAGNOSTICS v_departed = ROW_COUNT;
  -- A membership that had already ended keeps its history, not the name.
  UPDATE public.club_members cm
     SET display_name = NULL, updated_at = clock_timestamp()
    FROM public.clubs c
   WHERE c.id = cm.club_id
     AND cm.user_id = p_user_id
     AND cm.display_name IS NOT NULL
     AND c.lifecycle_status = 'active';
  PERFORM set_config('app.club_membership_lifecycle_write', '', true);

  -- They run nothing from here on. The agent record itself stays as it is, with the club's books.
  UPDATE public.agents a SET status = 'suspended', updated_at = now()
    FROM public.clubs c
   WHERE c.id = a.club_id AND c.lifecycle_status = 'active'
     AND a.user_id = p_user_id AND a.status = 'active';

  -- The personal, non-financial rows go.
  DELETE FROM public.friendships f WHERE f.user_id = p_user_id OR f.friend_id = p_user_id;
  GET DIAGNOSTICS v_n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('friendships', v_n);
  DELETE FROM public.friend_requests fr WHERE fr.sender_id = p_user_id OR fr.recipient_id = p_user_id;
  GET DIAGNOSTICS v_n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('friend_requests', v_n);
  DELETE FROM public.user_sessions s WHERE s.user_id = p_user_id;
  GET DIAGNOSTICS v_n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('user_sessions', v_n);
  DELETE FROM public.user_mfa_factors m WHERE m.user_id = p_user_id;
  GET DIAGNOSTICS v_n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('user_mfa_factors', v_n);
  DELETE FROM public.account_sign_in_devices sd WHERE sd.user_id = p_user_id;
  GET DIAGNOSTICS v_n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('account_sign_in_devices', v_n);
  DELETE FROM public.push_subscriptions ps WHERE ps.user_id = p_user_id;
  GET DIAGNOSTICS v_n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('push_subscriptions', v_n);
  DELETE FROM public.user_notification_preferences np WHERE np.user_id = p_user_id;
  GET DIAGNOSTICS v_n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('user_notification_preferences', v_n);
  DELETE FROM public.notifications n
   WHERE n.user_id = p_user_id
     AND NOT EXISTS (SELECT 1 FROM public.accounting_invoice_deliveries d
                      WHERE d.notification_id = n.id)
     AND NOT EXISTS (SELECT 1 FROM public.push_outbox o
                      WHERE o.accounting_notification_id = n.id);
  GET DIAGNOSTICS v_n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('notifications', v_n);

  -- Their pictures go with them: the avatar record (a custom avatar's image
  -- link and the words that described them) and the profile editor's media
  -- library with its albums. The World Hub removes the files themselves
  -- through the Storage API once this has answered ok.
  DELETE FROM public.user_avatars ua WHERE ua.user_id = p_user_id;
  GET DIAGNOSTICS v_n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('user_avatars', v_n);
  DELETE FROM public.user_media um WHERE um.user_id = p_user_id;
  GET DIAGNOSTICS v_n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('user_media', v_n);
  DELETE FROM public.user_albums al WHERE al.user_id = p_user_id;
  GET DIAGNOSTICS v_n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('user_albums', v_n);
  -- Where they last were, and the trail of where they had been.
  DELETE FROM public.ca_presence_location pl WHERE pl.user_id = p_user_id;
  GET DIAGNOSTICS v_n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('ca_presence_location', v_n);
  DELETE FROM public.ca_presence_location_history ph WHERE ph.user_id = p_user_id;
  GET DIAGNOSTICS v_n = ROW_COUNT; v_deleted := v_deleted || jsonb_build_object('ca_presence_location_history', v_n);

  -- The person leaves the profile; the id stays for the journals.
  v_tombstone := 'deleted-' || left(replace(p_user_id::text, '-', ''), 12);
  UPDATE public.profiles SET
    username = v_tombstone,
    full_name = NULL, display_name = NULL, first_name = NULL, last_name = NULL,
    alias = NULL, status_text = NULL, bio = NULL,
    email = NULL, phone = NULL,
    city = NULL, state = NULL, country = NULL,
    home_casino = NULL, favorite_venue = NULL, home_poker_club = NULL,
    avatar_url = NULL, cover_photo_url = NULL, arena_avatar_url = NULL,
    website = NULL, twitter = NULL, instagram = NULL, tiktok = NULL,
    telegram = NULL, hendon_url = NULL,
    favorite_game = NULL, favorite_hand = NULL, favorite_hand_plo = NULL,
    favorite_hand_type = NULL,
    birthday = NULL, birth_year = NULL,
    notification_token = NULL, referral_code = NULL, player_tags = '{}',
    settings = '{}'::jsonb, preferences = '{}'::jsonb, app_settings = '{}'::jsonb,
    hub_preferences = '{}'::jsonb, friend_preferences = '{}'::jsonb,
    store_preferences = '{}'::jsonb, messenger_preferences = '{}'::jsonb,
    reels_preferences = '{}'::jsonb, poker_near_me_preferences = '{}'::jsonb,
    bankroll_preferences = '{}'::jsonb,
    memory_games_preferences = '{}'::jsonb, news_preferences = '{}'::jsonb,
    video_library_preferences = '{}'::jsonb,
    is_online = false, status = 'deleted', updated_at = now()
   WHERE id = p_user_id;

  UPDATE public.users SET
    username = v_tombstone, email = NULL, avatar_url = NULL, updated_at = now()
   WHERE id = p_user_id;

  INSERT INTO public.gdpr_deletion_requests (
    user_id, requested_by, reason, status, anonymized_at, summary
  ) VALUES (
    p_user_id, p_user_id, 'Closed by its owner (fn_close_account)', 'anonymized', now(),
    jsonb_build_object('user_id', p_user_id, 'departed_memberships', v_departed,
                       'deleted', v_deleted)
  )
  RETURNING id INTO v_request_id;

  RETURN jsonb_build_object('ok', true, 'already_closed', false,
                            'request_id', v_request_id,
                            'departed_memberships', v_departed);
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_close_account(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_close_account(uuid) TO service_role;

-- @probe-for: smarter_private.agent_commission_open
-- @probe-for: smarter_private.agent_record_open
-- @probe-for: public.fn_close_account
-- @probe-for: public.fn_ca_gdpr_financial_precheck
-- @probe-for: public.fn_agent_unsettled_commission
-- @probe-for: public.fn_remove_settled_club_member
DO $probe$
DECLARE v jsonb;
BEGIN
  IF md5(pg_get_functiondef('public.fn_close_account(uuid)'::regprocedure)) IS DISTINCT FROM '7e4adc59a6738cd4b4f3fca98be38ee2' THEN
    RAISE EXCEPTION 'CLOSE_ACCOUNT: fn_close_account post-image mismatch';
  END IF;
  IF smarter_private.agent_commission_open(gen_random_uuid(), gen_random_uuid()) IS DISTINCT FROM 0
     OR smarter_private.agent_record_open(gen_random_uuid(), gen_random_uuid(), true) IS DISTINCT FROM '{}'::text[] THEN
    RAISE EXCEPTION 'CLOSE_ACCOUNT: something is open for nobody';
  END IF;
  v := public.fn_ca_gdpr_financial_precheck(gen_random_uuid());
  IF (v ->> 'clear')::boolean IS NOT TRUE THEN RAISE EXCEPTION 'CLOSE_ACCOUNT: a stranger holds something: %', v; END IF;
  v := public.fn_close_account(gen_random_uuid());
  IF v ->> 'reason' IS DISTINCT FROM 'profile_not_found' THEN RAISE EXCEPTION 'CLOSE_ACCOUNT: a stranger was not refused: %', v; END IF;
  BEGIN
    PERFORM public.fn_agent_unsettled_commission(NULL, NULL);
    RAISE EXCEPTION 'CLOSE_ACCOUNT: commission was read for nobody';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  BEGIN
    v := public.fn_remove_settled_club_member(gen_random_uuid(), gen_random_uuid());
    IF (v ->> 'success')::boolean IS NOT FALSE THEN RAISE EXCEPTION 'CLOSE_ACCOUNT: a stranger removed somebody: %', v; END IF;
  EXCEPTION WHEN invalid_authorization_specification THEN NULL;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
