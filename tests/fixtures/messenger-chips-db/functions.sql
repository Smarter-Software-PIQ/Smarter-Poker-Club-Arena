-- Production bodies, dumped 2027-01-01 (read-only), unedited. Each md5 is md5(pg_get_functiondef(oid)).
-- fn_admin_holds_no_player_wallet() 3c54c86c548917606c846febfadf704b
CREATE OR REPLACE FUNCTION public.fn_admin_holds_no_player_wallet()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_is_union boolean;
BEGIN
  IF COALESCE(NEW.role, 'player') <> 'admin' THEN RETURN NEW; END IF;

  SELECT COALESCE(c.is_union, false) INTO v_is_union FROM public.clubs c WHERE c.id = NEW.club_id;
  IF COALESCE(v_is_union, false) THEN RETURN NEW; END IF;

  IF TG_OP = 'UPDATE' AND OLD.role IS DISTINCT FROM NEW.role
     AND (COALESCE(NEW.chip_balance, 0) <> 0
          OR COALESCE(NEW.locked_chips, 0) <> 0
          OR COALESCE(NEW.held_chips, 0) <> 0
          OR COALESCE(NEW.promo_balance, 0) <> 0) THEN
    RAISE EXCEPTION 'Cash Out The Player Wallet Before Making This Member An Admin'
      USING ERRCODE = 'check_violation',
            DETAIL = format('chip_balance %s, locked %s, held %s, promo %s',
                            COALESCE(NEW.chip_balance, 0), COALESCE(NEW.locked_chips, 0),
                            COALESCE(NEW.held_chips, 0), COALESCE(NEW.promo_balance, 0));
  END IF;

  IF COALESCE(NEW.chip_balance, 0) > 0
     AND (TG_OP = 'INSERT' OR COALESCE(NEW.chip_balance, 0) > COALESCE(OLD.chip_balance, 0)) THEN
    RAISE EXCEPTION 'An Admin Does Not Hold A Player Wallet'
      USING ERRCODE = 'check_violation',
            HINT = 'Send To The Agent Wallet Or The Club Bank Instead.';
  END IF;

  RETURN NEW;
END;
$function$;
-- fn_agent_wallet_reversible(uuid) 3cc86bbb6317359a7b43fc34524d5876
CREATE OR REPLACE FUNCTION public.fn_agent_wallet_reversible(p_club_id uuid)
 RETURNS TABLE(transaction_id uuid, to_user_id uuid, to_name text, amount numeric, claimed_back numeric, remaining numeric, destination text, created_at timestamp with time zone, reversible_until timestamp with time zone, seconds_left integer)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  select t.id,
         t.to_user_id,
         CASE WHEN pr.id IS NULL THEN 'Member'
              ELSE public.fn_arena_name(pr.alias, pr.username, pr.display_name,
                                        pr.first_name, pr.last_name, pr.full_name)
         END::text,
         t.amount,
         coalesce((t.metadata ->> 'claimed_back')::numeric, 0),
         t.amount - coalesce((t.metadata ->> 'claimed_back')::numeric, 0),
         coalesce(t.metadata ->> 'destination', 'player_wallet'),
         t.created_at,
         t.reversible_until,
         greatest(0, ceil(extract(epoch from (t.reversible_until - now()))))::int
    from chip_transactions t
    left join profiles pr on pr.id = t.to_user_id
   where t.club_id = p_club_id
     and t.transaction_type = 'agent_wallet_send'
     and t.from_user_id = auth.uid()
     and coalesce(t.is_reversed, false) = false
     and t.reversible_until is not null
     and t.reversible_until > now()
     and t.amount - coalesce((t.metadata ->> 'claimed_back')::numeric, 0) > 0
   order by t.created_at desc
   limit 50;
$function$;
-- fn_agent_wallet_send(uuid,uuid,numeric,text,text,uuid) ce8bab8c90ea67f6885cedd612b74efe
CREATE OR REPLACE FUNCTION public.fn_agent_wallet_send(p_club_id uuid, p_to_user_id uuid, p_amount numeric, p_destination text DEFAULT 'player_wallet'::text, p_reason text DEFAULT NULL::text, p_op_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_intent jsonb := jsonb_build_object(
    'actor', auth.uid(), 'club', p_club_id, 'action', 'agent_wallet_send',
    'target', p_to_user_id, 'amount', p_amount,
    'requested_destination', lower(coalesce(p_destination, 'player_wallet')),
    'reason', coalesce(nullif(btrim(p_reason), ''), 'Agent Wallet Send'));
  v_gate jsonb; v_result jsonb;
BEGIN
  -- A dead session moves no money and changes no role (20261211015845).
  IF NOT public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'SESSION_REVOKED: this session is signed out - sign in again' USING ERRCODE = '28000';
  END IF;
  IF p_op_id IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'A Retry Key Is Required For Every Send'); END IF;
  v_gate := public.fn_cashier_exact_intent_begin('agent_wallet_send', p_club_id, p_op_id, v_intent);
  IF v_gate ->> 'state' = 'return' THEN RETURN v_gate -> 'response'; END IF;
  v_result := public.fn_agent_wallet_send_core_20261004(
    p_club_id, p_to_user_id, p_amount, p_destination, p_reason, p_op_id);
  RETURN public.fn_cashier_exact_intent_finish(p_op_id, v_result);
END
$function$;
-- fn_agent_wallet_send_core_20260830(uuid,uuid,numeric,text,text,uuid) eb5892698b623edeecb7cd954e770b9e
CREATE OR REPLACE FUNCTION public.fn_agent_wallet_send_core_20260830(p_club_id uuid, p_to_user_id uuid, p_amount numeric, p_destination text DEFAULT 'player_wallet'::text, p_reason text DEFAULT NULL::text, p_op_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_context jsonb;
  v_setting text;
  v_actor        uuid := auth.uid();
  v_actor_role   text;
  v_dest         text := lower(coalesce(p_destination, 'player_wallet'));
  v_op_id        uuid := coalesce(p_op_id, gen_random_uuid());
  v_prior        record;
  v_agent_id     uuid;
  v_float_before numeric;
  v_float_after  numeric;
  v_is_prepaid   boolean;
  v_credit_limit numeric;
  v_credit_used  numeric;
  v_credit_after numeric;
  v_to_role      text;
  v_to_agent_id  uuid;
  v_to_after     numeric;
  v_tx_id        uuid;
  v_until        timestamptz;
  v_limit_time   timestamptz;
  v_promo_sent   numeric;
  v_promo_rem    numeric;
  v_agent_cap    jsonb;
begin
  -- Serialize the existing agreement before any operation/hierarchy/row lock.
  -- Nested callers reacquire the same transaction lock; no new money path.
  IF p_club_id IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('agent-agreement:'||p_club_id::text,0));
  END IF;

  if v_actor is null then
    return jsonb_build_object('success', false, 'error', 'Not Authenticated');
  end if;

  select id, amount, metadata into v_prior
    from chip_transactions
   where club_id = p_club_id
     and transaction_type = 'agent_wallet_send'
     and from_user_id = v_actor
     and metadata ->> 'op_id' = v_op_id::text
   limit 1;
  if found then
    return jsonb_build_object(
      'success', true, 'replayed', true,
      'transaction_id', v_prior.id,
      'amount', v_prior.amount,
      'destination', v_prior.metadata ->> 'destination',
      'agent_wallet_after', (v_prior.metadata ->> 'agent_wallet_after')::numeric,
      'recipient_balance_after', (v_prior.metadata ->> 'recipient_balance_after')::numeric,
      'credit_drawn', coalesce((v_prior.metadata ->> 'credit_drawn')::numeric, 0),
      'credit_used_after', (v_prior.metadata ->> 'credit_used_after')::numeric,
      'credit_limit', (v_prior.metadata ->> 'credit_limit')::numeric);
  end if;

  v_actor_role := public.fn_club_bank_role(p_club_id);
  if v_actor_role is null
     or v_actor_role not in ('owner', 'co_owner', 'admin', 'super_agent', 'agent', 'sub_agent') then
    return jsonb_build_object('success', false,
      'error', 'Only Staff Or Agents Hold An Agent Wallet');
  end if;

  if p_amount is null or p_amount <= 0 then
    return jsonb_build_object('success', false, 'error', 'Amount Must Be Greater Than Zero');
  end if;
  if p_amount <> round(p_amount, 2) then
    return jsonb_build_object('success', false,
      'error', 'Chips Move In Hundredths At Most');
  end if;
  if p_amount > 1e9 then
    return jsonb_build_object('success', false, 'error', 'Amount Exceeds The Single Send Limit');
  end if;
  if v_dest not in ('player_wallet', 'agent_wallet', 'promo_wallet') then
    return jsonb_build_object('success', false, 'error', 'Unknown Destination Wallet');
  end if;
  if p_to_user_id is null then
    return jsonb_build_object('success', false, 'error', 'Choose A Recipient');
  end if;
  if p_to_user_id = v_actor and v_dest not in ('player_wallet', 'promo_wallet') then
    return jsonb_build_object('success', false,
      'error', 'You Cannot Send Chips To Yourself');
  end if;

  if p_to_user_id <> v_actor and not public.fn_club_cashier_can_transact(p_club_id, v_actor, p_to_user_id) then
    return jsonb_build_object('success', false,
      'error', 'That Member Is Not In Your Downline');
  end if;

  select cm.role into v_to_role
    from club_members cm
   where cm.club_id = p_club_id
     and cm.user_id = p_to_user_id
     and coalesce(cm.status, 'active') in ('active', 'approved')
   for update;
  if v_to_role is null then
    return jsonb_build_object('success', false,
      'error', 'Recipient Is Not An Active Member Of This Club');
  end if;
  if v_dest in ('agent_wallet', 'promo_wallet')
     and v_to_role not in ('owner', 'co_owner', 'admin', 'super_agent', 'agent', 'sub_agent') then
    return jsonb_build_object('success', false,
      'error', 'Only Staff Or Agents Hold An Agent Wallet');
  end if;

  if v_dest = 'player_wallet' and v_to_role = 'admin' then
    return jsonb_build_object('success', false,
      'error', 'An Admin Does Not Hold A Player Wallet');
  end if;

  -- Chips sent to a downline's promo wallet follow the exact same promo caps
  -- as promo_wallet sends, serialized under the club agent-agreement mutex.
  v_limit_time := clock_timestamp();
  if v_dest = 'promo_wallet' and p_to_user_id <> v_actor
     and v_actor_role in ('super_agent', 'agent', 'sub_agent') then
    if current_setting('transaction_isolation') <> 'read committed' then
      return jsonb_build_object('success', false,
        'error', 'Promo Sends Require A Fresh Read Committed Transaction',
        'error_code', 'promo_limit_snapshot');
    end if;
    v_promo_sent := public.fn_ca_agent_promo_downline_sent_7d(p_club_id, p_to_user_id, v_limit_time);
    v_promo_rem := greatest(0::numeric, 50::numeric - v_promo_sent);
    if p_amount > v_promo_rem then
      return jsonb_build_object('success', false,
        'error', format('Promo Limit: This Downline Can Receive Only 50 Chips From All Agents Combined In Any 7 Days. %s Chips Remain.', v_promo_rem),
        'error_code', 'promo_downline_seven_day_limit',
        'limit_chips', 50, 'window_hours', 168,
        'sent_last_7_days', v_promo_sent, 'remaining_chips', v_promo_rem);
    end if;
    v_agent_cap := public.fn_ca_agent_promo_daily_allowance(p_club_id, v_actor, v_limit_time);
    if p_amount > (v_agent_cap ->> 'remaining_chips')::numeric then
      return jsonb_build_object('success', false,
        'error', format('Promo Limit: An Agent Can Send Only %s Promo Chips In Any 24 Hours. %s Chips Remain.',
                        v_agent_cap ->> 'limit_chips', v_agent_cap ->> 'remaining_chips'),
        'error_code', 'promo_agent_daily_limit',
        'limit_chips', (v_agent_cap ->> 'limit_chips')::numeric, 'window_hours', 24,
        'sent_last_24_hours', (v_agent_cap ->> 'sent_last_24_hours')::numeric,
        'remaining_chips', (v_agent_cap ->> 'remaining_chips')::numeric);
    end if;
  end if;

  select a.id, coalesce(a.agent_wallet_balance, 0),
         coalesce(a.is_prepaid, true),
         coalesce(a.credit_limit, 0), coalesce(a.credit_used, 0)
    into v_agent_id, v_float_before, v_is_prepaid, v_credit_limit, v_credit_used
    from agents a
   where a.club_id = p_club_id and a.user_id = v_actor
   for update;
  if v_agent_id is null then
    return jsonb_build_object('success', false,
      'error', 'Your Agent Wallet Has Not Been Funded Yet');
  end if;

  -- The credit line records advances; it never funds a send.
  if v_float_before::text in ('NaN','Infinity','-Infinity') or v_float_before < 0 then
    raise exception 'Agent Wallet Balance Is Invalid' using errcode='23514';
  end if;
  if v_float_before < p_amount then
    return jsonb_build_object('success', false,
      'error', 'Your Agent Wallet Only Holds '
        || trim(to_char(v_float_before, 'FM999,999,999,990.00')) || ' Chips',
      'balance', v_float_before, 'requested', p_amount,
      'credit_tracking_only', true);
  end if;

  -- One funded agent_send transfers existing chips to the selected wallet.
  select jsonb_object_agg(k,coalesce(current_setting(k,true),'')) into v_context
   from unnest(array['app.ledger_category','app.ledger_counterparty','app.ledger_counterparty_entity','app.ledger_tournament','app.ledger_settlement','app.ledger_idempotency_key','app.ledger_correlation','app.ledger_autoskip_agents']) settings(k);
  perform set_config('app.ledger_tournament','',true);
  perform set_config('app.ledger_settlement','',true);
  perform public.fn_ca_declare_ledger('agent_send', 'agent_wallet', v_actor, null,
    'agent_send:' || v_op_id::text, array['agents']);
  perform set_config('app.ledger_correlation', v_op_id::text, true);
  update agents
     set agent_wallet_balance = coalesce(agent_wallet_balance, 0) - p_amount,
         updated_at = now()
   where id = v_agent_id
   returning agent_wallet_balance, credit_used into v_float_after, v_credit_after;

  if v_dest = 'player_wallet' then
    update club_members
       set chip_balance = coalesce(chip_balance, 0) + p_amount,
           updated_at = now()
     where club_id = p_club_id and user_id = p_to_user_id
     returning chip_balance into v_to_after;
  else
    v_to_agent_id := public.fn_ensure_agent_row(p_club_id, p_to_user_id, v_to_role);
    if v_to_agent_id is null then
      raise exception 'could not ensure agents row for % in club %', p_to_user_id, p_club_id;
    end if;
    if v_dest = 'promo_wallet' then
      update agents set promo_wallet_balance = coalesce(promo_wallet_balance, 0) + p_amount, updated_at = now()
       where id = v_to_agent_id returning promo_wallet_balance into v_to_after;
    else
      update agents set agent_wallet_balance = coalesce(agent_wallet_balance, 0) + p_amount, updated_at = now()
       where id = v_to_agent_id returning agent_wallet_balance into v_to_after;
    end if;
    perform set_config('app.ledger_idempotency_key', '', true);
    perform public.fn_ca_post_leg('agent_send', 'agent_wallet', v_actor, v_dest, p_to_user_id,
      p_amount, p_club_id, 'agent_send:' || v_op_id::text,
      'Agent wallet send to a downline agent wallet (fn_agent_wallet_send_core_20260830)');
  end if;

  for v_setting in select jsonb_object_keys(v_context) loop
    perform set_config(v_setting,v_context->>v_setting,true);
  end loop;

  IF p_to_user_id=v_actor AND v_dest='player_wallet' THEN
    DECLARE promo_leg uuid; BEGIN
      SELECT id INTO STRICT promo_leg FROM public.chip_ledger
       WHERE club_id=p_club_id AND idempotency_key='agent_send:'||v_op_id::text
        AND from_type='agent_wallet' AND from_entity_id=v_actor
        AND to_type='player_wallet' AND to_entity_id=v_actor AND amount=p_amount;
      PERFORM public.fn_ca_promo_move_owned_wallet(promo_leg,v_float_before);
    END;
  END IF;
  v_until := now() + interval '10 minutes';

  insert into chip_transactions
    (club_id, from_user_id, to_user_id, amount, transaction_type, notes, metadata,
     balance_after, reversible_until, created_at)
  values
    (p_club_id, v_actor, p_to_user_id, p_amount, 'agent_wallet_send',
     coalesce(nullif(btrim(p_reason), ''), 'Agent Wallet Send'),
     jsonb_build_object(
       'op_id', v_op_id,
       'destination', v_dest,
       'actor_role', v_actor_role,
       'recipient_role', v_to_role,
       'agent_wallet_before', v_float_before,
       'agent_wallet_after', v_float_after,
       'recipient_balance_after', v_to_after,
       'claimed_back', 0,
       -- What was borrowed to make this send, and how much of that borrowing
       -- has since been handed back. The claim back reads both.
       'credit_drawn', 0,
       'credit_repaid', 0,
       'credit_used_after', v_credit_after,
       'credit_limit', v_credit_limit,
       'clawback_window_minutes', 10),
     v_float_after, v_until, v_limit_time)
  returning id into v_tx_id;

  return jsonb_build_object(
    'success', true, 'replayed', false,
    'transaction_id', v_tx_id,
    'op_id', v_op_id,
    'amount', p_amount,
    'destination', v_dest,
    'agent_wallet_before', v_float_before,
    'agent_wallet_after', v_float_after,
    'recipient_balance_after', v_to_after,
    'credit_drawn', 0,
    'credit_used_after', v_credit_after,
    'credit_limit', v_credit_limit,
    'reversible_until', v_until);
