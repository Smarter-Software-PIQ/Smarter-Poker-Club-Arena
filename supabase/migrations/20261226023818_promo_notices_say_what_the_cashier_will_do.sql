-- PROMO NOTICES SAY WHAT THE CASHIER WILL DO, AND NO SIDE DOOR SKIPS THE 14 DAYS.
--
-- Found on December 25, 2026, going back through the whole promo system for Dan:
--
-- 1. "Can Be Cashed Out Now" was written from one rule, the 4x. The cashier has four
--    more (14 days since signup, the club minimum, the 15th, the winnings' own 2x). 29 of
--    the 33 unlock notices went to players under 14 days old. The words now ask the same
--    rules, in smarter_private.promo_cashout_next_words.
-- 2. The 14 days, the 10x limit and the 15th lived only on the cashout form. An agent
--    could move his free chips' worth from his player wallet to his own agent wallet, or
--    issue a ticket with them, and never meet those rules. One 4 day old account moved
--    42.28 and moved it back; nothing left. promo_side_door_guard sits on the ledger,
--    where every such move is written. Chips he bought, or brought from his own agent
--    wallet, are never held: of the real moves in 30 days it would have stopped that one.
-- 3. The dust closer looked for running tournaments by status in lower case; production
--    writes them in capitals, so it closed 21 promos whose chips were still in play. It
--    now reads where the chips are.
-- 4. An expiry warning went out for every promo by itself. One player has 107 that end on
--    one day: 321 warnings. It is now one warning a day for each player and club.
-- 5. The owner report counted a promo as unlocked by its size, not by what was freed.
-- 6. The 2x bar carried the 4x inside it. The summary now also says the 2x alone.
--
-- No chips move in this file.
--
-- @replaces-md5: public.fn_ca_promo_emit_notice(uuid,text,numeric,numeric,numeric)=04cd2331c7178ee6d245018483ed69f9
-- @replaces-md5: public.fn_ca_promo_notice_profit_unlocked(uuid,timestamptz)=1ad642151cd636d7782a27925c05ec5b
-- @replaces-md5: public.fn_ca_promo_plinko_notice(uuid,text)=667c16a91a9f74108787ad1d131f271d
-- @replaces-md5: public.fn_ca_promo_play_through_on_exit()=1c3fc7c305cd5e64271c30c0f0ee8486
-- @replaces-md5: public.fn_ca_promo_close_busted_dust_grants(integer)=d3d3414e32d2f77069b90fd833ddd2cb
-- @replaces-md5: public.fn_ca_promo_roi_summary(text,uuid,integer)=04ba3479e332cba4f0336f4ff814b31b
-- @replaces-md5: public.fn_ca_promo_profit_summary(uuid,uuid)=004fdded26ad0225214d995e44ae5eaa
-- @replaces-md5: public.fn_ca_promo_send_expiry_reminders(integer)=979be777e710b2b5a7774603c1f204c8
-- @replaces-md5: smarter_private.promo_rule_words(text,uuid,uuid,uuid[],text,numeric,numeric)=3cfb6a834d40a44c6e2a52d372bae054
-- @live-proof: to_regprocedure('smarter_private.promo_side_door_guard(uuid)') IS NOT NULL AND position('promo_side_door_guard' in pg_get_functiondef('public.fn_ca_promo_play_through_on_exit()'::regprocedure)) > 0 AND position('ONE_WARNING_A_DAY_20261226' in pg_get_functiondef('public.fn_ca_promo_send_expiry_reminders(integer)'::regprocedure)) > 0

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

-- The day this player's cashouts open, while it is still ahead.
CREATE FUNCTION smarter_private.promo_cashouts_open_words(p_user uuid)
 RETURNS text
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
  SELECT COALESCE((
    SELECT ' Cashouts Open For You On ' || trim(to_char(o.at AT TIME ZONE 'America/Chicago', 'FMMonth FMDD')) || '.'
      FROM public.profiles p
      CROSS JOIN LATERAL (SELECT p.created_at + make_interval(days => COALESCE(
             (SELECT s.promo_only_min_account_age_days FROM public.ca_promo_only_policy s WHERE s.id), 14)) AS at) o
     WHERE p.id = p_user AND o.at > clock_timestamp()), '');
$function$;

-- What the cashier would answer this player next, in the order it checks.
CREATE FUNCTION smarter_private.promo_cashout_next_words(p_club uuid, p_user uuid)
 RETURNS text
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_wait text := smarter_private.promo_cashouts_open_words(p_user);
  v_min numeric := public.fn_club_effective_min_cashout(p_club);
BEGIN
  IF v_wait <> '' THEN RETURN v_wait; END IF;
  IF COALESCE((SELECT m.chip_balance FROM public.club_members m
                WHERE m.club_id = p_club AND m.user_id = p_user), 0)
     - public.fn_ca_promo_restricted_at(p_club, p_user, 'player_wallet', p_user) < COALESCE(v_min, 0) THEN
    RETURN ' You Can Ask For A Cashout Once ' || trim_scale(v_min)::text || ' Chips Are Free To Cash Out.';
  END IF;
  IF public.fn_ca_is_promo_only_player(p_club, p_user) THEN
    RETURN ' Ask For Your Cashout In The Cashier. It Is Paid From '
      || trim(to_char(public.fn_ca_promo_payout_opens_at(clock_timestamp()) AT TIME ZONE 'America/Chicago', 'FMMonth FMDD')) || '.';
  END IF;
  RETURN ' You Can Ask For Your Cashout Now.';
END
$function$;

-- SIDE_DOORS_20261226: the cashout form is not the only way chips leave a player wallet
-- for good. A move to his own agent wallet, a ticket or a transfer meets the same wait.
-- What he bought, or brought over from his own agent wallet, he may always take back.
CREATE FUNCTION smarter_private.promo_side_door_guard(p_ledger uuid)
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
BEGIN
  SELECT * INTO STRICT l FROM public.chip_ledger WHERE id = p_ledger;
  IF l.from_type <> 'player_wallet' OR NOT (
       (l.to_type = 'agent_wallet' AND l.to_entity_id = l.from_entity_id)
       OR (l.to_type = 'escrow' AND l.category = 'ticket_issue')
       OR (l.to_type = 'player_wallet' AND l.category = 'transfer' AND l.to_entity_id IS DISTINCT FROM l.from_entity_id)) THEN
    RETURN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.ca_promo_play_through_grants g
                  WHERE g.club_id = l.club_id AND g.user_id = l.from_entity_id) THEN
    RETURN;
  END IF;
  v_wait := smarter_private.promo_cashouts_open_words(l.from_entity_id);
  IF v_wait = '' AND NOT public.fn_ca_is_promo_only_player(l.club_id, l.from_entity_id) THEN RETURN; END IF;

  SELECT COALESCE(sum(o.amount), 0) INTO v_taken FROM public.chip_ledger o
   WHERE o.club_id = l.club_id AND o.from_entity_id = l.from_entity_id AND o.from_type = 'player_wallet'
     AND COALESCE(o.status, 'posted') = 'posted'
     AND ((o.to_type = 'agent_wallet' AND o.to_entity_id = o.from_entity_id)
       OR (o.to_type = 'escrow' AND o.category = 'ticket_issue')
       OR (o.to_type = 'player_wallet' AND o.category = 'transfer' AND o.to_entity_id IS DISTINCT FROM o.from_entity_id));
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

