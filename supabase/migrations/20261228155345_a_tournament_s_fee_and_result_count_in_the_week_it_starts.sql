-- 20261228155345_a_tournament_s_fee_and_result_count_in_the_week_it_starts.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch.
--
-- A TOURNAMENT COUNTS IN THE WEEK IT STARTS (owner, 2026-11-14, binding):
--   "ANY TOURNAMENT, SPIN, SIT N GO OR SATELLITE GAME THAT STARTS BEFORE THE
--    CUT OFF MUST BE INCLUDED IN THE WEEK IT STARTED IN. THE INVOICES AREN'T
--    SENT FOR 4 HOURS, SO THAT GIVES MORE THEN ENOUGH TIME FOR THE EVENTS TO
--    FINISH AND RECONCILE. MAKE SURE THATS THE CASE MOVING FORWARD..."
-- It was written up in PR #10856, which was never merged or installed.
--
-- WHAT PRODUCTION DID (read only, 2026-12-28). A fee got its week from the
-- transaction that ended the event (fn_settle_tournament_rake), and rakeback,
-- commission, the union fee and every statement follow that instant. The
-- union P&L held an event running at the cutoff at its entries less returns,
-- so its result fell in the next week. At the 2026-12-28 cutoff three Midway
-- events were running: 53.50 of fees and 394.50 of player result of the week
-- of December 21 were counted in the week of December 28.
--
-- THE RULE, at the two places an amount gets its week:
--   1. fn_settle_tournament_rake. An event that started in the week that has
--      just closed is earned at the last instant of that week, if that week's
--      payout has not been booked and its book is not busy. Its union rake
--      receipt, fee recognition, earned sources and commissions carry that one
--      instant, so every weekly reader finds them in the start week with no
--      change of its own. The wallet, the chip journal and
--      tournament_rake_settlements.settled_at keep the real time, and the
--      receipt's note says when it was banked. If the week is booked, or its
--      book stays busy for six seconds, the event counts when it ends, fee
--      and result together; it is never refused for this.
--   2. fn_union_pnl_boundary. An event that started before the cutoff is held
--      at what it still moves after it, so its result is in the start week.
--      The same figure opens the next week, so two weeks always add up to what
--      they added up to before.
-- The rest lets those two through: the checks that a charge is not later than
-- its earning (a late entry is) accept exactly this case, proved from the
-- event's start and settlement; preparation of the closed week waits for its
-- running events that hold a fee, until the existing one-hour-before-payout
-- limit, and the P&L for all of them, so neither is prepared twice; the rake
-- ledger checkpoint folds 26 hours back instead of one, so a receipt dated in
-- the closed week is never behind it.
--
-- CHANGEOVER. Nothing changes before the cutoff of 2027-01-04 08:00Z (Monday
-- 2:00 AM Chicago). Every earlier week, open or closed, is computed as before.
-- This file refuses to install after that cutoff. Horses are players: nothing
-- here reads is_horse.
--
-- NOT CHANGED. A satellite prize delivered as a ticket still counts when the
-- ticket is used, for every satellite. Standalone clubs (no union) keep the
-- week the event ends: their receipt is the chip journal itself, which is
-- never dated back.
--
-- @live-proof: (SELECT smarter_private.original_inventory_proof_sources_match() IS TRUE AND bool_and(md5(pg_get_functiondef(p.sig::regprocedure)) = p.expected) FROM (VALUES ('public.fn_settle_tournament_rake(uuid,text)', '87bb99997f7ba3c5cef3f62a78db9a43'), ('public.fn_recognize_accounting_tournament_fees(uuid,timestamptz,uuid,uuid,uuid)', '9e9a6f20b9c6659bbcbcc8e6ace56459'), ('public.fn_accounting_union_earned_plan_window(uuid,timestamptz,timestamptz)', 'c8fbc50b7d4ec82598c1506a2e43da1c'), ('public.fn_accounting_union_earned_plan_sets(uuid,timestamptz,timestamptz)', 'b7621e5ff9b9a1012d839d740f9824ac'), ('public.fn_accounting_union_earned_plan_v3(uuid,timestamptz,timestamptz)', '7140ea5343f48cab7576cc82d462aa97'), ('public.fn_accounting_tournament_week_quality(uuid,timestamptz,timestamptz)', '45902b77ce3a63c6bfa89bf9d8ce0998'), ('smarter_private.weekly_closed_week_cash_settled(timestamptz)', '2b3a3242db70b8899ae8354378b39c1c'), ('smarter_private.weekly_pnl_precertify(timestamptz,timestamptz)', 'c18dfd1f8326ce8fa2868c249b79f160'), ('public.fn_union_rake_ledger_totals(uuid)', 'b1b2f054c8ca2917e8fb4ca47c0ee319'), ('public.fn_union_rake_ledger_checkpoint_verify(uuid)', 'b432d58eb7ce0264efc81a0a34e7f9d3'), ('public.fn_union_pnl_boundary(uuid,timestamptz)', '784649fe0f1704d1cd0105251c3dcfc5'), ('smarter_private.original_inventory_proof_sources_match()', '5b41a9aeeface5f137bde274180fafad')) AS p(sig, expected))
-- @replaces-md5: public.fn_settle_tournament_rake(uuid,text)=ed9c8f7380d9c260d83313e27750c8b7
-- @replaces-md5: public.fn_recognize_accounting_tournament_fees(uuid,timestamptz,uuid,uuid,uuid)=48005212e5690fe916f57c3a4da9bf57
-- @replaces-md5: public.fn_accounting_union_earned_plan_window(uuid,timestamptz,timestamptz)=737ffac96388517d170c9962174f0222
-- @replaces-md5: public.fn_accounting_union_earned_plan_sets(uuid,timestamptz,timestamptz)=dce90bd407404e6bf8e135874b7b9209
-- @replaces-md5: public.fn_accounting_union_earned_plan_v3(uuid,timestamptz,timestamptz)=2e2964a690f5e500cf128d7a7c7fbbd4
-- @replaces-md5: public.fn_accounting_tournament_week_quality(uuid,timestamptz,timestamptz)=c9e08ef6460bc1b9d27af7339f3c42cc
-- @replaces-md5: smarter_private.weekly_closed_week_cash_settled(timestamptz)=f6b9240180c1e13abe065d242c29ab4a
-- @replaces-md5: smarter_private.weekly_pnl_precertify(timestamptz,timestamptz)=2e54746db9e1638b9bba8549f587d382
-- @replaces-md5: public.fn_union_rake_ledger_totals(uuid)=c5e327c876e89f0fdad4eda8c29c96e3
-- @replaces-md5: public.fn_union_rake_ledger_checkpoint_verify(uuid)=791fb45894e93f78df415f79141ade89
-- @replaces-md5: public.fn_union_pnl_boundary(uuid,timestamptz)=62c86dc034062e55790618be187d3eb4
-- @replaces-md5: smarter_private.original_inventory_proof_sources_match()=7f572f5b184fb9893307a83c3ef980e0

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

