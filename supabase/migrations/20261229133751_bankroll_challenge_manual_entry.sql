-- First entry with a small wallet or a verified single deposit from zero.
-- @live-proof: has_function_privilege('authenticated','public.fn_bankroll_challenge_entry(text,uuid,numeric,bigint)'::regprocedure,'EXECUTE') AND NOT has_function_privilege('anon','public.fn_bankroll_challenge_entry(text,uuid,numeric,bigint)'::regprocedure,'EXECUTE') AND position('manual_start_seq' IN pg_get_functiondef('smarter_private.bankroll_challenge_proven_balance(uuid,uuid,uuid)'::regprocedure)) > 0
BEGIN;
SET LOCAL lock_timeout = '1s';

ALTER TABLE public.ca_bankroll_challenge_entries
  ADD COLUMN manual_start_seq bigint,
  ADD COLUMN prior_signup_refusal jsonb,
  DROP CONSTRAINT bankroll_challenge_fixed_terms,
  ADD CONSTRAINT bankroll_challenge_fixed_terms CHECK (
    ((manual_start_seq IS NULL AND start_amount = 25)
      OR (manual_start_seq IS NOT NULL AND manual_start_seq >= 0 AND start_amount > 0 AND start_amount <= 25))
    AND target_amount IN (1000,1500) AND bonus_amount = 2500
  ) NOT VALID;
ALTER TABLE public.ca_bankroll_challenge_entries VALIDATE CONSTRAINT bankroll_challenge_fixed_terms;

INSERT INTO public.ca_money_rpc_registry(proname,status,notes)
VALUES ('fn_bankroll_challenge_entry','approved','Authenticated player only. Confirmed one-time surrender from the locked club wallet to Midway promo with posted ledger receipt.')
ON CONFLICT (proname) DO NOTHING;