CREATE OR REPLACE FUNCTION smarter_private.promo_rule_words(p_milestone text, p_club uuid, p_user uuid, p_grants uuid[], p_from text, p_chips numeric, p_fees numeric)
RETURNS text LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $fn$
DECLARE
  v_x numeric := smarter_private.promo_winnings_play_through();
  v_held numeric;
  v_others boolean;
BEGIN
  IF p_milestone = 'received' THEN
    -- Another lot still open, or paid off with its winnings still held, is on the same bill.
    SELECT EXISTS (SELECT 1 FROM public.ca_promo_play_through_grants g
      WHERE g.club_id = p_club AND g.user_id = p_user AND NOT g.id = ANY (p_grants)
        AND (g.closed_at IS NULL OR EXISTS (SELECT 1 FROM public.ca_promo_profit_custody c JOIN public.ca_promo_profit_gates w ON w.grant_id = c.grant_id
               WHERE c.grant_id = g.id AND c.amount > 0 AND w.unlocked_at IS NULL
                 AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = g.id)))) INTO v_others;
    RETURN 'You Got ' || trim_scale(p_chips)::text || ' Free Chips' || COALESCE(' From ' || p_from, '') || '.'
      -- WHOLE_4X_WORDS_20261225: the whole 4x, then the 2x. Nothing in between.
      || ' Play With All Of Them Right Away.'
      || ' Pay ' || trim_scale(p_fees)::text || ' In Fees'
      || CASE WHEN v_others THEN ', On Top Of What You Still Owe On Your Other Promo Chips,' ELSE '' END
      || ' To Cash Them All Out, Then ' || trim_scale(v_x)::text || 'x In Fees On What You Win With Them.'
      || smarter_private.promo_cashouts_open_words(p_user);
  END IF;
  -- The winnings the check holds: every locked lot in this club, wherever the chips are now.
  SELECT COALESCE(sum(c.amount), 0) INTO v_held FROM public.ca_promo_profit_custody c JOIN public.ca_promo_profit_gates w ON w.grant_id = c.grant_id
   WHERE c.club_id = p_club AND c.user_id = p_user AND c.amount > 0 AND w.unlocked_at IS NULL
     AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = c.grant_id);
  IF p_milestone = 'unlocked' THEN
    -- CASHIER_WORDS_20261226: the fees are paid; what comes next is the cashier's answer.
    RETURN 'You Paid The Fees On ' || trim_scale(p_chips)::text || ' Free Chips' || COALESCE(' From ' || p_from, '') || '.'
      || CASE WHEN v_held > 0 THEN ' The ' || trim_scale(v_held)::text || ' You Won With Your Promo Chips Can Be Cashed Out After ' || trim_scale(v_x)::text
           || 'x That In Fees, ' || trim_scale(round(v_held * v_x, 2))::text || ' In All.' ELSE '' END
      || smarter_private.promo_cashout_next_words(p_club, p_user);
  END IF;
  RETURN 'Pay ' || trim_scale(p_fees)::text || ' More In Fees To Cash Out Your Free Chips'
    || CASE WHEN v_held > 0 THEN ', Then ' || trim_scale(round(v_held * v_x, 2))::text || ' To Cash Out The ' || trim_scale(v_held)::text || ' You Won With Them' ELSE '' END || '.';
