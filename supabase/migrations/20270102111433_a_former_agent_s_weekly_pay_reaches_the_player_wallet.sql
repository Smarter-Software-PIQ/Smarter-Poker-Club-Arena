-- 20270102111433_a_former_agent_s_weekly_pay_reaches_the_player_wallet.sql
--
-- A FORMER AGENT'S WEEKLY PAY REACHES THE WALLET THEY CAN USE (2027-01-02).
--
-- WHY. Somebody who stops being an agent before the weekly payout is still owed the commission of the
-- week they worked, and the payout credits it to their agent wallet. It must: until round 3 is done that
-- wallet may still have to pay the players who were under them. Nothing moved what was left afterwards,
-- and a player has no agent wallet on any screen. On 2027-01-02, 65 people held 46,179.32 chips that way,
-- every one of them credited after they had become players (weeks paid in October and November 2026).
--
-- WHAT. When the last round of a run is done and no reserve is left, the payout moves what remains in the
-- agent wallet of each payee who is a player now to that person's own player wallet in the same club, in
-- the same transaction, as one agent_send leg: the leg Agent Wallet Send writes for one's own wallets. Chips
-- still reserved for another week stay. The notice says "your wallet".
-- This is the last step of everybody's payout, so one person's move can never stop it. Each runs in its own
-- subtransaction, with the ledger's commit-time checks asked inside it. One that fails is undone alone: those chips
-- stay in the agent wallet, and the run files one finding that names every such person, through the door that every
-- money finding takes to the owner (fn_ca_raise_drift_incident). Nothing tries again by itself.
-- The one other door that can credit a former agent's wallet is fixed at its line: a ticket they issued
-- from the agent wallet and cancel as a player is refunded to the player wallet.
--
-- This file moves no chips. The 65 balances are settled by their own migration, after this one.
--
-- @replaces-md5: smarter_private.weekly_payout_finalize(uuid)=5422cae0800ee17ff2889ab34373e187
-- @replaces-md5: public.fn_cancel_tournament_ticket(uuid)=f9bcd6d27c0d80fe1dd122ad45bddffe
-- @replaces-md5: smarter_private.former_agent_wallet_to_player(uuid,uuid,text,text)=none
-- @live-proof: md5(pg_get_functiondef('smarter_private.weekly_payout_finalize(uuid)'::regprocedure)) = '033f6b704854dd09f2670051cd3137f9'
-- @live-proof: md5(pg_get_functiondef('public.fn_cancel_tournament_ticket(uuid)'::regprocedure)) = 'dc2cbe94b41b7f10f9cd224a7ae3e7bb'
-- @live-proof: NOT has_function_privilege('authenticated','smarter_private.former_agent_wallet_to_player(uuid,uuid,text,text)','EXECUTE') AND NOT has_function_privilege('service_role','smarter_private.former_agent_wallet_to_player(uuid,uuid,text,text)','EXECUTE')

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

-- Moves what a player still holds in an agent wallet to their own player wallet in the same club.
-- p_key names the one occasion; the same key never moves chips twice. Returns the chips moved.
CREATE FUNCTION smarter_private.former_agent_wallet_to_player(p_club_id uuid, p_user_id uuid, p_key text, p_note text)
RETURNS numeric
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_key text := 'former-agent-wallet:' || p_key || ':' || p_club_id || ':' || p_user_id;
  v_agent uuid;
  v_before numeric;
  v_amount numeric;
  v_agent_after numeric;
  v_player_after numeric;
  v_leg uuid;
  v_context jsonb;
  v_setting text;
