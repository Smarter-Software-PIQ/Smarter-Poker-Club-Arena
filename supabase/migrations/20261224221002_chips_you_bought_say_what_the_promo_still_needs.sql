-- A player who bought 20 while 150 of promo was locked was told nothing: no notice
-- exists for bought chips. He is now told they are his, go first, and what the
-- promo still needs. The promo notice says the quarter rule. The lobby also learns
-- that a player is out of chips when he has no diamonds, so the deposit bonus can
-- be offered: it only knew with 25 diamonds or more.
-- @replaces-md5: public.fn_ca_promo_custody_on_ledger()=ca42fc356790149c0d08cf59cbeac86e
-- @replaces-md5: public.fn_ca_promo_emit_notice(uuid,text,numeric,numeric,numeric)=a8c2eefb66cc60c17ac4542845f76ec4
-- @replaces-md5: public.fn_diamond_games_entry(uuid)=e9795b1be9aea1589d48c124862e8ab2
-- @live-proof: position('DEPOSIT_NOTICE_20261224' in pg_get_functiondef('public.fn_ca_promo_custody_on_ledger()'::regprocedure)) > 0 AND position('OUT_OF_CHIPS_20261224' in pg_get_functiondef('public.fn_diamond_games_entry(uuid)'::regprocedure)) > 0
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