DO $not_after_the_changeover$
BEGIN
  IF clock_timestamp() >= '2027-01-04 07:00:00+00'::timestamptz THEN
    RAISE EXCEPTION 'WEEK_IT_STARTS_CHANGEOVER_PASSED: the first week this rule covers has closed; move the changeover to a later cutoff' USING ERRCODE = '55000';
  END IF;
END
$not_after_the_changeover$;

-- The live definition must be the pinned preimage, each anchor must occur
-- exactly once, the result must be the pinned postimage, and owner, grants,
-- security, settings and volatility must not move.
CREATE FUNCTION pg_temp.wis_subst(p_sig text, p_before text, p_after text, p_old text[], p_new text[])
RETURNS void LANGUAGE plpgsql AS $h$
DECLARE v_def text; v_meta jsonb; i integer;
BEGIN
  v_def := pg_get_functiondef(p_sig::regprocedure);
  IF md5(v_def) <> p_before THEN
    RAISE EXCEPTION 'WEEK_IT_STARTS_PREIMAGE_CHANGED: % is %', p_sig, md5(v_def) USING ERRCODE = '55000';
  END IF;
  FOR i IN 1 .. array_length(p_old, 1) LOOP
    IF (length(v_def) - length(replace(v_def, p_old[i], ''))) / length(p_old[i]) <> 1 THEN
      RAISE EXCEPTION 'WEEK_IT_STARTS_ANCHOR: % anchor % is not unique', p_sig, i USING ERRCODE = '55000';
    END IF;
    v_def := replace(v_def, p_old[i], p_new[i]);
  END LOOP;
  SELECT jsonb_build_object('o', proowner, 'a', proacl, 's', prosecdef, 'c', proconfig, 'v', provolatile)
    INTO v_meta FROM pg_catalog.pg_proc WHERE oid = p_sig::regprocedure;
  EXECUTE v_def;
  IF md5(pg_get_functiondef(p_sig::regprocedure)) <> p_after THEN
    RAISE EXCEPTION 'WEEK_IT_STARTS_POSTIMAGE: % is %', p_sig, md5(pg_get_functiondef(p_sig::regprocedure)) USING ERRCODE = '55000';
  END IF;
  IF v_meta IS DISTINCT FROM (SELECT jsonb_build_object('o', proowner, 'a', proacl, 's', prosecdef, 'c', proconfig, 'v', provolatile)
       FROM pg_catalog.pg_proc WHERE oid = p_sig::regprocedure) THEN
    RAISE EXCEPTION 'WEEK_IT_STARTS_SECURITY_MOVED: %', p_sig USING ERRCODE = '55000';
  END IF;
END
$h$;

-- The instant an event is earned at when it ends at p_finished_at: the last
-- instant of the week it started in, for a union event that started in the
-- week that closed less than a day before; otherwise p_finished_at.
CREATE FUNCTION public.fn_accounting_tournament_start_week_instant(p_tournament_id uuid, p_finished_at timestamptz)
RETURNS timestamptz
LANGUAGE sql
STABLE
SET search_path TO 'pg_catalog', 'public'
AS $function$
  SELECT COALESCE((
    SELECT w.cutoff - interval '1 microsecond'
      FROM (SELECT public.fn_union_week_start(p_finished_at) AS cutoff OFFSET 0) w
      JOIN public.tournaments t ON t.id = p_tournament_id
     WHERE t.union_id IS NOT NULL AND t.is_private IS NOT TRUE
       AND w.cutoff >= '2027-01-04 08:00:00+00'::timestamptz
       AND p_finished_at < w.cutoff + interval '24 hours'
       AND t.started_at < w.cutoff
       AND t.started_at >= public.fn_union_week_start(w.cutoff - interval '1 day')
  ), p_finished_at)