END
$fn$;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_emit_notice(p_grant uuid, p_milestone text, p_principal numeric, p_progress numeric, p_target numeric)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE g public.ca_promo_play_through_grants%ROWTYPE;n uuid:=gen_random_uuid();title text;body text;v_from text:=NULLIF(current_setting('app.promo_campaign_title',true),'');
BEGIN
 -- PROMO_HARDENING_20261221 / PROMO_PLAIN_WORDS_20261222
 SELECT * INTO STRICT g FROM public.ca_promo_play_through_grants WHERE id=p_grant;
 -- Orphan grant history and AI Horse accounts preserve the accounting milestone
 -- without writing unread rows into public.notifications.
 IF NOT EXISTS(
   SELECT 1 FROM public.profiles p
    WHERE p.id=g.user_id
      AND COALESCE((to_jsonb(p)->>'is_horse')::boolean, false)=false
 ) THEN n:=NULL; END IF;
 IF p_milestone='received' THEN
  title:='Promo Chips Received';
  -- A promo engine claim names its campaign here, so the player gets one notice
  -- for it: promo_campaign_pay sets the title for its own transfer and reads
  -- app.promo_campaign_told back to know that this one was sent.
  body:=smarter_private.promo_rule_words('received',g.club_id,g.user_id,ARRAY[g.id],v_from,p_principal,p_target);
 ELSIF p_milestone='unlocked' THEN
  IF g.closed_at IS NULL OR g.close_reason<>'met' THEN RAISE EXCEPTION 'promo_unlock_notice_requires_completed_grant'; END IF;
  title:='The Fees On Your Free Chips Are Paid';
  body:=smarter_private.promo_rule_words('unlocked',g.club_id,g.user_id,ARRAY[g.id],NULL,p_principal,NULL);
 ELSE
  IF p_milestone NOT IN('half','near') OR g.closed_at IS NOT NULL THEN RETURN false; END IF;
  -- Optional progress snapshots never wait across original money owners.
  -- A busy snapshot is observed by a later actual fee, without a repair task.
  IF NOT pg_try_advisory_xact_lock(hashtextextended('ca-promo-progress-notice:'||p_grant::text,0)) THEN RETURN false; END IF;
  -- A jump to ninety gets one useful push, and a later refund cannot create
  -- an out-of-order fifty-percent message after the near-completion receipt.
  IF p_milestone='half' AND EXISTS(SELECT 1 FROM public.ca_promo_notice_milestones WHERE grant_id=p_grant AND milestone='near') THEN RETURN false; END IF;
  title:=CASE p_milestone WHEN 'near' THEN 'Almost There: Cash Out Your Free Chips' ELSE 'Halfway There: Cash Out Your Free Chips' END;
  -- p_target less p_progress is what the whole bill still lacks, whichever lot this is.
  body:=smarter_private.promo_rule_words(p_milestone,g.club_id,g.user_id,ARRAY[g.id],NULL,p_principal,GREATEST(p_target-p_progress,0));
 END IF;
 INSERT INTO public.ca_promo_notice_milestones(grant_id,milestone,notification_id,principal_amount,fee_progress,fee_target)
 VALUES(g.id,p_milestone,n,p_principal,p_progress,p_target) ON CONFLICT(grant_id,milestone) DO NOTHING;
 IF NOT FOUND OR n IS NULL THEN RETURN false; END IF;
 INSERT INTO public.notifications(id,user_id,type,title,message,link,action_url,data)
 VALUES(n,g.user_id,'promo_play_through',title,body,'/hub/club-arena/wallet?club='||g.club_id::text,'/hub/club-arena/wallet?club='||g.club_id::text,
  jsonb_build_object('club_id',g.club_id,'grant_id',g.id,'milestone',p_milestone,'principal',p_principal,
   'fee_progress',p_progress,'fee_target',p_target));
 IF p_milestone='received' AND v_from IS NOT NULL THEN PERFORM set_config('app.promo_campaign_told','1',true); END IF;
 RETURN true;
END $function$;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_notice_profit_unlocked(p_grant uuid, p_unlocked_at timestamp with time zone)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  -- PROMO_P2_20261221 / PROMO_PLAIN_WORDS_20261222
  g            public.ca_promo_play_through_grants%ROWTYPE;
  actual_at    timestamptz;
  n            uuid := gen_random_uuid();
  profit       numeric;
  holder_clubs jsonb;
  notice_club  uuid;
  target       numeric;
BEGIN
  IF p_grant IS NULL OR p_unlocked_at IS NULL OR NOT isfinite(p_unlocked_at) THEN
    RAISE EXCEPTION 'original_profit_earned_transition_required' USING ERRCODE = '22023';
  END IF;
  EXECUTE 'SELECT unlocked_at FROM public.ca_promo_profit_gates WHERE grant_id=$1'
    INTO actual_at USING p_grant;
  IF actual_at IS DISTINCT FROM p_unlocked_at THEN
    RAISE EXCEPTION 'original_profit_earned_transition_required' USING ERRCODE = '23514';
  END IF;
  SELECT * INTO STRICT g FROM public.ca_promo_play_through_grants WHERE id = p_grant;
  EXECUTE 'SELECT COALESCE(sum(amount),0),COALESCE(jsonb_agg(DISTINCT club_id),''[]''::jsonb),
 COALESCE(min(club_id::text) FILTER(WHERE kind IN(''player_wallet'',''agent_wallet'')),min(club_id::text))::uuid
 FROM public.ca_promo_profit_custody WHERE grant_id=$1 AND user_id=$2 AND amount>0'
    INTO profit, holder_clubs, notice_club USING p_grant, g.user_id;
  notice_club := COALESCE(notice_club, g.club_id);
  target := g.amount * 2;
  -- Skip inserting unread notifications for AI Horse accounts while still
  -- recording the authoritative profit_unlocked milestone row.
  IF NOT EXISTS (
    SELECT 1 FROM public.profiles p
     WHERE p.id = g.user_id
       AND COALESCE((to_jsonb(p)->>'is_horse')::boolean, false) = false
  ) THEN
    n := NULL;
  END IF;
  -- This is not released original principal and never enters its digest total.
  INSERT INTO public.ca_promo_notice_milestones (
    grant_id, milestone, notification_id, principal_amount, fee_progress, fee_target
  ) VALUES (
    g.id, 'profit_unlocked', n, 0, target, target
  ) ON CONFLICT (grant_id, milestone) DO NOTHING;
  IF NOT FOUND OR n IS NULL THEN
    RETURN false;
  END IF;
  INSERT INTO public.notifications (id, user_id, type, title, message, link, action_url, data)
  VALUES (
    n, g.user_id, 'promo_play_through', 'The Fees On Your Promo Winnings Are Paid',
    -- What was paid is one bill for every promo lot, so no single lot's number is it.
    CASE WHEN profit > 0 THEN 'You Paid The Fees On The ' || trim_scale(profit)::text || ' You Won With Your Promo Chips.'
         ELSE 'You Paid The Fees On Your Promo Chips And On What You Win With Them.' END
      || smarter_private.promo_cashout_next_words(notice_club, g.user_id) || ' Chips Held For Review Stay Held.',
    '/hub/club-arena/wallet?club=' || notice_club::text,
    '/hub/club-arena/wallet?club=' || notice_club::text,
    jsonb_build_object(
      'club_id', notice_club,
      'source_club_id', g.club_id,
      'holder_club_ids', holder_clubs,
      'grant_id', g.id,
      'milestone', 'profit_unlocked',
      'profit_amount', profit,
      'fee_target', target,
      'earned_at', p_unlocked_at
    )
  );
  RETURN true;