exception
  when unique_violation then
    select id, amount, metadata into v_prior
      from chip_transactions
     where club_id = p_club_id
       and transaction_type = 'agent_wallet_send'
       and from_user_id = v_actor
       and metadata ->> 'op_id' = v_op_id::text
     limit 1;
    if v_prior.id is null then
      raise;
    end if;
    return jsonb_build_object(
      'success', true, 'replayed', true,
      'transaction_id', v_prior.id,
      'amount', v_prior.amount,
      'destination', v_prior.metadata ->> 'destination',
      'agent_wallet_after', (v_prior.metadata ->> 'agent_wallet_after')::numeric,
      'recipient_balance_after', (v_prior.metadata ->> 'recipient_balance_after')::numeric,
      'credit_drawn', coalesce((v_prior.metadata ->> 'credit_drawn')::numeric, 0),
      'credit_used_after', (v_prior.metadata ->> 'credit_used_after')::numeric,
      'credit_limit', (v_prior.metadata ->> 'credit_limit')::numeric);
end
$function$;
-- fn_agent_wallet_send_core_20261004(uuid,uuid,numeric,text,text,uuid) b30660da2c1000442d0a166d2aea17cf
CREATE OR REPLACE FUNCTION public.fn_agent_wallet_send_core_20261004(p_club_id uuid, p_to_user_id uuid, p_amount numeric, p_destination text DEFAULT 'player_wallet'::text, p_reason text DEFAULT NULL::text, p_op_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
begin
  -- Serialize the existing agreement before any operation/hierarchy/row lock.
  -- Nested callers reacquire the same transaction lock; no new money path.
  IF p_club_id IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('agent-agreement:'||p_club_id::text,0));
  END IF;

  if auth.uid() is null then
    return jsonb_build_object('success',false,'error','Not Authenticated');
  end if;
  if p_op_id is null then
    return jsonb_build_object('success',false,'error','A Retry Key Is Required For Every Send');
  end if;
  return public.fn_agent_wallet_send_phase2_core_20260831(
    p_club_id,p_to_user_id,p_amount,p_destination,p_reason,p_op_id
  );
end
$function$;
-- fn_agent_wallet_send_phase2_core_20260831(uuid,uuid,numeric,text,text,uuid) 6ef60a89515dcc3e46d9d87053e4963b
CREATE OR REPLACE FUNCTION public.fn_agent_wallet_send_phase2_core_20260831(p_club_id uuid, p_to_user_id uuid, p_amount numeric, p_destination text DEFAULT 'player_wallet'::text, p_reason text DEFAULT NULL::text, p_op_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_actor uuid := auth.uid();
  v_op_id uuid := coalesce(p_op_id,gen_random_uuid());
  v_destination text := lower(coalesce(p_destination,'player_wallet'));
  v_prior record;
  v_replay_destination text;
  v_actor_role text;
  v_target_role text;
  v_first uuid;
  v_second uuid;
begin
  -- Serialize the existing agreement before any operation/hierarchy/row lock.
  -- Nested callers reacquire the same transaction lock; no new money path.
  IF p_club_id IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('agent-agreement:'||p_club_id::text,0));
  END IF;

  if v_actor is null then return jsonb_build_object('success',false,'error','Not Authenticated'); end if;
  if p_club_id is null or p_to_user_id is null or (p_to_user_id=v_actor and v_destination not in ('player_wallet','promo_wallet')) then
    return jsonb_build_object('success',false,'error','Choose Another Active Member');
  end if;
  if p_amount is null or p_amount <= 0 or p_amount > 1e9 or p_amount<>round(p_amount,2) then
    return jsonb_build_object('success',false,'error','Enter A Valid Send Amount');
  end if;
  if v_destination not in ('player_wallet','agent_wallet','promo_wallet') then
    return jsonb_build_object('success',false,'error','Unknown Destination Wallet');
  end if;

  perform pg_advisory_xact_lock(hashtextextended(
    'agent-wallet-send:'||p_club_id::text||':'||v_actor::text||':'||v_op_id::text,0));
  perform pg_advisory_xact_lock(hashtextextended('cashier-hierarchy:'||p_club_id::text,0));

  select ct.* into v_prior from public.chip_transactions ct
   where ct.club_id=p_club_id and ct.transaction_type='agent_wallet_send'
     and ct.from_user_id=v_actor and ct.metadata->>'op_id'=v_op_id::text limit 1;
  if found then
    v_replay_destination := v_destination;
    if v_prior.to_user_id is distinct from p_to_user_id
       or v_prior.amount is distinct from p_amount
       or coalesce(v_prior.metadata->>'destination','') is distinct from v_replay_destination then
      return jsonb_build_object('success',false,
        'error','That Retry Key Belongs To A Different Agent Wallet Send');
    end if;
    return jsonb_build_object(
      'success',true,'replayed',true,'transaction_id',v_prior.id,'amount',v_prior.amount,
      'destination',v_prior.metadata->>'destination',
      'agent_wallet_after',(v_prior.metadata->>'agent_wallet_after')::numeric,
      'recipient_balance_after',(v_prior.metadata->>'recipient_balance_after')::numeric,
      'credit_drawn',coalesce((v_prior.metadata->>'credit_drawn')::numeric,0),
      'credit_used_after',(v_prior.metadata->>'credit_used_after')::numeric,
      'credit_limit',(v_prior.metadata->>'credit_limit')::numeric);
  end if;

  -- Ownership and both membership rows stay locked through the core operation.
  -- A concurrent role revocation, downline reassignment, or member deletion
  -- must complete before or after this send, never between its checks and debit.
  perform 1 from public.clubs where id=p_club_id for update;
  if not found then return jsonb_build_object('success',false,'error','That Club Could Not Be Found'); end if;
  if v_actor<p_to_user_id then v_first:=v_actor; v_second:=p_to_user_id;
  else v_first:=p_to_user_id; v_second:=v_actor; end if;
  perform 1 from public.club_members where club_id=p_club_id and user_id=v_first for update;
  perform 1 from public.club_members where club_id=p_club_id and user_id=v_second for update;

  v_actor_role:=public.fn_club_bank_role(p_club_id,v_actor);
  select role into v_target_role from public.club_members
   where club_id=p_club_id and user_id=p_to_user_id
     and coalesce(status,'active') in ('active','approved');
  if v_actor_role is null
     or v_actor_role not in ('owner','co_owner','admin','super_agent','agent','sub_agent') then
    return jsonb_build_object('success',false,'error','Your Cashier Authority Is No Longer Active');
  end if;
  if v_target_role is null then
    return jsonb_build_object('success',false,'error','Recipient Is Not An Active Member Of This Club');
  end if;
  if p_to_user_id <> v_actor and not public.fn_club_cashier_can_transact(p_club_id,v_actor,p_to_user_id) then
    return jsonb_build_object('success',false,'error','That Member Is Not In Your Downline');
  end if;

  -- The requested destination is validated by the retained core.

  return public.fn_agent_wallet_send_core_20260830(
    p_club_id,p_to_user_id,p_amount,v_destination,p_reason,v_op_id);