$function$;

-- A charge later than its event's earned instant is right only when the event
-- was counted in the week it started and the charge came before it settled.
CREATE FUNCTION public.fn_accounting_tournament_charged_before_settled(p_tournament_id uuid, p_earned_at timestamptz, p_charged_at timestamptz)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path TO 'pg_catalog', 'public'
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.tournament_rake_settlements b
     WHERE b.tournament_id = p_tournament_id
       AND p_earned_at < b.settled_at AND p_charged_at <= b.settled_at
       AND p_earned_at = public.fn_accounting_tournament_start_week_instant(p_tournament_id, b.settled_at))
$function$;

-- Whether the start week's payout is booked, or any of its money has moved.
CREATE FUNCTION smarter_private.tournament_start_week_is_booked(p_tournament_id uuid, p_union_id uuid, p_from timestamptz, p_to timestamptz)
RETURNS boolean
LANGUAGE sql
VOLATILE
SET search_path TO 'pg_catalog', 'public'
AS $function$
  SELECT EXISTS (SELECT 1 FROM public.weekly_accounting_payout_pauses p
              WHERE p.period_end = p_to AND p.instance_id = 'weekly-payout-rounds')
    OR EXISTS (SELECT 1 FROM public.accounting_routed_settlement_runs r
              WHERE r.period_start = p_from AND (r.union_id = p_union_id OR (r.scope_kind = 'union' AND r.scope_id = p_union_id)))
    OR EXISTS (SELECT 1 FROM public.union_rakeback_log l
              WHERE l.union_id = p_union_id AND l.period_start = p_from)
    OR EXISTS (SELECT 1 FROM public.agent_commission_settlements a
               JOIN public.accounting_tournament_fee_sources s ON s.club_id = a.club_id
              WHERE s.tournament_id = p_tournament_id AND a.period_start < p_to AND a.period_end >= p_to)
$function$;

-- The decision, made once, under the start week's own book key: the start week
-- while its payout is not booked, otherwise now.
--
-- LOCK ORDER. The cash accrual batch (fn_credit_agent_commissions_batch) takes
-- its clubs' commission keys and its players' profile rows, and then asks for
-- this week's key for the closed week's last cash. The settlement asks for the
-- same keys and rows later, when it posts its commissions. So they are taken
-- here first, clubs then players, before the week's key: holding that key
-- while waiting for a batch that waits for that key was a deadlock.
--
-- THE KEY IS QUEUED FOR, NOT TRIED. From an hour before the payout the four
-- preparation shards hold it shared, one unit after another, and a try never
-- finds it free. A queued request is next as soon as the units in progress
-- end. Six seconds in all, inside the 8 s a caller without a longer statement
-- limit has; after that, or on a deadlock, everything taken here is released
-- and the event counts when it ends.
CREATE FUNCTION smarter_private.tournament_fee_earned_instant(p_tournament_id uuid, p_union_id uuid)
RETURNS timestamptz
LANGUAGE plpgsql
SET search_path TO 'pg_catalog', 'public'
SET lock_timeout TO '6s'
AS $function$
DECLARE
  v_now timestamptz := transaction_timestamp();
  v_at timestamptz := public.fn_accounting_tournament_start_week_instant(p_tournament_id, transaction_timestamp());
  v_from timestamptz;
  v_to timestamptz;
  v_until timestamptz := clock_timestamp() + interval '6 seconds';
  v_club uuid;