-- A player who buys chips while a promo is locked is told, once, that the
-- bought chips are his and go first, and what the promo still needs.
CREATE FUNCTION public.fn_ca_promo_deposit_notice(p_ledger uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  l public.chip_ledger%ROWTYPE;
  s jsonb;
  v_link text;
  f CONSTANT text := 'FM999999999999990.00';
BEGIN
  SELECT * INTO l FROM public.chip_ledger WHERE id = p_ledger;
  IF NOT FOUND OR NOT EXISTS (SELECT 1 FROM public.ca_promo_play_through_grants g
                   WHERE g.club_id = l.club_id AND g.user_id = l.to_entity_id AND g.closed_at IS NULL)
     -- A horse has no mailbox.
     OR NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = l.to_entity_id
                   AND COALESCE((to_jsonb(p) ->> 'is_horse')::boolean, false) = false) THEN
    RETURN false;
  END IF;
  s := public.fn_ca_promo_play_through_summary(l.club_id, l.to_entity_id);
  IF COALESCE((s ->> 'locked')::numeric, 0) <= 0 OR COALESCE((s ->> 'fee_remaining')::numeric, 0) <= 0 THEN RETURN false; END IF;
  v_link := '/hub/club-arena/wallet?club=' || l.club_id::text;
  INSERT INTO public.notifications (user_id, type, title, message, link, action_url, data)
  VALUES (l.to_entity_id, 'promo_play_through',
    regexp_replace(to_char(l.amount, f), '\.00$', '') || ' Chips Added',
    'Your ' || regexp_replace(to_char(l.amount, f), '\.00$', '') || ' Is Yours And Gets Used First. Your '
      || regexp_replace(to_char((s ->> 'locked')::numeric, f), '\.00$', '') || ' Promo Still Needs '
      || regexp_replace(to_char((s ->> 'fee_remaining')::numeric, f), '\.00$', '') || ' In Fees.',
    v_link, v_link,
    jsonb_build_object('club_id', l.club_id, 'milestone', 'deposit', 'ledger_id', l.id, 'amount', l.amount));
  RETURN true;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'promo_deposit_notice_failed: % %', SQLSTATE, SQLERRM;
  RETURN false;
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_custody_on_ledger()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE uid uuid;dest text;dest_id uuid;debit jsonb;moved numeric:=0;
BEGIN
 IF NEW.amount<=0 OR NEW.club_id IS NULL OR COALESCE(NEW.status,'posted')<>'posted' THEN RETURN NULL; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.ca_promo_play_through_settings WHERE id AND enforced_from<=clock_timestamp()) THEN RETURN NULL; END IF;
 IF NEW.to_type='agent_wallet' AND (NEW.from_type='promo_wallet'
  OR (NEW.from_type='union_wallet' AND NEW.from_label='union_wallets.promo_wallet'))
  AND NEW.category NOT IN('settlement','reversal','refund','correction','adjustment') THEN
  PERFORM public.fn_ca_promo_play_through_record_grant(NEW.club_id,NEW.to_entity_id,NEW.amount,
   'agent_promo','chip_ledger:'||NEW.id,NEW.id,NEW.from_type,NEW.from_entity_id,NULL);
 END IF;
 IF NEW.from_type IN('player_wallet','agent_wallet') THEN
  uid:=NEW.from_entity_id;
  -- Own-wallet and cash-table admissions run at their original balance owner,
  -- which supplies exact source balance. Never guess it from this ledger hook.
  IF NEW.to_type='prize_liability' AND NEW.category IN('tournament_buyin','tournament_rebuy','rebuy','reentry','addon') THEN dest:='event';dest_id:=NEW.to_entity_id;
  END IF;
  IF dest IS NOT NULL THEN
   PERFORM public.fn_ca_promo_profit_prelock_source(NEW.club_id,uid,NEW.from_type,uid);
   -- 20261119175942: dest='event' delegates settle/state once to fn_ca_promo_fund_from_balance
   -- (and only when open-grant principal custody exists in the source wallet).
   IF dest<>'event' THEN
    PERFORM public.fn_ca_promo_play_through_settle(NEW.club_id,uid);
   END IF;
   IF dest='event' THEN
    debit:=NULLIF(current_setting('app.ca_promo_wallet_debit',true),'')::jsonb;
    IF debit->>'user_id' IS DISTINCT FROM uid::text OR debit->>'club_id' IS DISTINCT FROM NEW.club_id::text
     OR debit->>'category' IS DISTINCT FROM NEW.category OR debit->>'tournament_id' IS DISTINCT FROM NEW.to_entity_id::text
     OR (debit->>'amount')::numeric IS DISTINCT FROM NEW.amount
     OR COALESCE(NULLIF(debit->>'operation_key',''),NULLIF(debit->>'context_token','')) IS NULL THEN
     RAISE EXCEPTION 'original_tournament_promo_balance_required'; END IF;
    moved:=public.fn_ca_promo_fund_from_balance(NEW.id,(debit->>'balance_before')::numeric,dest,dest_id);
   ELSE
    moved:=public.fn_ca_promo_move_custody(NEW.club_id,uid,NEW.from_type,uid,dest,dest_id,NEW.amount);
   END IF;
   IF dest='event' THEN
    PERFORM public.fn_ca_promo_record_event_charge(NEW.id);
    PERFORM public.fn_ca_promo_capture_entry_funding(NEW.id,moved);
   END IF;
  END IF;
 ELSIF NEW.to_type='player_wallet' AND NEW.from_type IN('table_stack','prize_liability') THEN
  uid:=NEW.to_entity_id;
  dest:=CASE NEW.from_type WHEN 'table_stack' THEN 'table_stack' ELSE 'event' END;
  -- 20261119175941: tournament prize, bounty and refund credits (dest='event')
  -- never settle promo progress inside a payout; hourly sweep and live cash-out release.
  IF NEW.category='table_cashout' THEN
   PERFORM public.fn_ca_promo_profit_prelock_source(NEW.club_id,uid,'table_stack',NEW.from_entity_id);
   PERFORM public.fn_ca_promo_play_through_settle(NEW.club_id,uid);
  END IF;
  IF dest='event' THEN
   PERFORM public.fn_ca_promo_realize_event_principal(NEW.id);
   PERFORM public.fn_ca_promo_integrity_realize_event(NEW.id);
   IF NEW.category IN('refund','tournament_refund') THEN PERFORM public.fn_ca_promo_profit_realize_event(NEW.id,NULL,'player_wallet',NEW.to_entity_id);END IF;
   -- FREEROLL_WINNINGS_ARE_PROMO_CHIPS_20261219
   IF NEW.category IN('tournament_prize','bounty')
      AND public.fn_ca_promo_is_freeroll_tournament(COALESCE(NEW.from_entity_id,NEW.tournament_id)) THEN
    PERFORM public.fn_ca_promo_record_freeroll_winnings_grant(NEW.id,'player_wallet',NEW.to_entity_id,NEW.club_id,NEW.to_entity_id);
   END IF;
  ELSIF NEW.category='table_cashout' THEN
   PERFORM public.fn_ca_promo_profit_cashout(NEW.id);
   PERFORM public.fn_ca_promo_integrity_move(NEW.club_id,uid,'table_stack',NEW.from_entity_id,'player_wallet',uid,NEW.amount);
   PERFORM public.fn_ca_promo_move_custody(NEW.club_id,uid,dest,NEW.from_entity_id,'player_wallet',uid,NEW.amount);
  END IF;
 ELSIF NEW.to_type='player_wallet' AND NEW.from_type='leaderboard_round' AND NEW.category='leaderboard_payout' THEN
  -- PROMO_HARDENING_20261221
  PERFORM public.fn_ca_promo_record_leaderboard_winnings_grant(NEW.id,NEW.club_id,NEW.to_entity_id);
 END IF;
 -- DEPOSIT_NOTICE_20261224: last, and it never fails the send it is about.
 IF NEW.to_type='player_wallet' AND NEW.category IN('agent_send','club_bank_send') AND NEW.from_entity_id IS DISTINCT FROM NEW.to_entity_id THEN
  PERFORM public.fn_ca_promo_deposit_notice(NEW.id);
 END IF;
 RETURN NULL;