CREATE OR REPLACE FUNCTION public.fn_bankroll_challenge_entry(
  p_action text DEFAULT 'preview', p_club uuid DEFAULT NULL,
  p_balance numeric DEFAULT NULL, p_seq bigint DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $entry$
DECLARE
  u uuid := auth.uid();
  midway constant uuid := 'fade0000-0000-0000-0000-000000000001';
  m record;
  refused jsonb;
  last_move public.chip_ledger%ROWTYPE;
  seq bigint;
  mode text;
  k text;
  receipt uuid;
  returned numeric;
  saved jsonb;
  claim jsonb;
  claims text := current_setting('request.jwt.claims',true);
  old_role text := current_setting('request.jwt.claim.role',true);
  old_sub text := current_setting('request.jwt.claim.sub',true);
  note constant text := 'Bankroll Challenge voluntary surrender to Midway Union promo wallet';
BEGIN
  IF u IS NULL OR auth.role() IS DISTINCT FROM 'authenticated' THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE='42501';
  END IF;
  IF p_action IS NULL OR p_action NOT IN ('preview','activate','surrender') THEN
    RAISE EXCEPTION 'Unknown challenge action';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('challenge:' || u::text,0));
  PERFORM 1 FROM public.profiles WHERE id=u FOR NO KEY UPDATE;
  SELECT to_jsonb(e) INTO refused FROM public.ca_bankroll_challenge_entries e WHERE e.user_id=u FOR UPDATE;
  IF FOUND AND NOT COALESCE(
      refused->>'status'='ended' AND refused->>'ended_reason'='transfer'
      AND refused->>'ended_detail'='chips_before_signup_bonus' AND refused->>'manual_start_seq' IS NULL
      AND refused->>'bonus_transaction_id' IS NULL AND refused->>'completed_at' IS NULL
      AND refused->>'qualifying_ledger_id' IS NULL, false) THEN
    RETURN jsonb_build_object('mode','entered');
  END IF;
  IF public.fn_platform_frozen() OR public.fn_entry_purchases_frozen() THEN
    RETURN jsonb_build_object('mode','blocked','message','Entry is paused during maintenance.');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id=u AND phone_verified IS TRUE)
     OR smarter_private.bankroll_challenge_has_chip_dumping(u) THEN
    RETURN jsonb_build_object('mode','blocked','message','Entry requires a verified phone and an eligible account.');
  END IF;
  SELECT cm.club_id, cm.chip_balance AS balance, c.name INTO m
    FROM public.club_members cm JOIN public.union_clubs uc ON uc.club_id=cm.club_id
    JOIN public.clubs c ON c.id=cm.club_id
   WHERE cm.user_id=u AND uc.union_id=midway AND cm.status='active' AND cm.is_active
     AND COALESCE(cm.membership_lifecycle_status::text,'active')='active'
   ORDER BY cm.chip_balance DESC, cm.joined_at DESC, cm.club_id LIMIT 1 FOR UPDATE OF cm;
  IF NOT FOUND OR m.balance IS NULL OR m.balance<0 THEN
    RETURN jsonb_build_object('mode','blocked','message','An active Midway Union club wallet is required.');
  END IF;
  IF EXISTS (SELECT 1 FROM public.club_members cm JOIN public.union_clubs uc ON uc.club_id=cm.club_id
             WHERE cm.user_id=u AND uc.union_id=midway AND (cm.promo_balance>0 OR (cm.club_id<>m.club_id AND cm.chip_balance>0)))
    OR EXISTS (SELECT 1 FROM public.table_seats WHERE user_id=u AND left_at IS NULL AND terminal_closed_at IS NULL)
    OR EXISTS (SELECT 1 FROM public.tournament_players WHERE user_id=u AND status IN ('registered','playing') AND terminal_closed_at IS NULL)
  THEN
    RETURN jsonb_build_object('mode','blocked','message','Finish any games and keep your starting chips in one Midway club wallet.');
  END IF;
  SELECT l.* INTO last_move FROM public.chip_ledger l
   WHERE l.club_id=m.club_id AND l.status='posted' AND l.amount>0 AND
     ((l.to_entity_id=u AND l.to_type='player_wallet') OR (l.from_entity_id=u AND l.from_type='player_wallet'))
   AND l.chain_seq IS NOT NULL ORDER BY l.chain_seq + 0 DESC LIMIT 1;
  seq := COALESCE(last_move.chain_seq,0);
  k := 'bankroll-surrender:' || u::text;
  IF m.balance=25 AND last_move.to_entity_id=u AND last_move.to_type='player_wallet'
    AND last_move.from_entity_id IS DISTINCT FROM u AND last_move.amount=25
    AND COALESCE(last_move.pre_to_balance,0)=0 AND COALESCE(last_move.post_to_balance,25)=25
    AND last_move.category IN ('agent_send','club_bank_send','deposit','buyin_deposit') THEN
    mode := 'activate';
  ELSIF EXISTS (SELECT 1 FROM public.chip_ledger WHERE idempotency_key=k AND status='posted') THEN
    mode := 'deposit_required';
  ELSIF m.balance=0 THEN
    mode := 'deposit';
  ELSIF m.balance<25 THEN
    mode := 'activate';
  ELSE
    mode := 'surrender';
  END IF;
  IF p_action='preview' THEN
    RETURN jsonb_build_object('mode',mode,'club_id',m.club_id,'club_name',m.name,'balance',m.balance,'seq',seq::text);
  END IF;
  IF p_club IS DISTINCT FROM m.club_id OR p_balance IS DISTINCT FROM m.balance OR p_seq IS DISTINCT FROM seq
     OR p_action<>mode THEN
    RETURN jsonb_build_object('mode','changed','message','Your wallet changed. Check the new balance before continuing.');
  END IF;
  -- Use the existing atomic identity reservation. Restore the caller before any wallet operation.
  PERFORM set_config('request.jwt.claim.role','service_role',true);
  PERFORM set_config('request.jwt.claim.sub','',true);
  PERFORM set_config('request.jwt.claims','{"role":"service_role"}',true);
  claim := public.fn_ca_signup_promo_claim_identity(u,gen_random_uuid());
  PERFORM set_config('request.jwt.claim.role',COALESCE(old_role,''),true);
  PERFORM set_config('request.jwt.claim.sub',COALESCE(old_sub,''),true);
  PERFORM set_config('request.jwt.claims',COALESCE(claims,''),true);
  IF claim->>'success' IS DISTINCT FROM 'true' OR claim->>'enforced' IS DISTINCT FROM 'true' THEN
    RETURN jsonb_build_object('mode','blocked','message','Verify your phone and device. Only one entry per person, phone and device is allowed.');
  END IF;
  IF p_action='activate' THEN
    IF refused IS NOT NULL THEN
      UPDATE public.ca_bankroll_challenge_entries
      SET prior_signup_refusal=refused,club_id=m.club_id,status='active',started_at=clock_timestamp(),
        start_amount=m.balance,peak_balance=m.balance,manual_start_seq=(SELECT COALESCE(max(chain_seq),0) FROM public.chip_ledger),
        ended_reason=NULL,ended_detail=NULL,ended_at=NULL,last_error=NULL,updated_at=clock_timestamp()
      WHERE user_id=u;
    ELSE
      INSERT INTO public.ca_bankroll_challenge_entries(user_id,club_id,started_at,start_amount,peak_balance,manual_start_seq)
    VALUES (u,m.club_id,clock_timestamp(),m.balance,m.balance,(SELECT COALESCE(max(chain_seq),0) FROM public.chip_ledger));
    END IF;
    RETURN jsonb_build_object('mode','entered');
  END IF;
  IF EXISTS (SELECT 1 FROM public.ca_promo_principal_custody WHERE kind='player_wallet' AND entity_id=u AND amount>0)
     OR EXISTS (SELECT 1 FROM public.ca_promo_profit_custody WHERE kind='player_wallet' AND entity_id=u AND amount>0)
     OR EXISTS (SELECT 1 FROM public.ca_promo_integrity_custody WHERE kind='player_wallet' AND entity_id=u AND amount>0) THEN
    RETURN jsonb_build_object('mode','blocked','message','Chips under a promo hold cannot be surrendered.');
  END IF;
  saved := public.fn_ca_ledger_declaration_save(ARRAY['club_members','union_wallets']);
  PERFORM public.fn_ca_declare_ledger('transfer','union_wallet',midway,NULL,k,ARRAY['club_members','union_wallets']);
  PERFORM set_config('app.ledger_counterparty_label','union_wallets.promo_wallet',true);
  UPDATE public.club_members SET chip_balance=chip_balance-m.balance,updated_at=now()
   WHERE club_id=m.club_id AND user_id=u AND chip_balance=m.balance RETURNING chip_balance INTO STRICT returned;
  IF returned IS DISTINCT FROM 0 THEN RAISE EXCEPTION 'Wallet debit failed'; END IF;
  UPDATE public.union_wallets SET promo_wallet=promo_wallet+m.balance,updated_at=now()
   WHERE union_id=midway AND promo_wallet IS NOT NULL RETURNING promo_wallet INTO STRICT returned;
  INSERT INTO public.chip_ledger(performed_by,from_type,from_entity_id,from_label,to_type,to_entity_id,to_label,
    amount,category,club_id,description,idempotency_key)
  VALUES (u,'player_wallet',u,'club_members.chip_balance','union_wallet',midway,'union_wallets.promo_wallet',
    m.balance,'transfer',m.club_id,note,k) RETURNING id INTO STRICT receipt;
  PERFORM public.fn_ca_ledger_declaration_restore(saved);
  INSERT INTO public.chip_transactions(club_id,from_user_id,amount,transaction_type,notes,metadata,balance_after)
  VALUES(m.club_id,u,m.balance,'transfer',note,jsonb_build_object('ledger_id',receipt,'reason',k),0);
  INSERT INTO public.union_wallet_transactions(union_id,club_id,wallet,direction,amount,balance_after,tx_type,notes)
  VALUES(midway,m.club_id,'promo_wallet','credit',m.balance,returned,'transfer',note);
  IF refused IS NULL AND EXISTS (SELECT 1 FROM public.ca_bankroll_challenge_entries WHERE user_id=u) THEN
    RAISE EXCEPTION 'Already entered';
  END IF;
  RETURN jsonb_build_object('mode','deposit_required');
