-- The own-phone rule, everywhere a promo is refused or taken back.
--
-- Dan, 2027-01-01 01:34 America/Chicago: "the rule one phone one device, if its
-- its own phone, and phone number... it should never be flagged." 20270101074500
-- applied it to the signup gate and the reclaim. This applies it to every other
-- Club Arena promo door that held a shared device (or Wi-Fi) against a player:
-- the identity claim, the bankroll challenge, signup and Midway referral
-- rewards, free-drop campaigns, the free VIP week and the chip-dump check.
--
-- Also:
-- * an approval now lifts the automatic denial it overrules; until today an
--   approved player stayed shut out of the daily bonus and free spins;
-- * the database refuses an automatic reclaim of anything but the signup bonus;
-- * players denied on circumstantial evidence alone (name, network, number
--   prefix, shared device) who have their own phone and number are approved, and
--   the existing half-hour reconciler pays them through the ordinary door.
--   The denial rows stay as history.
--
-- @replaces-md5: public.fn_ca_signup_promo_claim_identity(uuid,uuid)=abd654e1557fedff24de1590161c28b9
-- @replaces-md5: public.fn_bankroll_challenge_entry(text,uuid,numeric,bigint)=489c95dff4008872bee13940008eb69e
-- @replaces-md5: public.fn_settle_signup_referral(uuid)=73bdb58369af9ae1c73d23c0398f63b5
-- @replaces-md5: smarter_private.midway_referral_verdict(uuid)=f51938516770c578d634fc4a155b8b48
-- @replaces-md5: smarter_private.promo_campaign_rules(smarter_private.promo_campaigns,uuid,uuid)=a453ffb370d79df6f2d630272049a73c
-- @replaces-md5: public.fn_vip_trial_identity_keys(uuid)=91bf0a39ce503a451723417a025b96df
-- @replaces-md5: public.fn_vip_trial_window(uuid)=80fdd8c467646e45d1d850889dfa06aa
-- @replaces-md5: smarter_private.fn_ca_account_promo_eligible(uuid)=5af125a06b012d4d7a1ed9f79c54dd98
-- @replaces-md5: smarter_private.fn_ca_check_free_bonus_chip_dump(uuid,uuid,numeric)=ae9e4a10c8ed8510b73fb36c3ac4ffe5
-- @live-proof: position('OWN_PHONE_OWN_NUMBER_20270101' in pg_get_functiondef('public.fn_ca_signup_promo_claim_identity(uuid,uuid)'::regprocedure)) > 0 AND position('OWN_PHONE_OWN_NUMBER_20270101' in pg_get_functiondef('public.fn_bankroll_challenge_entry(text,uuid,numeric,bigint)'::regprocedure)) > 0 AND position('OWN_PHONE_OWN_NUMBER_20270101' in pg_get_functiondef('public.fn_settle_signup_referral(uuid)'::regprocedure)) > 0 AND position('OWN_PHONE_OWN_NUMBER_20270101' in pg_get_functiondef('smarter_private.midway_referral_verdict(uuid)'::regprocedure)) > 0 AND position('OWN_PHONE_OWN_NUMBER_20270101' in pg_get_functiondef('smarter_private.promo_campaign_rules(smarter_private.promo_campaigns,uuid,uuid)'::regprocedure)) > 0 AND position('OWN_PHONE_OWN_NUMBER_20270101' in pg_get_functiondef('public.fn_vip_trial_identity_keys(uuid)'::regprocedure)) > 0 AND position('OWN_PHONE_OWN_NUMBER_20270101' in pg_get_functiondef('public.fn_vip_trial_window(uuid)'::regprocedure)) > 0 AND position('OWN_PHONE_OWN_NUMBER_20270101' in pg_get_functiondef('smarter_private.fn_ca_account_promo_eligible(uuid)'::regprocedure)) > 0 AND position('OWN_PHONE_OWN_NUMBER_20270101' in pg_get_functiondef('smarter_private.fn_ca_check_free_bonus_chip_dump(uuid,uuid,numeric)'::regprocedure)) > 0
-- @live-proof: EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.ca_promo_principal_return_receipts'::regclass AND tgname = 'aa_auto_reclaim_takes_only_the_signup_bonus' AND NOT tgisinternal)

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

CREATE OR REPLACE FUNCTION smarter_private.fn_ca_evidence_devices(p_user_id uuid)
 RETURNS text[]
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  -- OWN_PHONE_OWN_NUMBER_20270101. The devices that may be held against a
  -- player. With their own phone and number, a shared device is a household's,
  -- so only devices nobody else uses count. Otherwise every device counts.
  WITH own AS MATERIALIZED (
    SELECT smarter_private.fn_ca_has_own_phone_and_number(p_user_id) AS yes
  )
  SELECT COALESCE(array_agg(DISTINCT lower(s.device_id)), '{}'::text[])
    FROM public.anti_cheat_device_sightings s
   WHERE s.user_id = p_user_id
     AND btrim(s.device_id) <> ''
     AND (NOT (SELECT yes FROM own) OR NOT EXISTS (
       SELECT 1
         FROM public.anti_cheat_device_sightings o
         JOIN public.profiles op ON op.id = o.user_id
         JOIN auth.users ou ON ou.id = o.user_id
        WHERE lower(o.device_id) = lower(s.device_id)
          AND o.user_id <> p_user_id
          AND NOT COALESCE(op.is_horse, false)
          AND NOT COALESCE(ou.is_anonymous, false)));
$function$;