end
$function$;
-- fn_arena_name(text,text,text,text,text,text) 2b7a84c23987cb7c923dde302f9ea998
CREATE OR REPLACE FUNCTION public.fn_arena_name(p_alias text, p_username text, p_display_name text, p_first_name text, p_last_name text, p_full_name text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  WITH real_name AS (
    SELECT COALESCE(
             NULLIF(btrim(p_full_name), ''),
             NULLIF(btrim(concat_ws(' ',
               NULLIF(btrim(p_first_name), ''),
               NULLIF(btrim(p_last_name),  ''))), '')
           ) AS rn
  )
  SELECT COALESCE(
           NULLIF(btrim(p_alias), ''),
           NULLIF(btrim(p_username), ''),
           CASE
             WHEN NULLIF(btrim(p_display_name), '') IS NOT NULL
              AND (SELECT rn FROM real_name) IS NOT NULL
              AND lower(btrim(p_display_name)) = lower((SELECT rn FROM real_name))
             THEN NULL
             ELSE NULLIF(btrim(p_display_name), '')
           END,
           'Player')
$function$;
-- fn_ca_agent_promo_daily_allowance(uuid,uuid,timestamp with time zone) 0b081b73ee5079f7662d558e2e2a7345
CREATE OR REPLACE FUNCTION public.fn_ca_agent_promo_daily_allowance(p_club_id uuid, p_agent uuid, p_at timestamp with time zone)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  WITH cap AS (SELECT trim_scale(round(public.fn_sp_setting('agent_promo_daily_chips', 250), 2)) AS c),
  sent AS (
    SELECT COALESCE(sum(t.amount), 0) AS s
      FROM public.chip_transactions t
     WHERE t.club_id = p_club_id AND t.from_user_id = p_agent
       AND (
         t.transaction_type = 'promo_wallet_send'
         OR (
           t.transaction_type IN ('agent_wallet_send', 'peer_transfer')
           AND t.metadata ->> 'destination' IN ('promo_wallet', 'cashier_promo_wallet')
           AND t.from_user_id IS DISTINCT FROM t.to_user_id
         )
       )
       AND t.metadata ->> 'actor_role' IN ('super_agent', 'agent', 'sub_agent')
       AND t.created_at > p_at - interval '24 hours')
  SELECT jsonb_build_object('limit_chips', cap.c, 'window_hours', 24,
                            'sent_last_24_hours', trim_scale(sent.s),
                            'remaining_chips', trim_scale(greatest(0::numeric, cap.c - sent.s)))
    FROM cap, sent;
$function$;
-- fn_ca_agent_promo_downline_sent_7d(uuid,uuid,timestamp with time zone) 69e04fca5915c049affabf669d606680
CREATE OR REPLACE FUNCTION public.fn_ca_agent_promo_downline_sent_7d(p_club_id uuid, p_to_user_id uuid, p_at timestamp with time zone)
 RETURNS numeric
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT COALESCE(sum(t.amount), 0)
    FROM public.chip_transactions t
   WHERE t.club_id = p_club_id
     AND t.to_user_id = p_to_user_id
     AND (
       t.transaction_type = 'promo_wallet_send'
       OR (
         t.transaction_type IN ('agent_wallet_send', 'peer_transfer')
         AND t.metadata ->> 'destination' IN ('promo_wallet', 'cashier_promo_wallet')
         AND t.from_user_id IS DISTINCT FROM t.to_user_id
       )
     )
     AND t.metadata ->> 'actor_role' IN ('super_agent', 'agent', 'sub_agent')
     AND t.created_at > p_at - interval '168 hours';
$function$;
-- fn_ca_autoledger() ceb53c916648f025bdae6fe0e03e5e8b
CREATE OR REPLACE FUNCTION public.fn_ca_autoledger()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  spec text; col text; acct text;
  o jsonb; nn jsonb;
  d numeric; oldv numeric; newv numeric;
  cat text; cp text; cpid uuid; cplbl text;
  v_club uuid; v_union uuid; v_entity uuid; v_guc_club uuid;
  actor uuid;
  v_st text; v_msg text;
BEGIN
  IF current_setting('app.ledger_autoskip_' || TG_TABLE_NAME, true) = '1' THEN
    RETURN NEW;
  END IF;

  o  := CASE WHEN TG_OP = 'INSERT' THEN '{}'::jsonb ELSE to_jsonb(OLD) END;
  nn := to_jsonb(NEW);

  cat := COALESCE(NULLIF(current_setting('app.ledger_category', true), ''), 'adjustment');
  cp  := COALESCE(NULLIF(current_setting('app.ledger_counterparty', true), ''), 'settlement_suspense');
  BEGIN
    cpid := NULLIF(current_setting('app.ledger_counterparty_entity', true), '')::uuid;
  EXCEPTION WHEN OTHERS THEN cpid := NULL;
  END;
  /* THE COUNTERPARTY NAMES ITS COLUMN (2026-10-04). A union wallet holds six
     balances and a promo bank lives on three kinds of owner, so the side this
     trigger writes for a declared union_wallet or promo_wallet counterparty
     carries the column the caller declared on app.ledger_counterparty_label.
     A label that cannot belong to the declared counterparty is not written:
     a stale declaration never names the wrong account. */
  cplbl := NULLIF(current_setting('app.ledger_counterparty_label', true), '');
  cplbl := CASE
    WHEN cp = 'union_wallet' AND cplbl LIKE 'union_wallets.%' THEN cplbl
    WHEN cp = 'bbj_pool' AND cplbl = 'bbj_pools.main_balance' THEN cplbl
    WHEN cp = 'promo_wallet' AND cplbl IN ('clubs.promo_balance', 'agents.promo_wallet_balance',
                                           'union_wallets.promo_wallet') THEN cplbl
    ELSE NULL END;
  actor := COALESCE(auth.uid(), '2d1cd6c3-5700-4af9-a271-d4863fdab20d'::uuid);

  /* THE JOURNAL LEG NAMES THE CLUB THE MONEY LANDED IN (2026-09-20).
     union_wallets and unions are the only autoledgered tables with no
     club_id column - `nn ? 'club_id'` is key EXISTENCE, so a table
     that has the column takes the arm above even when it is NULL. Before
     today every leg journalled from those two was written club-less, and
     fn_chip_drift_since_baseline filters movements on club_id IS NOT
     NULL while counting the balance they explain, so correctly paid
     union-hosted prizes were reported as member drift.
     A payer that knows the club declares it on
     app.ledger_autoledger_club_id, transaction-scoped, and clears it
     beside the autoskips. It is deliberately NOT app.ledger_club_id:
     that name is taken and decides which club a WALLET credit is paid
     into (atomic_credit_wallet_and_log, atomic_deduct_wallet_and_log,
     log_wallet_transaction), so borrowing it would let a rakeback
     close's club leak onto a union leg and would move real money when
     cleared. Read through an exception guard exactly as cpid is above:
     a malformed value must never abort a chip movement. */
  BEGIN
    v_guc_club := NULLIF(current_setting('app.ledger_autoledger_club_id', true), '')::uuid;
  EXCEPTION WHEN OTHERS THEN v_guc_club := NULL;
  END;
  v_club := CASE
    WHEN TG_TABLE_NAME = 'clubs' THEN (nn->>'id')::uuid
    WHEN nn ? 'club_id' THEN NULLIF(nn->>'club_id','')::uuid
    ELSE v_guc_club END;
  v_union := CASE
    WHEN TG_TABLE_NAME = 'unions' THEN (nn->>'id')::uuid
    WHEN nn ? 'union_id' THEN NULLIF(nn->>'union_id','')::uuid
    ELSE NULL END;
  v_entity := CASE
    WHEN TG_TABLE_NAME = 'agents' THEN NULLIF(nn->>'user_id','')::uuid
    WHEN TG_TABLE_NAME = 'club_members' THEN NULLIF(nn->>'user_id','')::uuid
    ELSE COALESCE(NULLIF(nn->>'id','')::uuid, v_club, v_union) END;

  FOR i IN 0 .. TG_NARGS - 1 LOOP
    spec := TG_ARGV[i];
    col  := split_part(spec, '=', 1);
    acct := split_part(spec, '=', 2);
    oldv := COALESCE(NULLIF(o->>col,'')::numeric, 0);
    newv := COALESCE(NULLIF(nn->>col,'')::numeric, 0);
    d := round(newv - oldv, 2);
    CONTINUE WHEN d = 0;
    /* THE AUTOLEDGER NEVER JOURNALS AN ACCOUNT TO ITSELF (2026-10-15). A leg
       whose counterparty is this very account, unlabelled, is from and to the
       same account (2026-10-06 15:42 KF player to three club treasuries;
       2026-09-17 16:39/16:41 treasury to promo). It nets to zero in every
       tally, so it is not written. A bbj_pool, a union_wallet and a promo bank
       off a club hold more than one column under one key, and their bare
       self-legs are the only record of which column moved: kept. */
    CONTINUE WHEN cp = acct AND cpid IS NOT DISTINCT FROM v_entity AND cplbl IS NULL
              AND acct NOT IN ('bbj_pool', 'union_wallet')
              AND (acct <> 'promo_wallet' OR TG_TABLE_NAME = 'clubs');

    BEGIN
      INSERT INTO public.chip_ledger
        (performed_by, from_type, from_entity_id, from_label,
         to_type, to_entity_id, to_label,
         amount, category, club_id, union_id, description,
         pre_from_balance, post_from_balance, pre_to_balance, post_to_balance)
      VALUES (actor,
        CASE WHEN d > 0 THEN cp   ELSE acct END,
        CASE WHEN d > 0 THEN cpid ELSE v_entity END,
        CASE WHEN d > 0 THEN cplbl ELSE TG_TABLE_NAME || '.' || col END,
        CASE WHEN d > 0 THEN acct ELSE cp END,
        CASE WHEN d > 0 THEN v_entity ELSE cpid END,
        CASE WHEN d > 0 THEN TG_TABLE_NAME || '.' || col ELSE cplbl END,
        abs(d), cat, v_club, v_union,
        'auto-ledgered ' || TG_TABLE_NAME || '.' || col || ' delta ' || d::text,
        CASE WHEN d < 0 THEN oldv END, CASE WHEN d < 0 THEN newv END,
        CASE WHEN d > 0 THEN oldv END, CASE WHEN d > 0 THEN newv END);
    EXCEPTION WHEN OTHERS THEN
      -- A journal failure must abort the enclosing chip movement.
      -- Preserve SQLSTATE so the existing caller can retry the whole operation.
      RAISE;
    END;
  END LOOP;

  RETURN NEW;
END $function$;
-- fn_ca_declare_ledger(text,text,uuid,uuid,text,text[]) 2eb458ce27b0116d2f7ad4603ca719dd
CREATE OR REPLACE FUNCTION public.fn_ca_declare_ledger(p_category text, p_counterparty text, p_counterparty_entity uuid DEFAULT NULL::uuid, p_settlement_id uuid DEFAULT NULL::uuid, p_idempotency_key text DEFAULT NULL::text, p_autoskip_tables text[] DEFAULT NULL::text[])
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  v_t text;
BEGIN
  -- validate against the LIVE vocabulary so this can never lag a CHECK change
  IF p_category IS NULL OR NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.chip_ledger'::regclass
       AND conname = 'chip_ledger_category_check'
       AND pg_get_constraintdef(oid) LIKE '%''' || p_category || '''%') THEN
    RAISE EXCEPTION 'fn_ca_declare_ledger: category % is not in the ledger vocabulary - add it to chip_ledger_category_check FIRST, then declare it', p_category;
  END IF;
  IF p_counterparty IS NULL OR NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.chip_ledger'::regclass
       AND conname = 'chip_ledger_from_type_check'
       AND pg_get_constraintdef(oid) LIKE '%''' || p_counterparty || '''%') THEN
    RAISE EXCEPTION 'fn_ca_declare_ledger: counterparty % is not in the ledger vocabulary - add it to the from/to type CHECKs FIRST, then declare it', p_counterparty;
  END IF;

  PERFORM set_config('app.ledger_category', p_category, true);
  PERFORM set_config('app.ledger_counterparty', p_counterparty, true);
  PERFORM set_config('app.ledger_counterparty_entity',
                     COALESCE(p_counterparty_entity::text, ''), true);
  /* A COUNTERPARTY NAMES ITS COLUMN, AND A NEW DECLARATION FORGETS THE LAST
     ONE'S (2026-10-04). A union wallet holds six balances; the caller whose
     counterparty is one of them names it on app.ledger_counterparty_label
     after this call, and fn_ca_autoledger writes it on that side. */
  PERFORM set_config('app.ledger_counterparty_label', '', true);
  IF p_settlement_id IS NOT NULL THEN
    PERFORM set_config('app.ledger_settlement', p_settlement_id::text, true);
  END IF;
  IF p_idempotency_key IS NOT NULL THEN
    PERFORM set_config('app.ledger_idempotency_key', p_idempotency_key, true);
  END IF;
  IF p_autoskip_tables IS NOT NULL THEN
    FOREACH v_t IN ARRAY p_autoskip_tables LOOP
      IF v_t !~ '^[a-z_]+$' THEN
        RAISE EXCEPTION 'fn_ca_declare_ledger: bad autoskip table name %', v_t;
      END IF;
      PERFORM set_config('app.ledger_autoskip_' || v_t, '1', true);
    END LOOP;
  END IF;
END $function$;
-- fn_ca_launch_accounting_accepts(uuid,timestamp with time zone) 0f902b31908c9b6634635c1fab7363c4
CREATE OR REPLACE FUNCTION public.fn_ca_launch_accounting_accepts(p_club_id uuid, p_earned_at timestamp with time zone)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
 SELECT CASE WHEN b.cutoff IS NULL THEN true ELSE p_earned_at IS NOT NULL AND isfinite(p_earned_at) AND p_earned_at>=b.cutoff END
 FROM (SELECT public.fn_ca_launch_accounting_cutoff('club',p_club_id) cutoff)b
$function$;
-- fn_ca_launch_accounting_cutoff(text,uuid) cc3063873cf25be4b70e7cc893617c37
CREATE OR REPLACE FUNCTION public.fn_ca_launch_accounting_cutoff(p_kind text, p_id uuid)
 RETURNS timestamp with time zone
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
 SELECT cutoff_at FROM public.ca_launch_accounting_boundaries WHERE scope_kind=p_kind AND scope_id=p_id AND undone_at IS NULL
$function$;
-- fn_ca_post_leg(text,text,uuid,text,uuid,numeric,uuid,text,text) e6835ba26f6a2fc99c130a8b715c7866
CREATE OR REPLACE FUNCTION public.fn_ca_post_leg(p_category text, p_from_type text, p_from_entity uuid, p_to_type text, p_to_entity uuid, p_amount numeric, p_club_id uuid, p_idempotency_key text, p_description text)
 RETURNS boolean
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  v_st text; v_msg text;
BEGIN
  IF p_amount IS NULL OR p_amount <= 0 THEN
    RETURN false;
  END IF;
  BEGIN
    INSERT INTO public.chip_ledger
      (performed_by, from_type, from_entity_id, to_type, to_entity_id,
       amount, category, club_id, description, idempotency_key)
    VALUES (COALESCE(auth.uid(), '2d1cd6c3-5700-4af9-a271-d4863fdab20d'::uuid),
            p_from_type, p_from_entity, p_to_type, p_to_entity,
            round(p_amount, 2), p_category, p_club_id, p_description, p_idempotency_key);
    RETURN true;
  EXCEPTION WHEN OTHERS THEN
      -- A journal failure must abort the enclosing chip movement.
      -- Preserve SQLSTATE so the existing caller can retry the whole operation.
      RAISE;
    END;

END $function$;
-- fn_ca_require_second_factor() a9f9318a269ae22bf80e5b5dd651cc23
CREATE OR REPLACE FUNCTION public.fn_ca_require_second_factor()
 RETURNS void
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'auth'
AS $function$
BEGIN
  IF public.fn_ca_second_factor_required() AND NOT public.fn_caller_has_aal2() THEN
    RAISE EXCEPTION 'SECOND_FACTOR_REQUIRED: confirm your authenticator code before this staff action'
      USING ERRCODE = 'P0428',
            HINT = 'Sign in again with your second factor (aal2).';
  END IF;
END;
$function$;
-- fn_caller_has_aal2() 31be4b262b9c34cba803fb6a21e3689f
CREATE OR REPLACE FUNCTION public.fn_caller_has_aal2()
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'pg_catalog', 'public', 'auth'
AS $function$
DECLARE
  v_claims jsonb;
BEGIN
  -- The engine, every server job (service_role) and a no-context caller
  -- (psql, pg_cron, a migration): the expression the engine-caller helper uses,
  -- written out so this file does not call that helper (a message-delivery
  -- chain guard follows every file that does).
  IF COALESCE(auth.role(), 'service_role') = 'service_role' THEN
    RETURN true;
  END IF;
  BEGIN
    v_claims := current_setting('request.jwt.claims', true)::jsonb;
  EXCEPTION WHEN others THEN
    RETURN false;
  END;
  RETURN COALESCE(v_claims ->> 'aal', '') = 'aal2';
END;
$function$;
-- fn_caller_is_engine() d9a70f1d932538025e656bfe2b4d091d
CREATE OR REPLACE FUNCTION public.fn_caller_is_engine()
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'public', 'auth'
AS $function$
  -- The engine and every server-side job authenticate as service_role. A NULL
  -- means there is no PostgREST request context at all - psql, pg_cron, a
  -- migration - which is equally trusted. A browser can never produce NULL:
  -- reaching `authenticated` requires a verified JWT and PostgREST always sets
  -- request.jwt.claims from it.
  --
  -- NOT current_user. Inside a SECURITY DEFINER body current_user is the
  -- function OWNER for the browser and the engine alike, which is what made an
  -- earlier guard on club_members a silent no-op.
  SELECT COALESCE(auth.role(), 'service_role') = 'service_role';
$function$;
-- fn_caller_session_is_live() 24d15724852b977820858d7f53760670
CREATE OR REPLACE FUNCTION public.fn_caller_session_is_live()
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'auth'
AS $function$
DECLARE
  v_claims jsonb;
  v_sid    uuid;
  v_stack  text;
BEGIN
  IF public.fn_caller_is_engine() THEN
    RETURN true;
  END IF;

  -- Engine-only door (fn_horse_diamond_spins) impersonates a verified horse
  -- as role='authenticated' with no browser auth.sessions row. PG_CONTEXT
  -- cannot be forged by anon/authenticated because they have no EXECUTE on
  -- fn_horse_diamond_spins.
  GET DIAGNOSTICS v_stack = PG_CONTEXT;
  IF v_stack ~ 'function (public[.])?fn_horse_diamond_spins[(]'
     AND auth.uid() IS NOT NULL
     AND EXISTS (
       SELECT 1 FROM public.profiles p
        WHERE p.id = auth.uid() AND p.is_horse IS TRUE
     ) THEN
    RETURN true;
  END IF;

  -- Malformed or absent claims are not a crash, they are a refusal.
  BEGIN
    v_claims := current_setting('request.jwt.claims', true)::jsonb;
  EXCEPTION WHEN others THEN
    RETURN false;
  END;

  IF v_claims IS NULL THEN
    RETURN false;
  END IF;

  BEGIN
    v_sid := (v_claims ->> 'session_id')::uuid;
  EXCEPTION WHEN others THEN
    RETURN false;
  END;

  IF v_sid IS NULL THEN
    RETURN false;
  END IF;

  RETURN EXISTS (
    SELECT 1
      FROM auth.sessions s
     WHERE s.id = v_sid
       AND (s.not_after IS NULL OR s.not_after > now())
  );
END;
$function$;
-- fn_can_use_club_bank(uuid) 8074f7ba5366dcdce165fff7049335d4
CREATE OR REPLACE FUNCTION public.fn_can_use_club_bank(p_club_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  select coalesce(
    auth.uid() is not null
      and public.fn_club_bank_role(p_club_id) in ('owner', 'co_owner', 'admin'),
    false);
$function$;
-- fn_cashier_assert_active_actor(uuid) 3ceb097db1a05a550e8b2a42fe931d36
CREATE OR REPLACE FUNCTION public.fn_cashier_assert_active_actor(p_club uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_role text;
  v_status text;
BEGIN
  IF auth.role() = 'service_role' THEN RETURN; END IF;
  IF v_actor IS NULL OR p_club IS NULL THEN RETURN; END IF;
  IF EXISTS (SELECT 1 FROM public.clubs WHERE id = p_club AND owner_id = v_actor) THEN
    RETURN;
  END IF;

  SELECT role INTO v_role
    FROM public.club_members
   WHERE club_id = p_club
     AND user_id = v_actor
     AND coalesce(status, 'active') IN ('active', 'approved')
   LIMIT 1;

  IF v_role IN ('super_agent', 'agent', 'sub_agent') THEN
    -- Serialize against status changes without taking a row lock ahead of the
    -- retained money core's established wallet/club lock order. The matching
    -- agents trigger below takes this same mutex before status/update/delete.
    PERFORM pg_advisory_xact_lock(hashtextextended(
      'cashier-agent-authority:' || p_club || ':' || v_actor, 0));
    SELECT a.status INTO v_status
      FROM public.agents a
     WHERE a.club_id = p_club AND a.user_id = v_actor;
    IF v_status IS DISTINCT FROM 'active' THEN
      RAISE EXCEPTION 'cashier_agent_inactive' USING ERRCODE = '42501';
    END IF;
  END IF;
END
$function$;
-- fn_cashier_balance_actor_guard() 178146284da8fbab643c2e6fcbb8bd42
CREATE OR REPLACE FUNCTION public.fn_cashier_balance_actor_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF TG_TABLE_NAME = 'clubs' THEN
    PERFORM public.fn_cashier_assert_active_actor(NEW.id);
  ELSE
    PERFORM public.fn_cashier_assert_active_actor(NEW.club_id);
  END IF;
  RETURN NEW;
END
$function$;
-- fn_cashier_batch_transfer(uuid,text,jsonb,uuid) 0048e7fccba257c58809d8c730169d06
CREATE OR REPLACE FUNCTION public.fn_cashier_batch_transfer(p_club_id uuid, p_kind text, p_items jsonb, p_batch_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_me uuid := auth.uid();
  v_item jsonb;
  v_result jsonb;
  v_results jsonb := '[]'::jsonb;
  v_user_id uuid;
  v_amount numeric;
  v_destination text;
  v_reason text;
  v_op_id uuid;
  v_ticket_key text;
  v_tournament_id uuid;
  v_seen uuid[] := '{}'::uuid[];
begin
  -- A dead session moves no money and changes no role (20261211015845).
  IF NOT public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'SESSION_REVOKED: this session is signed out - sign in again' USING ERRCODE = '28000';
  END IF;
  if v_me is null then
    return jsonb_build_object('success',false,'error','Not Authenticated');
  end if;
  if p_club_id is null or p_batch_id is null then
    return jsonb_build_object('success',false,'error','Club And Batch Retry Key Are Required');
  end if;
  if p_kind not in ('send','ticket') then
    return jsonb_build_object('success',false,'error','Choose Send Or Ticket');
  end if;
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) < 1
     or jsonb_array_length(p_items) > 25 then
    return jsonb_build_object('success',false,'error','A Batch Must Contain Between 1 And 25 Recipients');
  end if;

  -- The selected source is validated before any item can move money.
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_items) item WHERE item ? 'source' AND coalesce(item->>'source','') NOT IN ('agent_wallet','club_bank','promo_wallet','club_promo_wallet','player_wallet')) THEN
    RETURN jsonb_build_object('success',false,'error','Unknown Source Wallet');
  END IF;
  IF p_kind='ticket' AND EXISTS(SELECT 1 FROM jsonb_array_elements(p_items) item WHERE COALESCE(item->>'source','player_wallet') NOT IN('player_wallet','agent_wallet')) THEN RETURN jsonb_build_object('success',false,'error','Tickets Require Cashable Player Or Agent Chips'); END IF;
  -- Validate the complete envelope before the first item can move money.
  for v_item in select value from jsonb_array_elements(p_items)
  loop
    if jsonb_typeof(v_item) <> 'object'
       or coalesce(v_item->>'user_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      return jsonb_build_object('success',false,'error','Every Batch Item Needs A Valid Recipient And Amount');
    end if;
    -- 20261015132042: a tournament ticket is priced by its tournament, so its
    -- amount is optional; when sent it is the price the cashier saw.
    if p_kind='ticket' and v_item ? 'tournament_id'
       and jsonb_typeof(v_item->'tournament_id') <> 'null' then
      if coalesce(v_item->>'tournament_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
        return jsonb_build_object('success',false,'error','Every Tournament Ticket Needs A Valid Tournament');
      end if;
      if v_item ? 'amount' and jsonb_typeof(v_item->'amount') <> 'null'
         and coalesce(v_item->>'amount','') !~ '^[0-9]+([.][0-9]+)?$' then
        return jsonb_build_object('success',false,'error','Every Batch Item Needs A Valid Recipient And Amount');
      end if;
    elsif coalesce(v_item->>'amount','') !~ '^[0-9]+([.][0-9]+)?$' then
      return jsonb_build_object('success',false,'error','Every Batch Item Needs A Valid Recipient And Amount');
    end if;
    v_user_id := (v_item->>'user_id')::uuid;
    v_amount := nullif(v_item->>'amount','')::numeric;
    if v_user_id = any(v_seen) then
      return jsonb_build_object('success',false,'error','A Recipient May Appear Only Once Per Batch');
    end if;
    v_seen := array_append(v_seen, v_user_id);
    if v_amount is not null
       and (v_amount <= 0 or v_amount > 1e9 or v_amount <> round(v_amount,2)) then
      return jsonb_build_object('success',false,'error','Every Amount Must Be Positive And Use Hundredths At Most');
    end if;
    if p_kind='send' and coalesce(v_item->>'op_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      return jsonb_build_object('success',false,'error','Every Send Needs Its Own Retry Key');
    end if;
    if p_kind='ticket' and nullif(btrim(coalesce(v_item->>'idempotency_key','')),'') is null then
      return jsonb_build_object('success',false,'error','Every Ticket Needs Its Own Retry Key');
    end if;
  end loop;

  for v_item in select value from jsonb_array_elements(p_items)
  loop
    v_user_id := (v_item->>'user_id')::uuid;
    v_amount := nullif(v_item->>'amount','')::numeric;
    v_tournament_id := case when p_kind='ticket' and jsonb_typeof(v_item->'tournament_id')='string'
                            then (v_item->>'tournament_id')::uuid end;
    begin
      if p_kind='send' then
        v_destination := coalesce(nullif(v_item->>'destination',''),'player_wallet');
        v_reason := nullif(v_item->>'reason','');
        v_op_id := (v_item->>'op_id')::uuid;
        CASE coalesce(v_item->>'source','agent_wallet')
          WHEN 'player_wallet' THEN v_result := public.fn_cashier_player_wallet_send(p_club_id,v_user_id,v_amount,v_destination,v_reason,v_op_id);
          WHEN 'club_bank' THEN v_result := public.fn_club_bank_send(p_club_id,v_user_id,v_amount,v_destination,v_reason,v_op_id);
          WHEN 'promo_wallet' THEN v_result := public.fn_promo_wallet_send(p_club_id,v_user_id,v_amount,case when v_destination='agent_wallet' then 'cashier_agent_wallet' when v_destination='promo_wallet' then 'cashier_promo_wallet' else v_destination end,v_reason,v_op_id);
          WHEN 'club_promo_wallet' THEN v_result := public.fn_club_promo_wallet_send(p_club_id,v_user_id,v_amount,case when v_destination='agent_wallet' then 'cashier_agent_wallet' when v_destination='promo_wallet' then 'cashier_promo_wallet' else v_destination end,v_reason,v_op_id);
          ELSE v_result := public.fn_agent_wallet_send(p_club_id,v_user_id,v_amount,v_destination,v_reason,v_op_id);
        END CASE;
      elsif COALESCE(v_item->>'source','player_wallet')='agent_wallet' AND v_tournament_id IS NULL THEN
        v_result:=public.fn_issue_tournament_ticket_agent(p_club_id,v_user_id,v_amount,nullif(v_item->>'note',''),v_item->>'idempotency_key');
      elsif COALESCE(v_item->>'source','player_wallet')='agent_wallet' THEN
        v_result:=jsonb_build_object('success',false,'error','Choose A Ticket Value For Agent Wallet Tickets');
      elsif v_tournament_id is not null then
        v_ticket_key := v_item->>'idempotency_key';
        v_result := public.fn_issue_tournament_entry_ticket(
          p_club_id,v_user_id,v_tournament_id,nullif(v_item->>'note',''),
          v_ticket_key,v_amount
        );
      else
        v_ticket_key := v_item->>'idempotency_key';
        v_result := public.fn_issue_tournament_ticket(
          p_club_id,v_user_id,v_amount,nullif(v_item->>'note',''),v_ticket_key
        );
      end if;
    exception when others then
      v_result := jsonb_build_object(
        'success',false,'error','Transfer Failed','error_code',sqlstate
      );
    end;
    v_results := v_results || jsonb_build_array(
      jsonb_build_object('user_id',v_user_id) || coalesce(v_result,'{}'::jsonb)
    );
  end loop;

  return jsonb_build_object(
    'success',true,
    'batch_id',p_batch_id,
    'results',v_results,
    'processed',jsonb_array_length(v_results)
  );
end
$function$;
-- fn_cashier_exact_intent_begin(text,uuid,uuid,jsonb) 2257e5b62072a0263ada8bcc6ca8489e
CREATE OR REPLACE FUNCTION public.fn_cashier_exact_intent_begin(p_action text, p_club uuid, p_operation uuid, p_intent jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_existing public.cashier_rpc_operation_intents%ROWTYPE;
BEGIN
  IF v_actor IS NULL THEN
    RETURN jsonb_build_object('state', 'return', 'response',
      jsonb_build_object('success', false, 'error', 'Not Authenticated'));
  END IF;
  IF p_operation IS NULL THEN
    RETURN jsonb_build_object('state', 'return', 'response',
      jsonb_build_object('success', false, 'error', 'A Retry Key Is Required'));
  END IF;

  -- Global ownership prevents two actors racing the same UUID through the
  -- legacy core's looser metadata replay lookup.
  PERFORM pg_advisory_xact_lock(hashtextextended('cashier-exact-intent:' || p_operation, 0));
  SELECT * INTO v_existing
    FROM public.cashier_rpc_operation_intents
   WHERE operation_id = p_operation
   FOR UPDATE;

  IF FOUND THEN
    IF v_existing.actor_user_id IS DISTINCT FROM v_actor
       OR v_existing.action IS DISTINCT FROM p_action
       OR v_existing.club_id IS DISTINCT FROM p_club
       OR v_existing.operation_intent IS DISTINCT FROM p_intent THEN
      RETURN jsonb_build_object('state', 'return', 'response',
        jsonb_build_object('success', false,
          'error', 'That Retry Key Belongs To A Different Cashier Request'));
    END IF;
    IF v_existing.receipt IS NOT NULL THEN
      RETURN jsonb_build_object('state', 'return', 'response',
        v_existing.receipt || jsonb_build_object('replayed', true));
    END IF;
    IF NOT public.fn_ca_launch_accounting_accepts(v_existing.club_id,v_existing.created_at) THEN
      RETURN jsonb_build_object('state','return','response',jsonb_build_object('success',false,'error','Prior Launch Cashier Request Was Waived'));
    END IF;
    RETURN jsonb_build_object('state', 'proceed');
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.chip_transactions t
     WHERE t.metadata ->> 'op_id' = p_operation::text
  ) OR EXISTS (
    SELECT 1 FROM public.chip_requests r
     WHERE r.op_id = p_operation
  ) THEN
    RETURN jsonb_build_object('state', 'return', 'response',
      jsonb_build_object('success', false,
        'error', 'That Legacy Retry Key Cannot Be Verified; Reconcile It Before Retrying'));
  END IF;

  INSERT INTO public.cashier_rpc_operation_intents(
    operation_id, actor_user_id, action, club_id, operation_intent, intent_fingerprint
  ) VALUES (
    p_operation, v_actor, p_action, p_club, p_intent, md5(p_intent::text)
  );
  RETURN jsonb_build_object('state', 'proceed');
END
$function$;
-- fn_cashier_exact_intent_finish(uuid,jsonb) 6c069a320a53746b5cbacf6bbf8a6590
CREATE OR REPLACE FUNCTION public.fn_cashier_exact_intent_finish(p_operation uuid, p_receipt jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  is_send boolean;
BEGIN
  SELECT action IN ('agent_wallet_send','promo_wallet_send','cashier_player_send',
                    'club_bank_send','club_promo_send') INTO is_send
    FROM public.cashier_rpc_operation_intents WHERE operation_id=p_operation;
  IF is_send AND p_receipt->'success' IS DISTINCT FROM 'true'::jsonb THEN
    -- Invalid or missing responses raise and unwind the transaction.
    RETURN public.fn_cashier_refuse_send(p_operation,auth.uid(),p_receipt);
  END IF;
  -- Leave non-send workflows (including queued claims) on their own lifecycle.
  IF coalesce((p_receipt ->> 'success')::boolean, false) THEN
    UPDATE public.cashier_rpc_operation_intents
       SET receipt=p_receipt, completed_at=clock_timestamp()
     WHERE operation_id=p_operation AND actor_user_id=auth.uid()
       AND (NOT is_send OR (receipt IS NULL AND completed_at IS NULL));
    IF NOT FOUND THEN
      RAISE EXCEPTION 'cashier_operation_owner_changed_or_closed' USING ERRCODE='42501';
    END IF;
  END IF;
  RETURN p_receipt;
END
$function$;
-- fn_cashier_member_is_active(uuid,uuid) 2cabb4a5d0eb8e1cbb32d25cf4c4fa34
CREATE OR REPLACE FUNCTION public.fn_cashier_member_is_active(p_club uuid, p_user uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
 SELECT EXISTS (
  SELECT 1 FROM public.club_members m WHERE m.club_id=p_club AND m.user_id=p_user
   AND NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id=m.user_id AND p.status='deleted')
   AND coalesce(m.status,'active') IN ('active','approved')
   AND (coalesce(m.role,'player') NOT IN ('super_agent','agent','sub_agent')
    OR EXISTS (SELECT 1 FROM public.agents a WHERE a.club_id=m.club_id
     AND a.user_id=m.user_id AND a.status='active'))
 )
$function$;
-- fn_cashier_operation_intent_guard() ad70c7e07b681dd3491e6bc1808a13f2
CREATE OR REPLACE FUNCTION public.fn_cashier_operation_intent_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_operation uuid;
  v_owner uuid;
  v_action text;
  v_expected_type text;
  v_terminal boolean;
BEGIN
  IF NEW.metadata ->> 'op_id' IS NULL THEN RETURN NEW; END IF;
  BEGIN
    v_operation := (NEW.metadata ->> 'op_id')::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    RETURN NEW;
  END;

  PERFORM pg_advisory_xact_lock(hashtextextended(
    'cashier-exact-intent:' || v_operation, 0));
  SELECT actor_user_id, action, receipt IS NOT NULL OR completed_at IS NOT NULL
    INTO v_owner, v_action, v_terminal
    FROM public.cashier_rpc_operation_intents
   WHERE operation_id = v_operation;
  IF NOT FOUND THEN RETURN NEW; END IF;

  -- A normal submit hits the replay gate first. Also fence a late direct
  -- insert by the same owner with the correct transaction type.
  IF v_terminal AND v_action IN ('agent_wallet_send','promo_wallet_send','cashier_player_send',
                                  'club_bank_send','club_promo_send') THEN
    RAISE EXCEPTION 'cashier_send_already_final' USING ERRCODE='23505';
  END IF;
  v_expected_type := CASE v_action
    WHEN 'club_bank_send' THEN 'club_bank_send'
    WHEN 'club_bank_claim' THEN 'club_bank_claim'
    WHEN 'club_bank_reversal' THEN 'club_bank_reversal'
    WHEN 'admin_removal' THEN 'admin_removal'
    WHEN 'promo_wallet_send' THEN 'promo_wallet_send'
    WHEN 'club_promo_send' THEN 'club_promo_send'
    WHEN 'agent_wallet_send' THEN 'agent_wallet_send'
    WHEN 'cashier_player_send' THEN 'peer_transfer'
    WHEN 'agent_wallet_claim_back' THEN 'agent_wallet_claim_back'
  END;
  IF v_owner IS DISTINCT FROM auth.uid()
     OR v_expected_type IS NULL
     OR NEW.transaction_type IS DISTINCT FROM v_expected_type THEN
    RAISE EXCEPTION 'cashier_retry_key_reused_across_actions' USING ERRCODE = '23505';
  END IF;
  RETURN NEW;
END
$function$;
-- fn_cashier_operation_mutex_guard() 344aae5352ca162b3f89971599fcda78
CREATE OR REPLACE FUNCTION public.fn_cashier_operation_mutex_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_correlation text := nullif(current_setting('app.ledger_correlation', true), '');
BEGIN
  IF v_correlation ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    PERFORM pg_advisory_xact_lock(hashtextextended(
      'cashier-exact-intent:' || v_correlation::uuid, 0));
  END IF;
  RETURN NULL;
END
$function$;
-- fn_cashier_player_wallet_send(uuid,uuid,numeric,text,text,uuid) 497b942e39b5a63a0fbba70459a2e0bd
CREATE OR REPLACE FUNCTION public.fn_cashier_player_wallet_send(p_club_id uuid, p_to_user_id uuid, p_amount numeric, p_destination text, p_reason text, p_op_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE actor uuid:=auth.uid(); actor_role text; target_role text; gate jsonb; result jsonb; before_balance numeric; after_balance numeric; target_after numeric; agent_id uuid; tx uuid; context jsonb; setting text; limit_time timestamptz; promo_sent numeric; promo_rem numeric; agent_cap jsonb;
BEGIN
  -- A dead session moves no money and changes no role (20261211015845).
  IF NOT public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'SESSION_REVOKED: this session is signed out - sign in again' USING ERRCODE = '28000';
  END IF;
 gate:=public.fn_cashier_exact_intent_begin('cashier_player_send',p_club_id,p_op_id,jsonb_build_object('actor',actor,'club',p_club_id,'action','cashier_player_send','target',p_to_user_id,'amount',p_amount,'destination',p_destination,'reason',p_reason));
 IF gate->>'state'='return' THEN RETURN gate->'response'; END IF;
 IF p_club_id IS NULL OR p_to_user_id IS NULL OR p_amount IS NULL OR p_amount<=0 OR p_amount>1e9 OR p_amount<>round(p_amount,2) THEN RETURN public.fn_cashier_exact_intent_finish(p_op_id, jsonb_build_object('success',false,'error','Enter A Valid Send Amount And Recipient')); END IF;
 IF p_destination IS NULL OR p_destination NOT IN ('player_wallet','agent_wallet','promo_wallet') THEN RETURN public.fn_cashier_exact_intent_finish(p_op_id, jsonb_build_object('success',false,'error','Unknown Destination Wallet')); END IF;
 IF actor=p_to_user_id AND p_destination='player_wallet' THEN RETURN public.fn_cashier_exact_intent_finish(p_op_id, jsonb_build_object('success',false,'error','Choose A Different Wallet')); END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('agent-agreement:'||p_club_id::text,0));
 PERFORM pg_advisory_xact_lock(hashtextextended('cashier-hierarchy:'||p_club_id::text,0));
 PERFORM 1 FROM public.clubs WHERE id=p_club_id FOR UPDATE;
 PERFORM 1 FROM public.club_members WHERE club_id=p_club_id AND user_id IN (actor,p_to_user_id) ORDER BY user_id FOR UPDATE;
 actor_role:=public.fn_club_bank_role(p_club_id);
 IF actor_role IS NULL OR actor_role NOT IN ('owner','co_owner','super_agent','agent','sub_agent') THEN RETURN public.fn_cashier_exact_intent_finish(p_op_id, jsonb_build_object('success',false,'error','Your Cashier Authority Is No Longer Active')); END IF;
 IF actor<>p_to_user_id AND NOT public.fn_club_cashier_can_transact(p_club_id,actor,p_to_user_id) THEN RETURN public.fn_cashier_exact_intent_finish(p_op_id, jsonb_build_object('success',false,'error','That Member Is Not In Your Downline')); END IF;
 SELECT role INTO target_role FROM public.club_members WHERE club_id=p_club_id AND user_id=p_to_user_id AND coalesce(status,'active') IN ('active','approved');
 IF target_role IS NULL THEN RETURN public.fn_cashier_exact_intent_finish(p_op_id, jsonb_build_object('success',false,'error','Recipient Is Not An Active Member Of This Club')); END IF;
 IF (p_destination='player_wallet' AND target_role='admin') OR (p_destination<>'player_wallet' AND target_role NOT IN ('owner','co_owner','admin','super_agent','agent','sub_agent')) THEN RETURN public.fn_cashier_exact_intent_finish(p_op_id, jsonb_build_object('success',false,'error','Recipient Does Not Hold That Wallet')); END IF;
 limit_time:=clock_timestamp();
 IF p_destination='promo_wallet' AND actor<>p_to_user_id AND actor_role IN ('super_agent','agent','sub_agent') THEN
  IF current_setting('transaction_isolation')<>'read committed' THEN
   RETURN public.fn_cashier_exact_intent_finish(p_op_id, jsonb_build_object('success',false,'error','Promo Sends Require A Fresh Read Committed Transaction','error_code','promo_limit_snapshot'));
  END IF;
  promo_sent:=public.fn_ca_agent_promo_downline_sent_7d(p_club_id,p_to_user_id,limit_time);
  promo_rem:=greatest(0::numeric,50::numeric-promo_sent);
  IF p_amount>promo_rem THEN
   RETURN public.fn_cashier_exact_intent_finish(p_op_id, jsonb_build_object('success',false,'error',format('Promo Limit: This Downline Can Receive Only 50 Chips From All Agents Combined In Any 7 Days. %s Chips Remain.',promo_rem),'error_code','promo_downline_seven_day_limit','limit_chips',50,'window_hours',168,'sent_last_7_days',promo_sent,'remaining_chips',promo_rem));
  END IF;
  agent_cap:=public.fn_ca_agent_promo_daily_allowance(p_club_id,actor,limit_time);
  IF p_amount>(agent_cap->>'remaining_chips')::numeric THEN
   RETURN public.fn_cashier_exact_intent_finish(p_op_id, jsonb_build_object('success',false,'error',format('Promo Limit: An Agent Can Send Only %s Promo Chips In Any 24 Hours. %s Chips Remain.',agent_cap->>'limit_chips',agent_cap->>'remaining_chips'),'error_code','promo_agent_daily_limit','limit_chips',(agent_cap->>'limit_chips')::numeric,'window_hours',24,'sent_last_24_hours',(agent_cap->>'sent_last_24_hours')::numeric,'remaining_chips',(agent_cap->>'remaining_chips')::numeric));
  END IF;
 END IF;
 SELECT coalesce(chip_balance,0) INTO before_balance FROM public.club_members WHERE club_id=p_club_id AND user_id=actor;
 IF before_balance IS NULL OR before_balance<p_amount THEN RETURN public.fn_cashier_exact_intent_finish(p_op_id, jsonb_build_object('success',false,'error','Insufficient Player Wallet Balance')); END IF;
 SELECT jsonb_object_agg(k,coalesce(current_setting(k,true),'')) INTO context FROM unnest(ARRAY['app.ledger_category','app.ledger_counterparty','app.ledger_counterparty_entity','app.ledger_counterparty_label','app.ledger_correlation','app.ledger_idempotency_key','app.ledger_autoskip_agents','app.ledger_autoskip_club_members','app.ledger_tournament','app.ledger_settlement']) settings(k);
 PERFORM set_config('app.ledger_tournament','',true);
 PERFORM set_config('app.ledger_settlement','',true);
 PERFORM public.fn_ca_declare_ledger('transfer','player_wallet',actor,NULL,'cashier_player_send:'||p_op_id::text,ARRAY['club_members','agents']);
 PERFORM set_config('app.ledger_correlation',p_op_id::text,true);
 UPDATE public.club_members SET chip_balance=coalesce(chip_balance,0)-p_amount,updated_at=now() WHERE club_id=p_club_id AND user_id=actor RETURNING chip_balance INTO after_balance;
 IF p_destination='player_wallet' THEN
  UPDATE public.club_members SET chip_balance=coalesce(chip_balance,0)+p_amount,updated_at=now() WHERE club_id=p_club_id AND user_id=p_to_user_id RETURNING chip_balance INTO target_after;
 ELSE
  agent_id:=public.fn_ensure_agent_row(p_club_id,p_to_user_id,target_role);
  IF p_destination='agent_wallet' THEN UPDATE public.agents SET agent_wallet_balance=coalesce(agent_wallet_balance,0)+p_amount,updated_at=now() WHERE id=agent_id RETURNING agent_wallet_balance INTO target_after;
  ELSE UPDATE public.agents SET promo_wallet_balance=coalesce(promo_wallet_balance,0)+p_amount,updated_at=now() WHERE id=agent_id RETURNING promo_wallet_balance INTO target_after; END IF;
 END IF;
 IF target_after IS NULL THEN RAISE EXCEPTION 'Recipient Credit Landed Nowhere'; END IF;
 PERFORM set_config('app.ledger_idempotency_key','',true);
 IF NOT public.fn_ca_post_leg('transfer','player_wallet',actor,p_destination,p_to_user_id,p_amount,p_club_id,'cashier_player_send:'||p_op_id::text,'Cashier Send From Player Wallet') THEN RAISE EXCEPTION 'The Transfer Journal Was Not Written'; END IF;
 FOR setting IN SELECT jsonb_object_keys(context) LOOP PERFORM set_config(setting,context->>setting,true); END LOOP;
 INSERT INTO public.chip_transactions(club_id,from_user_id,to_user_id,amount,transaction_type,notes,metadata,balance_after,created_at) VALUES(p_club_id,actor,p_to_user_id,p_amount,'peer_transfer',coalesce(p_reason,'Cashier Send Out'),jsonb_build_object('op_id',p_op_id,'source','player_wallet','destination',p_destination,'actor_role',actor_role,'player_wallet_after',after_balance,'recipient_balance_after',target_after),after_balance,limit_time) RETURNING id INTO tx;
 result:=jsonb_build_object('success',true,'replayed',false,'transaction_id',tx,'amount',p_amount,'source','player_wallet','destination',p_destination,'player_wallet_after',after_balance,'recipient_balance_after',target_after);
 RETURN public.fn_cashier_exact_intent_finish(p_op_id,result);
END
$function$;
-- fn_cashier_recipient_wallet_balances(uuid,uuid[]) 5ac06a3f5e54e52901f071b3c1557c3f
CREATE OR REPLACE FUNCTION public.fn_cashier_recipient_wallet_balances(p_club_id uuid, p_user_ids uuid[])
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE actor uuid:=auth.uid(); actor_role text;
BEGIN
 IF actor IS NULL THEN RAISE EXCEPTION 'Not Authenticated' USING ERRCODE='42501'; END IF;
 actor_role:=public.fn_club_bank_role(p_club_id);
 IF actor_role IS NULL OR actor_role NOT IN ('owner','co_owner','admin','super_agent','agent','sub_agent') THEN RAISE EXCEPTION 'Cashier Access Is Required' USING ERRCODE='42501'; END IF;
 IF p_user_ids IS NULL OR cardinality(p_user_ids)>25 OR EXISTS(SELECT 1 FROM unnest(p_user_ids) u WHERE u IS NULL) THEN RAISE EXCEPTION 'Choose At Most 25 Recipients' USING ERRCODE='22023'; END IF;
 IF EXISTS(SELECT 1 FROM unnest(p_user_ids) u WHERE u<>actor AND NOT public.fn_club_cashier_can_transact(p_club_id,actor,u)) THEN RAISE EXCEPTION 'That Member Is Not In Your Downline' USING ERRCODE='42501'; END IF;
 RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('user_id',cm.user_id,
  'agent_transferable',CASE WHEN cm.user_id=actor AND cm.role IN ('owner','co_owner','super_agent','agent','sub_agent')
       THEN smarter_private.agent_transferable(p_club_id,actor,coalesce(cm.chip_balance,0)) END,
  'member_promo_wallet',CASE WHEN EXISTS
       (SELECT FROM public.clubs c WHERE c.id=p_club_id AND c.owner_id=actor) THEN coalesce(cm.promo_balance,0) END,
       'player_wallet',CASE WHEN cm.role<>'admin' THEN coalesce(cm.chip_balance,0) END,
  'agent_wallet',CASE WHEN cm.role IN ('owner','co_owner','admin','super_agent','agent','sub_agent') THEN coalesce(a.agent_wallet_balance,0) END,
  'promo_wallet',CASE WHEN cm.role IN ('owner','co_owner','admin','super_agent','agent','sub_agent') THEN coalesce(a.promo_wallet_balance,0) END)), '[]'::jsonb)
  FROM public.club_members cm LEFT JOIN public.agents a ON a.club_id=cm.club_id AND a.user_id=cm.user_id
  WHERE cm.club_id=p_club_id AND cm.user_id=ANY(p_user_ids) AND (coalesce(cm.status,'active') IN ('active','approved') OR EXISTS
       (SELECT FROM public.clubs c WHERE c.id=p_club_id AND c.owner_id=actor)));
END
$function$;
-- fn_cashier_refuse_send(uuid,uuid,jsonb) 1e9c57e1df7e21af8afd353c29a5777a
CREATE OR REPLACE FUNCTION public.fn_cashier_refuse_send(p_operation uuid, p_actor uuid, p_result jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  held public.cashier_rpc_operation_intents%ROWTYPE;
  refusal jsonb;
BEGIN
  IF p_actor IS NULL OR p_operation IS NULL OR jsonb_typeof(p_result) IS DISTINCT FROM 'object'
     OR p_result->'success' IS DISTINCT FROM 'false'::jsonb OR p_result->>'transaction_id' IS NOT NULL
     OR (p_result->>'op_id' IS NOT NULL AND p_result->>'op_id' <> p_operation::text) THEN
    RAISE EXCEPTION 'Invalid cashier refusal' USING ERRCODE='22023';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('cashier-exact-intent:' || p_operation, 0));
  SELECT * INTO held FROM public.cashier_rpc_operation_intents
    WHERE operation_id=p_operation AND actor_user_id=p_actor FOR UPDATE;
  IF NOT FOUND OR held.action NOT IN ('agent_wallet_send','promo_wallet_send','cashier_player_send',
                                       'club_bank_send','club_promo_send')
     OR held.receipt IS NOT NULL OR held.completed_at IS NOT NULL THEN
    RAISE EXCEPTION 'Cashier send is not open' USING ERRCODE='23514';
  END IF;
  IF EXISTS (SELECT 1 FROM public.chip_transactions WHERE metadata->>'op_id'=p_operation::text)
     OR EXISTS (SELECT 1 FROM public.chip_requests WHERE op_id=p_operation)
     OR EXISTS (SELECT 1 FROM public.chip_ledger WHERE idempotency_key IN (
          'agent_send:'||p_operation, 'promo_send:'||p_operation, 'cashier_player_send:'||p_operation,
          'club_bank_send:'||p_operation, 'club_promo_send:'||p_operation, p_operation::text)) THEN
    RAISE EXCEPTION 'Cashier send has conflicting evidence' USING ERRCODE='23514';
  END IF;
  refusal := p_result || jsonb_build_object('op_id',p_operation,'refused',true,'closed_without_send',true);
  UPDATE public.cashier_rpc_operation_intents
     SET receipt=refusal, completed_at=clock_timestamp()
   WHERE operation_id=p_operation AND actor_user_id=p_actor AND receipt IS NULL AND completed_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'Cashier send changed during refusal'; END IF;
  RETURN refusal;
END
$function$;
-- fn_club_bank_role(uuid,uuid) 36d48c9e935b77e4410075a482194dab
CREATE OR REPLACE FUNCTION public.fn_club_bank_role(p_club_id uuid, p_user_id uuid DEFAULT NULL::uuid)
 RETURNS text
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT CASE
    WHEN p_club_id IS NULL THEN NULL
    WHEN EXISTS (
      SELECT 1 FROM public.clubs c
       WHERE c.id = p_club_id
         AND c.owner_id = coalesce(p_user_id, auth.uid())
    ) THEN 'owner'
    ELSE (
      SELECT m.role
        FROM public.club_members m
       WHERE m.club_id = p_club_id
         AND m.user_id = coalesce(p_user_id, auth.uid())
         AND public.fn_cashier_member_is_active(m.club_id, m.user_id)
       LIMIT 1
    )
  END
$function$;
-- fn_club_bank_send(uuid,uuid,numeric,text,text,uuid) f3f1919909a5ba0481c60bee5ed4ab08
CREATE OR REPLACE FUNCTION public.fn_club_bank_send(p_club_id uuid, p_to_user_id uuid, p_amount numeric, p_destination text DEFAULT 'agent_wallet'::text, p_reason text DEFAULT NULL::text, p_op_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_intent jsonb := jsonb_build_object(
    'actor', auth.uid(), 'club', p_club_id, 'action', 'club_bank_send',
    'target', p_to_user_id, 'amount', p_amount,
    'effective_wallet', lower(coalesce(p_destination, 'agent_wallet')),
    'reason', coalesce(nullif(btrim(p_reason), ''), 'Club Bank Send'));
  v_gate jsonb; v_result jsonb;
BEGIN
  -- Staff action: second factor when its policy row says so (20261211030036).
  PERFORM public.fn_ca_require_second_factor();
  -- A dead session moves no money and changes no role (20261211015845).
  IF NOT public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'SESSION_REVOKED: this session is signed out - sign in again' USING ERRCODE = '28000';
  END IF;
  IF p_op_id IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'A Retry Key Is Required'); END IF;
  v_gate := public.fn_cashier_exact_intent_begin('club_bank_send', p_club_id, p_op_id, v_intent);
  IF v_gate ->> 'state' = 'return' THEN RETURN v_gate -> 'response'; END IF;
  IF p_club_id IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('agent-agreement:' || p_club_id::text, 0));
  END IF;
  v_result := public.fn_club_bank_send_core_20261004(p_club_id, p_to_user_id, p_amount, p_destination, p_reason, p_op_id);
  RETURN public.fn_cashier_exact_intent_finish(p_op_id, v_result);
END
$function$;
-- fn_club_bank_send_core_20261004(uuid,uuid,numeric,text,text,uuid) d7af9cfcae41f32f17e49605249f7454
CREATE OR REPLACE FUNCTION public.fn_club_bank_send_core_20261004(p_club_id uuid, p_to_user_id uuid, p_amount numeric, p_destination text DEFAULT 'agent_wallet'::text, p_reason text DEFAULT NULL::text, p_op_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_actor        uuid := auth.uid();
  v_actor_role   text;
  v_dest         text := lower(coalesce(p_destination, 'agent_wallet'));
  v_op_id        uuid := coalesce(p_op_id, gen_random_uuid());
  v_prior        record;
  v_bank_before  numeric;
  v_bank_after   numeric;
  v_to_role      text;
  v_to_after     numeric;
  v_agent_id     uuid;
  v_tx_id        uuid;
begin
  if v_actor is null then
    return jsonb_build_object('success', false, 'error', 'Not Authenticated');
  end if;

  v_actor_role := public.fn_club_bank_role(p_club_id);
  if v_actor_role is null or v_actor_role not in ('owner', 'co_owner', 'admin') then
    return jsonb_build_object('success', false,
      'error', 'Only An Owner, Co Owner Or Admin May Send From The Club Bank');
  end if;

  select id, amount, metadata into v_prior
    from chip_transactions
   where club_id = p_club_id
     and transaction_type = 'club_bank_send'
     and from_user_id = v_actor
     and metadata ->> 'op_id' = v_op_id::text
   limit 1;
  if found then
    return jsonb_build_object(
      'success', true, 'replayed', true,
      'transaction_id', v_prior.id,
      'amount', v_prior.amount,
      'destination', v_prior.metadata ->> 'destination',
      'bank_after', (v_prior.metadata ->> 'bank_after')::numeric,
      'recipient_balance_after', (v_prior.metadata ->> 'recipient_balance_after')::numeric);
  end if;

  if p_amount is null or p_amount <= 0 then
    return jsonb_build_object('success', false, 'error', 'Amount Must Be Greater Than Zero');
  end if;
  if p_amount <> round(p_amount, 2) then
    return jsonb_build_object('success', false,
      'error', 'Chips Move In Hundredths At Most');
  end if;
  if p_amount > 1e9 then
    return jsonb_build_object('success', false, 'error', 'Amount Exceeds The Single Send Limit');
  end if;
  if v_dest not in ('agent_wallet', 'promo_wallet', 'player_wallet') then
    return jsonb_build_object('success', false, 'error', 'Unknown Destination Wallet');
  end if;
  if p_to_user_id is null then
    return jsonb_build_object('success', false, 'error', 'Choose A Recipient');
  end if;

  select cm.role into v_to_role
    from club_members cm
   where cm.club_id = p_club_id
     and cm.user_id = p_to_user_id
     and coalesce(cm.status, 'active') in ('active', 'approved')
   for update;
  if v_to_role is null then
    return jsonb_build_object('success', false, 'error', 'Recipient Is Not An Active Member Of This Club');
  end if;
  if v_dest in ('agent_wallet', 'promo_wallet')
     and v_to_role not in ('owner', 'co_owner', 'admin', 'super_agent', 'agent', 'sub_agent') then
    return jsonb_build_object('success', false,
      'error', 'Only Staff Or Agents Hold An Agent Wallet');
  end if;
  -- Dan 2026-09-02: "ALL CLUB OWNERS AND CO-OWNERS SHOULD HAVE A PLAYER
  -- WALLET (ADMIN'S SHOULD NOT)". A player-wallet credit to an admin lands in
  -- a balance no surface shows them, so it is refused here rather than
  -- stranded.
  if v_dest = 'player_wallet' and v_to_role = 'admin' then
    return jsonb_build_object('success', false,
      'error', 'An Admin Does Not Hold A Player Wallet');
  end if;

  if p_to_user_id <> v_actor
     and not public.fn_club_cashier_can_transact(p_club_id, v_actor, p_to_user_id) then
    return jsonb_build_object('success', false,
      'error', 'That Member Is Not In Your Downline');
  end if;

  select coalesce(c.chip_treasury, 0) into v_bank_before
    from clubs c where c.id = p_club_id for update;
  if v_bank_before is null then
    return jsonb_build_object('success', false, 'error', 'Club Not Found');
  end if;
  if v_bank_before < p_amount then
    return jsonb_build_object('success', false, 'error', 'Insufficient Club Bank Balance',
      'balance', v_bank_before, 'requested', p_amount);
  end if;

  -- CHIP STANDARD 2.4 (2026-09-03): a club bank send is ONE journal row from
  -- the bank to the wallet that receives it. Undeclared, the two balance
  -- writes landed as `adjustment club_treasury -> settlement_suspense` plus
  -- `adjustment settlement_suspense -> agent_wallet` (or `table_stack ->
  -- player_wallet`), unkeyed and uncorrelated (3,750,000.00 on 2026-09-01
  -- 14:02:19 journaled exactly so). The clubs trigger is skipped for this
  -- write; the receiving wallet's trigger writes the row with the bank as its
  -- counterparty, keyed and correlated on the op. Never a refusal: a journal
  -- miss falls back inside the trigger, the money moves as before.
  perform public.fn_ca_declare_ledger('club_bank_send', 'club_treasury', p_club_id, null,
    'club_bank_send:' || v_op_id::text, array['clubs']);
  perform set_config('app.ledger_correlation', v_op_id::text, true);

  update clubs
     set chip_treasury = coalesce(chip_treasury, 0) - p_amount,
         updated_at = now()
   where id = p_club_id
   returning chip_treasury into v_bank_after;

  if v_dest = 'player_wallet' then
    update club_members
       set chip_balance = coalesce(chip_balance, 0) + p_amount,
           updated_at = now()
     where club_id = p_club_id and user_id = p_to_user_id
     returning chip_balance into v_to_after;
  else
    v_agent_id := public.fn_ensure_agent_row(p_club_id, p_to_user_id, v_to_role);
    if v_agent_id is null then
      raise exception 'could not ensure agents row for % in club %', p_to_user_id, p_club_id;
    end if;

    if v_dest = 'agent_wallet' then
      update agents
         set agent_wallet_balance = coalesce(agent_wallet_balance, 0) + p_amount,
             updated_at = now()
       where id = v_agent_id
       returning agent_wallet_balance into v_to_after;
    else
      update agents
         set promo_wallet_balance = coalesce(promo_wallet_balance, 0) + p_amount,
             updated_at = now()
       where id = v_agent_id
       returning promo_wallet_balance into v_to_after;
    end if;
  end if;
  perform set_config('app.ledger_autoskip_clubs', '', true);

  insert into chip_transactions
    (club_id, from_user_id, to_user_id, amount, transaction_type, notes, metadata,
     balance_after, reversible_until)
  values
    (p_club_id, v_actor, p_to_user_id, p_amount, 'club_bank_send',
     coalesce(nullif(btrim(p_reason), ''), 'Club Bank Send'),
     jsonb_build_object(
       'op_id', v_op_id,
       'destination', v_dest,
       'actor_role', v_actor_role,
       'recipient_role', v_to_role,
       'bank_before', v_bank_before,
       'bank_after', v_bank_after,
       'recipient_balance_after', v_to_after),
     v_bank_after, now() + interval '7 days')
  returning id into v_tx_id;

  return jsonb_build_object(
    'success', true,
    'replayed', false,
    'transaction_id', v_tx_id,
    'op_id', v_op_id,
    'amount', p_amount,
    'destination', v_dest,
    'bank_before', v_bank_before,
    'bank_after', v_bank_after,
    'recipient_balance_after', v_to_after);
exception
  when unique_violation then
    select id, amount, metadata into v_prior
      from chip_transactions
     where club_id = p_club_id
       and transaction_type = 'club_bank_send'
       and from_user_id = v_actor
       and metadata ->> 'op_id' = v_op_id::text
     limit 1;
    if v_prior.id is null then
      raise;
    end if;
    return jsonb_build_object(
      'success', true, 'replayed', true,
      'transaction_id', v_prior.id,
      'amount', v_prior.amount,
      'destination', v_prior.metadata ->> 'destination',
      'bank_after', (v_prior.metadata ->> 'bank_after')::numeric,
      'recipient_balance_after', (v_prior.metadata ->> 'recipient_balance_after')::numeric);
end
$function$;
-- fn_club_cashier_can_transact(uuid,uuid,uuid) a812c44870554f37cddb36edf600e386
CREATE OR REPLACE FUNCTION public.fn_club_cashier_can_transact(p_club_id uuid, p_actor uuid, p_target uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT CASE
    WHEN p_club_id IS NULL OR p_actor IS NULL OR p_target IS NULL THEN false
    ELSE (
      SELECT CASE s.scope
        WHEN 'all'      THEN true
        WHEN 'downline' THEN public.fn_club_is_in_downline(p_club_id, p_actor, p_target)
        ELSE false
      END
      FROM (SELECT public.fn_club_cashier_scope(p_club_id, p_actor) AS scope) s
    )
  END;
$function$;
-- fn_club_cashier_scope(uuid,uuid) 166dddd19d1419cc8b17861003e0239a
CREATE OR REPLACE FUNCTION public.fn_club_cashier_scope(p_club_id uuid, p_user_id uuid DEFAULT NULL::uuid)
 RETURNS text
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  select case public.fn_club_bank_role(p_club_id, coalesce(p_user_id, auth.uid()))
    when 'owner'       then 'all'
    when 'co_owner'    then 'all'
    when 'admin'       then 'all'
    when 'super_agent' then 'downline'
    when 'agent'       then 'downline'
    when 'sub_agent'   then 'downline'
    else 'none'
  end;
$function$;
-- fn_club_is_in_downline(uuid,uuid,uuid) 35a7df4cfd5bce2d221ccb74058d4d92
CREATE OR REPLACE FUNCTION public.fn_club_is_in_downline(p_club_id uuid, p_upline_user_id uuid, p_member_user_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
 WITH RECURSIVE chain(parent,depth,path) AS (
  SELECT m.agent_id,1,ARRAY[m.user_id] FROM public.club_members m
  WHERE m.club_id=p_club_id AND m.user_id=p_member_user_id AND m.agent_id IS NOT NULL
   AND p_upline_user_id IS NOT NULL AND p_member_user_id IS NOT NULL AND p_upline_user_id<>p_member_user_id
   AND public.fn_cashier_member_is_active(m.club_id,m.user_id)
  UNION ALL
  SELECT m.agent_id,c.depth+1,c.path||m.user_id FROM chain c
  JOIN public.club_members m ON m.club_id=p_club_id AND m.user_id=c.parent
  WHERE c.depth<20 AND m.agent_id IS NOT NULL AND NOT m.user_id=ANY(c.path)
   AND public.fn_cashier_member_is_active(m.club_id,m.user_id)
 ) SELECT EXISTS(SELECT 1 FROM chain WHERE parent=p_upline_user_id)
$function$;
-- fn_club_members_ledger_writer() 68030454cdb78329bb6c41eabe8bff24
CREATE OR REPLACE FUNCTION public.fn_club_members_ledger_writer()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_original_ledger uuid;
  d     numeric;
  actor uuid;
  cat   text;
  tid   uuid;
  st    text;
  msg   text;
  cp    text;
  cpid  uuid;
  cplbl text;
BEGIN
  /* THE AUTOSKIP CONTRACT IS ONE CONTRACT (2026-09-09). Every other journal
     writer on this platform stands down when the caller sets
     app.ledger_autoskip_<table>, because the caller is writing the leg itself
     with the period, the key and the metadata that only it knows. This writer
     never learned that clause. So a settlement that suppressed the clubs
     trigger and wrote its own named leg still got an anonymous twin from this
     side, and the movement reached the journal twice: on 2026-09-09 round 2
     moved 20,377.49 of commission and recorded 40,754.98 of legs. Standing
     down here is what makes one movement, one leg true for the busiest
     balance column on the platform. */
  IF current_setting('app.ledger_autoskip_club_members', true) = '1' THEN
    RETURN NEW;
  END IF;

  d := COALESCE(NEW.chip_balance, 0) - COALESCE(OLD.chip_balance, 0);

  IF d = 0 THEN
    RETURN NEW;
  END IF;

  actor := COALESCE(auth.uid(), '2d1cd6c3-5700-4af9-a271-d4863fdab20d'::uuid);

  cat := COALESCE(NULLIF(current_setting('app.ledger_category', true), ''), 'adjustment');

  /* RAKEBACK IS NOT JOURNALLED FROM HERE (2026-09-21). This trigger takes the
     category from app.ledger_category and the counterparty from
     app.ledger_counterparty, and it knows no period, certificate, payout row,
     settlement run or document. On 2026-09-14 that produced 420 anonymous
     rakeback legs moving 84,041.00 into 420 player wallets with no invoice, no
     receipt and no run to tie them to. Rakeback is paid by
     public.fn_settle_accounting_rakeback_stage, which stands this journal down
     with app.ledger_autoskip_club_members and writes its own leg carrying all
     of those facts. A caller that reaches this line with rakeback declared is
     by construction a caller that has none of them, so it refuses instead of
     minting an anonymous twin. The 420 historical rows are left exactly as
     they are. */
  IF cat = 'rakeback' THEN
    RAISE EXCEPTION 'rakeback_requires_accounting_authority'
      USING ERRCODE = '42501',
            DETAIL  = 'club_members.chip_balance moved under app.ledger_category=rakeback outside public.fn_settle_accounting_rakeback_stage',
            HINT    = 'The weekly accounting authority stands this journal down with app.ledger_autoskip_club_members and writes its own documented, period- and run-identified rakeback leg.';
  END IF;

  BEGIN
    tid := NULLIF(current_setting('app.ledger_tournament', true), '')::uuid;
  EXCEPTION WHEN OTHERS THEN
    tid := NULL;
  END;

  /* THE COUNTERPARTY IS DECLARED, NEVER INFERRED (2026-08-31). */
  cp := COALESCE(NULLIF(current_setting('app.ledger_counterparty', true), ''), 'settlement_suspense');
  BEGIN
    cpid := NULLIF(current_setting('app.ledger_counterparty_entity', true), '')::uuid;
  EXCEPTION WHEN OTHERS THEN
    cpid := NULL;
  END;

  cplbl := NULLIF(current_setting('app.ledger_counterparty_label', true), '');
  cplbl := CASE
    WHEN cp = 'union_wallet' AND cplbl LIKE 'union_wallets.%' THEN cplbl
    WHEN cp = 'promo_wallet' AND cplbl IN ('clubs.promo_balance', 'agents.promo_wallet_balance',
                                           'union_wallets.promo_wallet') THEN cplbl
    ELSE NULL END;

  BEGIN
    INSERT INTO public.chip_ledger
      (performed_by, from_type, from_entity_id, from_label, to_type, to_entity_id, to_label,
       amount, category, club_id, tournament_id, description)
    VALUES (
      actor,
      CASE WHEN d > 0 THEN cp              ELSE 'player_wallet' END,
      CASE WHEN d > 0 THEN cpid            ELSE NEW.user_id     END,
      CASE WHEN d > 0 THEN cplbl ELSE 'club_members.chip_balance' END,
      CASE WHEN d > 0 THEN 'player_wallet' ELSE cp              END,
      CASE WHEN d > 0 THEN NEW.user_id     ELSE cpid            END,
      CASE WHEN d > 0 THEN 'club_members.chip_balance' ELSE cplbl END,
      abs(d), cat, NEW.club_id, tid,
      'auto-audited club_members.chip_balance delta ' || d::text)
    RETURNING id INTO v_original_ledger;
    -- Private original-debit callers read this immediately after their UPDATE.
    PERFORM set_config('app.cash_original_debit_ledger',v_original_ledger::text,true);

  EXCEPTION WHEN OTHERS THEN
      -- A journal failure must abort the enclosing chip movement.
      -- Preserve SQLSTATE so the existing caller can retry the whole operation.
      RAISE;
    END;

  RETURN NEW;
END;
$function$;
-- fn_club_settlement_frozen(uuid) 93579cd20397b592447167d5ac512189
CREATE OR REPLACE FUNCTION public.fn_club_settlement_frozen(p_club_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT COALESCE(
    (SELECT c.settlement_locked
       AND (c.settlement_lock_until IS NULL OR c.settlement_lock_until > now())
       FROM clubs c WHERE c.id = p_club_id),
    false);
$function$;
-- fn_club_wallet_claim_back(uuid,uuid,numeric,text,text,text,uuid,uuid) 780d0cc98a3ffbf7a44fbf5703a12892
CREATE OR REPLACE FUNCTION public.fn_club_wallet_claim_back(p_club_id uuid, p_from_user_id uuid, p_amount numeric, p_source text, p_destination text, p_reason text, p_op_id uuid, p_transaction_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET lock_timeout TO '5s'
AS $function$
DECLARE
 actor uuid:=auth.uid(); actor_role text; holder_role text; gate jsonb; result jsonb;
 held numeric; holder_after numeric; destination_after numeric; source_agent uuid; target_agent uuid;
 original public.chip_transactions%ROWTYPE; v_amount numeric:=p_amount; claimed numeric; remaining numeric; repay numeric:=0; drawn numeric; repaid numeric; used numeric; movement_type text:=CASE WHEN p_transaction_id IS NULL THEN 'club_bank_claim' ELSE 'agent_wallet_claim_back' END;
 tx uuid; context jsonb; setting text; destination_pool text; destination_entity uuid;
BEGIN
  -- A dead session moves no money and changes no role (20261211015845).
  IF NOT public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'SESSION_REVOKED: this session is signed out - sign in again' USING ERRCODE = '28000';
  END IF;
 IF p_op_id IS NULL THEN RETURN jsonb_build_object('success',false,'error','A Retry Key Is Required'); END IF;
 gate:=public.fn_cashier_exact_intent_begin(CASE WHEN p_transaction_id IS NULL THEN 'club_bank_claim' ELSE 'agent_wallet_claim_back' END,p_club_id,p_op_id,
  jsonb_build_object('actor',actor,'club',p_club_id,'action','club_wallet_claim','source_user',p_from_user_id,
   'amount',p_amount,'source',p_source,'destination',p_destination,'reason',p_reason,'original_transaction_id',p_transaction_id));
 IF gate->>'state'='return' THEN RETURN gate->'response'; END IF;
 IF actor IS NULL OR p_club_id IS NULL OR p_from_user_id IS NULL THEN RETURN jsonb_build_object('success',false,'error','Choose An Active Club Member'); END IF;
 IF (p_amount IS NULL AND p_transaction_id IS NULL) OR p_amount<=0 OR p_amount>1e9 OR p_amount<>round(p_amount,2) THEN RETURN jsonb_build_object('success',false,'error','Enter A Valid Claim Amount'); END IF;
 IF p_source IS NULL OR p_source NOT IN ('player_wallet','agent_wallet','promo_wallet') OR p_destination IS NULL OR p_destination NOT IN ('club_bank','club_promo_wallet','player_wallet','agent_wallet','promo_wallet') THEN RETURN jsonb_build_object('success',false,'error','Unknown Wallet'); END IF;
 IF p_source='promo_wallet' AND p_destination NOT IN ('promo_wallet','club_promo_wallet') THEN RETURN jsonb_build_object('success',false,'error','Promo Chips Must Return To A Promo Wallet'); END IF;
 IF actor=p_from_user_id AND p_source=p_destination THEN RETURN jsonb_build_object('success',false,'error','Choose A Different Return Wallet'); END IF;
 -- Shared authority locks precede balance locks, matching existing cashier writers.
 PERFORM pg_advisory_xact_lock(hashtextextended('agent-agreement:'||p_club_id::text,0));
 PERFORM pg_advisory_xact_lock(hashtextextended('cashier-hierarchy:'||p_club_id::text,0));
 PERFORM 1 FROM public.clubs WHERE id=p_club_id FOR UPDATE;
 PERFORM 1 FROM public.club_members WHERE club_id=p_club_id AND user_id IN (actor,p_from_user_id) ORDER BY user_id FOR UPDATE;
 actor_role:=public.fn_club_bank_role(p_club_id);
 IF actor_role IS NULL OR actor_role NOT IN ('owner','co_owner','admin','super_agent','agent','sub_agent') THEN RETURN jsonb_build_object('success',false,'error','Your Claim Authority Is Not Active'); END IF;
 IF p_transaction_id IS NULL AND actor IS DISTINCT FROM p_from_user_id AND actor_role NOT IN ('owner','co_owner','admin') THEN RETURN jsonb_build_object('success',false,'error','Choose One Of Your Recent Sends'); END IF;
 IF p_destination IN ('club_bank','club_promo_wallet') AND actor_role NOT IN ('owner','co_owner','admin') THEN RETURN jsonb_build_object('success',false,'error','Only Club Staff May Claim Into A Club Wallet'); END IF;
 IF p_transaction_id IS NOT NULL THEN
  SELECT * INTO original FROM public.chip_transactions WHERE id=p_transaction_id AND club_id=p_club_id FOR UPDATE;
  IF original.id IS NULL OR original.transaction_type<>'agent_wallet_send' OR original.from_user_id IS DISTINCT FROM actor OR original.to_user_id IS DISTINCT FROM p_from_user_id OR coalesce(original.metadata->>'destination','player_wallet') IS DISTINCT FROM p_source THEN RETURN jsonb_build_object('success',false,'error','You Can Only Claim Your Own Recent Send From Its Original Wallet'); END IF;
  IF coalesce(original.is_reversed,false) OR original.reversible_until IS NULL OR now()>original.reversible_until THEN RETURN jsonb_build_object('success',false,'error','The Ten Minute Claim Window Has Closed'); END IF;
  claimed:=coalesce((original.metadata->>'claimed_back')::numeric,0);
  repaid:=coalesce((original.metadata->>'credit_repaid')::numeric,0);
  remaining:=trunc(greatest(original.amount-claimed,0),2);
  v_amount:=coalesce(p_amount,remaining);
  IF remaining<0.01 OR v_amount>remaining THEN RETURN jsonb_build_object('success',false,'error','That Amount Is No Longer Claimable'); END IF;
 END IF;
 IF actor<>p_from_user_id AND NOT public.fn_club_cashier_can_transact(p_club_id,actor,p_from_user_id) THEN RETURN jsonb_build_object('success',false,'error','That Member Is Not In Your Downline'); END IF;
 SELECT role INTO holder_role FROM public.club_members WHERE club_id=p_club_id AND user_id=p_from_user_id AND (coalesce(status,'active') IN ('active','approved') OR EXISTS
       (SELECT FROM public.clubs c WHERE c.id=p_club_id AND c.owner_id=actor));
 IF holder_role IS NULL THEN RETURN jsonb_build_object('success',false,'error','That Person Is Not An Active Member'); END IF;
 IF p_destination='player_wallet' AND actor_role='admin' THEN RETURN jsonb_build_object('success',false,'error','Admins Do Not Hold A Player Wallet'); END IF;
 IF p_source='player_wallet' THEN
  SELECT coalesce(chip_balance,0) INTO held FROM public.club_members WHERE club_id=p_club_id AND user_id=p_from_user_id;
 ELSE
  IF holder_role NOT IN ('owner','co_owner','admin','super_agent','agent','sub_agent')
       AND NOT EXISTS (SELECT FROM public.clubs c WHERE c.id=p_club_id AND c.owner_id=actor) THEN RETURN jsonb_build_object('success',false,'error','That Member Does Not Hold That Wallet'); END IF;
  SELECT id,CASE WHEN p_source='promo_wallet' THEN coalesce(promo_wallet_balance,0) ELSE coalesce(agent_wallet_balance,0) END INTO source_agent,held FROM public.agents WHERE club_id=p_club_id AND user_id=p_from_user_id FOR UPDATE;
 END IF;
 IF held IS NULL OR held<v_amount THEN RETURN jsonb_build_object('success',false,'error','Insufficient Chips In The Selected Wallet'); END IF;
 IF p_transaction_id IS NOT NULL AND p_source<>'promo_wallet' THEN
  drawn:=coalesce((original.metadata->>'credit_drawn')::numeric,0); repaid:=coalesce((original.metadata->>'credit_repaid')::numeric,0);
  SELECT coalesce(credit_used,0) INTO used FROM public.agents WHERE club_id=p_club_id AND user_id=actor FOR UPDATE;
  repay:=least(coalesce(used,0),greatest(drawn-repaid,0),CASE WHEN original.amount-claimed-v_amount<0.01 THEN greatest(drawn-repaid,0) ELSE trunc(drawn*v_amount/original.amount,2) END);
 END IF;
 IF p_destination IN ('agent_wallet','promo_wallet') THEN target_agent:=public.fn_ensure_agent_row(p_club_id,actor,actor_role); END IF;
 destination_pool:=CASE p_destination WHEN 'club_bank' THEN 'club_treasury' WHEN 'club_promo_wallet' THEN 'promo_wallet' ELSE p_destination END;
 destination_entity:=CASE WHEN p_destination IN ('club_bank','club_promo_wallet') THEN p_club_id ELSE actor END;
 SELECT jsonb_object_agg(k,coalesce(current_setting(k,true),'')) INTO context FROM unnest(ARRAY['app.ledger_category','app.ledger_counterparty','app.ledger_counterparty_entity','app.ledger_counterparty_label','app.ledger_correlation','app.ledger_idempotency_key','app.ledger_autoskip_agents','app.ledger_autoskip_club_members','app.ledger_autoskip_clubs','app.ledger_tournament','app.ledger_settlement']) settings(k);
 PERFORM set_config('app.ledger_tournament','',true); PERFORM set_config('app.ledger_settlement','',true);
 PERFORM public.fn_ca_declare_ledger('club_bank_claim',destination_pool,destination_entity,NULL,'club_wallet_claim:'||p_op_id::text,ARRAY['club_members','agents','clubs']);
 PERFORM set_config('app.ledger_correlation',p_op_id::text,true);
 IF p_source='player_wallet' THEN UPDATE public.club_members SET chip_balance=coalesce(chip_balance,0)-v_amount,updated_at=now() WHERE club_id=p_club_id AND user_id=p_from_user_id RETURNING chip_balance INTO holder_after;
 ELSIF p_source='agent_wallet' THEN UPDATE public.agents SET agent_wallet_balance=coalesce(agent_wallet_balance,0)-v_amount,updated_at=now() WHERE id=source_agent RETURNING agent_wallet_balance INTO holder_after;
 ELSE UPDATE public.agents SET promo_wallet_balance=coalesce(promo_wallet_balance,0)-v_amount,updated_at=now() WHERE id=source_agent RETURNING promo_wallet_balance INTO holder_after; END IF;
 CASE p_destination
 WHEN 'club_bank' THEN UPDATE public.clubs SET chip_treasury=coalesce(chip_treasury,0)+(v_amount-repay),updated_at=now() WHERE id=p_club_id RETURNING chip_treasury INTO destination_after;
 WHEN 'club_promo_wallet' THEN UPDATE public.clubs SET promo_balance=coalesce(promo_balance,0)+(v_amount-repay),updated_at=now() WHERE id=p_club_id RETURNING promo_balance INTO destination_after;
 WHEN 'player_wallet' THEN UPDATE public.club_members SET chip_balance=coalesce(chip_balance,0)+(v_amount-repay),updated_at=now() WHERE club_id=p_club_id AND user_id=actor RETURNING chip_balance INTO destination_after;
 WHEN 'agent_wallet' THEN UPDATE public.agents SET agent_wallet_balance=coalesce(agent_wallet_balance,0)+(v_amount-repay),updated_at=now() WHERE id=target_agent RETURNING agent_wallet_balance INTO destination_after;
 WHEN 'promo_wallet' THEN UPDATE public.agents SET promo_wallet_balance=coalesce(promo_wallet_balance,0)+(v_amount-repay),updated_at=now() WHERE id=target_agent RETURNING promo_wallet_balance INTO destination_after;
 END CASE;
 IF repay>0 THEN UPDATE public.agents SET credit_used=credit_used-repay,updated_at=now() WHERE club_id=p_club_id AND user_id=actor; END IF;
 IF holder_after IS NULL OR destination_after IS NULL THEN RAISE EXCEPTION 'The Claim Credit Landed Nowhere'; END IF;
 PERFORM set_config('app.ledger_idempotency_key','',true);
 IF v_amount>repay AND NOT public.fn_ca_post_leg('club_bank_claim',p_source,p_from_user_id,destination_pool,destination_entity,v_amount-repay,p_club_id,'club_wallet_claim:'||p_op_id::text,'Cashier Claim Back') THEN RAISE EXCEPTION 'The Claim Journal Was Not Written'; END IF;
 IF repay>0 AND NOT public.fn_ca_post_leg('credit_repayment',p_source,p_from_user_id,'credit_facility',actor,repay,p_club_id,'club_wallet_claim:credit:'||p_op_id::text,'Claim Repays The Original Credit Draw') THEN RAISE EXCEPTION 'The Credit Repayment Journal Was Not Written'; END IF;
 IF actor=p_from_user_id AND p_source IN('player_wallet','agent_wallet')
  AND p_destination IN('player_wallet','agent_wallet') AND p_source<>p_destination AND v_amount>repay THEN
  DECLARE promo_leg uuid; BEGIN
   SELECT id INTO STRICT promo_leg FROM public.chip_ledger
    WHERE club_id=p_club_id AND idempotency_key='club_wallet_claim:'||p_op_id::text
     AND from_type=p_source AND from_entity_id=actor AND to_type=p_destination
     AND to_entity_id=actor AND amount=v_amount-repay;
   PERFORM public.fn_ca_promo_move_owned_wallet(promo_leg,held-repay);
  END;
 END IF;
 IF p_transaction_id IS NOT NULL THEN
  UPDATE public.chip_transactions SET metadata=coalesce(metadata,'{}'::jsonb)||jsonb_build_object('claimed_back',claimed+v_amount,'credit_repaid',coalesce(repaid,0)+repay),is_reversed=(original.amount-claimed-v_amount<0.01),clawed_back=(original.amount-claimed-v_amount<0.01) WHERE id=p_transaction_id;
 END IF;
 FOR setting IN SELECT jsonb_object_keys(context) LOOP PERFORM set_config(setting,context->>setting,true); END LOOP;
 INSERT INTO public.chip_transactions(club_id,from_user_id,to_user_id,amount,transaction_type,notes,metadata,balance_after)
 VALUES(p_club_id,p_from_user_id,actor,v_amount,movement_type,coalesce(p_reason,'Cashier Claim Back'),jsonb_build_object('op_id',p_op_id,'source',p_source,'destination',p_destination,'original_transaction_id',p_transaction_id,'credit_repaid',repay,'returned_amount',v_amount-repay,'actor_role',actor_role,'holder_balance_after',holder_after,'destination_balance_after',destination_after),destination_after) RETURNING id INTO tx;
 result:=jsonb_build_object('success',true,'replayed',false,'transaction_id',tx,'op_id',p_op_id,'amount',v_amount,'source',p_source,'destination',p_destination,'credit_repaid',repay,'returned_amount',v_amount-repay,'holder_balance_after',holder_after,'destination_balance_after',destination_after);
 RETURN public.fn_cashier_exact_intent_finish(p_op_id,result);
END $function$;
-- fn_ensure_agent_row(uuid,uuid,text) e885afc4b733e075041a8c37c4750692
CREATE OR REPLACE FUNCTION public.fn_ensure_agent_row(p_club_id uuid, p_user_id uuid, p_role text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_id    uuid;
  v_union uuid;
  v_min   numeric;
  v_role  text;
  v_staff boolean;
begin
  -- Serialize the existing agreement before any operation/hierarchy/row lock.
  -- Nested callers reacquire the same transaction lock; no new money path.
  IF p_club_id IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('agent-agreement:'||p_club_id::text,0));
  END IF;

  select a.id into v_id
    from agents a
   where a.club_id = p_club_id and a.user_id = p_user_id
   for update;
  if v_id is not null then
    return v_id;
  end if;

  -- agents.role CHECK still admits only the three agent tiers, so a staff
  -- wallet holder is stored as 'super_agent'. The data lies about who holds the
  -- wallet; club_members.role is the truth and every rule reads it. Recorded as
  -- P3 debt for phase 7, not fixed here, because relaxing that CHECK is a table
  -- lock on agents and this migration deliberately takes none.
  v_role := case when p_role in ('super_agent', 'agent', 'sub_agent') then p_role
                 else 'super_agent' end;

  v_staff := exists (
    select 1 from club_members cm
     where cm.club_id = p_club_id and cm.user_id = p_user_id
       and cm.role in ('co_owner', 'admin'));

  select coalesce(uc.union_id, c.union_id) into v_union
    from clubs c
    left join union_clubs uc on uc.club_id = c.id
   where c.id = p_club_id
   limit 1;

  -- A rate nobody chose is the bug phase 0 removed from the promotion path.
  -- Staff earn nothing by law, so minting them at the union minimum invented a
  -- commission AND tripped the band on the way back down to zero.
  v_min := case when v_staff then 0
                when v_union is null then 0
                else public.fn_union_setting(v_union, 'min_agent_commission', 0) end;

  -- Prepaid with no line: a wallet that appears because somebody was sent chips
  -- must not also arrive able to borrow. A credit line is granted deliberately,
  -- through the promotion screen or the agent panel, never as a side effect.
  insert into agents (user_id, club_id, role, status,
                      agent_wallet_balance, promo_wallet_balance,
                      commission_rate, player_rakeback_rate,
                      credit_limit, credit_used, is_prepaid)
  values (p_user_id, p_club_id, v_role, 'active', 0, 0, v_min, 0, 0, 0, true)
  on conflict (user_id, club_id) do nothing;

  select a.id into v_id
    from agents a
   where a.club_id = p_club_id and a.user_id = p_user_id
   for update;
  return v_id;
end
$function$;
-- fn_freeze_bypass_active() 2bfad412c70b965fd9d2c72b2ad83310
CREATE OR REPLACE FUNCTION public.fn_freeze_bypass_active()
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT COALESCE(current_setting('app.freeze_bypass', TRUE), '') = 'on';
$function$;
-- fn_guard_club_lifecycle_write() 563bd6ecd02a4148a51f538a0ce8003b
CREATE OR REPLACE FUNCTION public.fn_guard_club_lifecycle_write()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_retirement_write boolean :=
    coalesce(current_setting('app.club_retirement_write', true), '') = 'on';
  v_maintenance boolean :=
    auth.uid() IS NULL
    AND coalesce(current_setting('app.club_retirement_maintenance', true), '') = 'on';
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF NOT v_maintenance AND NOT (
      auth.uid() IS NULL
      AND (OLD.name LIKE 'Crest Cert %' OR OLD.name LIKE 'Preset Crest Cert %')
      AND coalesce(current_setting('app.ledger_maintenance', true), '') <> ''
      AND coalesce(current_setting('app.game_management_retention', true), '') = 'on'
    ) THEN
      RAISE EXCEPTION 'CLUB_RECORD_RETAINED: real club records cannot be deleted'
        USING ERRCODE = '55000';
    END IF;
    RETURN OLD;
  END IF;


  IF OLD.lifecycle_status='retired' AND TG_OP='UPDATE'
     AND NEW.chip_treasury IS DISTINCT FROM OLD.chip_treasury
     AND (to_jsonb(NEW)-ARRAY['chip_treasury','updated_at'])=(to_jsonb(OLD)-ARRAY['chip_treasury','updated_at'])
     AND smarter_private.retired_club_owns_final_round(OLD.id,OLD.retired_at,
         CASE WHEN NEW.chip_treasury>OLD.chip_treasury THEN
     CASE WHEN current_setting('app.ledger_category',true)='club_bank_claim' AND EXISTS (
       SELECT FROM public.chip_ledger l WHERE l.idempotency_key='deleted_account_bank_return:'||current_setting('app.ledger_correlation',true)
       AND l.idempotency_key='deleted_account_bank_return:'||l.correlation_id::text
       AND l.correlation_id::text=current_setting('app.ledger_correlation',true) AND l.club_id=OLD.id
       AND current_setting('app.deleted_wallet_return_operation',true)=txid_current()::text||':'||l.correlation_id::text AND l.status='posted'
       AND l.category='club_bank_claim' AND l.from_type IN ('player_wallet','agent_wallet')
       AND l.to_type='club_treasury' AND l.to_entity_id=OLD.id AND l.amount=NEW.chip_treasury-OLD.chip_treasury
     ) THEN ARRAY[1,3] ELSE ARRAY[1] END ELSE ARRAY[2,3] END)
  THEN RETURN NEW; END IF;
  IF OLD.lifecycle_status = 'retired' AND NOT v_maintenance THEN
    RAISE EXCEPTION 'CLUB_RETIRED: this club is read-only'
      USING ERRCODE = '55000';
  END IF;

  IF (NEW.lifecycle_status, NEW.retired_at, NEW.retired_by, NEW.retirement_reason)
       IS DISTINCT FROM
     (OLD.lifecycle_status, OLD.retired_at, OLD.retired_by, OLD.retirement_reason)
     AND NOT v_retirement_write
     AND NOT v_maintenance THEN
    RAISE EXCEPTION 'CLUB_LIFECYCLE_REQUIRES_RPC: use fn_retire_settled_club'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END
$function$;
-- fn_guard_membership_lifecycle_write() 8a72d76f51c5fc08e5424eb5b0db1493
CREATE OR REPLACE FUNCTION public.fn_guard_membership_lifecycle_write()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_allowed boolean := coalesce(
    current_setting('app.club_membership_lifecycle_write', true), ''
  ) IN ('depart', 'rejoin');
  v_refusal text;
BEGIN
  IF OLD.membership_lifecycle_status = 'departed' AND NOT v_allowed
     AND NOT (public.fn_caller_is_engine() IS TRUE
       AND (to_jsonb(NEW) - ARRAY['chip_balance','updated_at'])
           IS NOT DISTINCT FROM
           (to_jsonb(OLD) - ARRAY['chip_balance','updated_at'])) THEN
    RAISE EXCEPTION 'MEMBERSHIP_DEPARTED: use the Join Club workflow to return'
      USING ERRCODE = '42501';
  END IF;

  IF (NEW.membership_lifecycle_status, NEW.departed_at, NEW.departed_by, NEW.departure_reason)
       IS DISTINCT FROM
     (OLD.membership_lifecycle_status, OLD.departed_at, OLD.departed_by, OLD.departure_reason)
     AND NOT v_allowed THEN
    RAISE EXCEPTION 'MEMBERSHIP_LIFECYCLE_REQUIRES_RPC'
      USING ERRCODE = '42501';
  END IF;

  -- HORSES BELONG TO ONE ASSIGNED CLUB (20261102141229): a horse never
  -- returns to a club it is not assigned to.
  IF OLD.membership_lifecycle_status = 'departed'
     AND NEW.membership_lifecycle_status IS DISTINCT FROM 'departed'
     AND COALESCE(NEW.is_bot, false)
     AND COALESCE((SELECT p.is_horse FROM public.profiles p WHERE p.id = NEW.user_id), false) THEN
    v_refusal := public.fn_ca_horse_club_refusal(NEW.user_id, NEW.club_id, NULL, true);
    IF v_refusal IS NOT NULL THEN
      RAISE EXCEPTION '%', v_refusal USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END
$function$;
-- fn_guard_retired_club_mutation() 8c7ad1d34e6893f5c43b9c1204afc390
CREATE OR REPLACE FUNCTION public.fn_guard_retired_club_mutation()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_club_id uuid;
  v_old_club_id uuid;
  v_maintenance boolean :=
    auth.uid() IS NULL
    AND coalesce(current_setting('app.club_retirement_maintenance', true), '') = 'on';
BEGIN
  IF v_maintenance THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;

  IF TG_OP = 'DELETE' THEN
    IF TG_TABLE_NAME = 'unions' THEN
      v_club_id := OLD.id;
    ELSIF TG_TABLE_NAME = 'table_seats' THEN
      SELECT t.club_id INTO v_club_id FROM public.tables t WHERE t.id = OLD.table_id;
    ELSIF TG_TABLE_NAME IN ('tournament_players', 'tournament_escrow') THEN
      SELECT t.club_id INTO v_club_id FROM public.tournaments t WHERE t.id = OLD.tournament_id;
    ELSIF TG_TABLE_NAME = 'chip_escrow' THEN
      SELECT cr.club_id INTO v_club_id FROM public.cashout_requests cr WHERE cr.id = OLD.cashout_request_id;
    ELSIF TG_TABLE_NAME = 'credit_invoices' THEN
      SELECT a.club_id INTO v_club_id FROM public.agents a WHERE a.id = OLD.agent_id;
    ELSIF TG_TABLE_NAME = 'tournament_schedule_spawns' THEN
      SELECT s.club_id INTO v_club_id FROM public.tournament_schedules s WHERE s.id = OLD.schedule_id;
    ELSIF TG_TABLE_NAME = 'managed_game_schedules' THEN
      IF OLD.game_kind = 'table' THEN
        SELECT t.club_id INTO v_club_id FROM public.tables t WHERE t.id = OLD.game_id;
      ELSE
        SELECT t.club_id INTO v_club_id FROM public.tournaments t WHERE t.id = OLD.game_id;
      END IF;
    ELSIF TG_TABLE_NAME IN ('wheel_configs','diamond_game_configs') THEN
      IF OLD.host_kind = 'club' THEN v_club_id := OLD.host_id; END IF;
    ELSIF TG_TABLE_NAME = 'wheel_pools' THEN
      SELECT c.host_id INTO v_club_id FROM public.wheel_configs c
       WHERE c.host_id=OLD.host_id AND c.host_kind='club';
    ELSIF TG_TABLE_NAME = 'diamond_game_pools' THEN
      SELECT c.host_id INTO v_club_id FROM public.diamond_game_configs c
       WHERE c.host_id=OLD.host_id AND c.game=OLD.game AND c.host_kind='club';
    ELSE
      v_club_id := OLD.club_id;
    END IF;
  ELSE
    IF TG_TABLE_NAME = 'unions' THEN
      v_club_id := NEW.id;
    ELSIF TG_TABLE_NAME = 'table_seats' THEN
      SELECT t.club_id INTO v_club_id FROM public.tables t WHERE t.id = NEW.table_id;
    ELSIF TG_TABLE_NAME IN ('tournament_players', 'tournament_escrow') THEN
      SELECT t.club_id INTO v_club_id FROM public.tournaments t WHERE t.id = NEW.tournament_id;
    ELSIF TG_TABLE_NAME = 'chip_escrow' THEN
      SELECT cr.club_id INTO v_club_id FROM public.cashout_requests cr WHERE cr.id = NEW.cashout_request_id;
    ELSIF TG_TABLE_NAME = 'credit_invoices' THEN
      SELECT a.club_id INTO v_club_id FROM public.agents a WHERE a.id = NEW.agent_id;
    ELSIF TG_TABLE_NAME = 'tournament_schedule_spawns' THEN
      SELECT s.club_id INTO v_club_id FROM public.tournament_schedules s WHERE s.id = NEW.schedule_id;
    ELSIF TG_TABLE_NAME = 'managed_game_schedules' THEN
      IF NEW.game_kind = 'table' THEN
        SELECT t.club_id INTO v_club_id FROM public.tables t WHERE t.id = NEW.game_id;
      ELSE
        SELECT t.club_id INTO v_club_id FROM public.tournaments t WHERE t.id = NEW.game_id;
      END IF;
    ELSIF TG_TABLE_NAME IN ('wheel_configs','diamond_game_configs') THEN
      IF NEW.host_kind = 'club' THEN v_club_id := NEW.host_id; END IF;
    ELSIF TG_TABLE_NAME = 'wheel_pools' THEN
      SELECT c.host_id INTO v_club_id FROM public.wheel_configs c
       WHERE c.host_id=NEW.host_id AND c.host_kind='club';
    ELSIF TG_TABLE_NAME = 'diamond_game_pools' THEN
      SELECT c.host_id INTO v_club_id FROM public.diamond_game_configs c
       WHERE c.host_id=NEW.host_id AND c.game=NEW.game AND c.host_kind='club';
    ELSE
      v_club_id := NEW.club_id;
    END IF;

    IF TG_OP = 'UPDATE' THEN
      IF TG_TABLE_NAME = 'unions' THEN
        v_old_club_id := OLD.id;
      ELSIF TG_TABLE_NAME = 'table_seats' THEN
        SELECT t.club_id INTO v_old_club_id FROM public.tables t WHERE t.id = OLD.table_id;
      ELSIF TG_TABLE_NAME IN ('tournament_players', 'tournament_escrow') THEN
        SELECT t.club_id INTO v_old_club_id FROM public.tournaments t WHERE t.id = OLD.tournament_id;
      ELSIF TG_TABLE_NAME = 'chip_escrow' THEN
        SELECT cr.club_id INTO v_old_club_id FROM public.cashout_requests cr WHERE cr.id = OLD.cashout_request_id;
      ELSIF TG_TABLE_NAME = 'credit_invoices' THEN
        SELECT a.club_id INTO v_old_club_id FROM public.agents a WHERE a.id = OLD.agent_id;
      ELSIF TG_TABLE_NAME = 'tournament_schedule_spawns' THEN
        SELECT s.club_id INTO v_old_club_id FROM public.tournament_schedules s WHERE s.id = OLD.schedule_id;
      ELSIF TG_TABLE_NAME = 'managed_game_schedules' THEN
        IF OLD.game_kind = 'table' THEN
          SELECT t.club_id INTO v_old_club_id FROM public.tables t WHERE t.id = OLD.game_id;
        ELSE
          SELECT t.club_id INTO v_old_club_id FROM public.tournaments t WHERE t.id = OLD.game_id;
        END IF;
      ELSIF TG_TABLE_NAME IN ('wheel_configs','diamond_game_configs') THEN
        IF OLD.host_kind = 'club' THEN v_old_club_id := OLD.host_id; END IF;
      ELSIF TG_TABLE_NAME = 'wheel_pools' THEN
        SELECT c.host_id INTO v_old_club_id FROM public.wheel_configs c
         WHERE c.host_id=OLD.host_id AND c.host_kind='club';
      ELSIF TG_TABLE_NAME = 'diamond_game_pools' THEN
        SELECT c.host_id INTO v_old_club_id FROM public.diamond_game_configs c
         WHERE c.host_id=OLD.host_id AND c.game=OLD.game AND c.host_kind='club';
      ELSE
        v_old_club_id := OLD.club_id;
      END IF;
    END IF;
  END IF;

  IF TG_TABLE_NAME = 'unions' AND v_club_id IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('cashier-hierarchy:' || v_club_id::text, 0));
  END IF;

  -- Lock both scopes in UUID order.  A writer that began just before retirement
  -- waits here and then observes the committed retired lifecycle.
  PERFORM 1
    FROM public.clubs c
   WHERE c.id IN (v_club_id, v_old_club_id)
   ORDER BY c.id
   FOR KEY SHARE;

  -- These two owning stores have no club FK. Recheck after the shared
  -- parent lock: cleanup may have deleted that parent while this writer waited.
  IF TG_OP <> 'DELETE' AND TG_TABLE_NAME IN ('cash_games','tournament_schedules')
     AND v_club_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM public.clubs WHERE id=v_club_id) THEN
    RAISE EXCEPTION 'CLUB_NOT_FOUND: game records require their owning club'
      USING ERRCODE='23503';
  END IF;

  IF (v_club_id IS NOT NULL OR v_old_club_id IS NOT NULL) AND EXISTS (
    SELECT 1 FROM public.clubs c
     WHERE c.id IN (v_club_id, v_old_club_id) AND c.lifecycle_status = 'retired'
  ) THEN

    IF TG_TABLE_NAME='agents' AND TG_OP='INSERT' THEN
      -- The cascade may create the historical club owner's zero-rate routing
      -- wallet before the first funding leg. It grants no agency or credit.
      IF NEW.status='wallet_only' AND NEW.role='super_agent' AND NEW.is_prepaid
         AND NEW.parent_agent_id IS NULL AND NEW.commission_rate=0 AND NEW.player_rakeback_rate=0
         AND NEW.credit_limit=0 AND NEW.credit_used=0 AND NEW.agent_wallet_balance=0 AND NEW.promo_wallet_balance=0
         AND EXISTS(SELECT FROM public.clubs c WHERE c.id=v_club_id AND c.owner_id=NEW.user_id
           AND smarter_private.retired_club_owns_final_round(c.id,c.retired_at,ARRAY[2,3]))
      THEN RETURN NEW; END IF;
    END IF;
    -- Once the financial receipt is committed, the book may record that same
    -- standalone period as settled and later close it through the usual door.
    IF TG_TABLE_NAME='settlement_periods' AND TG_OP IN ('INSERT','UPDATE') THEN
      IF NEW.union_id IS NULL AND public.fn_caller_is_engine() IS TRUE
         AND EXISTS(SELECT FROM smarter_private.weekly_payout_financial_receipts r
           JOIN public.clubs c ON c.id=r.scope_id
           WHERE r.scope_kind='club' AND r.scope_id=NEW.club_id
             AND r.period_start=NEW.start_at AND r.period_end=NEW.end_at AND r.period_start<c.retired_at)
      THEN
        IF TG_OP='INSERT' AND NEW.status='settled' AND NEW.settled_at IS NOT NULL
        THEN RETURN NEW; END IF;
        IF TG_OP='UPDATE' AND ((OLD.status IN ('open','processing') AND NEW.status='settled')
                              OR (OLD.status='settled' AND NEW.status='closed'))
           AND (to_jsonb(NEW)-ARRAY['status','settled_at','settled_by','updated_at'])
              =(to_jsonb(OLD)-ARRAY['status','settled_at','settled_by','updated_at'])
        THEN RETURN NEW; END IF;
      END IF;
    END IF;
    IF TG_OP='UPDATE' AND TG_TABLE_NAME IN ('agents','club_members') AND v_old_club_id=v_club_id THEN
      DECLARE
        balance_key text:=CASE TG_TABLE_NAME WHEN 'agents' THEN 'agent_wallet_balance' ELSE 'chip_balance' END;
        rounds integer[]:=CASE TG_TABLE_NAME WHEN 'agents' THEN ARRAY[2,3] ELSE ARRAY[3] END;
      BEGIN
        IF (to_jsonb(NEW)->balance_key) IS DISTINCT FROM (to_jsonb(OLD)->balance_key)
           AND (to_jsonb(NEW)-ARRAY[balance_key,'updated_at'])=(to_jsonb(OLD)-ARRAY[balance_key,'updated_at'])
           AND smarter_private.retired_club_owns_final_round(v_club_id,(SELECT retired_at FROM public.clubs WHERE id=v_club_id),rounds)
        THEN RETURN NEW; END IF;
      END;
    END IF;
    RAISE EXCEPTION 'CLUB_RETIRED: gameplay and cashier records are read-only'
      USING ERRCODE = '55000';
  END IF;

  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END
$function$;
-- fn_platform_frozen() 71895ca9011ff479c983f880ddeb3a86
CREATE OR REPLACE FUNCTION public.fn_platform_frozen()
 RETURNS boolean
 LANGUAGE sql
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT EXISTS (
           SELECT 1
             FROM public.engine_maintenance_break b
            WHERE b.enforce_freeze
              AND b.announced_at < clock_timestamp() + INTERVAL '30 seconds'
              AND (
                (
                  b.phase = 'last_hand'
                  AND b.break_started_at IS NULL
                  AND b.break_ends_at IS NULL
                  AND b.announced_at + INTERVAL '2 minutes' <= clock_timestamp()
                )
                OR (
                  b.phase = 'counting_down'
                  AND b.break_started_at IS NOT NULL
                  AND b.break_ends_at IS NOT NULL
                  AND b.break_started_at >= b.announced_at
                  AND b.break_ends_at > b.break_started_at
                  AND b.break_ends_at < b.announced_at + INTERVAL '15 minutes'
                )
              )
         )
         OR COALESCE(
           public.fn_active_maintenance_release_boundary() > clock_timestamp(),
           false
         )
         OR public.fn_ca_emergency_money_freeze_active();
$function$;
-- fn_refuse_operator_move_while_settling() 4dd93ff68d573144d73edc71e166f36f
CREATE OR REPLACE FUNCTION public.fn_refuse_operator_move_while_settling()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_claims text;
BEGIN
  -- Only operator movement. Everything a TABLE does is excluded on purpose:
  -- fn_atomic_buyin writes 'mint', so a freeze that caught mints would refuse
  -- buy-ins mid-session, and a settlement freeze is not a maintenance break.
  IF NEW.transaction_type IS NULL OR NEW.transaction_type NOT IN (
       'agent_wallet_send', 'agent_wallet_claim_back', 'agent_wallet_self_stake',
       'club_bank_send', 'club_bank_claim', 'club_bank_reversal',
       'promo_wallet_send', 'commission_claim',
       'admin_adjustment', 'admin_removal'
     ) THEN
    RETURN NEW;
  END IF;

  IF NEW.club_id IS NULL THEN
    RETURN NEW;
  END IF;

  -- The settlement runner and every server-side job move chips as
  -- service_role, and the freeze exists to protect exactly that work.
  BEGIN
    v_claims := current_setting('request.jwt.claims', TRUE);
    IF v_claims IS NOT NULL AND v_claims <> ''
       AND (v_claims::jsonb ->> 'role') = 'service_role' THEN
      RETURN NEW;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;
  IF coalesce(auth.role(), '') = 'service_role'
     OR session_user IN ('postgres', 'supabase_admin') THEN
    RETURN NEW;
  END IF;

  IF public.fn_club_settlement_frozen(NEW.club_id) THEN
    RAISE EXCEPTION
      'SETTLEMENT_FROZEN: this club is squaring its books. % was refused; it will succeed when the freeze lifts.',
      NEW.transaction_type
      USING ERRCODE = '55006',
            HINT = 'A settlement freeze stops operator transfers, not play. Nothing is lost - retry once the freeze is lifted.';
  END IF;

  RETURN NEW;
END;
$function$;
-- fn_refuse_while_frozen() a8dd811942377b0e67fa219ba039681e
CREATE OR REPLACE FUNCTION public.fn_refuse_while_frozen()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  col  TEXT;
  changed BOOLEAN := FALSE;
  v_claims TEXT;
BEGIN
  IF TG_OP = 'UPDATE' AND TG_NARGS > 0 THEN
    FOREACH col IN ARRAY TG_ARGV LOOP
      IF to_jsonb(NEW) -> col IS DISTINCT FROM to_jsonb(OLD) -> col THEN
        changed := TRUE;
        EXIT;
      END IF;
    END LOOP;
    IF NOT changed THEN
      RETURN NEW;
    END IF;
  END IF;

  -- ONBOARDING NEVER FREEZES (to-do #2563 item 1). A membership row carrying
  -- no chips is identity, not money. This table, INSERT only, zero balance.
  IF TG_TABLE_NAME = 'club_members' AND TG_OP = 'INSERT'
     AND COALESCE((to_jsonb(NEW) ->> 'chip_balance')::numeric, 0) = 0 THEN
    RETURN NEW;
  END IF;

  -- SIGNUP NEVER FREEZES (2026-10-16). The signup trigger creates the player
  -- wallet once, inside the auth.users INSERT, and never again; refusing it
  -- during the break left the account with no wallet for good. A new wallet
  -- holding nothing is identity, not money. This table, INSERT only, both
  -- balances zero.
  IF TG_TABLE_NAME = 'wallets' AND TG_OP = 'INSERT'
     AND COALESCE((to_jsonb(NEW) ->> 'balance')::numeric, 0) = 0
     AND COALESCE((to_jsonb(NEW) ->> 'locked_balance')::numeric, 0) = 0 THEN
    RETURN NEW;
  END IF;

  IF public.fn_freeze_bypass_active() THEN
    RETURN COALESCE(NEW, OLD);
  END IF;

  -- CHIP STANDARD (2026-09-05): A JOURNAL ROW IS THE RECORD OF A WRITE, NOT A
  -- WRITE. When a balance write was permitted (a money table outside this
  -- guard, or a permitted role), its chip_ledger leg is written by the
  -- autoledger inside that same statement, at trigger depth 2 or more.
  -- Refusing the leg while the write stands is the one outcome the standard
  -- cannot allow: 104 BBJ bank moves (9.69 chips) lost their legs this way at :55 and
  -- :00 up to 09-05 06:58 (ca_ledger_write_failures, sqlstate 55006), each one an unexplained movement on the BBJ meter. A direct
  -- INSERT on chip_ledger from a client (depth 1) is still refused.
  IF TG_TABLE_NAME = 'chip_ledger' AND pg_trigger_depth() > 1 THEN
    RETURN COALESCE(NEW, OLD);
  END IF;

  BEGIN
    v_claims := current_setting('request.jwt.claims', TRUE);
    IF v_claims IS NOT NULL AND v_claims <> ''
       AND (v_claims::jsonb ->> 'role') = 'service_role' THEN
      RETURN COALESCE(NEW, OLD);
    END IF;
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;

  -- The original private transaction capability, never a user-set GUC.
  -- Ordinary invoker-rights callers do not invoke this private reader.
  IF current_user='postgres' THEN
    IF smarter_private.weekly_payout_owned_money_write(TG_TABLE_NAME) THEN
      RETURN COALESCE(NEW, OLD);
    END IF;
  END IF;

  IF public.fn_platform_frozen() THEN
    RAISE EXCEPTION
      'PLATFORM_FROZEN: the platform is on a scheduled maintenance break. % on % was refused; it will succeed when play resumes.',
      TG_OP, TG_TABLE_NAME
      USING ERRCODE = '55006',
            HINT = 'Scheduled maintenance breaks run from :55 to :00. Nothing is lost - retry after the break.';
  END IF;

  RETURN COALESCE(NEW, OLD);
END;
$function$;
-- fn_union_setting(uuid,text,numeric) d6be437ef1f4974beb778eb4e1b02196
CREATE OR REPLACE FUNCTION public.fn_union_setting(p_union_id uuid, p_key text, p_default numeric)
 RETURNS numeric
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  SELECT COALESCE((settings ->> p_key)::numeric, p_default)
    FROM unions WHERE id = p_union_id;
$function$;
-- guard_agent_wallet_direct_update() 736aa9e92265453c3015223562108141
CREATE OR REPLACE FUNCTION public.guard_agent_wallet_direct_update()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
begin
  if current_user in ('authenticated','anon') then
    if tg_op='INSERT' and (
      coalesce(new.agent_wallet_balance,0)<>0 or coalesce(new.business_balance,0)<>0 or
      coalesce(new.player_wallet_balance,0)<>0 or coalesce(new.player_balance,0)<>0 or
      coalesce(new.promo_wallet_balance,0)<>0 or coalesce(new.promo_balance,0)<>0 or
      coalesce(new.credit_limit,0)<>0 or coalesce(new.credit_used,0)<>0 or
      coalesce(new.commission_rate,0)<>0 or coalesce(new.player_rakeback_rate,0)<>0
    ) then
      raise exception 'Agent financial accounts may only be created through authorized operations';
    elsif tg_op='UPDATE' and (
      new.agent_wallet_balance is distinct from old.agent_wallet_balance or
      new.business_balance is distinct from old.business_balance or
      new.player_wallet_balance is distinct from old.player_wallet_balance or
      new.player_balance is distinct from old.player_balance or
      new.promo_wallet_balance is distinct from old.promo_wallet_balance or
      new.promo_balance is distinct from old.promo_balance or
      new.credit_limit is distinct from old.credit_limit or
      new.credit_used is distinct from old.credit_used or
      new.commission_rate is distinct from old.commission_rate or
      new.player_rakeback_rate is distinct from old.player_rakeback_rate
    ) then
      raise exception 'Agent financial accounts may only change through authorized operations';
    end if;
  end if;
  return new;
end
$function$;
-- sync_agent_wallet_columns() 3a3d351dd05b5dc13b525b7eb4635e5c
CREATE OR REPLACE FUNCTION public.sync_agent_wallet_columns()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'extensions'
AS $function$ BEGIN IF NEW.agent_wallet_balance IS DISTINCT FROM OLD.agent_wallet_balance THEN NEW.business_balance := NEW.agent_wallet_balance; ELSIF NEW.business_balance IS DISTINCT FROM OLD.business_balance THEN NEW.agent_wallet_balance := NEW.business_balance; END IF; IF NEW.player_wallet_balance IS DISTINCT FROM OLD.player_wallet_balance THEN NEW.player_balance := NEW.player_wallet_balance; ELSIF NEW.player_balance IS DISTINCT FROM OLD.player_balance THEN NEW.player_wallet_balance := NEW.player_balance; END IF; IF NEW.promo_wallet_balance IS DISTINCT FROM OLD.promo_wallet_balance THEN NEW.promo_balance := NEW.promo_wallet_balance; ELSIF NEW.promo_balance IS DISTINCT FROM OLD.promo_balance THEN NEW.promo_wallet_balance := NEW.promo_balance; END IF; RETURN NEW; END; $function$;
-- ca_club_roster_access(uuid,uuid) ddf66699cb1acfa08847428f64b51166
CREATE OR REPLACE FUNCTION public.ca_club_roster_access(p_club_id uuid, p_target_user_id uuid)
 RETURNS text
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_service boolean := COALESCE(auth.role(), 'service_role') = 'service_role';
BEGIN
  IF p_club_id IS NULL OR p_target_user_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.club_members target
     WHERE target.user_id = p_target_user_id AND target.club_id = p_club_id
       AND COALESCE(target.status, 'approved') IN ('active', 'approved')
  ) THEN RETURN 'none'; END IF;
  IF v_service THEN RETURN 'service'; END IF;
  IF v_actor IS NULL THEN RETURN 'none'; END IF;
  IF public.fn_club_cashier_scope(p_club_id) = 'downline'
     AND NOT public.fn_can_read_club_member_data(p_club_id,p_target_user_id) THEN RETURN 'none'; END IF;
  IF EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = v_actor AND COALESCE(p.is_admin, false))
     OR COALESCE(public.fn_is_union_overseer(p_club_id, v_actor), false)
  THEN RETURN 'staff'; END IF;
  IF EXISTS (
    SELECT 1 FROM public.club_members actor
     WHERE actor.user_id = v_actor AND actor.club_id = p_club_id
       AND actor.role IN ('owner','co_owner','admin')
       AND COALESCE(actor.status, 'approved') IN ('active','approved')
  ) THEN RETURN 'staff'; END IF;
  IF EXISTS (
    SELECT 1 FROM public.club_members actor
     WHERE actor.user_id = v_actor AND actor.club_id = p_club_id
       AND actor.role IN ('super_agent','agent','sub_agent')
       AND COALESCE(actor.status, 'approved') IN ('active','approved')
  ) THEN
    IF p_target_user_id = v_actor THEN RETURN 'downline'; END IF;
    IF EXISTS (
      WITH RECURSIVE edges AS (
        SELECT cm.agent_id parent, cm.user_id child
          FROM public.club_members cm
         WHERE cm.club_id = p_club_id AND cm.agent_id IS NOT NULL
           AND cm.agent_id <> cm.user_id
           AND COALESCE(cm.status, 'approved') IN ('active','approved')
      ), tree AS (
        SELECT e.child, 1 depth FROM edges e WHERE e.parent = v_actor
        UNION ALL
        SELECT e.child, t.depth + 1 FROM tree t JOIN edges e ON e.parent = t.child
         WHERE t.depth < 20
      ) SELECT 1 FROM tree WHERE child = p_target_user_id
    ) THEN RETURN 'downline'; END IF;
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.club_members actor
     WHERE actor.user_id = v_actor AND actor.club_id = p_club_id
       AND COALESCE(actor.status, 'approved') IN ('active','approved')
  ) THEN RETURN 'identity'; END IF;
  RETURN 'none';
END;
$function$;
-- fn_can_read_club_member_data(uuid,uuid) 31347790b425fd149700a0fbd96639c5
CREATE OR REPLACE FUNCTION public.fn_can_read_club_member_data(p_club_id uuid, p_user_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT auth.uid() IS NOT NULL
     AND (
       p_user_id = auth.uid()
       OR CASE public.fn_club_cashier_scope(p_club_id)
            WHEN 'all' THEN true
            WHEN 'downline' THEN public.fn_club_is_in_downline(p_club_id, auth.uid(), p_user_id)
            ELSE false
          END
     );
$function$;