END $function$;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_plinko_notice(p_award uuid,p_milestone text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE s public.wheel_plinko_sessions%ROWTYPE;amount numeric;fees numeric;title text;body text;link text;
BEGIN
 IF p_award IS NULL OR p_milestone IS NULL OR p_milestone NOT IN('received','unlocked') THEN
  RAISE EXCEPTION 'plinko_notice_needs_a_game_and_a_milestone' USING ERRCODE='22023'; END IF;
 SELECT * INTO s FROM public.wheel_plinko_sessions WHERE award_id=p_award;
 -- The end of the game is the only moment that speaks for all of its balls.
 IF NOT FOUND OR NOT s.complete THEN RETURN false; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.profiles p WHERE p.id=s.user_id
   AND COALESCE((to_jsonb(p)->>'is_horse')::boolean,false)=false) THEN RETURN false; END IF;
 IF EXISTS(SELECT 1 FROM public.notifications n WHERE n.user_id=s.user_id AND n.type='promo_play_through'
   AND n.data->>'plinko_award_id'=p_award::text AND n.data->>'milestone'=p_milestone) THEN RETURN false; END IF;
 IF p_milestone='received' THEN
  -- SMALL_BALLS_20261224: balls under one chip share the day's promo, so the game adds up its own balls.
  SELECT COALESCE(sum(l.amount),0),COALESCE(sum(l.amount),0)*(SELECT multiplier FROM public.ca_promo_play_through_settings WHERE id)
   INTO amount,fees FROM generate_series(1,100) n
   JOIN public.chip_ledger l ON l.idempotency_key='plinko-drop:'||p_award::text||':'||n::text;
 ELSE
  IF EXISTS(SELECT 1 FROM public.fn_ca_promo_plinko_grants(p_award) g WHERE g.closed_at IS NULL) THEN RETURN false; END IF;
  SELECT COALESCE(sum(m.principal_amount),0),COALESCE(sum(m.fee_target),0) INTO amount,fees
   FROM public.fn_ca_promo_plinko_grants(p_award) g
   JOIN public.ca_promo_notice_milestones m ON m.grant_id=g.id AND m.milestone='unlocked' AND m.notification_id IS NULL;
 END IF;
 IF amount<=0 THEN RETURN false; END IF;
 IF p_milestone='received' THEN
  title:='Promo Chips Received';
  body:=smarter_private.promo_rule_words('received',s.club_id,s.user_id,ARRAY(SELECT g.id FROM public.fn_ca_promo_plinko_grants(p_award) g
   -- The day's promo is this game's own only while nothing else is in it.
   UNION SELECT d.grant_id FROM generate_series(1,100) n
    JOIN public.chip_ledger l ON l.idempotency_key='plinko-drop:'||p_award::text||':'||n::text
    JOIN public.ca_promo_daily_prizes d ON d.ledger_id=l.id
    JOIN public.ca_promo_play_through_grants t ON t.id=d.grant_id GROUP BY d.grant_id,t.amount
    HAVING sum(d.amount)=t.amount),'Plinko',amount,fees);
 ELSE
  title:='The Fees On Your Free Chips Are Paid';
  body:=smarter_private.promo_rule_words('unlocked',s.club_id,s.user_id,NULL,'Plinko',amount,NULL);
 END IF;
 link:='/hub/club-arena/wallet?club='||s.club_id::text;
 INSERT INTO public.notifications(user_id,type,title,message,link,action_url,data)
 VALUES(s.user_id,'promo_play_through',title,body,link,link,
  jsonb_build_object('club_id',s.club_id,'plinko_award_id',p_award,'milestone',p_milestone,'principal',amount,
   'fee_progress',CASE WHEN p_milestone='unlocked' THEN fees ELSE 0 END,'fee_target',fees));
 RETURN true;
END $function$;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_play_through_on_exit()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  source record;
  locked numeric;
  balance numeric;
  s jsonb;