END;
$entry$;
REVOKE ALL ON FUNCTION public.fn_bankroll_challenge_entry(text,uuid,numeric,bigint) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.fn_bankroll_challenge_entry(text,uuid,numeric,bigint) TO authenticated;

-- @probe-for: public.fn_bankroll_challenge_entry
DO $probe$
BEGIN
  BEGIN
    PERFORM public.fn_bankroll_challenge_entry();
    RAISE EXCEPTION 'Anonymous entry should fail';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

CREATE OR REPLACE FUNCTION smarter_private.bankroll_challenge_proven_balance(p_user uuid, p_club uuid, p_finish uuid)
RETURNS numeric
LANGUAGE sql
STABLE
STRICT
SET search_path = pg_catalog
AS $balance$
  WITH starters AS (
    SELECT award.op_id, award.transaction_id, award.union_id
      FROM public.sp_signup_welcome_back_awards AS award
     WHERE award.user_id = p_user
       AND award.club_id = p_club
       AND award.union_id = 'fade0000-0000-0000-0000-000000000001'::uuid
       AND award.status = 'awarded'
       AND award.amount = 25
    UNION ALL
    SELECT offer.op_id, offer.transaction_id, offer.union_id
      FROM public.club_invite_promo_offers AS offer
     WHERE offer.user_id = p_user
       AND offer.club_id = p_club
       AND offer.union_id = 'fade0000-0000-0000-0000-000000000001'::uuid
       AND offer.offer_type = 'chips25'
       AND offer.status = 'auto_issued'
       AND offer.amount = 25
  ),
  signup_edges AS (
    SELECT DISTINCT ON (finish.id)
      seed.chain_seq AS start_seq,
      finish.chain_seq AS finish_seq
    FROM starters AS award
    JOIN public.chip_transactions AS tx ON tx.id = award.transaction_id
    JOIN public.chip_ledger AS seed
      ON seed.correlation_id = award.op_id AND seed.club_id = p_club
      AND seed.to_entity_id = p_user AND seed.to_type = 'player_wallet'
      AND seed.status = 'posted' AND seed.category = 'promo' AND seed.amount = 25
      AND seed.from_type = 'union_wallet' AND seed.from_entity_id = award.union_id
      AND seed.from_label = 'union_wallets.promo_wallet'
      AND seed.pre_to_balance = 0 AND seed.post_to_balance = 25
    JOIN public.chip_ledger AS finish
      ON finish.id = p_finish AND finish.chain_seq > seed.chain_seq
      AND finish.status = 'posted' AND finish.club_id = p_club
      AND finish.to_type = 'player_wallet' AND finish.to_entity_id = p_user
      AND finish.amount > 0
      AND finish.created_at <= seed.created_at + interval '45 days'
      AND smarter_private.bankroll_challenge_earned_credit(finish.from_type, finish.category)
    WHERE tx.club_id = p_club AND tx.to_user_id = p_user AND tx.amount = 25
      AND tx.transaction_type = 'promo_disbursement'
      AND tx.metadata ->> 'op_id' = award.op_id::text
      AND NOT COALESCE(tx.is_reversed, false) AND NOT COALESCE(tx.clawed_back, false)
      AND NOT smarter_private.bankroll_challenge_has_chip_dumping(p_user)
      AND NOT EXISTS (
        SELECT 1 FROM public.table_seats s LEFT JOIN public.tables t ON t.id = s.table_id
        WHERE s.user_id = p_user AND COALESCE(s.club_id, t.club_id, p_club) = p_club
          AND s.joined_at <= seed.created_at
          AND (s.left_at IS NULL OR s.left_at >= seed.created_at)
          AND (s.terminal_closed_at IS NULL OR s.terminal_closed_at >= seed.created_at)
      )
      AND NOT EXISTS (
        SELECT 1 FROM public.tournament_players p LEFT JOIN public.tournaments t ON t.id = p.tournament_id
        WHERE p.user_id = p_user AND COALESCE(p.club_id, t.club_id, p_club) = p_club
          AND p.registered_at <= seed.created_at
          AND (p.eliminated_at IS NULL OR p.eliminated_at >= seed.created_at)
          AND (p.terminal_closed_at IS NULL OR p.terminal_closed_at >= seed.created_at)
          AND (t.ended_at IS NULL OR t.ended_at >= seed.created_at)
      )
    ORDER BY finish.id, seed.chain_seq ASC
  )
  , edges AS (
    SELECT start_seq, finish_seq, 25::numeric AS opening FROM signup_edges
    WHERE NOT EXISTS (SELECT 1 FROM public.ca_bankroll_challenge_entries e WHERE e.user_id=p_user AND e.manual_start_seq IS NOT NULL)
    UNION ALL
    SELECT e.manual_start_seq, finish.chain_seq, e.start_amount
    FROM public.ca_bankroll_challenge_entries e
    JOIN public.chip_ledger finish ON finish.id=p_finish AND finish.club_id=e.club_id
     AND finish.to_type='player_wallet' AND finish.to_entity_id=e.user_id
     AND finish.status='posted' AND finish.amount>0 AND finish.chain_seq>e.manual_start_seq
     AND finish.created_at BETWEEN e.started_at AND e.started_at + interval '45 days'
     AND smarter_private.bankroll_challenge_earned_credit(finish.from_type,finish.category)
    WHERE e.user_id=p_user AND e.club_id=p_club AND e.manual_start_seq IS NOT NULL
      AND NOT smarter_private.bankroll_challenge_has_chip_dumping(p_user)
  )
  SELECT CASE WHEN incoming.clean AND incoming.vip_chip_credits <= 1 THEN edges.opening + incoming.credits - outgoing.debits END
  FROM edges
  CROSS JOIN LATERAL (
    SELECT
      COALESCE(sum(l.amount) FILTER (WHERE l.club_id = p_club), 0) AS credits,
      count(*) FILTER (
        WHERE smarter_private.bankroll_challenge_is_vip_signup_chip_credit(
          p_user, p_club, l.from_type, l.from_entity_id, l.to_type, l.category, l.amount,
          COALESCE(l.correlation_id::text, l.metadata ->> 'op_id', '')
        )
      ) AS vip_chip_credits,
      bool_and(
        l.to_type = 'player_wallet'
        AND (
          smarter_private.bankroll_challenge_earned_credit(l.from_type, l.category)
          OR (
            l.club_id = p_club
            AND smarter_private.bankroll_challenge_is_vip_signup_chip_credit(
              p_user, p_club, l.from_type, l.from_entity_id, l.to_type, l.category, l.amount,
              COALESCE(l.correlation_id::text, l.metadata ->> 'op_id', '')
            )
          )
        )
      ) AS clean
    FROM public.chip_ledger l
    WHERE l.to_entity_id = p_user AND l.to_type IN ('player_wallet', 'promo_wallet')
      AND l.chain_seq > edges.start_seq AND l.chain_seq <= edges.finish_seq
      AND l.status = 'posted' AND l.amount > 0
  ) AS incoming
  CROSS JOIN LATERAL (
    SELECT COALESCE(sum(l.amount), 0) AS debits
    FROM public.chip_ledger l
    WHERE l.from_entity_id = p_user AND l.club_id = p_club AND l.from_type = 'player_wallet'
      AND l.chain_seq > edges.start_seq AND l.chain_seq <= edges.finish_seq
      AND l.status = 'posted' AND l.amount > 0
  ) AS outgoing