BEGIN
  IF v_at IS NULL OR v_at = v_now OR p_union_id IS NULL THEN RETURN v_now; END IF;
  v_to := public.fn_union_week_start(v_now);
  v_from := public.fn_union_week_start(v_at);
  IF EXISTS (SELECT 1 FROM public.accounting_tournament_fee_sources s
              WHERE s.tournament_id = p_tournament_id
                AND (s.union_id IS DISTINCT FROM p_union_id OR s.coordinator_union_id IS DISTINCT FROM p_union_id)) THEN
    RETURN v_now;
  END IF;
  -- Already booked: nothing to wait for, and nothing of the payout is delayed.
  IF smarter_private.tournament_start_week_is_booked(p_tournament_id, p_union_id, v_from, v_to) THEN RETURN v_now; END IF;
  BEGIN
    FOR v_club IN SELECT DISTINCT s.club_id FROM public.accounting_tournament_fee_sources s
                   WHERE s.tournament_id = p_tournament_id ORDER BY s.club_id LOOP
      PERFORM set_config('lock_timeout', GREATEST(1, ceil(extract(epoch FROM v_until - clock_timestamp()) * 1000))::bigint::text || 'ms', true);
      PERFORM pg_advisory_xact_lock(hashtextextended('agent-commission:' || v_club::text, 0));
    END LOOP;
    PERFORM set_config('lock_timeout', GREATEST(1, ceil(extract(epoch FROM v_until - clock_timestamp()) * 1000))::bigint::text || 'ms', true);
    PERFORM 1 FROM public.profiles p
      WHERE p.id IN (SELECT s.player_id FROM public.accounting_tournament_fee_sources s WHERE s.tournament_id = p_tournament_id)
      ORDER BY p.id FOR NO KEY UPDATE;
    -- The payout books this union's week under this key. Holding it to the end
    -- of this settlement, the week cannot be booked without this fee.
    PERFORM set_config('lock_timeout', GREATEST(1, ceil(extract(epoch FROM v_until - clock_timestamp()) * 1000))::bigint::text || 'ms', true);
    PERFORM pg_advisory_xact_lock(hashtextextended('union-accounting:' || p_union_id::text || ':'
       || extract(epoch FROM v_from)::text || ':' || extract(epoch FROM v_to)::text, 0));
  EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
    RETURN v_now;
  END;
  -- Asked again under the key: the booking may have committed while this waited.
  IF smarter_private.tournament_start_week_is_booked(p_tournament_id, p_union_id, v_from, v_to) THEN RETURN v_now; END IF;
  RETURN v_at;
END
$function$;

-- Union events that started before the cutoff p_end and are not settled yet:
-- those that hold a fee, or all of them. The payout's question looks back two
-- days, every minute; the P&L's looks back the whole week, because an event
-- stuck for days (five were, 2026-11-01 to 2026-11-05) is still not a blocked book.
CREATE FUNCTION smarter_private.closed_week_events_running(p_end timestamptz, p_with_fees_only boolean)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path TO 'pg_catalog', 'public'
AS $function$
  SELECT p_end >= '2027-01-04 08:00:00+00'::timestamptz AND EXISTS (
    SELECT 1
      FROM public.tournaments t
     WHERE t.union_id IS NOT NULL
       AND t.started_at >= p_end - CASE WHEN p_with_fees_only THEN interval '2 days' ELSE interval '7 days' END
       AND t.started_at < p_end
       AND NOT EXISTS (SELECT 1 FROM public.accounting_tournament_fee_recognitions r WHERE r.tournament_id = t.id)
       AND (EXISTS (SELECT 1 FROM public.accounting_tournament_fee_sources s WHERE s.tournament_id = t.id)
         OR (NOT p_with_fees_only AND upper(COALESCE(t.status, '')) NOT IN ('COMPLETED', 'CANCELLED', 'CANCELED'))))
$function$;