BEGIN
  IF nullif(btrim(p_key), '') IS NULL THEN
    RAISE EXCEPTION 'former_agent_wallet: an occasion is required' USING ERRCODE = '22023';
  END IF;
  -- The member, then the agent wallet: the order of Agent Wallet Send.
  PERFORM 1 FROM public.club_members m
   WHERE m.club_id = p_club_id AND m.user_id = p_user_id AND m.role = 'player'
     AND m.membership_lifecycle_status = 'active' AND COALESCE(m.status, 'active') IN ('active', 'approved')
   FOR UPDATE;
  IF NOT FOUND THEN RETURN 0; END IF;
  SELECT a.id, COALESCE(a.agent_wallet_balance, 0) INTO v_agent, v_before
    FROM public.agents a WHERE a.club_id = p_club_id AND a.user_id = p_user_id FOR UPDATE;
  IF NOT FOUND OR EXISTS (SELECT 1 FROM public.chip_ledger l WHERE l.idempotency_key = v_key) THEN RETURN 0; END IF;
  v_amount := round(v_before - COALESCE((SELECT sum(w.remaining) FROM smarter_private.weekly_payout_wallet_reserves w
    WHERE w.club_id = p_club_id AND w.user_id = p_user_id AND w.remaining > 0), 0), 2);
  IF v_amount <= 0 THEN RETURN 0; END IF;

  SELECT jsonb_object_agg(k, COALESCE(current_setting(k, true), '')) INTO v_context
    FROM unnest(ARRAY['app.ledger_category', 'app.ledger_counterparty', 'app.ledger_counterparty_entity',
      'app.ledger_counterparty_label', 'app.ledger_tournament', 'app.ledger_settlement',
      'app.ledger_idempotency_key', 'app.ledger_correlation', 'app.ledger_autoskip_agents',
      'app.ledger_autoskip_club_members']) AS settings(k);
  PERFORM set_config('app.ledger_tournament', '', true);
  PERFORM set_config('app.ledger_settlement', '', true);
  PERFORM set_config('app.ledger_correlation', '', true);
  PERFORM set_config('app.ledger_counterparty_label', '', true);
  PERFORM set_config('app.ledger_autoskip_club_members', '', true);
  PERFORM public.fn_ca_declare_ledger('agent_send', 'agent_wallet', p_user_id, NULL, v_key, ARRAY['agents']);
  UPDATE public.agents SET agent_wallet_balance = agent_wallet_balance - v_amount, updated_at = now()
   WHERE id = v_agent RETURNING agent_wallet_balance INTO v_agent_after;
  UPDATE public.club_members SET chip_balance = COALESCE(chip_balance, 0) + v_amount, updated_at = now()
   WHERE club_id = p_club_id AND user_id = p_user_id RETURNING chip_balance INTO v_player_after;
  FOR v_setting IN SELECT jsonb_object_keys(v_context) LOOP
    PERFORM set_config(v_setting, v_context ->> v_setting, true);
  END LOOP;

  SELECT l.id INTO v_leg FROM public.chip_ledger l
   WHERE l.idempotency_key = v_key AND l.club_id = p_club_id AND l.amount = v_amount
     AND l.from_type = 'agent_wallet' AND l.from_entity_id = p_user_id
     AND l.to_type = 'player_wallet' AND l.to_entity_id = p_user_id;
  IF v_leg IS NULL OR v_agent_after IS DISTINCT FROM v_before - v_amount THEN
    RAISE EXCEPTION 'former_agent_wallet: the movement of % has no exact ledger leg', v_amount USING ERRCODE = '23514';
  END IF;
  -- Chips that came as promo stay promo in the other wallet.
  PERFORM public.fn_ca_promo_move_owned_wallet(v_leg, v_before);

  INSERT INTO public.chip_transactions (club_id, from_user_id, to_user_id, amount, transaction_type, notes, balance_after, metadata)
  VALUES (p_club_id, p_user_id, p_user_id, v_amount, 'agent_wallet_send', p_note, v_agent_after,
    jsonb_build_object('destination', 'player_wallet', 'former_agent', true, 'ledger_id', v_leg, 'claimed_back', 0,
      'agent_wallet_before', v_before, 'agent_wallet_after', v_agent_after, 'recipient_balance_after', v_player_after));

  -- The ledger's own checks wait for the commit. They are asked here, so that a caller can undo this one
  -- movement; at the commit they could only undo everything around it.
  SET CONSTRAINTS public.zz_ca_store_has_its_ledger_row, public.zz_ca_balance_has_its_ledger_row,
    public.zz_ca_ledger_row_has_its_balance, public.zz_ca_agent_promo_exit IMMEDIATE;
  SET CONSTRAINTS public.zz_ca_store_has_its_ledger_row, public.zz_ca_balance_has_its_ledger_row,
    public.zz_ca_ledger_row_has_its_balance, public.zz_ca_agent_promo_exit DEFERRED;
  RETURN v_amount;
END
$function$;
REVOKE ALL ON FUNCTION smarter_private.former_agent_wallet_to_player(uuid, uuid, text, text) FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON FUNCTION smarter_private.former_agent_wallet_to_player(uuid, uuid, text, text) IS
  'Moves what a player still holds in an agent wallet to their own player wallet in the same club, once per key.';