CREATE OR REPLACE FUNCTION smarter_private.fn_ca_is_signup_bonus_grant(p_grant_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  -- The one promo an automatic abuse rule may take back: the free signup bonus.
  SELECT EXISTS (
    SELECT 1
      FROM public.ca_promo_play_through_grants g
      JOIN public.chip_ledger l ON l.id = g.source_ledger_id
      JOIN public.sp_signup_welcome_back_awards a
        ON a.user_id = g.user_id AND a.status = 'awarded'
       AND (l.idempotency_key = 'promo_disburse:' || a.op_id::text OR l.correlation_id = a.op_id)
     WHERE g.id = p_grant_id);
$function$;

CREATE OR REPLACE FUNCTION smarter_private.fn_ca_auto_reclaim_takes_only_the_signup_bonus()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  -- The last line of defence, in the same transaction as the money: whatever
  -- function asks, an automatic reclaim of anything but the signup bonus, or
  -- from a player with their own phone and number, is refused and rolls back.
  IF NOT smarter_private.fn_ca_is_signup_bonus_grant(NEW.grant_id) THEN
    RAISE EXCEPTION 'auto_reclaim_may_take_only_the_signup_bonus' USING ERRCODE = '42501';
  END IF;
  IF smarter_private.fn_ca_has_own_phone_and_number(
       (SELECT g.user_id FROM public.ca_promo_play_through_grants g WHERE g.id = NEW.grant_id)) THEN
    RAISE EXCEPTION 'auto_reclaim_never_touches_a_player_with_their_own_phone' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION smarter_private.fn_ca_evidence_devices(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION smarter_private.fn_ca_evidence_devices(uuid) TO service_role;
REVOKE ALL ON FUNCTION smarter_private.fn_ca_is_signup_bonus_grant(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION smarter_private.fn_ca_is_signup_bonus_grant(uuid) TO service_role;
REVOKE ALL ON FUNCTION smarter_private.fn_ca_auto_reclaim_takes_only_the_signup_bonus() FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS aa_auto_reclaim_takes_only_the_signup_bonus ON public.ca_promo_principal_return_receipts;
CREATE TRIGGER aa_auto_reclaim_takes_only_the_signup_bonus
  BEFORE INSERT ON public.ca_promo_principal_return_receipts
  FOR EACH ROW WHEN (NEW.operation_ref LIKE 'auto-reclaim%')
  EXECUTE FUNCTION smarter_private.fn_ca_auto_reclaim_takes_only_the_signup_bonus();

CREATE OR REPLACE FUNCTION public.fn_ca_signup_promo_claim_identity(p_user_id uuid,p_operation_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_temp'
AS $function$
DECLARE
  v_phone text;
  v_devices text[];
  v_claim record;
  v_owner uuid;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'Signup Promo Identity Is Service Only' USING ERRCODE='42501';
  END IF;
  IF p_user_id IS NULL OR p_operation_id IS NULL THEN
    RAISE EXCEPTION 'Signup Promo Needs Its User And Original Operation';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.ca_promo_play_through_settings s
                 WHERE s.id AND s.enforced_from IS NOT NULL AND s.enforced_from<=clock_timestamp()) THEN
    RETURN jsonb_build_object('success',true,'enforced',false);
  END IF;
  SELECT b.phone_hash INTO v_phone FROM public.ca_signup_promo_verified_phones b
   WHERE b.user_id=p_user_id;
  IF v_phone IS NULL THEN
    RETURN jsonb_build_object('success',false,'error_code','signup_promo_phone_required',
      'error','Confirm Your Phone Before Receiving Signup Promo Chips');
  END IF;
  SELECT array_agg(encode(extensions.digest('signup-device:'||d.device_id,'sha256'),'hex'))
    INTO v_devices FROM (
      SELECT DISTINCT lower(s.device_id) device_id
        FROM public.anti_cheat_device_sightings s
       WHERE s.user_id=p_user_id
         AND lower(s.device_id) = ANY((SELECT smarter_private.fn_ca_evidence_devices(p_user_id))::text[]) -- OWN_PHONE_OWN_NUMBER_20270101
         AND s.device_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       ORDER BY 1 LIMIT 101
    ) d;
  IF COALESCE(cardinality(v_devices),0)>100 THEN
    RETURN jsonb_build_object('success',false,'error_code','signup_promo_device_review',
      'error','Signup Promo Device History Needs Review');
  END IF;
  IF COALESCE(cardinality(v_devices),0)=0 THEN
    RETURN jsonb_build_object('success',false,'error_code','signup_promo_device_required',
      'error','Open Club Arena On Your Device Before Receiving Signup Promo Chips');
  END IF;

  -- The campaign's existing award receipts remain authoritative, including
  -- gifts paid before this feature. Recognize known prior device use and a
  -- prior gift phone that still matches that account's verified phone. No
  -- historic gift or player balance is rewritten.
  IF EXISTS (
    SELECT 1 FROM public.sp_signup_welcome_back_awards a
      JOIN public.anti_cheat_device_sightings d ON d.user_id=a.user_id
     WHERE a.status='awarded' AND a.user_id<>p_user_id
       AND encode(extensions.digest('signup-device:'||lower(d.device_id),'sha256'),'hex')=ANY(v_devices)
  ) OR EXISTS (
    SELECT 1 FROM public.sp_signup_welcome_back_awards a
      JOIN public.profiles p ON p.id=a.user_id
     WHERE a.status='awarded' AND a.user_id<>p_user_id AND p.phone_verified
       AND regexp_replace(COALESCE(p.phone,''),'[^0-9]','','g')=regexp_replace(COALESCE(a.phone,''),'[^0-9]','','g')
       AND encode(extensions.digest('signup-phone:'||regexp_replace(COALESCE(a.phone,''),'[^0-9]','','g'),'sha256'),'hex')=v_phone
  ) THEN
    RETURN jsonb_build_object('success',false,'error_code','signup_promo_identity_used',
      'error','Signup Promo Has Already Been Received On This Phone Or Device');
  END IF;

  -- All keys in one subtransaction, in deterministic order. A duplicate on
  -- any key rolls back this attempt's other reservations. The crediting
  -- caller encloses this success and the actual gift in its own transaction.
  BEGIN
    FOR v_claim IN
      SELECT kind,identity_hash FROM (
        SELECT 'phone'::text kind,v_phone identity_hash
        UNION ALL SELECT 'device',unnest(v_devices)
      ) k ORDER BY kind,identity_hash
    LOOP
      INSERT INTO public.ca_signup_promo_identity_claims(identity_kind,identity_hash,user_id,operation_id)
      VALUES(v_claim.kind,v_claim.identity_hash,p_user_id,p_operation_id)
      ON CONFLICT (identity_kind,identity_hash) DO NOTHING;
      SELECT c.user_id INTO v_owner FROM public.ca_signup_promo_identity_claims c
       WHERE c.identity_kind=v_claim.kind AND c.identity_hash=v_claim.identity_hash;
      IF v_owner IS DISTINCT FROM p_user_id THEN
        RAISE EXCEPTION 'Signup Promo Has Already Been Received On This Phone Or Device'
          USING ERRCODE='PPT01';
      END IF;
    END LOOP;
  EXCEPTION WHEN SQLSTATE 'PPT01' THEN
    RETURN jsonb_build_object('success',false,'error_code','signup_promo_identity_used',
      'error','Signup Promo Has Already Been Received On This Phone Or Device');
  END;
  RETURN jsonb_build_object('success',true,'enforced',true);
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_signup_promo_claim_identity(uuid,uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_ca_signup_promo_claim_identity(uuid,uuid) TO service_role;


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
  v_phone text;
  v_devices text[];
  v_promo_hold boolean;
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
    RETURN jsonb_build_object('mode','blocked','message','Entry Is Paused During Maintenance.');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id=u AND phone_verified IS TRUE)
     OR smarter_private.bankroll_challenge_has_chip_dumping(u) THEN
    RETURN jsonb_build_object('mode','blocked','message','Entry Requires A Verified Phone And An Eligible Account.');
  END IF;
  SELECT cm.club_id, cm.chip_balance AS balance, c.name INTO m
    FROM public.club_members cm JOIN public.union_clubs uc ON uc.club_id=cm.club_id
    JOIN public.clubs c ON c.id=cm.club_id
   WHERE cm.user_id=u AND uc.union_id=midway AND cm.status='active' AND cm.is_active
     AND COALESCE(cm.membership_lifecycle_status::text,'active')='active'
   ORDER BY cm.chip_balance DESC, cm.joined_at DESC, cm.club_id LIMIT 1 FOR UPDATE OF cm;
  IF NOT FOUND OR m.balance IS NULL OR m.balance<0 THEN
    RETURN jsonb_build_object('mode','blocked','message','An Active Midway Union Club Wallet Is Required.');
  END IF;
  IF EXISTS (SELECT 1 FROM public.club_members cm JOIN public.union_clubs uc ON uc.club_id=cm.club_id
             WHERE cm.user_id=u AND uc.union_id=midway AND (cm.promo_balance>0 OR (cm.club_id<>m.club_id AND cm.chip_balance>0)))
    OR EXISTS (SELECT 1 FROM public.table_seats WHERE user_id=u AND left_at IS NULL AND terminal_closed_at IS NULL)
    OR EXISTS (SELECT 1 FROM public.tournament_players WHERE user_id=u AND status IN ('registered','playing') AND terminal_closed_at IS NULL)
  THEN
    RETURN jsonb_build_object('mode','blocked','club_id',m.club_id,'club_name',m.name,'balance',m.balance,
      'message','Finish Any Games And Keep Your Starting Chips In One Midway Club Wallet.');
  END IF;

  -- Read-only identity eligibility check so preview never tells an ineligible player to deposit or surrender.
  IF NOT EXISTS (SELECT 1 FROM public.ca_promo_play_through_settings s
                 WHERE s.id AND s.enforced_from IS NOT NULL AND s.enforced_from <= clock_timestamp()) THEN
    RETURN jsonb_build_object('mode','blocked','club_id',m.club_id,'club_name',m.name,'balance',m.balance,
      'message','Entry Verification Is Currently Unavailable. Refresh To Check Again.');
  END IF;
  SELECT b.phone_hash INTO v_phone FROM public.ca_signup_promo_verified_phones b WHERE b.user_id = u;
  IF v_phone IS NULL THEN
    RETURN jsonb_build_object('mode','blocked','club_id',m.club_id,'club_name',m.name,'balance',m.balance,
      'message','Verify Your Phone Before Entering The Bankroll Challenge.');
  END IF;
  SELECT array_agg(encode(extensions.digest('signup-device:' || d.device_id, 'sha256'), 'hex'))
    INTO v_devices
    FROM (
      SELECT DISTINCT lower(s.device_id) AS device_id
        FROM public.anti_cheat_device_sightings s
       WHERE s.user_id = u
         AND lower(s.device_id) = ANY((SELECT smarter_private.fn_ca_evidence_devices(u))::text[]) -- OWN_PHONE_OWN_NUMBER_20270101
         AND s.device_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       ORDER BY 1 LIMIT 101
    ) d;
  IF COALESCE(cardinality(v_devices), 0) = 0 THEN
    RETURN jsonb_build_object('mode','blocked','club_id',m.club_id,'club_name',m.name,'balance',m.balance,
      'message','Open Club Arena On Your Device And Refresh Before Entering.');
  END IF;
  IF COALESCE(cardinality(v_devices), 0) > 100 THEN
    RETURN jsonb_build_object('mode','blocked','club_id',m.club_id,'club_name',m.name,'balance',m.balance,
      'message','Your Account Device History Requires Review Before Entering.');
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.ca_signup_promo_identity_claims c
     WHERE c.user_id IS DISTINCT FROM u
       AND ((c.identity_kind = 'phone' AND c.identity_hash = v_phone)
         OR (c.identity_kind = 'device' AND c.identity_hash = ANY(v_devices)))
  ) OR EXISTS (
    SELECT 1 FROM public.sp_signup_welcome_back_awards a
      JOIN public.anti_cheat_device_sightings d ON d.user_id = a.user_id
     WHERE a.status = 'awarded' AND a.user_id <> u
       AND encode(extensions.digest('signup-device:' || lower(d.device_id), 'sha256'), 'hex') = ANY(v_devices)
  ) OR EXISTS (
    SELECT 1 FROM public.sp_signup_welcome_back_awards a
      JOIN public.profiles p ON p.id = a.user_id
     WHERE a.status = 'awarded' AND a.user_id <> u AND p.phone_verified
       AND regexp_replace(COALESCE(p.phone, ''), '[^0-9]', '', 'g') = regexp_replace(COALESCE(a.phone, ''), '[^0-9]', '', 'g')
       AND encode(extensions.digest('signup-phone:' || regexp_replace(COALESCE(a.phone, ''), '[^0-9]', '', 'g'), 'sha256'), 'hex') = v_phone
  ) THEN
    RETURN jsonb_build_object('mode','blocked','club_id',m.club_id,'club_name',m.name,'balance',m.balance,
      'message','Only One Bankroll Challenge Entry Per Person, Phone And Device Is Allowed.');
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

  v_promo_hold :=
    EXISTS (SELECT 1 FROM public.ca_promo_principal_custody WHERE kind='player_wallet' AND entity_id=u AND amount>0)
    OR EXISTS (SELECT 1 FROM public.ca_promo_profit_custody WHERE kind='player_wallet' AND entity_id=u AND amount>0)
    OR EXISTS (SELECT 1 FROM public.ca_promo_integrity_custody WHERE kind='player_wallet' AND entity_id=u AND amount>0);

  IF mode = 'surrender' AND v_promo_hold THEN
    RETURN jsonb_build_object('mode','blocked','club_id',m.club_id,'club_name',m.name,'balance',m.balance,'seq',seq::text,
      'message','Chips Under A Promo Hold Cannot Be Surrendered.');
  END IF;

  IF p_action='preview' THEN
    IF mode = 'deposit_required' AND m.balance > 0 THEN
      RETURN jsonb_build_object('mode',mode,'club_id',m.club_id,'club_name',m.name,'balance',m.balance,'seq',seq::text,
        'message', format(
          'Your Surrender Is Recorded, But Your %s Wallet Currently Holds %s Chips. Clear Your Wallet To Zero Before Making A Single 25-Chip Deposit To Activate.',
          m.name,
          trim(trailing '.' FROM trim(trailing '0' FROM to_char(m.balance, 'FM999,999,990.00')))
        ));
    END IF;
    RETURN jsonb_build_object('mode',mode,'club_id',m.club_id,'club_name',m.name,'balance',m.balance,'seq',seq::text);
  END IF;
  IF p_club IS DISTINCT FROM m.club_id OR p_balance IS DISTINCT FROM m.balance OR p_seq IS DISTINCT FROM seq
     OR p_action<>mode THEN
    RETURN jsonb_build_object('mode','changed','message','Your Wallet Changed. Check The New Balance Before Continuing.');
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
    RETURN jsonb_build_object('mode','blocked','message','Verify Your Phone And Device. Only One Entry Per Person, Phone And Device Is Allowed.');
  END IF;
  IF p_action='activate' THEN
    IF refused IS NOT NULL THEN
      UPDATE public.ca_bankroll_challenge_entries
      SET prior_signup_refusal=refused,club_id=m.club_id,status='active',started_at=clock_timestamp(),
        start_amount=m.balance,target_amount=1000,time_limit_days=45,peak_balance=m.balance,
        manual_start_seq=COALESCE((SELECT chain_seq FROM public.chip_ledger WHERE chain_seq IS NOT NULL ORDER BY chain_seq DESC LIMIT 1), 0),
        ended_reason=NULL,ended_detail=NULL,ended_at=NULL,last_error=NULL,updated_at=clock_timestamp()
      WHERE user_id=u;
    ELSE
      INSERT INTO public.ca_bankroll_challenge_entries(user_id,club_id,started_at,start_amount,peak_balance,manual_start_seq)
    VALUES (u,m.club_id,clock_timestamp(),m.balance,m.balance,COALESCE((SELECT chain_seq FROM public.chip_ledger WHERE chain_seq IS NOT NULL ORDER BY chain_seq DESC LIMIT 1), 0));
    END IF;
    RETURN jsonb_build_object('mode','entered');
  END IF;
  IF v_promo_hold THEN
    RETURN jsonb_build_object('mode','blocked','message','Chips Under A Promo Hold Cannot Be Surrendered.');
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

REVOKE ALL ON FUNCTION public.fn_bankroll_challenge_entry(text,uuid,numeric,bigint) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_bankroll_challenge_entry(text,uuid,numeric,bigint) TO authenticated, service_role;


CREATE OR REPLACE FUNCTION public.fn_settle_signup_referral(p_referee uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions', 'pg_temp'
AS $function$
DECLARE
    v_confirmed  timestamptz;
    v_referrer   uuid;
    v_number     text;
    v_referrer_r jsonb;
    v_referee_r  jsonb;
    v_ok_referrer boolean;
    v_ok_referee  boolean;
    v_status      text;
    v_waiting     text;
    v_claims      text;
    v_role        text;
    v_sub         text;
BEGIN
    IF p_referee IS NULL THEN
        RETURN jsonb_build_object('ok', false, 'reason', 'invalid_input');
    END IF;

    PERFORM pg_advisory_xact_lock(1799876947, hashtext(p_referee::text));
    PERFORM set_config('ca.settling_referral', p_referee::text, true);

    SELECT u.email_confirmed_at INTO v_confirmed FROM auth.users u WHERE u.id = p_referee;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('ok', false, 'reason', 'no_user');
    END IF;
    IF v_confirmed IS NULL AND NOT EXISTS (SELECT 1 FROM public.profiles p
                                             WHERE p.id = p_referee AND p.email_verified IS TRUE) THEN
        RETURN jsonb_build_object('ok', false, 'reason', 'email_not_verified');
    END IF;

    SELECT r.referrer_id, r.referral_code_used INTO v_referrer, v_number
      FROM public.referrals r WHERE r.referee_id = p_referee;
    IF v_referrer IS NULL THEN
        SELECT s.referrer_id, s.player_number INTO v_referrer, v_number
          FROM public.fn_signup_referrer(p_referee) s;
    END IF;
    IF v_referrer IS NULL THEN
        RETURN jsonb_build_object('ok', true, 'reason', 'no_referral');
    END IF;
    IF v_referrer = p_referee THEN
        RETURN jsonb_build_object('ok', false, 'reason', 'self_referral');
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = p_referee) THEN
        RETURN jsonb_build_object('ok', false, 'reason', 'no_profile');
    END IF;

    INSERT INTO public.referrals (referrer_id, referee_id, referral_code_used, status)
    VALUES (v_referrer, p_referee, COALESCE(v_number, ''), 'pending')
    ON CONFLICT (referee_id) DO NOTHING;

    UPDATE public.profiles SET referred_by = v_referrer
     WHERE id = p_referee AND referred_by IS NULL;

    SELECT r.status INTO v_status FROM public.referrals r WHERE r.referee_id = p_referee;
    IF v_status = 'completed' THEN
        RETURN jsonb_build_object('ok', true, 'reason', 'paid', 'referrer_id', v_referrer,
            'referrer', jsonb_build_object('awarded', 0), 'referee', jsonb_build_object('awarded', 0));
    END IF;
    IF EXISTS (SELECT 1 FROM public.club_invite_attributions a
                WHERE a.user_id = p_referee AND a.inviter_id = v_referrer AND a.status = 'blocked') THEN
        RETURN jsonb_build_object('ok', true, 'reason', 'blocked', 'referrer_id', v_referrer,
            'referrer', jsonb_build_object('awarded', 0), 'referee', jsonb_build_object('awarded', 0));
    END IF;

    -- CENTRAL_PROMO_ELIGIBILITY_AND_RETROACTIVE_RECLAIM_20261229:
    -- Never pay referral rewards when the referee is denied for bonus abuse or shares
    -- a device, IP, or normalized full name with the referrer (self-referral ring).
    -- OWN_PHONE_OWN_NUMBER_20270101: a referee with their own phone and number is a real person,
    -- even on the referrer's Wi-Fi or computer.
    IF NOT smarter_private.fn_ca_account_promo_eligible(p_referee)
       OR (NOT smarter_private.fn_ca_has_own_phone_and_number(p_referee) AND (EXISTS (
         SELECT 1
           FROM public.anti_cheat_device_sightings a
           JOIN public.anti_cheat_device_sightings b
             ON (lower(a.device_id) = lower(b.device_id) OR (COALESCE(a.ip, '') <> '' AND a.ip = b.ip))
          WHERE a.user_id = p_referee AND b.user_id = v_referrer
       )
       OR EXISTS (
         SELECT 1
           FROM public.profiles p1
           JOIN public.profiles p2 ON p2.id = v_referrer
          WHERE p1.id = p_referee
            AND length(btrim(COALESCE(p1.full_name, ''))) >= 5
            AND position(' ' IN btrim(COALESCE(p1.full_name, ''))) > 0
            AND lower(regexp_replace(btrim(p1.full_name), '\s+', ' ', 'g'))
              = lower(regexp_replace(btrim(COALESCE(p2.full_name, '')), '\s+', ' ', 'g'))
       ))) THEN
        RETURN jsonb_build_object('ok', true, 'reason', 'blocked_multi_account', 'referrer_id', v_referrer,
            'referrer', jsonb_build_object('awarded', 0), 'referee', jsonb_build_object('awarded', 0));
    END IF;

    v_waiting := smarter_private.referral_waiting_on(p_referee);
    IF v_waiting IS NOT NULL THEN
        RETURN jsonb_build_object('ok', true, 'reason', 'waiting_' || v_waiting, 'referrer_id', v_referrer,
            'referrer', jsonb_build_object('awarded', 0), 'referee', jsonb_build_object('awarded', 0));
    END IF;

    v_claims := current_setting('request.jwt.claims', true);
    v_role   := current_setting('request.jwt.claim.role', true);
    v_sub    := current_setting('request.jwt.claim.sub', true);
    PERFORM set_config('request.jwt.claim.role', 'service_role', true);
    PERFORM set_config('request.jwt.claim.sub', '', true);
    PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);

    v_referrer_r := public.award_diamonds_v2(
        v_referrer, 'referral_qualified',
        'referral_qualified_' || v_referrer || '_' || p_referee,
        p_referee::text,
        jsonb_build_object('referee_id', p_referee, 'source', 'fn_settle_signup_referral')
    );
    v_referee_r := public.award_diamonds_v2(
        p_referee, 'referral_referee',
        'referral_referee_' || p_referee || '_' || v_referrer,
        v_referrer::text,
        jsonb_build_object('referrer_id', v_referrer, 'source', 'fn_settle_signup_referral')
    );

    PERFORM set_config('request.jwt.claim.role', COALESCE(v_role, ''), true);
    PERFORM set_config('request.jwt.claim.sub', COALESCE(v_sub, ''), true);
    PERFORM set_config('request.jwt.claims', COALESCE(v_claims, ''), true);

    v_ok_referrer := COALESCE((v_referrer_r ->> 'success')::boolean, false)
        OR EXISTS (SELECT 1 FROM public.diamond_transactions t
                    WHERE t.user_id = v_referrer AND t.amount > 0
                      AND t.reference_id = 'referral_qualified_' || v_referrer || '_' || p_referee);
    v_ok_referee := COALESCE((v_referee_r ->> 'success')::boolean, false)
        OR EXISTS (SELECT 1 FROM public.diamond_transactions t
                    WHERE t.user_id = p_referee AND t.amount > 0
                      AND t.transaction_type = 'referral_referee');

    UPDATE public.referrals
       SET reward_claimed_referrer = COALESCE(reward_claimed_referrer, false) OR v_ok_referrer,
           reward_claimed_referee  = COALESCE(reward_claimed_referee, false) OR v_ok_referee,
           status       = CASE WHEN v_ok_referrer AND v_ok_referee THEN 'completed' ELSE status END,
           completed_at = CASE WHEN v_ok_referrer AND v_ok_referee THEN COALESCE(completed_at, now()) ELSE completed_at END
     WHERE referee_id = p_referee;

    RETURN jsonb_build_object(
        'ok', v_ok_referrer AND v_ok_referee,
        'reason', CASE WHEN v_ok_referrer AND v_ok_referee THEN 'paid' ELSE 'award_refused' END,
        'referrer_id', v_referrer,
        'referrer', v_referrer_r,
        'referee', v_referee_r
    );
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_settle_signup_referral(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_settle_signup_referral(uuid) TO service_role;


CREATE OR REPLACE FUNCTION smarter_private.midway_referral_verdict(p_attribution_id uuid)
RETURNS TABLE (state text, reason text, referee_id uuid, inviter_id uuid, club_id uuid, phone_hash text, devices text[])
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $fn$
DECLARE
  a public.club_invite_attributions%ROWTYPE;
  v_launch timestamptz;
  v_created timestamptz;
  v_phone boolean;
  v_email boolean;
BEGIN
  SELECT * INTO a FROM public.club_invite_attributions t WHERE t.id = p_attribution_id;
  IF NOT FOUND THEN RETURN; END IF;
  referee_id := a.user_id; inviter_id := a.inviter_id; club_id := a.club_id;

  IF EXISTS (SELECT 1 FROM smarter_private.midway_referral_receipts r WHERE r.attribution_id = a.id) THEN
    state := 'paid'; RETURN NEXT; RETURN;
  END IF;

  SELECT c.launched_at INTO v_launch FROM smarter_private.midway_referral_campaign c WHERE c.singleton;
  SELECT u.created_at, p.phone_verified IS TRUE,
         p.email_verified IS TRUE OR (u.email_confirmed_at IS NOT NULL
           AND COALESCE(u.raw_app_meta_data ->> 'provider', '') IN ('google', 'apple'))
    INTO v_created, v_phone, v_email
    FROM auth.users u JOIN public.profiles p ON p.id = u.id WHERE u.id = a.user_id;
  SELECT b.phone_hash INTO phone_hash FROM public.ca_signup_promo_verified_phones b WHERE b.user_id = a.user_id;
  SELECT array_agg(encode(extensions.digest('midway-invite:' || d.device, 'sha256'), 'hex') ORDER BY d.device)
    INTO devices FROM (
      SELECT DISTINCT lower(s.device_id) AS device FROM public.anti_cheat_device_sightings s
       WHERE s.user_id = a.user_id
         AND lower(s.device_id) = ANY((SELECT smarter_private.fn_ca_evidence_devices(a.user_id))::text[]) -- OWN_PHONE_OWN_NUMBER_20270101
         AND s.device_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       ORDER BY 1 LIMIT 101) d;

  state := 'not_counted';
  IF v_created IS NULL OR v_launch IS NULL OR v_created < v_launch THEN reason := 'before_launch';
  ELSIF NOT a.fresh_signup THEN reason := 'existing_player';
  ELSIF a.user_id = a.inviter_id OR a.status = 'blocked' OR a.block_reason IS NOT NULL THEN
    reason := CASE a.block_reason WHEN 'same_phone' THEN 'shared_phone' WHEN 'same_device' THEN 'shared_device' ELSE 'blocked' END;
  ELSIF public.fn_ca_is_fixture_account(a.user_id) OR public.fn_ca_is_fixture_account(a.inviter_id) THEN
    reason := 'blocked';
  ELSIF NOT EXISTS (SELECT 1 FROM public.union_clubs uc JOIN public.club_members cm ON cm.club_id = uc.club_id
          WHERE uc.union_id = 'fade0000-0000-0000-0000-000000000001' AND uc.club_id = a.club_id
            AND cm.user_id = a.inviter_id AND cm.status IN ('active', 'approved')
            AND COALESCE(cm.role, 'player') <> 'admin') THEN
    -- Outside Midway, or an inviter with no player wallet there: decided here,
    -- so an invite that can never pay never stands in front of one that can.
    reason := 'not_eligible';
  -- Owner rule, 2026-12-22: a player only promo. Agents and staff earn from
  -- their players through the club, never from this reward.
  ELSIF NOT smarter_private.midway_referral_is_player(a.inviter_id) THEN reason := 'players_only';
  -- Owner rule, 2026-12-23: nor for a friend an agent brought in as their
  -- downline, even once that agent is an ordinary player again.
  ELSIF NOT smarter_private.midway_referral_was_player(a.inviter_id, a.claimed_at)
     OR NOT smarter_private.midway_referral_was_player(a.inviter_id, a.joined_at) THEN reason := 'players_only';
  ELSIF a.status NOT IN ('signed_up', 'verified', 'joined')
     OR NOT EXISTS (SELECT 1 FROM public.referrals r WHERE r.referee_id = a.user_id AND r.referrer_id = a.inviter_id) THEN
    reason := 'another_inviter';
  ELSIF EXISTS (SELECT 1 FROM smarter_private.midway_referral_receipts r WHERE r.referee_id = a.user_id) THEN
    reason := 'already_rewarded';
  ELSIF phone_hash IS NOT NULL AND EXISTS (SELECT 1 FROM public.ca_signup_promo_verified_phones own
          WHERE own.user_id = a.inviter_id AND own.phone_hash = midway_referral_verdict.phone_hash) THEN
    reason := 'shared_phone';
  ELSIF phone_hash IS NOT NULL AND EXISTS (SELECT 1 FROM smarter_private.midway_referral_receipts r
          WHERE r.phone_hash = midway_referral_verdict.phone_hash) THEN
    reason := 'phone_already_used';
  ELSIF devices IS NOT NULL AND EXISTS (SELECT 1 FROM public.anti_cheat_device_sightings s
          WHERE s.user_id = a.inviter_id
            AND encode(extensions.digest('midway-invite:' || lower(s.device_id), 'sha256'), 'hex') = ANY (devices)) THEN
    reason := 'shared_device';
  ELSIF devices IS NOT NULL AND EXISTS (SELECT 1 FROM smarter_private.midway_referral_devices d
          WHERE d.device_hash = ANY (devices)) THEN
    reason := 'device_already_used';
  ELSIF cardinality(devices) > 100 THEN reason := 'blocked';
  ELSIF NOT v_phone OR phone_hash IS NULL THEN state := 'waiting_phone';
  ELSIF NOT v_email THEN state := 'waiting_email';
  ELSIF devices IS NULL THEN state := 'waiting_app';
  -- Owner rule, 2026-12-22: nothing is released until the new player has
  -- verified phone and email AND joined the club they were invited to.
  ELSIF a.status <> 'joined' OR NOT EXISTS (SELECT 1 FROM public.club_members cm
          WHERE cm.club_id = a.club_id AND cm.user_id = a.user_id
            AND cm.status IN ('active', 'approved')) THEN state := 'waiting_join';
  ELSE state := 'earned';
  END IF;
  RETURN NEXT;
END
$fn$;

REVOKE ALL ON FUNCTION smarter_private.midway_referral_verdict(uuid) FROM PUBLIC, anon, authenticated, service_role;


CREATE OR REPLACE FUNCTION smarter_private.promo_campaign_rules(c smarter_private.promo_campaigns, p_user uuid, p_club uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $fn$
DECLARE
  v_role text;
  v_staff boolean;
  v_open timestamptz;
  v_period text := smarter_private.promo_campaign_period(c.cadence, now());
  v_deposit boolean := c.kind IN ('deposit_match', 'deposit_reload');
  v_claim record;
  v_dep record;
  v_out numeric;
  v_kept numeric;
  v_ready timestamptz;
  v_amount numeric := c.reward;
  v_left numeric;
  v_phone text;
  v_host jsonb;
  v_cap numeric := c.max_bonus;
BEGIN
  SELECT cm.role INTO v_role FROM public.club_members cm
   WHERE cm.club_id = p_club AND cm.user_id = p_user AND COALESCE(cm.is_active, true)
     AND COALESCE(cm.status, 'active') IN ('active', 'approved')
     AND COALESCE(cm.membership_lifecycle_status::text, 'active') = 'active';
  IF v_role IS NULL OR c.status <> 'live'
     OR NOT (COALESCE(c.club_id = p_club, false) OR EXISTS (SELECT 1 FROM public.union_clubs uc WHERE uc.union_id = c.union_id AND uc.club_id = p_club)) THEN
    RETURN jsonb_build_object('state', 'hidden');
  END IF;
  v_staff := v_role IN ('owner', 'co_owner') OR (v_deposit AND v_role IN ('agent', 'super_agent', 'sub_agent'));
  SELECT w.opens_at INTO v_open FROM smarter_private.promo_campaign_window(c, now()) w;
  IF v_open IS NULL THEN RETURN jsonb_build_object('state', 'hidden'); END IF;
  IF (c.kind = 'spotlight' OR v_open > now()) AND NOT v_staff AND NOT smarter_private.promo_in_audience(c, p_user, now()) THEN
    RETURN jsonb_build_object('state', 'hidden');
  END IF;
  IF c.kind = 'spotlight' THEN
    RETURN jsonb_build_object('state', CASE WHEN v_open > now() THEN 'soon' ELSE 'info' END);
  END IF;

  v_left := smarter_private.promo_campaign_left(c);
  IF v_open > now() THEN
    -- Never advertise what the fund cannot pay.
    RETURN jsonb_build_object('state', CASE WHEN v_left >= COALESCE(c.reward, c.max_bonus) THEN 'soon' ELSE 'hidden' END, 'amount', v_amount);
  END IF;

  -- THE DEPOSIT THIS OFFER MATCHES.
  SELECT NULL::uuid AS id, NULL::timestamptz AS created_at INTO v_dep;
  IF c.kind = 'deposit_match' THEN
    -- The first deposit this player ever kept, in any club.
    SELECT d.* INTO v_dep FROM smarter_private.promo_deposits(p_user) d
     WHERE d.amount >= c.min_deposit ORDER BY d.created_at, d.id LIMIT 1;
  ELSIF c.kind = 'deposit_reload' THEN
    -- Their next one: made here in the last 7 days, after an earlier deposit,
    -- in a week whose reload bonus they have not had.
    SELECT d.* INTO v_dep FROM smarter_private.promo_deposits(p_user) d
     WHERE d.club_id = p_club AND d.amount >= c.min_deposit
       AND d.created_at >= GREATEST(c.starts_at, now() - interval '7 days')
       AND EXISTS (SELECT 1 FROM smarter_private.promo_deposits(p_user) f
                    WHERE f.amount >= 1 AND (f.created_at, f.id) < (d.created_at, d.id))
       AND NOT EXISTS (SELECT 1 FROM smarter_private.promo_campaign_claims p WHERE p.deposit_id = d.id)
       AND NOT EXISTS (SELECT 1 FROM smarter_private.promo_campaign_claims p WHERE p.campaign_id = c.id AND p.user_id = p_user
                         AND p.period = smarter_private.promo_campaign_period(c.cadence, d.created_at) AND p.state <> 'declined')
     ORDER BY d.created_at, d.id LIMIT 1;
    IF FOUND THEN v_period := smarter_private.promo_campaign_period(c.cadence, v_dep.created_at); END IF;
  END IF;

  SELECT p.state, p.amount INTO v_claim FROM smarter_private.promo_campaign_claims p
   WHERE p.campaign_id = c.id AND p.user_id = p_user AND p.period = v_period AND p.state <> 'declined';
  IF FOUND THEN
    RETURN jsonb_build_object('state', CASE v_claim.state WHEN 'paid' THEN 'claimed' ELSE 'pending' END, 'amount', v_claim.amount);
  END IF;

  IF v_deposit THEN
    v_host := smarter_private.promo_deposit_host(c.id, c.max_bonus, p_user, p_club, v_role);
    v_cap := (v_host ->> 'cap')::numeric;
    -- The host sees it on or off, so they know where the switch is.
    IF v_staff THEN
      RETURN jsonb_build_object('state', 'blocked', 'amount', v_amount, 'reason', CASE
        WHEN NOT (v_host ->> 'mine')::boolean THEN 'setup'
        WHEN NOT (v_host ->> 'on')::boolean THEN 'club_off'
        WHEN v_role IN ('owner', 'co_owner') THEN 'staff' ELSE 'host_on' END);
    END IF;
  END IF;
  -- An owner does not claim from the fund they run, and a test login is not a player.
  IF v_staff OR public.fn_ca_is_fixture_account(p_user) THEN
    RETURN jsonb_build_object('state', 'blocked', 'reason', 'staff', 'amount', v_amount);
  END IF;
  IF NOT smarter_private.promo_in_audience(c, p_user, CASE WHEN v_deposit THEN COALESCE(v_dep.created_at, now()) ELSE now() END) THEN
    RETURN jsonb_build_object('state', 'hidden');
  END IF;
  SELECT b.phone_hash INTO v_phone FROM public.ca_signup_promo_verified_phones b
    JOIN public.profiles p ON p.id = b.user_id AND p.phone_verified WHERE b.user_id = p_user;

  IF v_deposit THEN
    IF v_role <> 'player' THEN RETURN jsonb_build_object('state', 'hidden'); END IF;
    IF v_dep.id IS NULL THEN
      -- A reload is for a player who has already made a first deposit.
      IF c.kind = 'deposit_reload' AND NOT EXISTS (SELECT 1 FROM smarter_private.promo_deposits(p_user) f WHERE f.amount >= 1) THEN
        RETURN jsonb_build_object('state', 'hidden');
      END IF;
      IF v_left < v_cap THEN RETURN smarter_private.promo_campaign_gone(c, v_cap, NULL) || jsonb_build_object('max_bonus', v_cap); END IF;
      RETURN jsonb_build_object('state', 'deposit', 'contact_phone', v_host ->> 'phone', 'max_bonus', v_cap,
        'needs_phone', v_phone IS NULL);
    END IF;
    IF v_dep.created_at < c.starts_at OR v_dep.club_id IS DISTINCT FROM p_club
       OR EXISTS (SELECT 1 FROM smarter_private.promo_campaign_claims p WHERE p.deposit_id = v_dep.id) THEN
      RETURN jsonb_build_object('state', 'hidden');
    END IF;
    -- What they kept: this deposit, less anything handed back or cashed out. A
    -- first deposit counts here, from the deposit. A reload counts in every club,
    -- from 7 days before it, so chips cashed out and sent back in are not new
    -- money; and an earlier deposit never makes up for them.
    IF c.kind = 'deposit_reload' THEN
      v_out := smarter_private.promo_cashed_out(p_user, v_dep.created_at - interval '7 days');
    ELSE
      SELECT GREATEST(COALESCE(sum(CASE WHEN l.from_type = 'player_wallet' THEN l.amount ELSE -l.amount END), 0), 0) INTO v_out
        FROM public.chip_ledger l
       WHERE l.club_id = p_club AND l.created_at > v_dep.created_at AND COALESCE(l.status, 'posted') = 'posted'
         AND ((l.from_entity_id = p_user AND l.from_type = 'player_wallet'
               AND (l.to_type IN ('agent_wallet', 'club_treasury') OR (l.to_type = 'escrow' AND l.category = 'escrow_hold')))
           OR (l.to_entity_id = p_user AND l.to_type = 'player_wallet' AND l.from_type = 'escrow' AND l.category = 'escrow_release'));
    END IF;
    v_kept := v_dep.amount - v_out;
    v_amount := LEAST(round(GREATEST(v_kept, 0) * c.match_percent / 100, 2), c.max_bonus, v_cap);
    IF v_amount < 0.01 THEN RETURN jsonb_build_object('state', 'blocked', 'reason', 'returned'); END IF;
    v_ready := CASE v_dep.transaction_type WHEN 'agent_wallet_send' THEN COALESCE(v_dep.reversible_until, v_dep.created_at)
                    ELSE v_dep.created_at + interval '15 minutes' END;
    IF v_ready > now() THEN
      RETURN jsonb_build_object('state', 'waiting', 'amount', v_amount, 'ready_at', v_ready);
    END IF;
  END IF;

  IF c.max_claims IS NOT NULL AND (SELECT count(*) FROM smarter_private.promo_campaign_claims p
       WHERE p.campaign_id = c.id AND p.period = v_period AND p.state <> 'declined') >= c.max_claims THEN
    RETURN jsonb_build_object('state', 'gone', 'reason', 'all_claimed', 'amount', v_amount);
  END IF;
  IF v_left < v_amount THEN RETURN smarter_private.promo_campaign_gone(c, v_amount, v_amount); END IF;
  IF v_phone IS NULL THEN
    RETURN jsonb_build_object('state', 'verify_phone', 'amount', v_amount);
  END IF;
  IF EXISTS (SELECT 1 FROM smarter_private.promo_campaign_claims p
              WHERE p.campaign_id = c.id AND p.phone_hash = v_phone AND p.period = v_period AND p.state <> 'declined') THEN
    RETURN jsonb_build_object('state', 'blocked', 'reason', 'phone_used', 'amount', v_amount);
  END IF;
  -- A household shares a device. That never costs a player who deposited
  -- (Dan, 2026-12-17); a free drop is one per device.
  -- OWN_PHONE_OWN_NUMBER_20270101: nor one with their own phone and number.
  IF NOT v_deposit AND NOT smarter_private.fn_ca_has_own_phone_and_number(p_user) AND EXISTS (
       SELECT 1 FROM public.anti_cheat_device_sightings mine
         JOIN public.anti_cheat_device_sightings s ON s.device_id = mine.device_id AND s.user_id <> p_user
         JOIN smarter_private.promo_campaign_claims p ON p.user_id = s.user_id AND p.campaign_id = c.id
              AND p.period = v_period AND p.state <> 'declined'
        WHERE mine.user_id = p_user) THEN
    RETURN jsonb_build_object('state', 'blocked', 'reason', 'device_used', 'amount', v_amount);
  END IF;
  IF smarter_private.bankroll_challenge_has_chip_dumping(p_user) THEN
    RETURN jsonb_build_object('state', 'blocked', 'reason', 'review', 'amount', v_amount);
  END IF;
  -- Any promo credit ends an active 25 To 1K run, so it waits for the run.
  IF EXISTS (SELECT 1 FROM public.ca_bankroll_challenge_entries e
              WHERE e.user_id = p_user AND e.status = 'active' AND e.started_at > now() - interval '45 days') THEN
    RETURN jsonb_build_object('state', 'blocked', 'reason', 'bankroll_challenge', 'amount', v_amount);
  END IF;
  RETURN jsonb_build_object('state', 'open', 'amount', v_amount, 'period', v_period, 'phone_hash', v_phone,
    'deposit_id', v_dep.id, 'deposit_kept', v_kept);
END
$fn$;

REVOKE ALL ON FUNCTION smarter_private.promo_campaign_rules(smarter_private.promo_campaigns,uuid,uuid) FROM PUBLIC, anon, authenticated, service_role;


CREATE OR REPLACE FUNCTION public.fn_vip_trial_identity_keys(p_user_id uuid)
 RETURNS TABLE(identity_kind text, identity_hash text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
  -- The same two hashes the signup bonus uses for one person (20261116).
  SELECT 'phone'::text, v.phone_hash
    FROM public.ca_signup_promo_verified_phones v WHERE v.user_id = p_user_id
  UNION
  SELECT 'phone', encode(sha256(convert_to(
           'signup-phone:' || regexp_replace(p.phone, '[^0-9]', '', 'g'), 'UTF8')), 'hex')
    FROM public.profiles p
   WHERE p.id = p_user_id AND p.phone_verified IS TRUE
     AND length(regexp_replace(COALESCE(p.phone, ''), '[^0-9]', '', 'g')) BETWEEN 10 AND 15
  UNION
  SELECT 'device', encode(sha256(convert_to(
           'signup-device:' || lower(d.device_id), 'UTF8')), 'hex')
    FROM public.anti_cheat_device_sightings d
   WHERE d.user_id = p_user_id AND btrim(d.device_id) <> ''
     AND lower(d.device_id) = ANY((SELECT smarter_private.fn_ca_evidence_devices(p_user_id))::text[]) -- OWN_PHONE_OWN_NUMBER_20270101
$function$;

REVOKE ALL ON FUNCTION public.fn_vip_trial_identity_keys(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_vip_trial_identity_keys(uuid) TO service_role;


CREATE OR REPLACE FUNCTION public.fn_vip_trial_window(p_user_id uuid)
 RETURNS TABLE(status text, started_at timestamptz, ends_at timestamptz)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_row    record;
  v_phones text[];
  v_keys   integer;
  v_same   uuid[];
  v_first  timestamptz;
BEGIN
  -- A recorded week is the answer, whatever happens to the account later.
  SELECT t.started_at, t.ends_at INTO v_row FROM public.vip_trials t WHERE t.user_id = p_user_id;
  IF FOUND THEN
    RETURN QUERY SELECT 'recorded'::text, v_row.started_at, v_row.ends_at;
    RETURN;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.vip_trial_program g WHERE g.opened_at <= now()) THEN
    RETURN QUERY SELECT 'not_open'::text, NULL::timestamptz, NULL::timestamptz;
    RETURN;
  END IF;

  IF public.fn_vip_ever_held(p_user_id) THEN
    RETURN QUERY SELECT 'had_vip'::text, NULL::timestamptz, NULL::timestamptz;
    RETURN;
  END IF;

  -- With no verified phone and no device seen, nobody can say whose week this
  -- is. The client reports its device when it opens, and the week still counts
  -- from the first seat once it has.
  SELECT count(*), array_agg(k.identity_hash) FILTER (WHERE k.identity_kind = 'phone')
    INTO v_keys, v_phones
    FROM public.fn_vip_trial_identity_keys(p_user_id) k;
  IF v_keys = 0 THEN
    RETURN QUERY SELECT 'identity_unknown'::text, NULL::timestamptz, NULL::timestamptz;
    RETURN;
  END IF;

  IF EXISTS (SELECT 1
               FROM public.fn_vip_trial_identity_keys(p_user_id) k
               JOIN public.vip_trial_identities i
                 ON i.identity_kind = k.identity_kind AND i.identity_hash = k.identity_hash
              WHERE i.user_id <> p_user_id) THEN
    RETURN QUERY SELECT 'person_had_trial'::text, NULL::timestamptz, NULL::timestamptz;
    RETURN;
  END IF;

  -- Every other account on one of this player's phones or devices.
  SELECT array_agg(DISTINCT o.user_id) INTO v_same FROM (
    SELECT other.user_id
      FROM public.anti_cheat_device_sightings mine
      JOIN public.anti_cheat_device_sightings other ON other.device_id = mine.device_id
     WHERE mine.user_id = p_user_id AND btrim(mine.device_id) <> ''
       AND lower(mine.device_id) = ANY((SELECT smarter_private.fn_ca_evidence_devices(p_user_id))::text[]) -- OWN_PHONE_OWN_NUMBER_20270101
    UNION ALL
    SELECT v.user_id FROM public.ca_signup_promo_verified_phones v WHERE v.phone_hash = ANY(v_phones)
    UNION ALL
    SELECT b.user_id FROM public.arena_phone_bindings b WHERE b.phone_hash = ANY(v_phones)
  ) o WHERE o.user_id <> p_user_id;

  IF EXISTS (SELECT 1 FROM public.vip_trials t WHERE t.user_id = ANY(v_same)) THEN
    RETURN QUERY SELECT 'person_had_trial'::text, NULL::timestamptz, NULL::timestamptz;
    RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM unnest(v_same) s(id) WHERE public.fn_vip_ever_held(s.id)) THEN
    RETURN QUERY SELECT 'person_had_vip'::text, NULL::timestamptz, NULL::timestamptz;
    RETURN;
  END IF;

  v_first := public.fn_vip_trial_first_seat(p_user_id);
  IF v_first IS NULL THEN
    RETURN QUERY SELECT 'not_started'::text, NULL::timestamptz, NULL::timestamptz;
    RETURN;
  END IF;
  -- The person's first seat owns the week; the account id settles a tie.
  IF EXISTS (SELECT 1 FROM unnest(v_same) s(id)
              WHERE (public.fn_vip_trial_first_seat(s.id), s.id) < (v_first, p_user_id)) THEN
    RETURN QUERY SELECT 'person_had_trial'::text, NULL::timestamptz, NULL::timestamptz;
    RETURN;
  END IF;

  RETURN QUERY SELECT 'started'::text, v_first, v_first + interval '168 hours';
END
$function$;

REVOKE ALL ON FUNCTION public.fn_vip_trial_window(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_vip_trial_window(uuid) TO service_role;


CREATE OR REPLACE FUNCTION smarter_private.fn_ca_account_promo_eligible(p_user_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  -- CENTRAL_PROMO_ELIGIBILITY_AND_RETROACTIVE_RECLAIM_20261229
  IF p_user_id IS NULL THEN
    RETURN false;
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.ca_signup_bonus_reviews r
     WHERE r.user_id = p_user_id AND r.decision = 'denied'
  ) THEN
    RETURN false;
  END IF;
  -- OWN_PHONE_OWN_NUMBER_20270101: an approval lifts the automatic denial it overrules.
  IF EXISTS (
    SELECT 1 FROM public.ca_signup_bonus_reviews r
     WHERE r.user_id = p_user_id AND r.decision = 'approved'
  ) THEN
    RETURN true;
  END IF;
  IF EXISTS (
    SELECT 1 FROM smarter_private.ca_bonus_auto_denials d
     WHERE d.user_id = p_user_id
  ) THEN
    RETURN false;
  END IF;
  RETURN true;
END;
$function$;

REVOKE ALL ON FUNCTION smarter_private.fn_ca_account_promo_eligible(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION smarter_private.fn_ca_account_promo_eligible(uuid) TO service_role;


CREATE OR REPLACE FUNCTION smarter_private.fn_ca_check_free_bonus_chip_dump(
  p_loser_id uuid,
  p_winner_id uuid,
  p_chips_transferred numeric
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_award record;
  v_linked uuid[];
  v_shared_subnet boolean := false;
  v_reclaimed numeric := 0;
  v_rec record;
  v_ret numeric;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'fn_ca_check_free_bonus_chip_dump is service_role only' USING ERRCODE = '42501';
  END IF;
  IF p_loser_id IS NULL OR p_winner_id IS NULL OR p_loser_id = p_winner_id OR COALESCE(p_chips_transferred, 0) < 20 THEN
    RETURN jsonb_build_object('flagged', false, 'reason', 'below_threshold');
  END IF;

  SELECT a.user_id, a.awarded_at, a.amount
    INTO v_award
    FROM public.sp_signup_welcome_back_awards a
   WHERE a.user_id = p_loser_id
     AND a.status = 'awarded'
     AND a.awarded_at >= clock_timestamp() - interval '24 hours'
     AND NOT EXISTS (
       SELECT 1 FROM public.vip_subscriptions vs
        WHERE vs.user_id = a.user_id
          AND vs.status IN ('active', 'trialing', 'past_due')
     )
   ORDER BY a.awarded_at DESC
   LIMIT 1;

  IF NOT FOUND OR p_chips_transferred < GREATEST(20, COALESCE(v_award.amount, 25) * 0.80) THEN
    RETURN jsonb_build_object('flagged', false, 'reason', 'not_recent_free_bonus_dump');
  END IF;

  -- OWN_PHONE_OWN_NUMBER_20270101: two people with their own phones and numbers are two people.
  IF smarter_private.fn_ca_has_own_phone_and_number(p_loser_id) AND smarter_private.fn_ca_has_own_phone_and_number(p_winner_id) THEN
    RETURN jsonb_build_object('flagged', false, 'reason', 'own_phone_and_number');
  END IF;

  v_linked := smarter_private.fn_ca_find_linked_accounts_2hop(p_loser_id);
  SELECT EXISTS (
    SELECT 1
      FROM public.anti_cheat_device_sightings s1
      JOIN public.anti_cheat_device_sightings s2
        ON regexp_replace(COALESCE(s2.ip, ''), '\.[0-9]+$', '') = regexp_replace(COALESCE(s1.ip, ''), '\.[0-9]+$', '')
     WHERE s1.user_id = p_loser_id
       AND s2.user_id = p_winner_id
       AND COALESCE(s1.ip, '') ~ '^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$'
       AND NOT EXISTS (
         SELECT 1 FROM public.anti_cheat_shared_ip_ranges sr
          WHERE s1.ip::inet << sr.cidr
       )
  ) INTO v_shared_subnet;

  IF NOT (p_winner_id = ANY(COALESCE(v_linked, '{}'::uuid[])) OR v_shared_subnet) THEN
    RETURN jsonb_build_object('flagged', false, 'reason', 'no_network_or_identity_link');
  END IF;

  -- Flag both accounts as promo-ineligible and reclaim any remaining unspent principal on loser.
  INSERT INTO smarter_private.ca_bonus_auto_denials (user_id, reason_code, detail, matched_user_ids)
  VALUES
    (p_loser_id, 'free_bonus_chip_dump', jsonb_build_object('winner_id', p_winner_id, 'chips', p_chips_transferred), ARRAY[p_winner_id]),
    (p_winner_id, 'free_bonus_chip_dump_recipient', jsonb_build_object('loser_id', p_loser_id, 'chips', p_chips_transferred), ARRAY[p_loser_id]);

  INSERT INTO public.ca_signup_bonus_reviews (user_id, decision, reason_at_review, decided_by, decided_at, note)
  VALUES
    (p_loser_id, 'denied', 'free_bonus_chip_dump', NULL, clock_timestamp(), 'auto_denied: free_bonus_chip_dump'),
    (p_winner_id, 'denied', 'free_bonus_chip_dump_recipient', NULL, clock_timestamp(), 'auto_denied: free_bonus_chip_dump_recipient')
  ON CONFLICT (user_id) DO UPDATE
    SET decision = 'denied',
        reason_at_review = EXCLUDED.reason_at_review,
        decided_at = EXCLUDED.decided_at,
        note = EXCLUDED.note;

  FOR v_rec IN
    SELECT g.id AS grant_id, g.remaining
      FROM public.ca_promo_play_through_grants g
     WHERE g.user_id = p_loser_id
       AND smarter_private.fn_ca_is_signup_bonus_grant(g.id)
       AND g.closed_at IS NULL
       AND g.remaining > 0
  LOOP
    BEGIN
      v_ret := public.fn_ca_promo_return_principal(
        v_rec.grant_id,
        'player_wallet',
        'returned',
        NULL,
        'auto-reclaim-chip-dump:' || v_rec.grant_id::text
      );
      v_reclaimed := v_reclaimed + COALESCE(v_ret, 0);
    EXCEPTION WHEN OTHERS THEN
      IF SQLSTATE IN ('40001', '40P01', '55P03', '57014') THEN RAISE; END IF;
      NULL;
    END;
  END LOOP;

  RETURN jsonb_build_object('flagged', true, 'reason', 'free_bonus_chip_dump', 'reclaimed', v_reclaimed);
END;
$$;

REVOKE ALL ON FUNCTION smarter_private.fn_ca_check_free_bonus_chip_dump(uuid,uuid,numeric) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION smarter_private.fn_ca_check_free_bonus_chip_dump(uuid,uuid,numeric) TO service_role;

UPDATE public.ca_signup_bonus_reviews r
   SET decision = 'approved',
       decided_at = clock_timestamp(),
       note = 'cleared_by_owner_rule_2027-01-01: own phone and own verified number. Was ' || COALESCE(r.note, 'denied')
 WHERE r.decision = 'denied'
   AND r.decided_by IS NULL
   AND r.note LIKE 'auto_denied:%'
   AND EXISTS (SELECT 1 FROM smarter_private.ca_bonus_auto_denials d WHERE d.user_id = r.user_id)
   AND NOT EXISTS (
     SELECT 1 FROM smarter_private.ca_bonus_auto_denials d
      WHERE d.user_id = r.user_id
        AND COALESCE(d.detail ->> 'rule', '') NOT IN (
          'phone_prefix_burst_14d', 'sequential_email_stem_30d', 'full_name_plus_secondary_match',
          'referrer_shared_identity', 'device_sighting_collision', 'device_identity_claim_collision',
          'subnet_24_velocity_14d', 'transitive_2hop_ring', 'post_award_device_link'))
   AND smarter_private.fn_ca_has_own_phone_and_number(r.user_id);

-- @probe-for: smarter_private.fn_ca_evidence_devices
-- @probe-for: smarter_private.fn_ca_is_signup_bonus_grant
-- @probe-for: smarter_private.fn_ca_auto_reclaim_takes_only_the_signup_bonus
-- @probe-for: public.fn_ca_signup_promo_claim_identity
-- @probe-for: public.fn_bankroll_challenge_entry
-- @probe-for: public.fn_settle_signup_referral
-- @probe-for: smarter_private.midway_referral_verdict
-- @probe-for: smarter_private.promo_campaign_rules
-- @probe-for: public.fn_vip_trial_identity_keys
-- @probe-for: public.fn_vip_trial_window
-- @probe-for: smarter_private.fn_ca_account_promo_eligible
-- @probe-for: smarter_private.fn_ca_check_free_bonus_chip_dump
DO $probe$
DECLARE
  v_nobody uuid := gen_random_uuid();
  v_n integer;
BEGIN
  IF smarter_private.fn_ca_evidence_devices(v_nobody) IS DISTINCT FROM '{}'::text[] THEN
    RAISE EXCEPTION 'probe failed: evidence devices';
  END IF;
  IF smarter_private.fn_ca_is_signup_bonus_grant(v_nobody) THEN
    RAISE EXCEPTION 'probe failed: unknown grant is a signup bonus';
  END IF;
  IF smarter_private.fn_ca_account_promo_eligible(v_nobody) IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'probe failed: eligibility';
  END IF;
  PERFORM public.fn_ca_signup_promo_claim_identity(v_nobody, v_nobody);
  IF (smarter_private.fn_ca_check_free_bonus_chip_dump(v_nobody, gen_random_uuid(), 50) ->> 'flagged')::boolean THEN
    RAISE EXCEPTION 'probe failed: chip dump';
  END IF;
  IF public.fn_settle_signup_referral(v_nobody) ->> 'reason' IS DISTINCT FROM 'no_user' THEN
    RAISE EXCEPTION 'probe failed: settle referral';
  END IF;
  SELECT count(*) INTO v_n FROM public.fn_vip_trial_identity_keys(v_nobody);
  IF v_n <> 0 THEN RAISE EXCEPTION 'probe failed: trial keys'; END IF;
  PERFORM * FROM public.fn_vip_trial_window(v_nobody);
  PERFORM * FROM smarter_private.midway_referral_verdict(v_nobody);
  PERFORM smarter_private.promo_campaign_rules(c, v_nobody, v_nobody) FROM smarter_private.promo_campaigns c LIMIT 1;
  PERFORM public.fn_bankroll_challenge_entry('preview', NULL, NULL, NULL);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