REVOKE ALL ON FUNCTION smarter_private.closed_week_events_running(timestamptz, boolean) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_accounting_tournament_start_week_instant(uuid, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_accounting_tournament_charged_before_settled(uuid, timestamptz, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_accounting_tournament_start_week_instant(uuid, timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.fn_accounting_tournament_charged_before_settled(uuid, timestamptz, timestamptz) TO service_role;
REVOKE ALL ON FUNCTION smarter_private.tournament_fee_earned_instant(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION smarter_private.tournament_start_week_is_booked(uuid, uuid, timestamptz, timestamptz) FROM PUBLIC, anon, authenticated, service_role;

SELECT pg_temp.wis_subst('public.fn_settle_tournament_rake(uuid,text)',
  'ed9c8f7380d9c260d83313e27750c8b7', '87bb99997f7ba3c5cef3f62a78db9a43',
  ARRAY[$o0_0$ v_week_start timestamptz;v_week_end timestamptz;v_lock_key text;v_attempt int:=0;
$o0_0$,
    $o0_1$ PERFORM public.fn_lock_accounting_tournament_recognition_week(p_tournament_id,transaction_timestamp());
$o0_1$,
    $o0_2$ v_week_start:=public.fn_union_week_start(transaction_timestamp());
$o0_2$,
    $o0_3$x.period_start<=transaction_timestamp() AND x.period_end>transaction_timestamp()
$o0_3$,
    $o0_4$   v_res:=public.increment_union_wallet(v_union,v_net,v_t.club_id,
    'Tournament rake: '||COALESCE(v_t.name,'tournament')||' [tournament '||p_tournament_id::text||']');
   IF COALESCE((v_res->>'success')::boolean,false) IS NOT TRUE THEN RAISE EXCEPTION 'tournament_fee_union_credit_failed' USING ERRCODE='23514'; END IF;
$o0_4$,
    $o0_5$     AND amount=v_net AND created_at=transaction_timestamp() AND position($o0_5$,
    $o0_6$fn_recognize_accounting_tournament_fees(p_tournament_id,transaction_timestamp(),v_t.club_id$o0_6$],
  ARRAY[$n0_0$ v_week_start timestamptz;v_week_end timestamptz;v_lock_key text;v_attempt int:=0;
 v_earned timestamptz:=transaction_timestamp();
$n0_0$,
    $n0_1$ -- WEEK IT STARTS (20261228): the one place a tournament fee gets its week. An
 -- event that started before the Monday cutoff and ends after it is earned at
 -- the last instant of the week it started in (owner, 2026-11-14), while that
 -- week is still open. Every other event is earned now, exactly as before.
 IF v_net>0 AND v_union IS NOT NULL AND v_reason IS NULL THEN
  v_earned:=smarter_private.tournament_fee_earned_instant(p_tournament_id,v_union); END IF;
 PERFORM public.fn_lock_accounting_tournament_recognition_week(p_tournament_id,v_earned);
$n0_1$,
    $n0_2$ v_week_start:=public.fn_union_week_start(v_earned);
$n0_2$,
    $n0_3$x.period_start<=v_earned AND x.period_end>v_earned
$n0_3$,
    $n0_4$   IF v_earned=transaction_timestamp() THEN
   v_res:=public.increment_union_wallet(v_union,v_net,v_t.club_id,
    'Tournament rake: '||COALESCE(v_t.name,'tournament')||' [tournament '||p_tournament_id::text||']');
   ELSE
   -- The wallet and the chip journal move now. The union's rake receipt is
   -- dated in the week the event started in, and says when it was banked.
   v_res:=public.increment_union_wallet(v_union,v_net,NULL,NULL);
   IF COALESCE((v_res->>'success')::boolean,false) THEN
    INSERT INTO public.union_wallet_transactions
     (union_id,club_id,amount,tx_type,wallet,direction,balance_after,notes,created_at)
    VALUES(v_union,v_t.club_id,v_net,'rake','rake_wallet','credit',(v_res->>'new_rake_wallet')::numeric,
     'Tournament rake: '||COALESCE(v_t.name,'tournament')||' [tournament '||p_tournament_id::text||']'
      ||' [counted in the week it started; banked '||to_char(transaction_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD HH24:MI:SS')||' UTC]',v_earned);
   END IF;
   END IF;
   IF COALESCE((v_res->>'success')::boolean,false) IS NOT TRUE THEN RAISE EXCEPTION 'tournament_fee_union_credit_failed' USING ERRCODE='23514'; END IF;
$n0_4$,
    $n0_5$     AND amount=v_net AND created_at=v_earned AND position($n0_5$,
    $n0_6$fn_recognize_accounting_tournament_fees(p_tournament_id,v_earned,v_t.club_id$n0_6$]);

SELECT pg_temp.wis_subst('public.fn_recognize_accounting_tournament_fees(uuid,timestamptz,uuid,uuid,uuid)',
  '48005212e5690fe916f57c3a4da9bf57', '9e9a6f20b9c6659bbcbcc8e6ace56459',
  ARRAY[$o1_0$ IF p_recognized_at IS NULL OR p_recognized_at IS DISTINCT FROM transaction_timestamp() THEN
$o1_0$],
  ARRAY[$n1_0$ -- WEEK IT STARTS (20261228): now, or the last instant of the week it started in.
 IF p_recognized_at IS NULL OR (p_recognized_at IS DISTINCT FROM transaction_timestamp()
  AND p_recognized_at IS DISTINCT FROM public.fn_accounting_tournament_start_week_instant(p_tournament_id,transaction_timestamp())) THEN
$n1_0$]);

SELECT pg_temp.wis_subst('public.fn_accounting_union_earned_plan_window(uuid,timestamptz,timestamptz)',
  '737ffac96388517d170c9962174f0222', 'c8fbc50b7d4ec82598c1506a2e43da1c',
  ARRAY[$o2_0$OR s.terms_at IS NULL OR s.terms_at>s.earned_at
$o2_0$],
  ARRAY[$n2_0$OR s.terms_at IS NULL
     -- WEEK IT STARTS (20261228): a late entry is charged after the cutoff its event is counted before.
     OR (s.terms_at>s.earned_at AND (s.source_type IS DISTINCT FROM 'tournament_fee_accrual'
      OR public.fn_accounting_tournament_charged_before_settled(s.tournament_id,s.earned_at,s.terms_at) IS NOT TRUE))
$n2_0$]);

SELECT pg_temp.wis_subst('public.fn_accounting_union_earned_plan_sets(uuid,timestamptz,timestamptz)',
  'dce90bd407404e6bf8e135874b7b9209', 'b7621e5ff9b9a1012d839d740f9824ac',
  ARRAY[$o3_0$OR s.terms_at IS NULL OR s.terms_at>s.earned_at
$o3_0$],
  ARRAY[$n3_0$OR s.terms_at IS NULL
     -- WEEK IT STARTS (20261228): a late entry is charged after the cutoff its event is counted before.
     OR (s.terms_at>s.earned_at AND (s.source_type IS DISTINCT FROM 'tournament_fee_accrual'
      OR public.fn_accounting_tournament_charged_before_settled(s.tournament_id,s.earned_at,s.terms_at) IS NOT TRUE))
$n3_0$]);

SELECT pg_temp.wis_subst('public.fn_accounting_union_earned_plan_v3(uuid,timestamptz,timestamptz)',
  '2e2964a690f5e500cf128d7a7c7fbbd4', '7140ea5343f48cab7576cc82d462aa97',
  ARRAY[$o4_0$OR s.terms_at IS NULL OR s.terms_at>s.earned_at
$o4_0$],
  ARRAY[$n4_0$OR s.terms_at IS NULL
     -- WEEK IT STARTS (20261228): a late entry is charged after the cutoff its event is counted before.
     OR (s.terms_at>s.earned_at AND (s.source_type IS DISTINCT FROM 'tournament_fee_accrual'
      OR public.fn_accounting_tournament_charged_before_settled(s.tournament_id,s.earned_at,s.terms_at) IS NOT TRUE))
$n4_0$]);

SELECT pg_temp.wis_subst('public.fn_accounting_tournament_week_quality(uuid,timestamptz,timestamptz)',
  'c9e08ef6460bc1b9d27af7339f3c42cc', '45902b77ce3a63c6bfa89bf9d8ce0998',
  ARRAY[$o5_0$    b.settled_at AS bank_at,b.amount AS bank_amount$o5_0$,
    $o5_1$     OR s.charged_at>s.receipt_recognized_at
$o5_1$,
    $o5_2$s.contract) OR s.charged_at>event.recognized_at
$o5_2$],
  ARRAY[$n5_0$    -- WEEK IT STARTS (20261228): an event counted in the week it started is banked there.
    CASE WHEN r.recognized_at<b.settled_at AND r.status='recognized'
      AND r.recognized_at=public.fn_accounting_tournament_start_week_instant(c.tournament_id,b.settled_at)
     THEN r.recognized_at ELSE b.settled_at END AS bank_at,b.amount AS bank_amount$n5_0$,
    $n5_1$     OR (s.charged_at>s.receipt_recognized_at
      AND public.fn_accounting_tournament_charged_before_settled(s.tournament_id,s.receipt_recognized_at,s.charged_at) IS NOT TRUE)
$n5_1$,
    $n5_2$s.contract)
    OR (s.charged_at>event.recognized_at
     AND public.fn_accounting_tournament_charged_before_settled(s.tournament_id,event.recognized_at,s.charged_at) IS NOT TRUE)
$n5_2$]);

SELECT pg_temp.wis_subst('smarter_private.weekly_closed_week_cash_settled(timestamptz)',
  'f6b9240180c1e13abe065d242c29ab4a', '2b3a3242db70b8899ae8354378b39c1c',
  ARRAY[$o6_0$    RETURN false;
  END IF;
  RETURN true;
END
$o6_0$],
  ARRAY[$n6_0$    RETURN false;
  END IF;
  -- WEEK IT STARTS (20261228): the closed week also waits for the events that
  -- started in it and still hold a fee, so the fee is in before it is prepared.
  IF smarter_private.closed_week_events_running(p_end, true) THEN
    RETURN false;
  END IF;
  RETURN true;
END
$n6_0$]);

SELECT pg_temp.wis_subst('smarter_private.weekly_pnl_precertify(timestamptz,timestamptz)',
  '2e54746db9e1638b9bba8549f587d382', 'c18dfd1f8326ce8fa2868c249b79f160',
  ARRAY[$o7_0$    OR smarter_private.weekly_closed_week_cash_settled(p_end) IS DISTINCT FROM true
$o7_0$],
  ARRAY[$n7_0$    OR smarter_private.weekly_closed_week_cash_settled(p_end) IS DISTINCT FROM true
    -- WEEK IT STARTS (20261228): a running event's result is not known yet; that is not a blocked book.
    OR smarter_private.closed_week_events_running(p_end, false)
$n7_0$]);

SELECT pg_temp.wis_subst('public.fn_union_rake_ledger_totals(uuid)',
  'c5e327c876e89f0fdad4eda8c29c96e3', 'b1b2f054c8ca2917e8fb4ca47c0ee319',
  ARRAY[$o8_0$  v_target timestamptz := now() - interval '1 hour';
$o8_0$],
  ARRAY[$n8_0$  -- WEEK IT STARTS (20261228): a receipt may be dated up to a day back (a fee
  -- counted in the week its event started), so the fold stays behind that.
  v_target timestamptz := now() - interval '26 hours';
$n8_0$]);

SELECT pg_temp.wis_subst('public.fn_union_rake_ledger_checkpoint_verify(uuid)',
  '791fb45894e93f78df415f79141ade89', 'b432d58eb7ce0264efc81a0a34e7f9d3',
  ARRAY[$o9_0$  v_target   timestamptz := now() - interval '1 hour';
$o9_0$,
    $o9_1$  IF v_old_as_of IS NOT NULL THEN
$o9_1$],
  ARRAY[$n9_0$  -- WEEK IT STARTS (20261228): a receipt may be dated up to a day back (a fee
  -- counted in the week its event started), so the fold stays behind that.
  v_target   timestamptz := now() - interval '26 hours';
$n9_0$,
    $n9_1$  -- A checkpoint ahead of the target (the hour-old one this replaces) has no tail to compare.
  IF v_old_as_of IS NOT NULL AND v_old_as_of <= v_target THEN
$n9_1$]);

SELECT pg_temp.wis_subst('public.fn_union_pnl_boundary(uuid,timestamptz)',
  '62c86dc034062e55790618be187d3eb4', '784649fe0f1704d1cd0105251c3dcfc5',
  ARRAY[$o10_0$ seat_credit_total numeric;
$o10_0$,
    $o10_1$  first_op:=public.fn_union_pnl_first_inventory_operation('tournaments',(t->>'id')::uuid,v_proj);
$o10_1$],
  ARRAY[$n10_0$ seat_credit_total numeric;
 sw record; sw_missing int; sw_holdings jsonb; sw_booked timestamptz; sw_until timestamptz;
$n10_0$,
    $n10_1$  -- WEEK IT STARTS (20261228): from this boundary on, an event that started
  -- before the cutoff belongs to the closing week with its whole result
  -- (owner, 2026-11-14). It is held at what it still moves after the cutoff:
  -- prizes and refunds paid and seats awarded, less entries and seats taken
  -- into it. With its flows before the cutoff that is the whole event in the
  -- week it started; the next week opens with the same amount and its own
  -- flows bring it to zero, so nothing is counted twice or dropped. An event
  -- whose fee could not be counted in that week (it ended after the payout was
  -- booked) keeps the original holding below: fee and result never split. So
  -- does every event that had not settled when the payout was booked, with or
  -- without a fee: a stuck event never holds the union's invoices. The answer
  -- never moves afterwards, because settling later is settling after the
  -- booking (three minutes outlast any settlement already under way then).
  -- Before the booking, not finished, not settled or still owing a player is
  -- refused, never guessed.
  -- Money moved after the booking and the settlement stays in the week it moves in: the
  -- closed week's figure is final by then, and this one must stay equal to it.
  IF p_at>='2027-01-04 08:00:00+00'::timestamptz THEN
   SELECT x.started_at,upper(COALESCE(x.status,'')) AS status,r.recognized_at,r.net_rake,
     EXISTS(SELECT 1 FROM public.accounting_tournament_fee_sources fs WHERE fs.tournament_id=x.id) AS has_fees
    INTO sw FROM public.tournaments x LEFT JOIN public.accounting_tournament_fee_recognitions r ON r.tournament_id=x.id
    WHERE x.id=(t->>'id')::uuid;
   SELECT min(b.money_starts_at) INTO sw_booked FROM public.weekly_accounting_payout_pauses b
    WHERE b.period_end=p_at AND b.instance_id='weekly-payout-rounds';
   SELECT CASE WHEN sw_booked IS NULL THEN 'infinity' ELSE GREATEST(sw_booked,max(z.settled_at)+interval '1 microsecond') END
    INTO sw_until FROM public.tournament_rake_settlements z WHERE z.tournament_id=(t->>'id')::uuid;
   IF sw.started_at<p_at AND (sw_booked IS NULL OR sw.recognized_at<sw_booked
     OR (sw.recognized_at IS NULL AND clock_timestamp()<sw_booked+interval '3 minutes')) THEN
    IF sw.status NOT IN('COMPLETED','CANCELLED','CANCELED') THEN
     issues:=issues||jsonb_build_array(jsonb_build_object('reason','event_started_before_boundary_not_finished','tournament_id',t->'id')); CONTINUE;
    END IF;
    IF sw.recognized_at IS NULL AND sw.has_fees THEN
     issues:=issues||jsonb_build_array(jsonb_build_object('reason','event_started_before_boundary_fee_not_recognized','tournament_id',t->'id')); CONTINUE;
    END IF;
    IF sw.recognized_at IS NULL OR sw.net_rake=0 OR sw.recognized_at<p_at THEN
     IF EXISTS(SELECT 1 FROM public.tournament_obligations o WHERE o.tournament_id=(t->>'id')::uuid AND o.amount_owed>o.amount_paid) THEN
      issues:=issues||jsonb_build_array(jsonb_build_object('reason','event_started_before_boundary_prize_unpaid','tournament_id',t->'id')); CONTINUE;
     END IF;
     IF EXISTS(SELECT 1 FROM public.tournament_participant_funding_receipts r
       JOIN public.union_pnl_transaction_frames b ON b.transaction_id=r.transaction_id
       WHERE r.tournament_id=(t->>'id')::uuid AND b.observed_at>=p_at AND r.asset IS DISTINCT FROM 'chips') THEN
      issues:=issues||jsonb_build_array(jsonb_build_object('reason','event_started_before_boundary_nonchip_entry','tournament_id',t->'id')); CONTINUE;
     END IF;
     SELECT count(*) FILTER(WHERE q.club IS NULL OR q.usr IS NULL),
      COALESCE(jsonb_agg(jsonb_build_object('club_id',q.club,'user_id',q.usr,'amount',q.amt,'kind','deferred_tournament_result',
        'source_id',t->'id','basis','start_week_remaining_result') ORDER BY q.club,q.usr)
       FILTER(WHERE q.club IS NOT NULL AND q.usr IS NOT NULL AND q.amt<>0),'[]'::jsonb)
      INTO sw_missing,sw_holdings
      FROM (SELECT y.club,y.usr,sum(y.amt) amt FROM (
        SELECT c.credited_club_id club,c.user_id usr,c.amount amt FROM public.tournament_accounting_credit_receipts c
         JOIN public.union_pnl_transaction_frames b ON b.transaction_id=c.transaction_id
         WHERE c.tournament_id=(t->>'id')::uuid AND b.observed_at>=p_at AND b.observed_at<sw_until
        UNION ALL
        SELECT r2.source_wallet_club_id,r2.user_id,r2.amount_paid_now FROM public.tournament_refund_tranches r2
         JOIN public.union_pnl_transaction_frames b ON b.transaction_id=r2.transaction_id
         WHERE r2.tournament_id=(t->>'id')::uuid AND b.observed_at>=p_at AND b.observed_at<sw_until
          AND NOT EXISTS(SELECT 1 FROM public.tournament_accounting_credit_receipts c WHERE c.ledger_id=r2.credit_ledger_id)
        UNION ALL
        -- A seat this event awards is its prize; the seat's target opens with it.
        SELECT public.fn_union_pnl_satellite_seat_owner((l.metadata->>'registration_id')::uuid,l.to_entity_id),
         (l.metadata->>'user_id')::uuid,l.amount
         FROM public.chip_ledger l WHERE l.from_type='prize_liability' AND l.from_entity_id=(t->>'id')::uuid
          AND l.status='posted' AND l.row_hash IS NOT NULL AND l.created_at>=p_at AND l.created_at<sw_until
          AND l.category='tournament_buyin' AND l.to_type='prize_liability' AND l.metadata->>'kind'='satellite_seat_pool_transfer'
        UNION ALL
        SELECT public.fn_union_pnl_satellite_seat_owner((l.metadata->>'registration_id')::uuid,(t->>'id')::uuid),
         (l.metadata->>'user_id')::uuid,-l.amount
         FROM public.chip_ledger l WHERE l.to_type='prize_liability' AND l.to_entity_id=(t->>'id')::uuid
          AND l.status='posted' AND l.row_hash IS NOT NULL AND l.created_at>=p_at AND l.created_at<sw_until
          AND l.category='tournament_buyin' AND l.from_type='prize_liability' AND l.metadata->>'kind'='satellite_seat_pool_transfer'
        UNION ALL
        SELECT public.fn_union_pnl_tournament_entry_club_of(r.asset,r.amount,r.funding_club_id,r.ledger_id,r.entitlement_id,r.registration_snapshot),
         r.user_id,-r.amount
         FROM public.tournament_participant_funding_receipts r
         JOIN public.union_pnl_transaction_frames b ON b.transaction_id=r.transaction_id
         WHERE r.tournament_id=(t->>'id')::uuid AND b.observed_at>=p_at AND b.observed_at<sw_until AND r.asset='chips'
       ) y GROUP BY y.club,y.usr) q;
     IF sw_missing>0 THEN
      issues:=issues||jsonb_build_array(jsonb_build_object('reason','event_started_before_boundary_club_or_player_missing','tournament_id',t->'id')); CONTINUE;
     END IF;
     holdings:=holdings||sw_holdings;
     CONTINUE;
    END IF;
   END IF;
  END IF;
  first_op:=public.fn_union_pnl_first_inventory_operation('tournaments',(t->>'id')::uuid,v_proj);
$n10_1$]);

SELECT pg_temp.wis_subst('smarter_private.original_inventory_proof_sources_match()',
  '7f572f5b184fb9893307a83c3ef980e0', '5b41a9aeeface5f137bde274180fafad',
  ARRAY[$o11_0$62c86dc034062e55790618be187d3eb4$o11_0$],
  ARRAY[$n11_0$784649fe0f1704d1cd0105251c3dcfc5$n11_0$]);

-- Read-only probe: an ordinary finish keeps its own instant, and so does every
-- finish before the changeover.
DO $probe$
DECLARE v_id uuid; v_at timestamptz;
BEGIN
  IF public.fn_union_week_start('2027-01-04 08:00:00+00'::timestamptz) <> '2027-01-04 08:00:00+00'::timestamptz THEN
    RAISE EXCEPTION 'WEEK_IT_STARTS_CHANGEOVER_IS_NOT_A_CUTOFF' USING ERRCODE = '55000';
  END IF;
  IF public.fn_accounting_tournament_start_week_instant(gen_random_uuid(), '2027-01-04 09:00:00+00') <> '2027-01-04 09:00:00+00'::timestamptz THEN
    RAISE EXCEPTION 'WEEK_IT_STARTS_PROBE: an unknown event moved' USING ERRCODE = '55000';
  END IF;
  SELECT r.tournament_id, r.recognized_at INTO v_id, v_at
    FROM public.accounting_tournament_fee_recognitions r ORDER BY r.recognized_at DESC LIMIT 1;
  IF v_id IS NOT NULL AND public.fn_accounting_tournament_start_week_instant(v_id, v_at) <> v_at THEN
    RAISE EXCEPTION 'WEEK_IT_STARTS_PROBE: a settled event moved' USING ERRCODE = '55000';
  END IF;
  IF smarter_private.original_inventory_proof_sources_match() IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'WEEK_IT_STARTS_PROOF_SOURCES_DIFFER' USING ERRCODE = '55000';
  END IF;
END
$probe$;


COMMIT;
