-- An agent's personal transfer is not a cashout. Keep both locked promo
-- custody and unlocked promo awaiting payout in the Player Wallet.
-- @replaces-md5: smarter_private.promo_side_door_guard(uuid)=e92e1af5a096791ad58cdfc5fa78d5f4
-- @replaces-md5: public.fn_cashier_recipient_wallet_balances(uuid,uuid[])=19b8c488a6dd11b60a5d530b8e974927
-- @replaces-md5: public.fn_ca_promo_custody_on_ledger()=3aa3826321f876e94b3b26c8c2ff81e6
-- @live-proof: position('agent_transferable' in pg_get_functiondef('public.fn_cashier_recipient_wallet_balances(uuid,uuid[])'::regprocedure)) > 0 AND position('agent_transferable' in pg_get_functiondef('public.fn_ca_promo_custody_on_ledger()'::regprocedure)) > 0 AND position('OWN_AGENT_TRANSFER' in pg_get_functiondef('smarter_private.promo_side_door_guard(uuid)'::regprocedure)) > 0
BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

CREATE FUNCTION smarter_private.agent_transferable(p_club uuid, p_user uuid, p_balance numeric, p_leg uuid DEFAULT NULL)
RETURNS numeric LANGUAGE sql STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $function$
 -- Unpaid unlock receipts outlive losses. Prove a floor from fresh purchases
 -- and agent funding, consuming those credits first on every later debit.
 -- The immediate trigger sees its own leg, the balance preview does not.
 WITH wallet AS MATERIALIZED (
   SELECT greatest(0,p_balance-public.fn_ca_promo_restricted_at(p_club,p_user,'player_wallet',p_user)) AS free,
          public.fn_ca_promo_unlocked_unpaid(p_club,p_user) AS unpaid
 ), cutoff AS (
   SELECT greatest(
     (SELECT max(u.unlocked_at) FROM public.ca_promo_unlock_receipts u
       JOIN public.ca_promo_play_through_grants g ON g.id=u.grant_id
       WHERE g.club_id=p_club AND g.user_id=p_user),
     (SELECT max(c.created_at) FROM public.cashout_requests c
       WHERE c.club_id=p_club AND c.player_id=p_user AND c.status IN ('pending','approved','completed'))
   ) AS since
 ), movements AS (
   SELECT i.created_at, i.amount AS delta FROM public.chip_ledger i
    WHERE i.club_id=p_club AND i.to_entity_id=p_user AND i.to_type='player_wallet'
      AND i.from_type IN ('agent_wallet','club_treasury')
      AND i.category IN ('agent_send','club_bank_send','deposit','buyin_deposit','transfer')
      AND coalesce(i.status,'posted')='posted' AND i.created_at > (SELECT since FROM cutoff)
   UNION ALL
   SELECT o.created_at, -o.amount FROM public.chip_ledger o
    WHERE o.club_id=p_club AND o.from_entity_id=p_user AND o.from_type='player_wallet'
      AND o.id IS DISTINCT FROM p_leg AND coalesce(o.status,'posted')='posted'
      AND o.created_at > (SELECT since FROM cutoff)
 ), remaining AS (
   SELECT sum(delta) OVER (ORDER BY created_at DESC RANGE UNBOUNDED PRECEDING) AS net FROM movements
 )
 SELECT trunc(CASE WHEN unpaid<=0 THEN free
   ELSE least(free,greatest(0,free-unpaid,(SELECT max(net) FROM remaining))) END,2)
 FROM wallet;
$function$;
REVOKE ALL ON FUNCTION smarter_private.agent_transferable(uuid,uuid,numeric,uuid) FROM PUBLIC, anon, authenticated, service_role;

-- Both Claim Back and Send Out post the leg after the locked debit. Check it
-- immediately, before the claim writer can relocate any principal custody.
DO $patch$
DECLARE
 d text := pg_get_functiondef('public.fn_ca_promo_custody_on_ledger()'::regprocedure);
 anchor text := ' IF NOT EXISTS(SELECT 1 FROM public.ca_promo_play_through_settings';
BEGIN
 IF position(anchor in d)=0 OR position('agent_transferable' in d)>0 THEN
  RAISE EXCEPTION 'Unexpected promo custody writer';
 END IF;
 EXECUTE replace(d,anchor,$insert$
 IF NEW.from_type='player_wallet' AND NEW.to_type IN ('agent_wallet','promo_wallet')
    AND NEW.from_entity_id=NEW.to_entity_id AND EXISTS (
      SELECT FROM public.club_members m WHERE m.club_id=NEW.club_id AND m.user_id=NEW.from_entity_id
       AND m.role IN ('owner','co_owner','super_agent','agent','sub_agent') AND coalesce(m.status,'active') IN ('active','approved')) THEN
   DECLARE held numeric; available numeric;
   BEGIN
     SELECT m.chip_balance + NEW.amount INTO STRICT held FROM public.club_members m
      WHERE m.club_id=NEW.club_id AND m.user_id=NEW.from_entity_id;
     available := smarter_private.agent_transferable(NEW.club_id,NEW.from_entity_id,held,NEW.id);
     IF NEW.amount > available THEN
       RAISE EXCEPTION '% chips can be moved. % are promo chips that can''t be moved to another wallet.',
         round(available,2),round(held-available,2) USING ERRCODE='P0001', HINT='agent_transfer_promo';
     END IF;
   END;
 END IF;
$insert$ || anchor);
END $patch$;

CREATE OR REPLACE FUNCTION smarter_private.promo_side_door_guard(p_ledger uuid)
 RETURNS void
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  l public.chip_ledger%ROWTYPE;
  v_wait text;
  v_taken numeric;
  v_own numeric;
  v_unpaid numeric;
  v_left numeric;
  v_cap numeric;
  v_used numeric;
  v_over boolean := false;
