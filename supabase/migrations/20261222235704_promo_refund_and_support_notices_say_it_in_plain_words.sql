-- 20261222235704_promo_refund_and_support_notices_say_it_in_plain_words.sql
--
-- WHAT THIS CHANGES, AND WHY:
--
-- Owner request, December 22, 2026: players find the promo chip rules
-- confusing, and he approved plain words everywhere. 20261222192437 reworded
-- the gift, unlock and expiry notices; these are the three it did not cover:
-- a refunded entry that holds promo chips, a finished chip review, and a
-- support update. WORDS ONLY: every amount, type, recipient, link, dedupe key
-- and receipt is unchanged, and no notice already sent is rewritten. Whole
-- amounts drop their ".00", as in the notices already reworded.
--
-- @replaces-md5: public.fn_ca_promo_emit_refund_notice(uuid,uuid,uuid,uuid,uuid,text,numeric,numeric,numeric,numeric,numeric)=5fbdbe41e0a1dd3671ceb85474338482
-- @replaces-md5: public.fn_ca_promo_integrity_release_notice()=2c6e660b0de1538094dbc37cf03d28a8
-- @replaces-md5: public.fn_ca_promo_notice_support_override(uuid)=81d55955d2b5b659316f78659909cd8b
-- @live-proof: position('PROMO_PLAIN_WORDS_2_20261222' IN pg_get_functiondef('public.fn_ca_promo_emit_refund_notice(uuid,uuid,uuid,uuid,uuid,text,numeric,numeric,numeric,numeric,numeric)'::regprocedure)) > 0 AND position('PROMO_PLAIN_WORDS_2_20261222' IN pg_get_functiondef('public.fn_ca_promo_integrity_release_notice()'::regprocedure)) > 0 AND position('PROMO_PLAIN_WORDS_2_20261222' IN pg_get_functiondef('public.fn_ca_promo_notice_support_override(uuid)'::regprocedure)) > 0

BEGIN;
SET LOCAL lock_timeout = '3s';

DO $preimage$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_promo_emit_refund_notice(uuid,uuid,uuid,uuid,uuid,text,numeric,numeric,numeric,numeric,numeric)'::regprocedure)) IS DISTINCT FROM '5fbdbe41e0a1dd3671ceb85474338482' THEN
    RAISE EXCEPTION 'promo-plain-words-2-20261222: pre-image drift on fn_ca_promo_emit_refund_notice';
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_promo_integrity_release_notice()'::regprocedure)) IS DISTINCT FROM '2c6e660b0de1538094dbc37cf03d28a8' THEN
    RAISE EXCEPTION 'promo-plain-words-2-20261222: pre-image drift on fn_ca_promo_integrity_release_notice';
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_promo_notice_support_override(uuid)'::regprocedure)) IS DISTINCT FROM '81d55955d2b5b659316f78659909cd8b' THEN
    RAISE EXCEPTION 'promo-plain-words-2-20261222: pre-image drift on fn_ca_promo_notice_support_override';
  END IF;
END $preimage$;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_emit_refund_notice(p_ledger_id uuid, p_entitlement_id uuid, p_user_id uuid, p_club_id uuid, p_tournament_id uuid, p_refund_kind text, p_refund_amount numeric, p_promo_kept_locked numeric, p_promo_kept_unlocked numeric, p_promo_returned_to_fund numeric, p_ticket_value numeric DEFAULT NULL::numeric)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  -- PROMO_PLAIN_WORDS_2_20261222
  v_event_name text;
  v_event_part text;
  v_title text;
  v_body text;
  v_type text;
  v_link text;
  v_ticket_amt numeric;
  v_has_profile boolean := false;
  v_notice_id uuid := gen_random_uuid();
  v_amt_txt text;
  v_locked_txt text;
  v_returned_txt text;
  v_ticket_txt text;