$balance$;
REVOKE ALL ON FUNCTION smarter_private.bankroll_challenge_proven_balance(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;

-- Preserve the installed payout's profile lock and transient-error handling.
DO $upgrade$
DECLARE
  body text := pg_get_functiondef('public.fn_ca_bankroll_challenge_pay_bonus(uuid)'::regprocedure);
BEGIN
  IF position('IF v_entry.start_amount <> 25' IN body)=0 OR position('bankroll_challenge_proven_balance' IN body)=0 THEN
    RAISE EXCEPTION 'Unexpected bankroll payout contract';
  END IF;
  body := replace(body,'IF v_entry.start_amount <> 25',
    'IF (v_entry.manual_start_seq IS NULL AND v_entry.start_amount <> 25) OR v_entry.start_amount <= 0 OR v_entry.start_amount > 25');
  body := replace(body,'25 Chips Turned Into','Starting Chips Turned Into');
  body := replace(body,'You Turned 25 Chips Into','You Grew Your Bankroll To');
  EXECUTE body;
END;
$upgrade$;

-- @probe-for: public.fn_ca_bankroll_challenge_pay_bonus
DO $probe$
DECLARE
  answer jsonb;
BEGIN
  answer := public.fn_ca_bankroll_challenge_pay_bonus(NULL::uuid);
  IF answer ->> 'status' IS DISTINCT FROM 'missing_user' THEN
    RAISE EXCEPTION 'Unexpected result from the bankroll payment probe: %', answer;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