DO $patch$
DECLARE
  c_fn constant regprocedure := 'smarter_private.weekly_payout_finalize(uuid)'::regprocedure;
  v_def text := pg_get_functiondef(c_fn);
  v_acl aclitem[] := (SELECT proacl FROM pg_proc WHERE oid = c_fn);
  r record;
BEGIN
  IF md5(v_def) IS DISTINCT FROM '5422cae0800ee17ff2889ab34373e187' THEN
    RAISE EXCEPTION 'FORMER_AGENT_WALLET: weekly_payout_finalize is not the definition this was proved against';
  END IF;
  FOR r IN SELECT * FROM (VALUES
    ($o0$DECLARE left_reserve record;$o0$, $n0$DECLARE left_reserve record; held jsonb:='[]';$n0$),
    ($o1$ -- Rakeback Received: every player, agent and club owner that was paid.
$o1$, $n1$ -- A FORMER AGENT (20270102111433): the rounds pay a retired agent in the agent wallet, which has to stand
 -- until every player below is paid. It has; what is left goes to the wallet this person can use.
 FOR item IN SELECT DISTINCT jsonb_build_object('club',x.club_id,'user',x.user_id) FROM (
   SELECT a.club_id,a.user_id FROM public.agent_commission_settlements a WHERE a.period_start=r.period_start AND a.amount>0
   UNION SELECT pp.club_id,pp.user_id FROM public.rakeback_periods rp JOIN public.rakeback_period_payouts pp ON pp.rakeback_period_id=rp.id
    WHERE rp.period_start=d_from AND pp.payout_amount>0 AND pp.paid_at>=r.money_starts_at) x
   JOIN public.club_members m ON m.club_id=x.club_id AND m.user_id=x.user_id AND m.role='player' ORDER BY 1 LOOP
  -- One person's move never stops the payout: it is undone alone, their chips stay where they are, and it is filed.
  BEGIN
   PERFORM smarter_private.former_agent_wallet_to_player((item->>'club')::uuid,(item->>'user')::uuid,'week:'||r.run_id,'Weekly Agent Rakeback Moved To Your Player Wallet');
  EXCEPTION WHEN OTHERS THEN
   held:=held||jsonb_build_object('club_id',item->>'club','user_id',item->>'user','sqlstate',SQLSTATE,'error',left(SQLERRM,300),
    'amount',(SELECT a.agent_wallet_balance FROM public.agents a WHERE a.club_id=(item->>'club')::uuid AND a.user_id=(item->>'user')::uuid));
  END;
 END LOOP;
 IF held<>'[]'::jsonb THEN
  -- No club or union is named to the door: it files nothing about a club outside its own list.
  PERFORM public.fn_ca_raise_drift_incident(p_source=>'weekly-close:former_agent_wallet',p_classification=>'settlement_error',p_severity=>'critical',
   p_dedupe_key=>'weekly-close:former_agent_wallet:'||r.run_id,p_layer=>'settlement',p_entity_type=>'weekly_payout_run',p_entity_id=>r.run_id,
   p_discrepancy=>(SELECT sum((h->>'amount')::numeric) FROM jsonb_array_elements(held) h),
   p_suspected_cause=>'Monday close, former agents, '||label||': '||jsonb_array_length(held)||CASE WHEN jsonb_array_length(held)=1 THEN ' person was' ELSE ' people were' END
    ||' paid, but the chips could not be moved from the agent wallet to the player wallet. They are safe in the agent wallet, and have to be moved by a written migration. First reason: '||(held->0->>'error'),
   p_metadata=>jsonb_build_object('run_id',r.run_id,'period_start',r.period_start,'row_count',jsonb_array_length(held),'rows',held));
 END IF;
 -- Rakeback Received: every player, agent and club owner that was paid.
$n1$),
    ($o2$') was added to your agent wallet.'
$o2$, $n2$') was added to your '||CASE WHEN EXISTS(SELECT 1 FROM public.club_members m WHERE m.club_id=x.club_id AND m.user_id=x.user_id AND m.role='player')
     THEN CASE WHEN held@>jsonb_build_array(jsonb_build_object('club_id',x.club_id,'user_id',x.user_id)) THEN 'agent wallet. It will reach your player wallet after a check.' ELSE 'wallet.' END ELSE 'agent wallet.' END
$n2$)
  ) AS x(was, now_is) LOOP
    IF (length(v_def) - length(replace(v_def, r.was, ''))) / length(r.was) <> 1 THEN
      RAISE EXCEPTION 'FORMER_AGENT_WALLET: a part of weekly_payout_finalize did not match exactly once: %', left(r.was, 80);
    END IF;
    v_def := replace(v_def, r.was, r.now_is);
  END LOOP;
  EXECUTE v_def;
  IF (SELECT proacl FROM pg_proc WHERE oid = c_fn) IS DISTINCT FROM v_acl THEN
    RAISE EXCEPTION 'FORMER_AGENT_WALLET: weekly_payout_finalize changed who may call it';
  END IF;
  IF md5(pg_get_functiondef(c_fn)) IS DISTINCT FROM '033f6b704854dd09f2670051cd3137f9' THEN
    RAISE EXCEPTION 'FORMER_AGENT_WALLET: weekly_payout_finalize post-image mismatch: %', md5(pg_get_functiondef(c_fn));
  END IF;