BEGIN
  PERFORM set_config('app.ca_promo_fee_state', 'live', true);

  IF EXISTS (
    SELECT 1 FROM public.ca_promo_profit_custody c
    JOIN public.ca_promo_profit_gates w ON w.grant_id = c.grant_id AND w.unlocked_at IS NULL
    WHERE c.club_id = NEW.club_id AND c.user_id = NEW.from_entity_id
      AND c.kind = NEW.from_type AND c.entity_id = NEW.from_entity_id AND c.amount > 0
      AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = c.grant_id)
  ) THEN
    PERFORM public.fn_ca_promo_profit_prelock_source(NEW.club_id, NEW.from_entity_id, NEW.from_type, NEW.from_entity_id);
    FOR source IN
      SELECT DISTINCT g.club_id, g.user_id FROM public.ca_promo_profit_custody c
      JOIN public.ca_promo_profit_gates w ON w.grant_id = c.grant_id AND w.unlocked_at IS NULL
      JOIN public.ca_promo_play_through_grants g ON g.id = c.grant_id
      WHERE c.club_id = NEW.club_id AND c.user_id = NEW.from_entity_id
        AND c.kind = NEW.from_type AND c.entity_id = NEW.from_entity_id AND c.amount > 0
        AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = c.grant_id)
      ORDER BY g.club_id, g.user_id
    LOOP
      PERFORM public.fn_ca_promo_profit_settle(source.club_id, source.user_id);
    END LOOP;
  END IF;

  PERFORM public.fn_ca_promo_integrity_guard_exit(NEW.id);

  IF EXISTS (
    SELECT 1 FROM public.ca_promo_play_through_grants
     WHERE club_id = NEW.club_id AND user_id = NEW.from_entity_id AND closed_at IS NULL
  ) THEN
    PERFORM public.fn_ca_promo_play_through_settle(NEW.club_id, NEW.from_entity_id);
  END IF;

  PERFORM public.fn_ca_promo_profit_guard_exit(NEW.id);
  -- SIDE_DOORS_20261226
  PERFORM smarter_private.promo_side_door_guard(NEW.id);

  IF NOT EXISTS (
    SELECT 1 FROM public.ca_promo_play_through_grants
     WHERE club_id = NEW.club_id AND user_id = NEW.from_entity_id AND closed_at IS NULL
  ) THEN
    RETURN NULL;
  END IF;

  locked := public.fn_ca_promo_locked_at(NEW.club_id, NEW.from_entity_id, NEW.from_type, NEW.from_entity_id);
  IF locked <= 0 THEN RETURN NULL; END IF;

  IF NEW.from_type = 'agent_wallet' THEN
    SELECT agent_wallet_balance INTO balance FROM public.agents WHERE club_id = NEW.club_id AND user_id = NEW.from_entity_id;
  ELSE
    SELECT chip_balance INTO balance FROM public.club_members WHERE club_id = NEW.club_id AND user_id = NEW.from_entity_id;
  END IF;

  IF COALESCE(balance, 0) >= locked THEN RETURN NULL; END IF;

  IF NEW.to_type IN ('club_treasury', 'union_wallet')
     OR (NEW.to_type = 'promo_wallet' AND (NEW.category = 'reversal' OR (NEW.category = 'club_bank_claim' AND NEW.to_entity_id = NEW.club_id))) THEN
    PERFORM public.fn_ca_promo_move_custody(
      NEW.club_id, NEW.from_entity_id, NEW.from_type, NEW.from_entity_id,
      NULL, NULL, locked - GREATEST(COALESCE(balance, 0), 0), 'returned'
    );
  ELSE
    s := public.fn_ca_promo_play_through_summary(NEW.club_id, NEW.from_entity_id);
    RAISE EXCEPTION 'Promo Play Through: % Promo Chips Stay Locked Until % More Chips In Fees Are Paid.',
      trim(to_char(locked, 'FM999999999990.00')),
      trim(to_char((s ->> 'fee_remaining')::numeric, 'FM999999999990.00'))
      USING ERRCODE = 'P0001', HINT = 'promo_play_through_locked';
  END IF;
  RETURN NULL;
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_close_busted_dust_grants(p_limit integer DEFAULT 100)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  -- PROMO_P2_20261221
  v_limit  integer := GREATEST(1, LEAST(COALESCE(p_limit, 100), 100));
  v_closed integer := 0;
  r        record;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'service_role_required' USING ERRCODE = '42501';
  END IF;
  IF public.fn_platform_frozen() THEN
    RETURN 0;
  END IF;

  FOR r IN
    SELECT g.id, g.club_id, g.user_id
      FROM public.ca_promo_play_through_grants g
      JOIN public.club_members cm
        ON cm.club_id = g.club_id AND cm.user_id = g.user_id
     WHERE g.closed_at IS NULL
       AND g.remaining > 0
       AND g.granted_at <= clock_timestamp() - interval '1 hour'
       AND COALESCE(cm.chip_balance, 0) <= 0.01
       AND NOT EXISTS (
         SELECT 1 FROM public.table_seats ts
          WHERE ts.user_id = g.user_id
            AND ts.left_at IS NULL
            AND COALESCE(ts.stack, 0) > 0
       )
       AND NOT EXISTS (
         SELECT 1 FROM public.cashout_requests cr
          WHERE cr.club_id = g.club_id
            AND cr.player_id = g.user_id
            AND cr.status = 'pending'
       )
       -- CHIPS_IN_PLAY_20261226: the chips say where they are. Whatever sits outside his
       -- wallet, in a tournament, at a table or with an agent, is not gone.
       AND NOT EXISTS (
         SELECT 1 FROM public.ca_promo_principal_custody c
          WHERE c.grant_id = g.id
            AND c.amount > 0
            AND c.kind <> 'player_wallet'
       )
     ORDER BY g.granted_at ASC, g.id ASC
     LIMIT v_limit
  LOOP
    CONTINUE WHEN NOT pg_try_advisory_xact_lock(
      hashtextextended('ca_promo_play_through:' || r.club_id::text || ':' || r.user_id::text, 0)
    );
    BEGIN
      PERFORM 1
        FROM public.ca_promo_play_through_grants g
       WHERE g.id = r.id AND g.closed_at IS NULL
       FOR UPDATE NOWAIT;
      IF NOT FOUND THEN
        CONTINUE;
      END IF;
      -- Re-verify wallet balance under lock before closing as spent.
      IF EXISTS (
        SELECT 1 FROM public.club_members cm
         WHERE cm.club_id = r.club_id AND cm.user_id = r.user_id
           AND COALESCE(cm.chip_balance, 0) > 0.01
      ) OR EXISTS (
        SELECT 1 FROM public.ca_promo_principal_custody c
         WHERE c.grant_id = r.id AND c.amount > 0 AND c.kind <> 'player_wallet'
      ) THEN
        CONTINUE;
      END IF;

      UPDATE public.ca_promo_principal_custody
         SET amount = 0
       WHERE grant_id = r.id
         AND amount <> 0;

      UPDATE public.ca_promo_play_through_grants
         SET remaining    = 0,
             closed_at    = clock_timestamp(),
             close_reason = 'spent',
             close_note   = 'Zero-wallet busted dust grant reconciled automatically (PROMO_P2_20261221)'
       WHERE id = r.id
         AND closed_at IS NULL;

      IF FOUND THEN
        v_closed := v_closed + 1;
      END IF;
    EXCEPTION WHEN lock_not_available THEN
      CONTINUE;
    END;
  END LOOP;

  RETURN v_closed;
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_send_expiry_reminders(p_limit integer DEFAULT 100)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  -- PROMO_EXPIRY_48H_PUSH_20261225 / PROMO_HARDENING_20261221 / PROMO_PLAIN_WORDS_20261222
  -- ONE_WARNING_A_DAY_20261226: one warning a day for a player in a club, for everything
  -- that ends in that time and in the day after it. Plinko balls need no rule of their own.
  v_now      timestamptz := clock_timestamp();
  v_sent     integer := 0;
  v_limit    integer := LEAST(GREATEST(COALESCE(p_limit, 100), 1), 100);
  v_id       uuid;
  v_grants   uuid[];
  v_amount   numeric;
  v_first    timestamptz;
  v_grant    uuid;
  v_target   numeric;
  v_span     interval;
  v_words    text;
  r          record;