END $function$;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_emit_notice(p_grant uuid, p_milestone text, p_principal numeric, p_progress numeric, p_target numeric)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE g public.ca_promo_play_through_grants%ROWTYPE;n uuid:=gen_random_uuid();title text;body text;
BEGIN
 -- PROMO_HARDENING_20261221 / PROMO_PLAIN_WORDS_20261222 / QUARTER_WORDS_20261224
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
  body:='You Got '||regexp_replace(trim(to_char(p_principal,'FM999999999999990.00')),'\.00$','')||' Free Chips. Every '||regexp_replace(trim(to_char(round(p_target/4,2),'FM999999999999990.00')),'\.00$','')||' You Pay In Fees Unlocks '||regexp_replace(trim(to_char(trunc(p_principal/4,2),'FM999999999999990.00')),'\.00$','')||'. At '||regexp_replace(trim(to_char(p_target,'FM999999999999990.00')),'\.00$','')||' In Fees They Are All Yours.';
 ELSIF p_milestone='unlocked' THEN
  IF g.closed_at IS NULL OR g.close_reason<>'met' THEN RAISE EXCEPTION 'promo_unlock_notice_requires_completed_grant'; END IF;
  title:='Your Free Chips Are Unlocked';
  body:=regexp_replace(trim(to_char(p_principal,'FM999999999999990.00')),'\.00$','')||' Free Chips Are Now Unlocked.';
 ELSE
  IF p_milestone NOT IN('half','near') OR g.closed_at IS NOT NULL THEN RETURN false; END IF;
  -- Optional progress snapshots never wait across original money owners.
  -- A busy snapshot is observed by a later actual fee, without a repair task.
  IF NOT pg_try_advisory_xact_lock(hashtextextended('ca-promo-progress-notice:'||p_grant::text,0)) THEN RETURN false; END IF;
  -- A jump to ninety gets one useful push, and a later refund cannot create
  -- an out-of-order fifty-percent message after the near-completion receipt.
  IF p_milestone='half' AND EXISTS(SELECT 1 FROM public.ca_promo_notice_milestones WHERE grant_id=p_grant AND milestone='near') THEN RETURN false; END IF;
  title:=CASE p_milestone WHEN 'near' THEN 'Your Free Chips Are Almost Unlocked' ELSE 'Halfway To Unlocking Your Free Chips' END;
  body:='You Paid '||regexp_replace(trim(to_char(LEAST(p_progress,p_target),'FM999999999999990.00')),'\.00$','')||' Of '||regexp_replace(trim(to_char(p_target,'FM999999999999990.00')),'\.00$','')||' In Fees. Pay '||regexp_replace(trim(to_char(GREATEST(p_target-p_progress,0),'FM999999999999990.00')),'\.00$','')||' More To Cash Out Your Free Chips.';
 END IF;
 INSERT INTO public.ca_promo_notice_milestones(grant_id,milestone,notification_id,principal_amount,fee_progress,fee_target)
 VALUES(g.id,p_milestone,n,p_principal,p_progress,p_target) ON CONFLICT(grant_id,milestone) DO NOTHING;
 IF NOT FOUND OR n IS NULL THEN RETURN false; END IF;
 INSERT INTO public.notifications(id,user_id,type,title,message,link,action_url,data)
 VALUES(n,g.user_id,'promo_play_through',title,body,'/hub/club-arena/wallet?club='||g.club_id::text,'/hub/club-arena/wallet?club='||g.club_id::text,
  jsonb_build_object('club_id',g.club_id,'grant_id',g.id,'milestone',p_milestone,'principal',p_principal,
   'fee_progress',p_progress,'fee_target',p_target));
 RETURN true;