END $patch$;

DO $patch$
DECLARE
  c_fn constant regprocedure := 'public.fn_cancel_tournament_ticket(uuid)'::regprocedure;
  v_def text := pg_get_functiondef(c_fn);
  v_acl aclitem[] := (SELECT proacl FROM pg_proc WHERE oid = c_fn);
  r record;
BEGIN
  IF md5(v_def) IS DISTINCT FROM 'f9bcd6d27c0d80fe1dd122ad45bddffe' THEN
    RAISE EXCEPTION 'FORMER_AGENT_WALLET: fn_cancel_tournament_ticket is not the definition this was proved against';
  END IF;
  FOR r IN SELECT * FROM (VALUES
    ($o3$ AND ct.metadata->>'funding_source'='agent_wallet') THEN
$o3$, $n3$ AND ct.metadata->>'funding_source'='agent_wallet')
    -- An issuer who is a player now cannot use an agent wallet: the chips come back to the player wallet.
    AND NOT EXISTS(SELECT 1 FROM public.club_members m WHERE m.club_id=v_t.club_id AND m.user_id=v_me AND m.role='player') THEN
$n3$)
  ) AS x(was, now_is) LOOP
    IF (length(v_def) - length(replace(v_def, r.was, ''))) / length(r.was) <> 1 THEN
      RAISE EXCEPTION 'FORMER_AGENT_WALLET: a part of fn_cancel_tournament_ticket did not match exactly once: %', left(r.was, 80);
    END IF;
    v_def := replace(v_def, r.was, r.now_is);
  END LOOP;
  EXECUTE v_def;
  IF (SELECT proacl FROM pg_proc WHERE oid = c_fn) IS DISTINCT FROM v_acl THEN
    RAISE EXCEPTION 'FORMER_AGENT_WALLET: fn_cancel_tournament_ticket changed who may call it';
  END IF;
  IF md5(pg_get_functiondef(c_fn)) IS DISTINCT FROM 'dc2cbe94b41b7f10f9cd224a7ae3e7bb' THEN
    RAISE EXCEPTION 'FORMER_AGENT_WALLET: fn_cancel_tournament_ticket post-image mismatch: %', md5(pg_get_functiondef(c_fn));
  END IF;
END $patch$;

-- Nobody moves here: an unknown member moves nothing, and a missing occasion is refused. The weekly payout and a
-- cancelled ticket both move chips, so their changed lines run on PostgreSQL in
-- scripts/ci/test-rakeback-cascade-real-runner-postgres.py (former-agent-wallet.py).
-- @probe-exempt: smarter_private.weekly_payout_finalize closes a real payout run; exact post-image compared above, run whole in the rehearsal
-- @probe-exempt: public.fn_cancel_tournament_ticket refunds a real ticket; exact post-image compared above, run whole in the rehearsal
-- @probe-for: smarter_private.former_agent_wallet_to_player
DO $probe$
BEGIN
  IF smarter_private.former_agent_wallet_to_player(gen_random_uuid(), gen_random_uuid(), 'probe', 'Probe') IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'FORMER_AGENT_WALLET: chips moved for nobody';
  END IF;
  BEGIN
    PERFORM smarter_private.former_agent_wallet_to_player(gen_random_uuid(), gen_random_uuid(), ' ', 'Probe');
    RAISE EXCEPTION 'FORMER_AGENT_WALLET: a movement without an occasion was accepted';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  -- The four checks it asks for exist under these names.
  SET CONSTRAINTS public.zz_ca_store_has_its_ledger_row, public.zz_ca_balance_has_its_ledger_row,
    public.zz_ca_ledger_row_has_its_balance, public.zz_ca_agent_promo_exit IMMEDIATE;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