BEGIN
  FOR r IN
    WITH open_now AS (
      SELECT g.id, g.club_id, g.user_id, g.expires_at,
             CASE WHEN g.expires_at <= v_now + interval '24 hours' THEN '24h'
                  WHEN g.expires_at <= v_now + interval '48 hours' THEN '48h' ELSE '7d' END AS kind
        FROM public.ca_promo_play_through_grants g
        JOIN public.profiles p ON p.id = g.user_id
       WHERE g.closed_at IS NULL AND g.remaining > 0
         AND g.expires_at > v_now AND g.expires_at <= v_now + interval '7 days'
         AND COALESCE((to_jsonb(p) ->> 'is_horse')::boolean, false) = false
    )
    SELECT o.club_id, o.user_id,
           (array_agg(o.kind ORDER BY o.expires_at))[1] AS kind
      FROM open_now o
     WHERE CASE WHEN o.kind = '48h'
                THEN NOT EXISTS (SELECT 1 FROM public.promo_notice_expiry_48h q WHERE q.grant_id = o.id)
                ELSE NOT EXISTS (SELECT 1 FROM public.ca_promo_expiry_reminders q
                                  WHERE q.grant_id = o.id AND q.window_kind = o.kind) END
     GROUP BY o.club_id, o.user_id
     ORDER BY min(o.expires_at), o.user_id
     LIMIT v_limit
  LOOP
    -- One run at a time for this player, and never two warnings inside 20 hours.
    CONTINUE WHEN NOT pg_try_advisory_xact_lock(hashtextextended('ca-promo-expiry:' || r.club_id || ':' || r.user_id, 0));
    CONTINUE WHEN EXISTS (
      SELECT 1 FROM public.ca_promo_play_through_grants g
       WHERE g.club_id = r.club_id AND g.user_id = r.user_id
         AND (EXISTS (SELECT 1 FROM public.ca_promo_expiry_reminders q WHERE q.grant_id = g.id
                        AND q.notification_id IS NOT NULL AND q.sent_at > v_now - interval '20 hours')
           OR EXISTS (SELECT 1 FROM public.promo_notice_expiry_48h q WHERE q.grant_id = g.id
                        AND q.notification_id IS NOT NULL AND q.sent_at > v_now - interval '20 hours')));
    v_span := CASE r.kind WHEN '24h' THEN interval '24 hours' WHEN '48h' THEN interval '48 hours' ELSE interval '7 days' END;
    SELECT array_agg(g.id ORDER BY g.expires_at, g.id), sum(g.remaining), min(g.expires_at),
           (array_agg(g.id ORDER BY g.expires_at, g.id))[1], sum(g.fee_target)
      INTO v_grants, v_amount, v_first, v_grant, v_target
      FROM public.ca_promo_play_through_grants g
     WHERE g.club_id = r.club_id AND g.user_id = r.user_id AND g.closed_at IS NULL AND g.remaining > 0
       AND g.expires_at > v_now AND g.expires_at <= v_now + v_span + interval '1 day';
    -- Under one chip is not worth a push. The wallet still shows it.
    CONTINUE WHEN COALESCE(v_amount, 0) < 1;

    v_id := gen_random_uuid();
    IF r.kind = '48h' THEN
      INSERT INTO public.promo_notice_expiry_48h (grant_id, notification_id)
      SELECT x.id, CASE WHEN x.id = v_grant THEN v_id END FROM unnest(v_grants) x(id)
      ON CONFLICT (grant_id) DO UPDATE SET notification_id = COALESCE(promo_notice_expiry_48h.notification_id, EXCLUDED.notification_id),
        sent_at = clock_timestamp();
    ELSE
      INSERT INTO public.ca_promo_expiry_reminders (grant_id, window_kind, notification_id)
      SELECT x.id, r.kind, CASE WHEN x.id = v_grant THEN v_id END FROM unnest(v_grants) x(id)
      ON CONFLICT (grant_id, window_kind) DO UPDATE SET notification_id = COALESCE(ca_promo_expiry_reminders.notification_id, EXCLUDED.notification_id),
        sent_at = clock_timestamp();
    END IF;

    v_words := CASE r.kind WHEN '24h' THEN '24 Hours' WHEN '48h' THEN '48 Hours' ELSE '7 Days' END;
    INSERT INTO public.notifications (id, user_id, type, title, message, link, action_url, data)
    VALUES (v_id, r.user_id, 'promo_play_through', 'Promo Chips Expiring Within ' || v_words,
      regexp_replace(trim(to_char(v_amount, 'FM999999999999990.00')), '\.00$', '')
        || CASE WHEN cardinality(v_grants) > 1 THEN ' Free Chips Start To Expire Within ' ELSE ' Free Chips Expire Within ' END
        || v_words || '. Finish Paying The Fees To Keep Them.',
      '/hub/club-arena/wallet?club=' || r.club_id::text, '/hub/club-arena/wallet?club=' || r.club_id::text,
      jsonb_build_object('club_id', r.club_id, 'grant_id', v_grant, 'grants', cardinality(v_grants),
        'milestone', 'expiry_' || r.kind, 'principal', v_amount, 'fee_target', v_target, 'expires_at', v_first));
    v_sent := v_sent + 1;
  END LOOP;
  RETURN v_sent;
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_roi_summary(p_scope_type text, p_scope_id uuid, p_days integer DEFAULT 30)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_days integer := LEAST(GREATEST(COALESCE(p_days, 30), 1), 365);
  v_since timestamptz := clock_timestamp() - make_interval(days => v_days);
  v_club_ids uuid[];
  v_buckets jsonb := '[]'::jsonb;
  v_total_granted numeric := 0;
  v_total_cashouts_approved numeric := 0;
  v_net_cashout_ratio numeric := 0;
  v_figures jsonb := '{}'::jsonb;