BEGIN
  SELECT * INTO STRICT l FROM public.chip_ledger WHERE id = p_ledger;
  IF l.from_type <> 'player_wallet' OR NOT (
       (l.to_type = 'agent_wallet' AND l.to_entity_id = l.from_entity_id)
       OR (l.to_type = 'escrow' AND l.category = 'ticket_issue')
       OR (l.to_type = 'player_wallet' AND l.category = 'transfer' AND l.to_entity_id IS DISTINCT FROM l.from_entity_id)) THEN
    RETURN;
  END IF;
  -- OWN_AGENT_TRANSFER: the immediate custody check already reserved promo.
  IF l.to_type='agent_wallet' AND l.to_entity_id=l.from_entity_id AND EXISTS (
    SELECT FROM public.club_members m WHERE m.club_id=l.club_id AND m.user_id=l.from_entity_id
      AND m.role IN ('owner','co_owner','super_agent','agent','sub_agent')
      AND coalesce(m.status,'active') IN ('active','approved')
  ) THEN RETURN; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.ca_promo_play_through_grants g
                  WHERE g.club_id = l.club_id AND g.user_id = l.from_entity_id) THEN
    RETURN;
  END IF;
  v_wait := smarter_private.promo_cashouts_open_words(l.from_entity_id);
  IF v_wait = '' AND NOT public.fn_ca_is_promo_only_player(l.club_id, l.from_entity_id) THEN
    -- SIDE_DOORS_FOLLOW_THE_CHIPS_20261226: a depositor's own chips leave by any door. The
    -- move is written already, so what is left must still hold his unlocked promo money,
    -- and everything he took must still fit the 100x limit while he has one.
    v_unpaid := public.fn_ca_promo_unlocked_unpaid(l.club_id, l.from_entity_id);
    SELECT COALESCE((SELECT m.chip_balance FROM public.club_members m
                      WHERE m.club_id = l.club_id AND m.user_id = l.from_entity_id), 0)
           - public.fn_ca_promo_restricted_at(l.club_id, l.from_entity_id, 'player_wallet', l.from_entity_id) INTO v_left;
    IF public.fn_ca_promo_rules_follow_chips() AND public.fn_ca_promo_is_capped(l.club_id, l.from_entity_id) THEN
      SELECT k.cap, k.used INTO v_cap, v_used FROM public.fn_ca_promo_cap_state(l.from_entity_id) k;
      v_over := v_cap > 0 AND v_used > v_cap;
    END IF;
    IF NOT v_over AND (v_unpaid <= 0 OR v_left >= v_unpaid) THEN RETURN; END IF;
  END IF;

  SELECT COALESCE(sum(o.amount), 0) INTO v_taken FROM public.chip_ledger o
   WHERE o.club_id = l.club_id AND o.from_entity_id = l.from_entity_id AND o.from_type = 'player_wallet'
     AND COALESCE(o.status, 'posted') = 'posted'
     AND ((o.to_type = 'agent_wallet' AND o.to_entity_id = o.from_entity_id)
       OR (o.to_type = 'escrow' AND o.category = 'ticket_issue')
       OR (o.to_type = 'player_wallet' AND o.category = 'transfer' AND o.to_entity_id IS DISTINCT FROM o.from_entity_id));
  -- Own chips already paid out by a cashout are not his to take again by another door.
  SELECT v_taken + COALESCE(sum(cr.amount), 0) INTO v_taken FROM public.cashout_requests cr
   WHERE cr.club_id = l.club_id AND cr.player_id = l.from_entity_id
     AND cr.status IN ('pending', 'approved', 'completed') AND cr.payout_opens_at IS NULL
     AND public.fn_ca_promo_rules_follow_chips();
  SELECT COALESCE(sum(i.amount), 0) INTO v_own FROM public.chip_ledger i
   WHERE i.club_id = l.club_id AND i.to_entity_id = l.from_entity_id AND i.to_type = 'player_wallet'
     AND COALESCE(i.status, 'posted') = 'posted'
     AND ((i.from_type = 'agent_wallet' AND i.from_entity_id = i.to_entity_id)
       OR i.category IN ('agent_send', 'club_bank_send', 'deposit', 'buyin_deposit'));
  IF v_taken <= v_own THEN RETURN; END IF;

  RAISE EXCEPTION 'Free Chips And What You Won With Them Leave Your Player Wallet Through A Cashout Request.%', v_wait
    USING ERRCODE = 'P0001', HINT = 'promo_leaves_by_cashout';
END
$function$;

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
REVOKE ALL ON FUNCTION smarter_private.promo_side_door_guard(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_cashier_recipient_wallet_balances(uuid,uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_cashier_recipient_wallet_balances(uuid,uuid[]) TO authenticated;

-- @probe-exempt: public.fn_ca_promo_custody_on_ledger is a trigger only, exercised by real ledger inserts in tests/a-deposit-keeps-the-promo-rules.law.test.ts
-- @probe-for: smarter_private.agent_transferable
-- @probe-exempt: smarter_private.promo_side_door_guard requires a posted ledger leg, covered in a-deposit-keeps-the-promo-rules.law.test.ts
-- @probe-exempt: public.fn_cashier_recipient_wallet_balances requires an authenticated club member, covered in a-deposit-keeps-the-promo-rules.law.test.ts
DO $probe$
BEGIN
 IF smarter_private.agent_transferable(gen_random_uuid(),gen_random_uuid(),1.23) IS DISTINCT FROM 1.23 THEN
   RAISE EXCEPTION 'Personal balance lost';
 END IF;
END $probe$;
COMMIT;