BEGIN
  IF p_ledger_id IS NULL OR p_user_id IS NULL OR p_club_id IS NULL OR p_tournament_id IS NULL
     OR p_refund_kind IS NULL OR p_refund_kind NOT IN ('wallet', 'ticket')
     OR p_refund_amount IS NULL OR p_refund_amount <= 0 OR p_refund_amount <> round(p_refund_amount, 2)
     OR p_promo_kept_locked IS NULL OR p_promo_kept_locked < 0 OR p_promo_kept_locked <> round(p_promo_kept_locked, 2)
     OR p_promo_kept_unlocked IS NULL OR p_promo_kept_unlocked < 0 OR p_promo_kept_unlocked <> round(p_promo_kept_unlocked, 2)
     OR p_promo_returned_to_fund IS NULL OR p_promo_returned_to_fund < 0 OR p_promo_returned_to_fund <> round(p_promo_returned_to_fund, 2)
     OR p_refund_amount::text IN ('NaN', 'Infinity', '-Infinity')
     OR p_promo_kept_locked::text IN ('NaN', 'Infinity', '-Infinity')
     OR p_promo_kept_unlocked::text IN ('NaN', 'Infinity', '-Infinity')
     OR p_promo_returned_to_fund::text IN ('NaN', 'Infinity', '-Infinity')
     OR (p_ticket_value IS NOT NULL AND (p_ticket_value < 0 OR p_ticket_value <> round(p_ticket_value, 2) OR p_ticket_value::text IN ('NaN', 'Infinity', '-Infinity'))) THEN
    RAISE EXCEPTION 'invalid_promo_refund_notice';
  END IF;
  IF p_promo_kept_locked + p_promo_kept_unlocked + p_promo_returned_to_fund > p_refund_amount THEN
    RAISE EXCEPTION 'promo_refund_notice_exceeds_refund';
  END IF;

  IF to_regclass('public.notifications') IS NOT NULL AND to_regclass('public.profiles') IS NOT NULL THEN
    EXECUTE 'SELECT EXISTS(SELECT 1 FROM public.profiles WHERE id = $1)' INTO v_has_profile USING p_user_id;
  END IF;
  IF NOT COALESCE(v_has_profile, false) THEN
    v_notice_id := NULL;
  END IF;

  INSERT INTO public.ca_promo_refund_notices (
    ledger_id, entitlement_id, user_id, club_id, tournament_id, refund_kind,
    refund_amount, promo_kept_locked, promo_kept_unlocked, promo_returned_to_fund, notification_id
  ) VALUES (
    p_ledger_id, p_entitlement_id, p_user_id, p_club_id, p_tournament_id, p_refund_kind,
    p_refund_amount, p_promo_kept_locked, p_promo_kept_unlocked, p_promo_returned_to_fund, v_notice_id
  ) ON CONFLICT (ledger_id) DO NOTHING;

  IF NOT FOUND OR v_notice_id IS NULL THEN
    RETURN false;
  END IF;

  IF to_regclass('public.tournaments') IS NOT NULL THEN
    EXECUTE 'SELECT nullif(btrim(t.name), '''') FROM public.tournaments t WHERE t.id = $1'
       INTO v_event_name USING p_tournament_id;
  END IF;
  v_event_part := CASE WHEN v_event_name IS NOT NULL THEN ' To ' || v_event_name ELSE '' END;
  v_amt_txt := regexp_replace(trim(to_char(p_refund_amount, 'FM999999999999990.00')), '\.00$', '');
  v_locked_txt := regexp_replace(trim(to_char(p_promo_kept_locked, 'FM999999999999990.00')), '\.00$', '');
  v_returned_txt := regexp_replace(trim(to_char(p_promo_returned_to_fund, 'FM999999999999990.00')), '\.00$', '');

  IF p_refund_kind = 'wallet' THEN
    v_title := 'Tournament Entry Refunded';
    IF p_promo_kept_locked > 0 AND p_promo_returned_to_fund = 0 THEN
      v_body := 'Your ' || v_amt_txt || ' Entry' || v_event_part
        || ' Was Refunded. ' || v_locked_txt || ' Of It Is Promo Chips, And You Still Need To Pay The Same Fees To Cash Them Out.';
    ELSIF p_promo_kept_locked > 0 AND p_promo_returned_to_fund > 0 THEN
      v_body := 'Your ' || v_amt_txt || ' Entry' || v_event_part
        || ' Was Refunded. ' || v_locked_txt || ' Of It Is Promo Chips, And You Still Need To Pay The Same Fees To Cash Them Out. '
        || v_returned_txt || ' Came From A Promo That Ended And Went Back To The Promo Fund.';
    ELSIF p_promo_returned_to_fund > 0 THEN
      v_body := 'Your ' || v_amt_txt || ' Entry' || v_event_part
        || ' Was Refunded. ' || v_returned_txt || ' Came From A Promo That Ended And Went Back To The Promo Fund.';
    ELSE
      v_body := 'Your ' || v_amt_txt || ' Entry' || v_event_part || ' Was Refunded To Your Wallet.';
    END IF;
  ELSE
    v_title := 'Tournament Ticket Refunded';
    v_ticket_amt := COALESCE(p_ticket_value, greatest(0, p_refund_amount - p_promo_returned_to_fund));
    v_ticket_txt := regexp_replace(trim(to_char(v_ticket_amt, 'FM999999999999990.00')), '\.00$', '');
    IF p_promo_kept_locked > 0 AND p_promo_returned_to_fund = 0 THEN
      v_body := 'Your ' || v_amt_txt || ' Entry' || v_event_part
        || ' Was Refunded As A Tournament Ticket. ' || v_locked_txt
        || ' Of It Is Promo Chips, And You Still Need To Pay The Same Fees To Cash Them Out.';
    ELSIF p_promo_kept_locked > 0 AND p_promo_returned_to_fund > 0 THEN
      v_body := 'Your ' || v_amt_txt || ' Entry' || v_event_part
        || ' Was Refunded As A ' || v_ticket_txt || ' Tournament Ticket. ' || v_locked_txt
        || ' Of It Is Promo Chips, And You Still Need To Pay The Same Fees To Cash Them Out. '
        || v_returned_txt || ' Came From A Promo That Ended And Went Back To The Promo Fund.';
    ELSIF p_promo_returned_to_fund > 0 AND v_ticket_amt = 0 THEN
      v_body := 'Your ' || v_amt_txt || ' Entry' || v_event_part
        || ' Was Refunded. All ' || v_returned_txt || ' Came From A Promo That Ended And Went Back To The Promo Fund.';
    ELSIF p_promo_returned_to_fund > 0 THEN
      v_body := 'Your ' || v_amt_txt || ' Entry' || v_event_part
        || ' Was Refunded As A ' || v_ticket_txt || ' Tournament Ticket. '
        || v_returned_txt || ' Came From A Promo That Ended And Went Back To The Promo Fund.';
    ELSE
      v_body := 'Your ' || v_amt_txt || ' Entry' || v_event_part || ' Was Refunded As A Tournament Ticket.';
    END IF;
  END IF;

  v_type := CASE
    WHEN p_promo_kept_locked > 0 OR p_promo_returned_to_fund > 0 THEN 'promo_play_through'
    ELSE 'tournament_cash'
  END;
  v_link := '/hub/club-arena/wallet?club=' || p_club_id::text;

  EXECUTE
    'INSERT INTO public.notifications(id, user_id, type, title, message, link, action_url, data)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)'
    USING v_notice_id, p_user_id, v_type, v_title, v_body, v_link, v_link,
      jsonb_build_object(
        'event', 'tournament_entry_refunded',
        'club_id', p_club_id,
        'tournament_id', p_tournament_id,
        'ledger_id', p_ledger_id,
        'entitlement_id', p_entitlement_id,
        'refund_kind', p_refund_kind,
        'refund_amount', p_refund_amount,
        'promo_kept_locked', p_promo_kept_locked,
        'promo_kept_unlocked', p_promo_kept_unlocked,
        'promo_returned_to_fund', p_promo_returned_to_fund
      );
  RETURN true;
END $function$;

REVOKE ALL ON FUNCTION public.fn_ca_promo_emit_refund_notice(uuid,uuid,uuid,uuid,uuid,text,numeric,numeric,numeric,numeric,numeric)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_integrity_release_notice()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
-- PROMO_PLAIN_WORDS_2_20261222
DECLARE holder record;observed numeric;
BEGIN
 SELECT COALESCE(sum(c.amount),0) INTO observed FROM public.ca_promo_integrity_custody c
  WHERE c.case_id=NEW.case_id AND c.amount>0;
 IF observed IS DISTINCT FROM NEW.released_amount THEN
  RAISE EXCEPTION 'source_review_notice_original_amount_mismatch' USING ERRCODE='23514'; END IF;
 FOR holder IN SELECT c.user_id,sum(c.amount) amount,jsonb_agg(DISTINCT c.club_id) clubs
  FROM public.ca_promo_integrity_custody c JOIN public.profiles profile ON profile.id=c.user_id
  WHERE c.case_id=NEW.case_id AND c.amount>0
  GROUP BY c.user_id ORDER BY c.user_id LOOP
  INSERT INTO public.notifications(user_id,type,title,message,link,action_url,data)
  VALUES(holder.user_id,'promo_play_through','Your Chip Review Is Finished',
   'We Finished Reviewing '||regexp_replace(trim(to_char(holder.amount,'FM999999999999990.00')),'\.00$','')||' Of Your Chips. Promo Chips Still Need Their Fees Paid Before You Can Cash Them Out.',
   '/hub/club-arena/wallet'||CASE WHEN jsonb_array_length(holder.clubs)=1 THEN '?club='||(holder.clubs->>0) ELSE '' END,
   '/hub/club-arena/wallet'||CASE WHEN jsonb_array_length(holder.clubs)=1 THEN '?club='||(holder.clubs->>0) ELSE '' END,
   jsonb_build_object('event','source_review_released','review_case_id',NEW.case_id,
    'club_id',CASE WHEN jsonb_array_length(holder.clubs)=1 THEN holder.clubs->>0 ELSE NULL END,
    'club_ids',holder.clubs,'released_amount',holder.amount));
 END LOOP;
 RETURN NULL;
END $function$;

REVOKE ALL ON FUNCTION public.fn_ca_promo_integrity_release_notice()
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_notice_support_override(p_grant uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
-- PROMO_PLAIN_WORDS_2_20261222
DECLARE g public.ca_promo_play_through_grants%ROWTYPE;verified boolean:=false;
 n uuid:=gen_random_uuid();notice_club uuid;
BEGIN
 SELECT * INTO STRICT g FROM public.ca_promo_play_through_grants WHERE id=p_grant;
 verified:=g.closed_at IS NOT NULL AND g.close_reason='override';
 IF NOT verified AND to_regclass('public.ca_promo_profit_overrides') IS NOT NULL THEN
  EXECUTE 'SELECT EXISTS(SELECT 1 FROM public.ca_promo_profit_overrides WHERE grant_id=$1)' INTO verified USING p_grant;
 END IF;
 IF NOT COALESCE(verified,false) THEN RAISE EXCEPTION 'original_support_override_required' USING ERRCODE='23514';END IF;
 IF to_regclass('public.ca_promo_profit_custody') IS NOT NULL THEN
  EXECUTE 'SELECT COALESCE(min(club_id::text) FILTER(WHERE kind IN(''player_wallet'',''agent_wallet'')),min(club_id::text))::uuid
   FROM public.ca_promo_profit_custody WHERE grant_id=$1 AND user_id=$2 AND amount>0' INTO notice_club USING p_grant,g.user_id;
 END IF;
 notice_club:=COALESCE(notice_club,g.club_id);
 IF NOT EXISTS(SELECT 1 FROM public.profiles WHERE id=g.user_id) THEN n:=NULL;END IF;
 INSERT INTO public.ca_promo_notice_milestones(grant_id,milestone,notification_id,principal_amount,fee_progress,fee_target)
 VALUES(g.id,'support_override',n,0,0,g.fee_target) ON CONFLICT(grant_id,milestone) DO NOTHING;
 IF NOT FOUND OR n IS NULL THEN RETURN false;END IF;
 INSERT INTO public.notifications(id,user_id,type,title,message,link,action_url,data)
 VALUES(n,g.user_id,'promo_play_through','Support Updated Your Promo Chips',
 'Support Changed What You Can Cash Out. Open Your Wallet To See It. Chips Held For Review Stay Locked.',
 '/hub/club-arena/wallet?club='||notice_club::text,'/hub/club-arena/wallet?club='||notice_club::text,
 jsonb_build_object('club_id',notice_club,'source_club_id',g.club_id,'grant_id',g.id,'milestone','support_override'));
 RETURN true;
END $function$;

REVOKE ALL ON FUNCTION public.fn_ca_promo_notice_support_override(uuid)
  FROM PUBLIC, anon, authenticated, service_role;

-- @probe-for: public.fn_ca_promo_emit_refund_notice
DO $probe$
BEGIN
  BEGIN
    PERFORM public.fn_ca_promo_emit_refund_notice(NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL);
    RAISE EXCEPTION 'refund notice accepted an empty refund';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'invalid_promo_refund_notice' THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_promo_notice_support_override
DO $probe$
BEGIN
  BEGIN
    PERFORM public.fn_ca_promo_notice_support_override(gen_random_uuid());
  EXCEPTION WHEN no_data_found THEN
    NULL;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

DO $postimage$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.fn_ca_promo_emit_refund_notice(uuid,uuid,uuid,uuid,uuid,text,numeric,numeric,numeric,numeric,numeric)', '7686d7424c7c8b36193c97d90e591287'),
    ('public.fn_ca_promo_integrity_release_notice()', '6b2322b4682fc6c46e50afe8fad7740a'),
    ('public.fn_ca_promo_notice_support_override(uuid)', '2fd3fb9204084f5e9318e51680153463')
  ) AS t(sig, expected) LOOP
    IF md5(pg_get_functiondef(r.sig::regprocedure)) IS DISTINCT FROM r.expected THEN
      RAISE EXCEPTION 'promo-plain-words-2-20261222: post-image drift on %', r.sig;
    END IF;
  END LOOP;
END $postimage$;

COMMIT;