BEGIN
  -- PROMO_P2_OPERATOR_RISK_20261221
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_signed_in');
  END IF;
  IF p_scope_id IS NULL OR p_scope_type IS NULL OR p_scope_type NOT IN ('club', 'union') THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_scope');
  END IF;
  IF p_scope_type = 'club' AND NOT public.fn_ca_is_club_staff(p_scope_id, v_uid) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_authorized');
  END IF;
  IF p_scope_type = 'union' AND NOT public.fn_is_union_operator(p_scope_id, v_uid) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_authorized');
  END IF;

  IF p_scope_type = 'club' THEN
    SELECT array_agg(c.id) INTO v_club_ids FROM public.clubs c WHERE c.id = p_scope_id;
  ELSE
    SELECT array_agg(DISTINCT c.id)
      INTO v_club_ids
      FROM public.clubs c
     WHERE c.union_id = p_scope_id
        OR EXISTS (
          SELECT 1 FROM public.union_clubs uc
           WHERE uc.union_id = p_scope_id AND uc.club_id = c.id
        );
  END IF;

  IF v_club_ids IS NOT NULL AND cardinality(v_club_ids) > 0 THEN
    WITH all_buckets(bucket, sort_order) AS (
      VALUES
        ('freeroll', 1),
        ('leaderboard', 2),
        ('wheel_arcade', 3),
        ('promo_ticket', 4),
        ('club_union_promo', 5),
        ('agent_promo', 6)
    ),
    classified AS (
      SELECT
        CASE
          WHEN g.source_ref LIKE 'freeroll%' THEN 'freeroll'
          WHEN g.source_ref LIKE 'leaderboard%' THEN 'leaderboard'
          WHEN g.source_kind = 'wheel_prize' THEN 'wheel_arcade'
          WHEN g.source_kind IN ('promo_ticket_prize', 'promo_ticket_redeem') THEN 'promo_ticket'
          WHEN g.source_kind = 'agent_promo' THEN 'agent_promo'
          ELSE 'club_union_promo'
        END AS bucket,
        g.user_id,
        g.amount,
        g.remaining,
        g.multiplier,
        COALESCE((to_jsonb(g) ->> 'fee_target')::numeric, round(g.amount * g.multiplier, 4)) AS fee_target,
        g.closed_at,
        g.close_reason,
        -- WHAT_WAS_FREED_20261226: the receipts say how much. Promos older than the receipts count whole.
        CASE WHEN g.close_reason = 'override' THEN g.amount
             ELSE COALESCE((SELECT sum(u.chips) FROM public.ca_promo_unlock_receipts u
                             WHERE u.grant_id = g.id AND u.step <> 'winnings'),
                           CASE WHEN g.close_reason = 'met' THEN g.amount ELSE 0 END) END AS freed
        FROM public.ca_promo_play_through_grants g
        LEFT JOIN public.profiles p ON p.id = g.user_id
       WHERE g.club_id = ANY(v_club_ids)
         AND g.granted_at >= v_since
         AND COALESCE((to_jsonb(p) ->> 'is_horse')::boolean, false) = false
    ),
    agg AS (
      SELECT
        ab.bucket,
        ab.sort_order,
        round(COALESCE(sum(c.amount), 0), 2) AS granted,
        round(COALESCE(sum(c.remaining) FILTER (WHERE c.closed_at IS NULL), 0), 2) AS open_locked,
        round(COALESCE(sum(c.freed), 0), 2) AS unlocked,
        round(COALESCE(sum(c.amount) FILTER (WHERE c.close_reason IN ('expired', 'returned', 'left_club')), 0), 2) AS expired_reclaimed,
        round(COALESCE(sum(c.amount) FILTER (WHERE c.close_reason = 'spent'), 0), 2) AS spent,
        round(COALESCE(sum(c.fee_target), 0), 2) AS estimated_fee_target,
        count(DISTINCT c.user_id)::integer AS human_players
        FROM all_buckets ab
        LEFT JOIN classified c ON c.bucket = ab.bucket
       GROUP BY ab.bucket, ab.sort_order
    )
    SELECT
      COALESCE(jsonb_agg(
        jsonb_build_object(
          'bucket', a.bucket,
          'granted', a.granted,
          'open_locked', a.open_locked,
          'unlocked', a.unlocked,
          'expired_reclaimed', a.expired_reclaimed,
          'spent', a.spent,
          'estimated_fee_target', a.estimated_fee_target,
          'human_players', a.human_players
        ) ORDER BY a.sort_order
      ), '[]'::jsonb),
      round(COALESCE(sum(a.granted), 0), 2)
      INTO v_buckets, v_total_granted
      FROM agg a;

    SELECT round(COALESCE(sum(cr.amount), 0), 2)
      INTO v_total_cashouts_approved
      FROM public.cashout_requests cr
      LEFT JOIN public.profiles p ON p.id = cr.player_id
     WHERE cr.club_id = ANY(v_club_ids)
       AND cr.status = 'approved'
       AND COALESCE(cr.completed_at, cr.updated_at, cr.created_at) >= v_since
       AND COALESCE((to_jsonb(p) ->> 'is_horse')::boolean, false) = false;

    v_figures := public.fn_ca_promo_report_figures(v_club_ids, v_since);

    IF v_total_granted > 0 THEN
      v_net_cashout_ratio := round(v_total_cashouts_approved / v_total_granted, 4);
    ELSE
      v_net_cashout_ratio := 0;
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'contract', 'promo_roi_summary.v1',
    'scope_type', p_scope_type,
    'scope_id', p_scope_id,
    'days', v_days,
    'buckets', v_buckets,
    'total_granted', v_total_granted,
    'total_cashouts_approved', v_total_cashouts_approved,
    'net_cashout_ratio', v_net_cashout_ratio
  ) || v_figures;
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_profit_summary(p_club uuid, p_user uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_raw_held numeric := 0;
  v_pool_fees numeric := 0;
  v_principal_target numeric := 0;
  v_excess numeric := 0;
  v_allowance numeric := 0;
  held numeric := 0;
  target numeric := 0;
  progress numeric := 0;
  agent_balance numeric := 0;
  wallet_held numeric := 0;
  agent_held numeric := 0;
  override_available boolean := false;
BEGIN
  SELECT COALESCE(sum(c.amount), 0) INTO v_raw_held
    FROM public.ca_promo_profit_custody c
    JOIN public.ca_promo_profit_gates w ON w.grant_id = c.grant_id
   WHERE c.club_id = p_club
     AND c.user_id = p_user
     AND w.unlocked_at IS NULL
     AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = c.grant_id);

  SELECT COALESCE(max(s.fees), 0),
         COALESCE(max(s.consumed_prefix), 0)
    INTO v_pool_fees, v_principal_target
    FROM public.fn_ca_promo_shared_fee_state(p_club, p_user) s
   WHERE s.consumed_prefix > 0;

  IF v_raw_held > 0 THEN
    target := round(v_principal_target + v_raw_held * 2, 2);
    progress := LEAST(v_pool_fees, target);
    held := CASE WHEN v_pool_fees >= target THEN 0 ELSE v_raw_held END;
  ELSE
    target := 0;
    progress := 0;
    held := 0;
  END IF;

  override_available := (
    EXISTS (
      SELECT 1
        FROM public.ca_promo_play_through_grants original
       WHERE original.club_id = p_club
         AND original.user_id = p_user
         AND original.closed_at IS NULL
         AND original.remaining > 0
    )
    OR EXISTS (
      SELECT 1
        FROM public.ca_promo_play_through_grants original
        JOIN public.ca_promo_profit_gates w ON w.grant_id = original.id
       WHERE original.club_id = p_club
         AND original.user_id = p_user
         AND w.unlocked_at IS NULL
         AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = original.id)
         AND EXISTS (SELECT 1 FROM public.ca_promo_profit_custody c WHERE c.grant_id = original.id AND c.amount > 0)
    )
  );

  SELECT COALESCE(a.agent_wallet_balance, 0) INTO agent_balance
    FROM public.agents a
   WHERE a.club_id = p_club AND a.user_id = p_user;

  wallet_held := public.fn_ca_promo_profit_locked_at(p_club, p_user, 'player_wallet', p_user);
  agent_held := public.fn_ca_promo_profit_locked_at(p_club, p_user, 'agent_wallet', p_user);
  held := GREATEST(held, wallet_held + agent_held);

  RETURN jsonb_build_object(
    'wallet_profit_locked', wallet_held,
    'agent_profit_locked', agent_held,
    'profit_locked', held,
    'profit_fee_target', target,
    'profit_fee_progress', progress,
    'profit_fee_remaining', GREATEST(target - progress, 0),
    -- WINNINGS_OWN_BAR_20261226: the 2x part alone. It starts once the 4x is paid.
    'winnings_fee_target', CASE WHEN target > 0 THEN round(v_raw_held * 2, 2) ELSE 0 END,
    'winnings_fee_progress', CASE WHEN target > 0
      THEN LEAST(GREATEST(v_pool_fees - v_principal_target, 0), round(v_raw_held * 2, 2)) ELSE 0 END,
    'winnings_fee_remaining', CASE WHEN target > 0
      THEN GREATEST(round(v_raw_held * 2, 2) - GREATEST(v_pool_fees - v_principal_target, 0), 0) ELSE 0 END,
    'profit_percent', CASE
      WHEN held <= 0 THEN 100
      WHEN target <= 0 THEN 0
      ELSE LEAST(99.99, round(100 * progress / target, 2))
    END,
    'integrity_review_available', EXISTS (
      SELECT 1
        FROM public.ca_promo_integrity_cases k
       WHERE (
         (k.club_id = p_club AND k.recipient_id = p_user)
         OR EXISTS (
           SELECT 1
             FROM public.ca_promo_integrity_custody c
            WHERE c.case_id = k.id
              AND c.club_id = p_club
              AND c.user_id = p_user
              AND c.amount > 0
         )
       )
       AND NOT EXISTS (SELECT 1 FROM public.ca_promo_integrity_releases r WHERE r.case_id = k.id)
    ),
    'override_available', COALESCE(override_available, false),
    'agent_wallet', agent_balance,
    'agent_cashable', CASE
      WHEN agent_balance IS NULL THEN NULL
      ELSE GREATEST(agent_balance - public.fn_ca_promo_restricted_at(p_club, p_user, 'agent_wallet', p_user), 0)
    END
  );