END $function$;

CREATE OR REPLACE FUNCTION public.fn_diamond_games_entry(p_club_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_user uuid := auth.uid();
  v_host uuid; v_kind text;
  v_rate integer := public.fn_ca_bridge_rate();
  v_wheel boolean := false; v_plinko boolean := false; v_crash boolean := false; v_crossing boolean := false; v_mines boolean := false; v_available boolean; v_bust boolean := false;
  v_price integer; v_min integer;
  v_diamonds numeric := 0; v_member boolean := false; v_member_chips numeric;
  v_free boolean := false; v_frozen boolean;
  v_day date := (now() AT TIME ZONE 'America/Chicago')::date;
BEGIN
  IF v_user IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'Sign In To Play');
  END IF;
  SELECT h.host_id, h.host_kind INTO v_host, v_kind FROM public.fn_wheel_host(p_club_id) h;
  IF v_host IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'That Club Could Not Be Found');
  END IF;

  IF v_rate IS NULL OR v_rate <= 0 THEN RETURN jsonb_build_object('ok',false,'error','The Bridge Rate Is Not Set'); END IF;
  SELECT COALESCE(w.enabled, false), w.spin_price_diamonds INTO v_wheel, v_price
    FROM public.wheel_configs w WHERE w.host_id = v_host;
  SELECT COALESCE(bool_or(c.enabled AND public.fn_diamond_spins_owner_agreed(v_host,v_kind) AND NOT EXISTS (SELECT 1 FROM public.ca_payout_freeze f WHERE f.scope=c.game AND f.cleared_at IS NULL) AND c.game = 'plinko'), false),
         COALESCE(bool_or(c.enabled AND public.fn_diamond_spins_owner_agreed(v_host,v_kind) AND NOT EXISTS (SELECT 1 FROM public.ca_payout_freeze f WHERE f.scope=c.game AND f.cleared_at IS NULL) AND c.game = 'crash'), false),
         COALESCE(bool_or(c.enabled AND public.fn_diamond_spins_owner_agreed(v_host,v_kind) AND NOT EXISTS (SELECT 1 FROM public.ca_payout_freeze f WHERE f.scope=c.game AND f.cleared_at IS NULL) AND c.game = 'crossing'), false),
         COALESCE(bool_or(c.enabled AND public.fn_diamond_spins_owner_agreed(v_host,v_kind) AND NOT EXISTS (SELECT 1 FROM public.ca_payout_freeze f WHERE f.scope=c.game AND f.cleared_at IS NULL) AND c.game = 'mines'), false),
         MIN(c.min_bet_diamonds) FILTER (WHERE c.enabled AND public.fn_diamond_spins_owner_agreed(v_host,v_kind))
    INTO v_plinko, v_crash, v_crossing, v_mines, v_min
    FROM public.diamond_game_configs c WHERE c.host_id = v_host AND c.game IN ('plinko', 'crash', 'crossing', 'mines');

  SELECT COALESCE(p.diamonds, 0) INTO v_diamonds FROM public.profiles p WHERE p.id = v_user;
  SELECT true, cm.chip_balance INTO v_member, v_member_chips
    FROM public.club_members cm
   WHERE cm.club_id = p_club_id AND cm.user_id = v_user
     AND COALESCE(cm.status, 'active') IN ('active', 'approved') LIMIT 1;

  -- THE WELCOME SPIN IS ONCE, EVER (Dan 2026-09-10), so the door asks whether
  -- this member has ever taken one here, not whether they took one today, and
  -- whether the host has budget left to give another away.
  IF v_wheel THEN
    -- THE SAME QUESTION THE DOOR ASKS (2026-09-11). This used to say the spin
    -- was ready whenever the budget exceeded what had been spent, which is not
    -- the rule: a welcome spin is the whole wheel or it is not offered, so the
    -- window has to cover the TOP PRIZE, not merely be non-empty. A player was
    -- being shown "Welcome Spin Ready" on four surfaces and then refused at the
    -- door. One helper answers it for all three callers now.
    SELECT COALESCE(w.welcome_spin_enabled, false)
       AND (SELECT r.o_open FROM public.fn_wheel_welcome_room(v_host) r)
       AND NOT EXISTS (SELECT 1 FROM public.wheel_spins s
                        WHERE s.host_id = v_host AND s.user_id = v_user AND s.is_welcome)
      INTO v_free FROM public.wheel_configs w WHERE w.host_id = v_host;
  END IF;
  v_frozen := public.fn_platform_frozen();

  v_available := (COALESCE(v_wheel,false) OR COALESCE(v_plinko,false) OR COALESCE(v_crash,false) OR COALESCE(v_crossing,false) OR COALESCE(v_mines,false)) AND COALESCE(v_member,false) AND NOT v_frozen;
  -- A zero stack during an active hand is not a bust. The lobby may offer
  -- this prompt only after the player has left all occupied seats.
  v_bust := v_available AND v_member_chips=0 AND v_diamonds>=25
    AND NOT EXISTS (SELECT 1 FROM public.table_seats s WHERE s.user_id=v_user AND s.left_at IS NULL);
  RETURN jsonb_build_object(
    'bust_prompt', COALESCE(v_bust,false),
    -- OUT_OF_CHIPS_20261224: true with any number of diamonds, so a deposit can be offered.
    'out_of_chips', COALESCE(v_member AND NOT v_frozen AND v_member_chips = 0
      AND NOT EXISTS (SELECT 1 FROM public.table_seats s WHERE s.user_id = v_user AND s.left_at IS NULL), false),
    'ok', true,
    'host_id', v_host, 'host_kind', v_kind, 'club_id', p_club_id,
    'diamonds_per_chip', v_rate,
    'games', jsonb_build_object('wheel', COALESCE(v_wheel, false),
                                'plinko', COALESCE(v_plinko, false),
                                'crash', COALESCE(v_crash, false), 'crossing', COALESCE(v_crossing, false), 'mines', COALESCE(v_mines, false)),
    'open', COALESCE(v_wheel, false) OR COALESCE(v_plinko, false) OR COALESCE(v_crash, false) OR COALESCE(v_crossing, false) OR COALESCE(v_mines, false),
    'available', (COALESCE(v_wheel, false) OR COALESCE(v_plinko, false) OR COALESCE(v_crash, false) OR COALESCE(v_crossing, false) OR COALESCE(v_mines, false))
                 AND COALESCE(v_member, false) AND NOT v_frozen,
    'spin_price_diamonds', v_price,
    'min_bet_diamonds', v_min,
    'entry_diamonds', LEAST(COALESCE(v_price, 2147483647), COALESCE(v_min, 2147483647)),
    'diamonds', v_diamonds,
    'chips_from_diamonds', round(v_diamonds / v_rate, 2),
    'is_member', COALESCE(v_member, false),
    'member_chips', v_member_chips,
    'free_spin_ready', COALESCE(v_free, false),
    'welcome_spin_ready', COALESCE(v_free, false),
    'frozen', v_frozen);
END $function$;

REVOKE ALL ON FUNCTION public.fn_ca_promo_deposit_notice(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_ca_promo_custody_on_ledger() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_ca_promo_emit_notice(uuid, text, numeric, numeric, numeric) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_diamond_games_entry(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_diamond_games_entry(uuid) TO authenticated, service_role;

-- @probe-for: public.fn_ca_promo_deposit_notice
DO $probe$
BEGIN
  PERFORM public.fn_ca_promo_deposit_notice('00000000-0000-0000-0000-000000000000'::uuid);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-exempt: public.fn_ca_promo_emit_notice it raises unless a real grant exists; its law sends real notices
-- @probe-for: public.fn_diamond_games_entry
DO $probe$
BEGIN
  PERFORM public.fn_diamond_games_entry('00000000-0000-0000-0000-000000000000'::uuid);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