END;
$function$;

REVOKE ALL ON FUNCTION smarter_private.promo_cashouts_open_words(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.promo_cashout_next_words(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.promo_side_door_guard(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.promo_rule_words(text, uuid, uuid, uuid[], text, numeric, numeric) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_ca_promo_emit_notice(uuid, text, numeric, numeric, numeric) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_ca_promo_notice_profit_unlocked(uuid, timestamptz) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_ca_promo_plinko_notice(uuid, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_ca_promo_send_expiry_reminders(integer) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_ca_promo_play_through_on_exit() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_ca_promo_close_busted_dust_grants(integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_ca_promo_profit_summary(uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_ca_promo_roi_summary(text, uuid, integer) FROM PUBLIC, anon;

-- @probe-exempt: public.fn_ca_promo_emit_notice writes real notices; tests/promo-notices-match-the-cashier.law.test.ts plays it
-- @probe-exempt: public.fn_ca_promo_notice_profit_unlocked tests/promo-notices-match-the-cashier.law.test.ts
-- @probe-exempt: public.fn_ca_promo_plinko_notice tests/promo-unlock-rules.law.test.ts
-- @probe-exempt: public.fn_ca_promo_play_through_on_exit is a ledger trigger; tests/promo-notices-match-the-cashier.law.test.ts plays it
-- @probe-exempt: public.fn_ca_promo_close_busted_dust_grants closes real promos; tests/promo-notices-match-the-cashier.law.test.ts plays it
-- @probe-exempt: public.fn_ca_promo_send_expiry_reminders writes real notices; tests/promo-notices-match-the-cashier.law.test.ts plays it
-- @probe-exempt: public.fn_ca_promo_roi_summary tests/promo-notices-match-the-cashier.law.test.ts
-- @probe-exempt: smarter_private.promo_rule_words tests/promo-notices-state-the-rule-the-cash-out-enforces.law.test.ts
-- @probe-exempt: smarter_private.promo_side_door_guard tests/promo-notices-match-the-cashier.law.test.ts
-- @probe-for: public.fn_ca_promo_profit_summary
-- @probe-for: smarter_private.promo_cashout_next_words
-- @probe-for: smarter_private.promo_cashouts_open_words
DO $probe$
DECLARE r record;
BEGIN
  SELECT g.club_id, g.user_id INTO r FROM public.ca_promo_play_through_grants g WHERE g.closed_at IS NULL LIMIT 1;
  IF FOUND THEN
    PERFORM public.fn_ca_promo_profit_summary(r.club_id, r.user_id);
    PERFORM smarter_private.promo_cashout_next_words(r.club_id, r.user_id);
    PERFORM smarter_private.promo_cashouts_open_words(r.user_id);
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
