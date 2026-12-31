-- Union leaderboard prizes go to real players, across the top ten.
--
-- WHY. Dan was shown a written list on 2026-12-30 whose first item read "Prizes
-- go to real players only; Horses stay ranked" and whose second read "The 500
-- chips split across the top 10", with the line "That also approves the two
-- changes that are your call: Horses can't win prizes, and the 500 chips pay 10
-- places instead of 3." His answer, 21:47 Chicago: "FULLY BUILD, FIX AND
-- ENHANCE ALL OF THESE". Measured the week of Dec 20: the best Horse dealt
-- 8,810 hands and the best real player 901, so every chip of a prize offered to
-- players went back to the house.
--
-- THIS IS ONE NARROW EXCEPTION TO CLAUDE.md 10.5, and nothing else changes for a
-- Horse: it keeps its rank, its history and everything else it earns. It covers
-- the leaderboard prizes of a UNION board, for rounds that start on or after
-- 2027-01-03. A round already promised or paid is untouched, and a club's own
-- board is untouched. The whole rule is one function,
-- smarter_private.leaderboard_pays_real_players; returning false turns it off.
--
-- ALSO HERE, each found while reading the payout path:
--   * A prize was credited to the club wallet holding most chips, which for
--     seven real Midway players is at a club outside the union. The credit key
--     already names the board; the wallet now comes from that board.
--   * A failed settlement was written to a table nobody reads and was not tried
--     again for a week, because its cron runs once, on Monday at 2 AM. A failure
--     now raises a financial alert at once and an hourly check retries it.
--   * A winner with an open account review was paid before anybody looked.
--   * A winner was never told.
--
-- @live-proof: md5(pg_get_functiondef('public.fn_payout_leaderboard(uuid,text,text,timestamptz,timestamptz)'::regprocedure)) = '1aae297d9a8d25f3358583ddd7e21c08'
-- @live-proof: md5(pg_get_functiondef('public.fn_credit_player_wallet_once(uuid,numeric,text)'::regprocedure)) = '0d3a65ef7d46e0afa9cc5f82c0aeabc8'
-- @live-proof: md5(pg_get_functiondef('public.fn_get_leaderboard_settlement_status(uuid,text,date)'::regprocedure)) = 'ccd9dcf952735ca382559514650c3194'
-- @live-proof: (SELECT count(*) FROM public.leaderboard_reward_program_versions WHERE id='b7d1f0c2-5a34-4e0b-9c61-3f2a8d7e6103' AND rewards_enabled AND jsonb_array_length(weekly_prizes)=10 AND public.fn_leaderboard_program_commitment(true,weekly_prizes,monthly_prizes)=500) = 1
-- @live-proof: (SELECT count(*) FROM cron.job WHERE active AND jobname IN ('ca-leaderboard-payout-watch-hourly','ca-leaderboard-last-day-reminder')) = 2
BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='8s';

CREATE TABLE public.leaderboard_prize_holds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_id uuid NOT NULL REFERENCES public.leaderboard_payout_batches(id) ON DELETE RESTRICT,
  club_id uuid NOT NULL,
  period text NOT NULL CHECK (period IN ('weekly','monthly')),
  period_start date NOT NULL,
  user_id uuid NOT NULL,
  place integer NOT NULL CHECK (place >= 1),
  amount numeric(18,2) NOT NULL CHECK (amount > 0),
  program_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'held' CHECK (status IN ('held','released','withheld')),
  held_at timestamptz NOT NULL DEFAULT now(),
  decided_at timestamptz,
  decision text,
  CHECK ((status = 'held') = (decided_at IS NULL)),
  UNIQUE (batch_id, user_id)
);
COMMENT ON TABLE public.leaderboard_prize_holds IS
  'A leaderboard prize whose winner has an open account review. Paid when the review closes; written only by the settlement and the hourly check.';
CREATE INDEX leaderboard_prize_holds_open_idx ON public.leaderboard_prize_holds (held_at) WHERE status = 'held';

CREATE TABLE public.leaderboard_reminders_sent (
  club_id uuid NOT NULL,
  period_start date NOT NULL,
  user_id uuid NOT NULL,
  sent_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (club_id, period_start, user_id)
);
COMMENT ON TABLE public.leaderboard_reminders_sent IS
  'One last-day leaderboard reminder per player per round.';

ALTER TABLE public.leaderboard_prize_holds ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.leaderboard_reminders_sent ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.leaderboard_prize_holds, public.leaderboard_reminders_sent FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.leaderboard_prize_holds, public.leaderboard_reminders_sent TO service_role;

-- THE RULE, in one place.
CREATE FUNCTION smarter_private.leaderboard_pays_real_players(p_club_id uuid, p_period_start date)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public','pg_temp' AS $f$
  SELECT p_period_start >= DATE '2027-01-03'
     AND EXISTS (SELECT 1 FROM public.clubs c WHERE c.id = p_club_id AND COALESCE(c.is_union, false));
$f$;

-- Who may win a union board's prize: an active player of one of its clubs who is
-- not house operated and is not platform staff (the owner's own test accounts).
CREATE FUNCTION smarter_private.leaderboard_prize_field(p_union_id uuid)
RETURNS TABLE(user_id uuid) LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public','pg_temp' AS $f$
  SELECT DISTINCT cm.user_id
    FROM public.union_clubs uc
    JOIN public.club_members cm ON cm.club_id = uc.club_id AND cm.status IN ('active','approved')
    JOIN public.profiles p ON p.id = cm.user_id
   WHERE uc.union_id = p_union_id
     AND p.is_horse IS NOT TRUE
     AND NOT public.fn_anti_cheat_is_staff(cm.user_id)
     AND public.fn_ca_listed_player(cm.user_id);
$f$;

-- An open account review that is strong enough to hold a prize.
CREATE FUNCTION smarter_private.leaderboard_prize_under_review(p_user_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public','pg_temp' AS $f$
  SELECT EXISTS (SELECT 1 FROM public.anti_cheat_flags f
    WHERE f.player_id = p_user_id AND COALESCE(f.status,'open') = 'open'
      AND f.flag_type IN ('multi_account','collusion') AND f.severity IN ('high','critical'));
$f$;

CREATE FUNCTION smarter_private.leaderboard_prize_wallet_club(p_user_id uuid, p_board_id uuid)
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public','pg_temp' AS $f$
  SELECT cm.club_id FROM public.club_members cm
   WHERE cm.user_id = p_user_id AND cm.status IN ('active','approved')
     AND (cm.club_id = p_board_id AND NOT EXISTS (SELECT 1 FROM public.clubs c WHERE c.id = p_board_id AND c.is_union)
       OR EXISTS (SELECT 1 FROM public.union_clubs uc WHERE uc.union_id = p_board_id AND uc.club_id = cm.club_id))
   ORDER BY COALESCE(cm.chip_balance,0) DESC, cm.joined_at ASC NULLS LAST, cm.club_id LIMIT 1;
$f$;

DO $patch$
DECLARE
  v_def text;
  v_old text;
  v_new text;
BEGIN
  SELECT pg_get_functiondef('public.fn_payout_leaderboard(uuid,text,text,timestamptz,timestamptz)'::regprocedure) INTO v_def;
  IF md5(v_def)<>'3472de2965fa4a6b429b3c0eec448515' THEN RAISE EXCEPTION 'PRIZE_RULES_PREIMAGE_PAYOUT'; END IF;
  v_old:=$o1$  v_batch_id uuid;
$o1$;
  v_new:=$n1$  v_batch_id uuid;
  v_real_players boolean;
  v_paid_count integer := 0;
$n1$;
  IF cardinality(string_to_array(v_def,v_old))<>2 THEN RAISE EXCEPTION 'PRIZE_RULES_SOURCE_1'; END IF;
  v_def:=replace(v_def,v_old,v_new);
  v_old:=$o2$  WITH board AS MATERIALIZED (
    SELECT ranked.user_id, ranked.rank
    FROM jsonb_to_recordset(v_board) AS ranked(user_id uuid, rank integer, qualified boolean)
    WHERE ranked.qualified
  )$o2$;
  v_new:=$n2$  -- A union round from the rule date on pays the best placed players who may
  -- win: the board keeps every rank, the prize places count eligible players.
  v_real_players := smarter_private.leaderboard_pays_real_players(p_club_id, v_start);
  WITH board AS MATERIALIZED (
    SELECT ranked.user_id,
      CASE WHEN v_real_players THEN rank() OVER (ORDER BY ranked.rank)::integer
           ELSE ranked.rank END AS rank
    FROM jsonb_to_recordset(v_board) AS ranked(user_id uuid, rank integer, qualified boolean)
    WHERE ranked.qualified
      AND (NOT v_real_players OR ranked.user_id IN (
        SELECT field.user_id FROM smarter_private.leaderboard_prize_field(p_club_id) field))
  )$n2$;
  IF cardinality(string_to_array(v_def,v_old))<>2 THEN RAISE EXCEPTION 'PRIZE_RULES_SOURCE_2'; END IF;
  v_def:=replace(v_def,v_old,v_new);
  v_old:=$o3$  -- Freeze the exact resolved program, selected inputs and awards before funds.
$o3$;
  v_new:=$n3$  -- A winner with an open account review keeps the place and the prize, and is
  -- paid when the review closes. Everybody else is paid now.
  IF v_real_players THEN
    SELECT COALESCE(jsonb_agg(CASE WHEN smarter_private.leaderboard_prize_under_review((item.value ->> 'user_id')::uuid)
             THEN item.value || jsonb_build_object('held', true) ELSE item.value END ORDER BY item.ordinality), '[]'::jsonb)
      INTO v_winners FROM jsonb_array_elements(v_winners) WITH ORDINALITY item;
  END IF;
  SELECT COALESCE(sum((item.value ->> 'amount')::numeric), 0), count(*)::integer
    INTO v_total, v_paid_count
    FROM jsonb_array_elements(v_winners) item WHERE NOT (item.value ? 'held');

  -- Freeze the exact resolved program, selected inputs and awards before funds.
$n3$;
  IF cardinality(string_to_array(v_def,v_old))<>2 THEN RAISE EXCEPTION 'PRIZE_RULES_SOURCE_3'; END IF;
  v_def:=replace(v_def,v_old,v_new);
  v_old:=$o4$    v_total, 0, v_promo_debit, 0, jsonb_array_length(v_winners),
$o4$;
  v_new:=$n4$    v_total, 0, v_promo_debit, 0, v_paid_count,
$n4$;
  IF cardinality(string_to_array(v_def,v_old))<>2 THEN RAISE EXCEPTION 'PRIZE_RULES_SOURCE_4'; END IF;
  v_def:=replace(v_def,v_old,v_new);
  v_old:=$o5$  FOR v_winner IN SELECT value FROM jsonb_array_elements(v_winners)
  LOOP
$o5$;
  v_new:=$n5$  INSERT INTO public.leaderboard_prize_holds (batch_id, club_id, period, period_start, user_id, place, amount, program_id)
    SELECT v_batch_id, p_club_id, p_period, v_start, (item.value ->> 'user_id')::uuid,
      (item.value ->> 'rank')::integer, (item.value ->> 'amount')::numeric, (v_plan ->> 'program_id')::uuid
    FROM jsonb_array_elements(v_winners) item WHERE item.value ? 'held';

  FOR v_winner IN SELECT item.value FROM jsonb_array_elements(v_winners) item WHERE NOT (item.value ? 'held')
  LOOP
$n5$;
  IF cardinality(string_to_array(v_def,v_old))<>2 THEN RAISE EXCEPTION 'PRIZE_RULES_SOURCE_5'; END IF;
  v_def:=replace(v_def,v_old,v_new);
  v_old:=$o6$    'winner_count', jsonb_array_length(v_winners),
$o6$;
  v_new:=$n6$    'winner_count', v_paid_count,
    'held_count', jsonb_array_length(v_winners) - v_paid_count,
$n6$;
  IF cardinality(string_to_array(v_def,v_old))<>2 THEN RAISE EXCEPTION 'PRIZE_RULES_SOURCE_6'; END IF;
  v_def:=replace(v_def,v_old,v_new);
  IF md5(v_def)<>'1aae297d9a8d25f3358583ddd7e21c08' THEN RAISE EXCEPTION 'PRIZE_RULES_POSTIMAGE_PAYOUT %',md5(v_def); END IF;
  EXECUTE v_def;

  SELECT pg_get_functiondef('public.fn_credit_player_wallet_once(uuid,numeric,text)'::regprocedure) INTO v_def;
  IF md5(v_def)<>'32756376b0aeabd8637487d8250c77ea' THEN RAISE EXCEPTION 'PRIZE_RULES_PREIMAGE_CREDIT'; END IF;
  v_old:=$o7$    IF v_club IS NULL THEN
      v_club := public.fn_player_home_club(p_user_id, NULL);
    END IF;

    IF v_club IS NOT NULL THEN$o7$;
  v_new:=$n7$    /* A LEADERBOARD PRIZE LANDS WHERE THE BOARD BELONGS (20261231034954). The
       key names the board; a union's prize goes to one of that union's clubs,
       a club's prize to that club, never to a wallet at an outside club. */
    IF p_idempotency_key LIKE 'leaderboard:%' THEN
      v_club := smarter_private.leaderboard_prize_wallet_club(
        p_user_id, split_part(p_idempotency_key, ':', 2)::uuid);
    END IF;

    IF v_club IS NULL THEN
      v_club := public.fn_player_home_club(p_user_id, NULL);
    END IF;

    IF v_club IS NOT NULL THEN$n7$;
  IF cardinality(string_to_array(v_def,v_old))<>2 THEN RAISE EXCEPTION 'PRIZE_RULES_SOURCE_7'; END IF;
  v_def:=replace(v_def,v_old,v_new);
  IF md5(v_def)<>'0d3a65ef7d46e0afa9cc5f82c0aeabc8' THEN RAISE EXCEPTION 'PRIZE_RULES_POSTIMAGE_CREDIT %',md5(v_def); END IF;
  EXECUTE v_def;

  SELECT pg_get_functiondef('public.fn_get_leaderboard_settlement_status(uuid,text,date)'::regprocedure) INTO v_def;
  IF md5(v_def)<>'efbabda1f65e82d251fd31249f2dc995' THEN RAISE EXCEPTION 'PRIZE_RULES_PREIMAGE_STATUS'; END IF;
  v_old:=$o8$      'winner_count', v_batch.winner_count+$o8$;
  v_new:=$n8$      'under_review_count', (SELECT count(*) FROM public.leaderboard_prize_holds h WHERE h.batch_id=v_batch.id AND h.status='held'),
      'released_after_review', (SELECT COALESCE(sum(h.amount),0) FROM public.leaderboard_prize_holds h WHERE h.batch_id=v_batch.id AND h.status='released'),
      'winner_count', v_batch.winner_count+$n8$;
  IF cardinality(string_to_array(v_def,v_old))<>2 THEN RAISE EXCEPTION 'PRIZE_RULES_SOURCE_8'; END IF;
  v_def:=replace(v_def,v_old,v_new);
  IF md5(v_def)<>'ccd9dcf952735ca382559514650c3194' THEN RAISE EXCEPTION 'PRIZE_RULES_POSTIMAGE_STATUS %',md5(v_def); END IF;
  EXECUTE v_def;

END
$patch$;

-- TELL THE WINNER. A failed notice never undoes a payment.
CREATE FUNCTION smarter_private.leaderboard_prize_notice(p_event text, p_user_id uuid, p_club_id uuid, p_batch_id uuid,
  p_period text, p_place integer, p_amount numeric, p_held boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_temp' AS $f$
DECLARE v_name text; v_slug text; v_notice jsonb; v_error text; v_state text;
BEGIN
  SELECT c.name, c.slug INTO v_name, v_slug FROM public.clubs c WHERE c.id = p_club_id;
  v_notice := jsonb_build_object(
    'title', CASE WHEN p_held THEN 'Your Leaderboard Prize Is Being Reviewed'
                  ELSE format('You Finished %s On The Leaderboard', public.fn_ca_ordinal(p_place)) END,
    'message', CASE WHEN p_held
      THEN format('You Finished %s On The %s Leaderboard. Your Prize Is Held For A Short Account Review And Is Paid When It Clears.', public.fn_ca_ordinal(p_place), COALESCE(v_name,'Club'))
      ELSE format('You Won %s Chips For %s Place On The %s %s Leaderboard. They Are Already In Your Wallet.',
        trim_scale(p_amount)::text, public.fn_ca_ordinal(p_place), COALESCE(v_name,'Club'), initcap(p_period)) END,
    'link', '/hub/club-arena/leaderboard?club=' || COALESCE(v_slug, p_club_id::text),
    'data', jsonb_build_object('club_id', p_club_id, 'batch_id', p_batch_id, 'place', p_place, 'amount', p_amount, 'held', p_held));
  INSERT INTO public.notifications(id, user_id, type, title, message, data, link)
  VALUES (smarter_private.notification_producer_id('leaderboard-prize', p_event), p_user_id, 'leaderboard_prize',
    v_notice->>'title', v_notice->>'message', v_notice->'data', v_notice->>'link')
  ON CONFLICT (id) DO NOTHING;
EXCEPTION WHEN OTHERS THEN
  GET STACKED DIAGNOSTICS v_error = MESSAGE_TEXT, v_state = RETURNED_SQLSTATE;
  BEGIN
    PERFORM smarter_private.notification_producer_failed('leaderboard-prize', p_event, v_notice, v_state, v_error);
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'leaderboard prize notice % failed and its receipt failed: % / %', p_event, v_error, SQLERRM;
  END;
END $f$;

CREATE FUNCTION public.trg_ca_notify_leaderboard_prize() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_temp' AS $f$
BEGIN
  PERFORM smarter_private.leaderboard_prize_notice('paid:' || NEW.id::text, NEW.user_id, NEW.club_id, NEW.batch_id,
    NEW.period, NEW.rank, NEW.payout_amount, false);
  RETURN NULL;
END $f$;
CREATE TRIGGER ca_notify_leaderboard_prize AFTER INSERT ON public.leaderboard_payouts
  FOR EACH ROW EXECUTE FUNCTION public.trg_ca_notify_leaderboard_prize();

CREATE FUNCTION public.trg_ca_notify_leaderboard_prize_held() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_temp' AS $f$
BEGIN
  PERFORM smarter_private.leaderboard_prize_notice('held:' || NEW.batch_id::text || ':' || NEW.user_id::text, NEW.user_id,
    NEW.club_id, NEW.batch_id, NEW.period, NEW.place, NEW.amount, true);
  RETURN NULL;
END $f$;
CREATE TRIGGER ca_notify_leaderboard_prize_held AFTER INSERT ON public.leaderboard_prize_holds
  FOR EACH ROW EXECUTE FUNCTION public.trg_ca_notify_leaderboard_prize_held();

-- One open alert per subject, however often the hourly check sees it.
CREATE FUNCTION smarter_private.leaderboard_alert(p_subject text, p_message text, p_context jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_temp' AS $f$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.financial_alerts a WHERE a.source = 'leaderboard_payout'
      AND NOT a.resolved AND a.context->>'subject' = p_subject) THEN
    INSERT INTO public.financial_alerts(severity, source, message, context)
    VALUES ('critical', 'leaderboard_payout', p_message, p_context || jsonb_build_object('subject', p_subject));
  END IF;
END $f$;

CREATE FUNCTION public.trg_ca_leaderboard_payout_failed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_temp' AS $f$
DECLARE v_subject text := format('%s:%s:%s', NEW.club_id, NEW.period, NEW.period_start);
BEGIN
  IF NEW.resolved_at IS NULL THEN
    PERFORM smarter_private.leaderboard_alert(v_subject,
      format('A %s leaderboard payout failed and is retried every hour: %s', NEW.period, regexp_replace(COALESCE(NEW.error_message,'Unknown Error'), '^[A-Z_]+[|]', '')),
      jsonb_build_object('club_id', NEW.club_id, 'period', NEW.period, 'period_start', NEW.period_start, 'error_code', NEW.error_code));
  ELSE
    UPDATE public.financial_alerts SET resolved = true, resolved_at = now(), resolution = 'The Leaderboard Payout Completed On A Retry.'
     WHERE source = 'leaderboard_payout' AND NOT resolved AND context->>'subject' = v_subject;
  END IF;
  RETURN NULL;
END $f$;
CREATE TRIGGER ca_leaderboard_payout_failed AFTER INSERT OR UPDATE ON public.leaderboard_payout_failures
  FOR EACH ROW EXECUTE FUNCTION public.trg_ca_leaderboard_payout_failed();

-- Pays or withholds one held prize, once.
CREATE FUNCTION smarter_private.leaderboard_decide_hold(p_hold_id uuid) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_temp' AS $f$
DECLARE h public.leaderboard_prize_holds%ROWTYPE; b public.leaderboard_payout_batches%ROWTYPE; v_open boolean; v_actioned boolean; v_linked boolean; v_available numeric;
BEGIN
  SELECT * INTO h FROM public.leaderboard_prize_holds WHERE id = p_hold_id FOR UPDATE;
  IF NOT FOUND OR h.status <> 'held' THEN RETURN 'already_decided'; END IF;
  SELECT * INTO STRICT b FROM public.leaderboard_payout_batches WHERE id = h.batch_id;
  v_open := smarter_private.leaderboard_prize_under_review(h.user_id);
  -- A reviewer who ACTS on a flag after the prize was held has found against the account.
  v_actioned := EXISTS (SELECT 1 FROM public.anti_cheat_flags f WHERE f.player_id = h.user_id
    AND f.status = 'actioned' AND f.flag_type IN ('multi_account','collusion') AND f.reviewed_at >= h.held_at);
  IF v_actioned THEN
    UPDATE public.leaderboard_prize_holds SET status = 'withheld', decided_at = now(),
      decision = 'The account review found against this account.' WHERE id = h.id;
    RETURN 'withheld';
  END IF;
  IF v_open THEN
    IF now() < h.held_at + interval '3 days' THEN RETURN 'waiting'; END IF;
    -- Nobody closed the review in three days. The harm a second account does here
    -- is taking two places in one round; if no linked account did, the prize is paid.
    v_linked := EXISTS (
      SELECT 1 FROM public.anti_cheat_flags f
        JOIN (SELECT p.user_id FROM public.leaderboard_payouts p WHERE p.batch_id = h.batch_id
              UNION SELECT o.user_id FROM public.leaderboard_prize_holds o WHERE o.batch_id = h.batch_id) w ON w.user_id <> h.user_id
       WHERE f.player_id = h.user_id AND COALESCE(f.status,'open') = 'open'
         AND f.flag_type IN ('multi_account','collusion') AND position(w.user_id::text IN COALESCE(f.reason,'')) > 0);
    IF v_linked THEN
      PERFORM smarter_private.leaderboard_alert('hold:' || h.id::text,
        'Two linked accounts finished in the same leaderboard prizes. The held prize needs an account review.',
        jsonb_build_object('hold_id', h.id, 'club_id', h.club_id, 'user_id', h.user_id, 'amount', h.amount));
      RETURN 'needs_review';
    END IF;
  END IF;

  IF b.funding_owner_type = 'union' THEN
    SELECT COALESCE(promo_wallet,0) INTO v_available FROM public.union_wallets WHERE union_id = b.funding_union_id FOR UPDATE;
  ELSE
    SELECT COALESCE(promo_balance,0) INTO v_available FROM public.clubs WHERE id = b.club_id FOR NO KEY UPDATE;
  END IF;
  IF COALESCE(v_available,0) < h.amount THEN
    PERFORM smarter_private.leaderboard_alert('hold:' || h.id::text, 'A reviewed leaderboard prize is waiting for the promo wallet to cover it.',
      jsonb_build_object('hold_id', h.id, 'club_id', h.club_id, 'amount', h.amount, 'available', v_available));
    RETURN 'underfunded';
  END IF;
  PERFORM set_config('app.ledger_category', 'leaderboard_payout', true);
  PERFORM set_config('app.ledger_counterparty', 'leaderboard_round', true);
  PERFORM set_config('app.ledger_counterparty_entity', h.club_id::text, true);
  IF b.funding_owner_type = 'union' THEN
    UPDATE public.union_wallets SET promo_wallet = promo_wallet - h.amount, updated_at = now() WHERE union_id = b.funding_union_id;
  ELSE
    UPDATE public.clubs SET promo_balance = promo_balance - h.amount, updated_at = now() WHERE id = b.club_id;
  END IF;
  IF NOT public.fn_credit_and_log(h.user_id, h.amount,
      format('leaderboard:%s:%s:%s:%s', h.club_id, h.period, h.period_start, h.user_id), 'leaderboard_payout',
      format('%s Leaderboard, Rank %s, Paid After Review', initcap(h.period), h.place), h.program_id) THEN
    RAISE EXCEPTION 'LEADERBOARD_CREDIT_CONFLICT|Held Prize % Was Already Credited', h.id;
  END IF;
  INSERT INTO public.leaderboard_payouts (club_id, period, metric, start_date, end_date, user_id, rank, payout_amount, payout_currency, awarded_at, batch_id)
  VALUES (h.club_id, h.period, b.metric, b.period_start, b.period_end, h.user_id, h.place, h.amount, 'chips', now(), h.batch_id);
  UPDATE public.leaderboard_prize_holds SET status = 'released', decided_at = now(),
    decision = CASE WHEN v_open THEN 'Three days passed and no linked account won in the round.' ELSE 'The account review closed.' END WHERE id = h.id;
  UPDATE public.financial_alerts SET resolved = true, resolved_at = now(), resolution = 'The Held Prize Was Paid.'
   WHERE source = 'leaderboard_payout' AND NOT resolved AND context->>'subject' = 'hold:' || h.id::text;
  RETURN 'released';
END $f$;

-- Hourly: retry a failed or late round, decide held prizes, alert on what is stuck.
-- With a board named it looks at that board alone.
CREATE FUNCTION public.fn_ca_leaderboard_payout_watch(p_club_id uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_temp' AS $f$
DECLARE r record; v_retry boolean := false; v_late integer := 0; v_settled jsonb; v_decided integer := 0; v_answer text;
BEGIN
  IF public.fn_platform_frozen() THEN RETURN jsonb_build_object('success', true, 'skipped', 'Platform Frozen'); END IF;
  v_retry := EXISTS (SELECT 1 FROM public.leaderboard_payout_failures f WHERE f.resolved_at IS NULL AND (p_club_id IS NULL OR f.club_id = p_club_id));
  FOR r IN
    WITH latest AS (
      SELECT DISTINCT ON (v.club_id, w.period) v.club_id, w.period, w.start_date, w.end_date, v.rewards_enabled,
             CASE w.period WHEN 'weekly' THEN v.weekly_prizes ELSE v.monthly_prizes END AS prizes
        FROM public.leaderboard_reward_program_versions v
        CROSS JOIN LATERAL (
          SELECT 'weekly'::text AS period, x.start_date, x.end_date FROM public.fn_leaderboard_period_window('weekly',-1) x
          UNION ALL SELECT 'monthly', x.start_date, x.end_date FROM public.fn_leaderboard_period_window('monthly',-1) x) w
       WHERE CASE w.period WHEN 'weekly' THEN v.weekly_effective_from ELSE v.monthly_effective_from END <= w.start_date
         AND (p_club_id IS NULL OR v.club_id = p_club_id)
       ORDER BY v.club_id, w.period, v.version DESC)
    SELECT l.* FROM latest l
     WHERE l.rewards_enabled AND jsonb_array_length(l.prizes) > 0
       AND public.fn_leaderboard_payout_due_at(l.period, l.end_date) + interval '15 minutes' < now()
       AND NOT EXISTS (SELECT 1 FROM public.leaderboard_payout_batches b
         WHERE b.club_id = l.club_id AND b.period = l.period AND b.period_start = l.start_date)
  LOOP
    v_late := v_late + 1; v_retry := true;
  END LOOP;
  IF v_retry THEN
    v_settled := public.fn_settle_due_leaderboards();
    IF v_late > 0 AND COALESCE((v_settled->>'settled')::integer,0) = 0 THEN
      PERFORM smarter_private.leaderboard_alert('late', 'A leaderboard round is past its payout time and has not paid.',
        jsonb_build_object('late_rounds', v_late, 'last_attempt', v_settled));
    ELSIF COALESCE((v_settled->>'failed')::integer,0) = 0 THEN
      UPDATE public.financial_alerts SET resolved = true, resolved_at = now(), resolution = 'The Late Leaderboard Round Paid.'
       WHERE source = 'leaderboard_payout' AND NOT resolved AND context->>'subject' = 'late';
    END IF;
  END IF;
  FOR r IN SELECT h.id FROM public.leaderboard_prize_holds h WHERE h.status = 'held' AND (p_club_id IS NULL OR h.club_id = p_club_id) ORDER BY h.held_at LIMIT 200 LOOP
    BEGIN
      v_answer := smarter_private.leaderboard_decide_hold(r.id);
      IF v_answer IN ('released','withheld') THEN v_decided := v_decided + 1; END IF;
    EXCEPTION WHEN OTHERS THEN
      PERFORM smarter_private.leaderboard_alert('hold:' || r.id::text, 'A held leaderboard prize could not be decided: ' || SQLERRM,
        jsonb_build_object('hold_id', r.id));
    END;
  END LOOP;
  RETURN jsonb_build_object('success', true, 'late', v_late, 'settlement', v_settled, 'holds_decided', v_decided);
END $f$;

-- The prize places of the live round, as they stand now, and the caller's own.
CREATE FUNCTION public.fn_leaderboard_prize_standings(p_club_id uuid, p_period text DEFAULT 'weekly') RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public','pg_temp' AS $f$
DECLARE v_actor uuid := auth.uid(); v_start date; v_end date; v_plan jsonb; v_real boolean; v_places jsonb; v_me jsonb; v_metric text;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'Not Authenticated' USING ERRCODE = '42501'; END IF;
  IF p_period NOT IN ('weekly','monthly') THEN RAISE EXCEPTION 'Only Weekly And Monthly Prizes Are Supported' USING ERRCODE = '22023'; END IF;
  IF NOT public.fn_can_read_club_leaderboard(p_club_id) THEN RAISE EXCEPTION 'Leaderboard Access Denied' USING ERRCODE = '42501'; END IF;
  SELECT w.start_date, w.end_date INTO STRICT v_start, v_end FROM public.fn_leaderboard_period_window(p_period, 0) w;
  v_plan := public.fn_get_leaderboard_reward_plan(p_club_id, p_period, v_start);
  IF v_plan IS NULL OR NOT COALESCE((v_plan->>'rewards_enabled')::boolean, false) OR jsonb_array_length(COALESCE(v_plan->'prizes','[]'::jsonb)) = 0 THEN
    RETURN jsonb_build_object('active', false);
  END IF;
  v_metric := v_plan->>'payout_metric';
  v_real := smarter_private.leaderboard_pays_real_players(p_club_id, v_start);
  WITH field AS MATERIALIZED (
    SELECT f.user_id FROM smarter_private.leaderboard_prize_field(p_club_id) f WHERE v_real
  ), board AS MATERIALIZED (
    SELECT b.user_id, rank() OVER (ORDER BY b.rank)::integer AS place, b.hands_played,
      CASE v_metric WHEN 'hands_played' THEN b.hands_played WHEN 'tournaments_won' THEN b.tournaments_won
        WHEN 'roi' THEN CASE WHEN b.total_losses > 0 THEN round((b.total_winnings-b.total_losses)/b.total_losses*100,2) END
        ELSE round(b.total_winnings-b.total_losses,2) END AS value
    FROM public.fn_club_leaderboard_period_v2(p_club_id, v_metric, p_period, 1000000, 0) b
    WHERE b.qualified AND (NOT v_real OR b.user_id IN (SELECT user_id FROM field))
  ), prize AS (
    SELECT x.rank, x.amount FROM jsonb_to_recordset(v_plan->'prizes') AS x(rank integer, amount numeric)
  ), shared AS MATERIALIZED (
    SELECT t.place, t.tied, (SELECT COALESCE(sum(p.amount),0) FROM prize p WHERE p.rank >= t.place AND p.rank < t.place + t.tied) / t.tied AS amount
    FROM (SELECT place, count(*) AS tied FROM board GROUP BY place) t
  ), me AS (
    SELECT b.* FROM board b WHERE b.user_id = v_actor
  ), target AS (
    -- The worst paid place that is still better than the caller's own.
    SELECT b.place, b.value, s.amount FROM board b JOIN shared s ON s.place = b.place
    WHERE s.amount > 0 AND b.place < COALESCE((SELECT place FROM me), 2147483647) ORDER BY b.place DESC LIMIT 1
  )
  SELECT COALESCE((SELECT jsonb_agg(jsonb_build_object('place', b.place, 'user_id', b.user_id, 'value', b.value, 'amount', trunc(s.amount,2)) ORDER BY b.place, b.user_id)
                     FROM board b JOIN shared s ON s.place = b.place WHERE s.amount > 0), '[]'::jsonb),
    jsonb_build_object(
      'eligible', NOT v_real OR v_actor IN (SELECT user_id FROM field),
      'place', (SELECT place FROM me), 'value', (SELECT value FROM me),
      'amount', (SELECT trunc(s.amount,2) FROM me m JOIN shared s ON s.place = m.place),
      'next_place', (SELECT place FROM target), 'next_amount', (SELECT trunc(amount,2) FROM target), 'next_value', (SELECT value FROM target),
      'open_places', GREATEST((SELECT max(rank) FROM prize) - (SELECT count(*) FROM board)::integer, 0))
  INTO v_places, v_me;
  RETURN jsonb_build_object('active', true, 'period', p_period, 'period_start', v_start, 'period_end', v_end,
    'pays_at', public.fn_leaderboard_payout_due_at(p_period, v_end), 'metric', v_metric, 'real_players_only', v_real,
    'prizes', v_plan->'prizes', 'places', v_places, 'me', v_me);
END $f$;

-- The last paid round's winners.
CREATE FUNCTION public.fn_leaderboard_last_winners(p_club_id uuid, p_period text DEFAULT 'weekly') RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public','pg_temp' AS $f$
DECLARE b public.leaderboard_payout_batches%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Not Authenticated' USING ERRCODE = '42501'; END IF;
  IF NOT public.fn_can_read_club_leaderboard(p_club_id) THEN RAISE EXCEPTION 'Leaderboard Access Denied' USING ERRCODE = '42501'; END IF;
  SELECT * INTO b FROM public.leaderboard_payout_batches x WHERE x.club_id = p_club_id AND x.period = p_period AND x.winner_count > 0
   ORDER BY x.period_start DESC LIMIT 1;
  IF NOT FOUND THEN RETURN NULL; END IF;
  RETURN jsonb_build_object('period', b.period, 'period_start', b.period_start, 'period_end', b.period_end, 'metric', b.metric,
    'winners', (SELECT COALESCE(jsonb_agg(jsonb_build_object('place', p.rank, 'user_id', p.user_id, 'amount', p.payout_amount) ORDER BY p.rank, p.user_id), '[]'::jsonb)
       FROM public.leaderboard_payouts p WHERE p.batch_id = b.id AND public.fn_ca_listed_player(p.user_id)));
END $f$;

-- One reminder on the last day of a union prize week, to players inside or near
-- the paid places. The week closes at 00:00 UTC on Sunday, Saturday evening here.
CREATE FUNCTION public.fn_ca_leaderboard_last_day_reminder() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_temp' AS $f$
DECLARE u record; r record; v_start date; v_end date; v_plan jsonb; v_metric text; v_paid integer; v_sent integer := 0; v_closes text; v_unit text; v_claims text;
BEGIN
  SELECT w.start_date, w.end_date INTO STRICT v_start, v_end FROM public.fn_leaderboard_period_window('weekly', 0) w;
  IF now() < v_end::timestamp AT TIME ZONE 'UTC' - interval '12 hours' THEN
    RETURN jsonb_build_object('success', true, 'skipped', 'Not The Last Day');
  END IF;
  v_claims := current_setting('request.jwt.claims', true);
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  v_closes := to_char(v_end::timestamp AT TIME ZONE 'UTC' AT TIME ZONE 'America/Chicago', 'FMHH12:MI AM');
  FOR u IN SELECT c.id, c.name, c.slug FROM public.clubs c WHERE COALESCE(c.is_union,false) AND COALESCE(c.lifecycle_status,'') <> 'retired'
             AND smarter_private.leaderboard_pays_real_players(c.id, v_start) LOOP
    v_plan := public.fn_get_leaderboard_reward_plan(u.id, 'weekly', v_start);
    CONTINUE WHEN v_plan IS NULL OR NOT COALESCE((v_plan->>'rewards_enabled')::boolean,false);
    v_metric := v_plan->>'payout_metric';
    CONTINUE WHEN v_metric NOT IN ('hands_played','tournaments_won');
    v_unit := CASE v_metric WHEN 'hands_played' THEN 'Hand' ELSE 'Tournament Win' END;
    v_paid := jsonb_array_length(v_plan->'prizes');
    FOR r IN
      WITH board AS MATERIALIZED (
        SELECT b.user_id, rank() OVER (ORDER BY b.rank)::integer AS place,
               CASE v_metric WHEN 'hands_played' THEN b.hands_played ELSE b.tournaments_won END AS value
          FROM public.fn_club_leaderboard_period_v2(u.id, v_metric, 'weekly', 1000000, 0) b
         WHERE b.user_id IN (SELECT f.user_id FROM smarter_private.leaderboard_prize_field(u.id) f)
      ), prize AS (SELECT x.rank, x.amount FROM jsonb_to_recordset(v_plan->'prizes') AS x(rank integer, amount numeric))
      SELECT m.user_id, m.place, t.place AS next_place, (t.value - m.value + 1)::bigint AS need, p.amount AS next_amount, own.amount AS own_amount
        FROM board m
        LEFT JOIN LATERAL (SELECT b.place, b.value FROM board b WHERE b.value > m.value AND b.place <= v_paid ORDER BY b.place DESC LIMIT 1) t ON true
        LEFT JOIN prize p ON p.rank = t.place LEFT JOIN prize own ON own.rank = m.place
       WHERE m.place <= v_paid + 15 AND NOT EXISTS (SELECT 1 FROM public.leaderboard_reminders_sent s
         WHERE s.club_id = u.id AND s.period_start = v_start AND s.user_id = m.user_id)
    LOOP
      INSERT INTO public.leaderboard_reminders_sent(club_id, period_start, user_id) VALUES (u.id, v_start, r.user_id) ON CONFLICT DO NOTHING;
      CONTINUE WHEN NOT FOUND;
      INSERT INTO public.notifications(id, user_id, type, title, message, data, link)
      VALUES (smarter_private.notification_producer_id('leaderboard-last-day', u.id::text||':'||v_start::text||':'||r.user_id::text), r.user_id, 'leaderboard_reminder',
        'Last Day On The Leaderboard',
        CASE WHEN r.next_place IS NULL THEN format('You Are In 1st Place On The %s Leaderboard For %s Chips. It Closes At %s Chicago Time.', u.name, trim_scale(r.own_amount), v_closes)
             WHEN r.own_amount IS NOT NULL THEN format('You Are In %s Place For %s Chips. %s More %s Puts You In %s For %s Chips. It Closes At %s Chicago Time.',
               public.fn_ca_ordinal(r.place), trim_scale(r.own_amount), to_char(r.need,'FM999,999,990'), v_unit || CASE WHEN r.need = 1 THEN '' ELSE 's' END, public.fn_ca_ordinal(r.next_place), trim_scale(r.next_amount), v_closes)
             ELSE format('%s More %s Puts You In %s Place For %s Chips On The %s Leaderboard. It Closes At %s Chicago Time.',
               to_char(r.need,'FM999,999,990'), v_unit || CASE WHEN r.need = 1 THEN '' ELSE 's' END, public.fn_ca_ordinal(r.next_place), trim_scale(r.next_amount), u.name, v_closes) END,
        jsonb_build_object('club_id', u.id, 'period_start', v_start, 'place', r.place, 'next_place', r.next_place, 'need', r.need),
        '/hub/club-arena/leaderboard?club=' || COALESCE(u.slug, u.id::text))
      ON CONFLICT (id) DO NOTHING;
      v_sent := v_sent + 1;
    END LOOP;
  END LOOP;
  PERFORM set_config('request.jwt.claims', COALESCE(v_claims,''), true);
  RETURN jsonb_build_object('success', true, 'sent', v_sent);
END $f$;

REVOKE ALL ON FUNCTION smarter_private.leaderboard_pays_real_players(uuid,date) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION smarter_private.leaderboard_pays_real_players(uuid,date) TO service_role;
REVOKE ALL ON FUNCTION smarter_private.leaderboard_prize_field(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION smarter_private.leaderboard_prize_field(uuid) TO service_role;
REVOKE ALL ON FUNCTION smarter_private.leaderboard_prize_under_review(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION smarter_private.leaderboard_prize_under_review(uuid) TO service_role;
REVOKE ALL ON FUNCTION smarter_private.leaderboard_prize_wallet_club(uuid,uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION smarter_private.leaderboard_prize_wallet_club(uuid,uuid) TO service_role;
REVOKE ALL ON FUNCTION smarter_private.leaderboard_prize_notice(text,uuid,uuid,uuid,text,integer,numeric,boolean) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION smarter_private.leaderboard_prize_notice(text,uuid,uuid,uuid,text,integer,numeric,boolean) TO service_role;
REVOKE ALL ON FUNCTION smarter_private.leaderboard_alert(text,text,jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION smarter_private.leaderboard_alert(text,text,jsonb) TO service_role;
REVOKE ALL ON FUNCTION smarter_private.leaderboard_decide_hold(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION smarter_private.leaderboard_decide_hold(uuid) TO service_role;
REVOKE ALL ON FUNCTION public.trg_ca_notify_leaderboard_prize() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.trg_ca_notify_leaderboard_prize() TO service_role;
REVOKE ALL ON FUNCTION public.trg_ca_notify_leaderboard_prize_held() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.trg_ca_notify_leaderboard_prize_held() TO service_role;
REVOKE ALL ON FUNCTION public.trg_ca_leaderboard_payout_failed() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.trg_ca_leaderboard_payout_failed() TO service_role;
REVOKE ALL ON FUNCTION public.fn_ca_leaderboard_payout_watch(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_ca_leaderboard_payout_watch(uuid) TO service_role;
REVOKE ALL ON FUNCTION public.fn_ca_leaderboard_last_day_reminder() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_ca_leaderboard_last_day_reminder() TO service_role;
REVOKE ALL ON FUNCTION public.fn_leaderboard_prize_standings(uuid,text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_leaderboard_prize_standings(uuid,text) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_leaderboard_last_winners(uuid,text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_leaderboard_last_winners(uuid,text) TO authenticated, service_role;

-- THE SAME 500 CHIPS, TEN PLACES, from the first union week.
DO $program$
DECLARE
  v_union constant uuid := 'fade0000-0000-0000-0000-000000000001';
  v_old public.leaderboard_reward_program_versions%ROWTYPE;
  v_new public.leaderboard_reward_program_versions%ROWTYPE;
BEGIN
  SELECT * INTO v_old FROM public.leaderboard_reward_program_versions WHERE club_id = v_union ORDER BY version DESC LIMIT 1;
  IF NOT FOUND THEN RAISE NOTICE 'no Midway Union prize program here'; RETURN; END IF;
  IF v_old.id <> 'b7d1f0c2-5a34-4e0b-9c61-3f2a8d7e6101' OR v_old.version <> 1 OR v_old.payout_metric <> 'hands_played' THEN
    RAISE EXCEPTION 'PRIZE_RULES_PROGRAM_CHANGED';
  END IF;
  v_new := v_old;
  v_new.id := 'b7d1f0c2-5a34-4e0b-9c61-3f2a8d7e6103';
  v_new.operation_id := 'b7d1f0c2-5a34-4e0b-9c61-3f2a8d7e6203';
  v_new.version := 2;
  v_new.supersedes_program_id := v_old.id;
  v_new.suggestion_key := 'custom';
  v_new.weekly_prizes := '[{"rank":1,"amount":120},{"rank":2,"amount":90},{"rank":3,"amount":70},{"rank":4,"amount":55},{"rank":5,"amount":45},{"rank":6,"amount":35},{"rank":7,"amount":30},{"rank":8,"amount":25},{"rank":9,"amount":18},{"rank":10,"amount":12}]'::jsonb;
  IF public.fn_leaderboard_program_commitment(true, v_new.weekly_prizes, v_new.monthly_prizes) <> 500 THEN RAISE EXCEPTION 'PRIZE_RULES_MUST_STAY_500'; END IF;
  SELECT w.end_date INTO STRICT v_new.weekly_effective_from FROM public.fn_leaderboard_period_window('weekly',0) w;
  SELECT w.end_date INTO STRICT v_new.monthly_effective_from FROM public.fn_leaderboard_period_window('monthly',0) w;
  v_new.published_at := now();
  v_new.program_hash := md5(jsonb_build_object('club_id',v_new.club_id,'version',v_new.version,
    'rewards_enabled',v_new.rewards_enabled,'payout_metric',v_new.payout_metric,
    'weekly_prizes',v_new.weekly_prizes,'monthly_prizes',v_new.monthly_prizes,
    'funding_owner_type',v_new.funding_owner_type,'funding_union_id',v_new.funding_union_id,
    'weekly_effective_from',v_new.weekly_effective_from,'monthly_effective_from',v_new.monthly_effective_from)::text);
  INSERT INTO public.leaderboard_reward_program_versions SELECT v_new.*;
  UPDATE public.club_leaderboard_settings SET weekly_prizes = v_new.weekly_prizes, suggestion_key = 'custom', updated_at = now() WHERE club_id = v_union;
  IF NOT FOUND THEN RAISE EXCEPTION 'PRIZE_RULES_SETTINGS_MISSING'; END IF;
END $program$;

-- periodic-work: hourly, reads the paid programs and only settles when a round failed or is late
SELECT cron.schedule('ca-leaderboard-payout-watch-hourly', '25 * * * *', 'SELECT public.fn_ca_leaderboard_payout_watch();');
-- periodic-work: once a week, Saturday late morning in Chicago, one notice per player near a prize
SELECT cron.schedule('ca-leaderboard-last-day-reminder', '10 17 * * 6', 'SELECT public.fn_ca_leaderboard_last_day_reminder();');

-- @probe-for: public.fn_ca_leaderboard_payout_watch
DO $probe$
BEGIN
  PERFORM set_config('request.jwt.claims',json_build_object('role','authenticated','sub',COALESCE((SELECT cm.user_id FROM public.club_members cm WHERE cm.club_id='a41434bb-8d0c-400a-8f0d-e8b3d65afed4' AND cm.status='active' LIMIT 1),'00000000-0000-4000-8000-000000000001'::uuid))::text,true);
  PERFORM set_config('enable_seqscan','off',true);
  PERFORM public.fn_ca_leaderboard_payout_watch('fade0000-0000-0000-0000-000000000001'::uuid);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_leaderboard_last_day_reminder
DO $probe$
BEGIN
  PERFORM set_config('request.jwt.claims',json_build_object('role','authenticated','sub',COALESCE((SELECT cm.user_id FROM public.club_members cm WHERE cm.club_id='a41434bb-8d0c-400a-8f0d-e8b3d65afed4' AND cm.status='active' LIMIT 1),'00000000-0000-4000-8000-000000000001'::uuid))::text,true);
  PERFORM set_config('enable_seqscan','off',true);
  PERFORM public.fn_ca_leaderboard_last_day_reminder();
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_leaderboard_prize_standings
DO $probe$
BEGIN
  PERFORM set_config('request.jwt.claims',json_build_object('role','authenticated','sub',COALESCE((SELECT cm.user_id FROM public.club_members cm WHERE cm.club_id='a41434bb-8d0c-400a-8f0d-e8b3d65afed4' AND cm.status='active' LIMIT 1),'00000000-0000-4000-8000-000000000001'::uuid))::text,true);
  PERFORM set_config('enable_seqscan','off',true);
  BEGIN
    PERFORM public.fn_leaderboard_prize_standings('fade0000-0000-0000-0000-000000000001'::uuid,'weekly');
  EXCEPTION WHEN no_data_found OR insufficient_privilege THEN
    -- Only a copy without Midway Union may refuse the read.
    IF EXISTS (SELECT 1 FROM public.union_clubs uc WHERE uc.club_id='a41434bb-8d0c-400a-8f0d-e8b3d65afed4' AND uc.union_id='fade0000-0000-0000-0000-000000000001')
      AND EXISTS (SELECT 1 FROM public.clubs x WHERE x.id='fade0000-0000-0000-0000-000000000001' AND x.is_union) THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_leaderboard_last_winners
DO $probe$
BEGIN
  PERFORM set_config('request.jwt.claims',json_build_object('role','authenticated','sub',COALESCE((SELECT cm.user_id FROM public.club_members cm WHERE cm.club_id='a41434bb-8d0c-400a-8f0d-e8b3d65afed4' AND cm.status='active' LIMIT 1),'00000000-0000-4000-8000-000000000001'::uuid))::text,true);
  PERFORM set_config('enable_seqscan','off',true);
  BEGIN
    PERFORM public.fn_leaderboard_last_winners('fade0000-0000-0000-0000-000000000001'::uuid,'weekly');
  EXCEPTION WHEN no_data_found OR insufficient_privilege THEN
    -- Only a copy without Midway Union may refuse the read.
    IF EXISTS (SELECT 1 FROM public.union_clubs uc WHERE uc.club_id='a41434bb-8d0c-400a-8f0d-e8b3d65afed4' AND uc.union_id='fade0000-0000-0000-0000-000000000001')
      AND EXISTS (SELECT 1 FROM public.clubs x WHERE x.id='fade0000-0000-0000-0000-000000000001' AND x.is_union) THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_get_leaderboard_settlement_status
DO $probe$
BEGIN
  PERFORM set_config('request.jwt.claims',json_build_object('role','authenticated','sub',COALESCE((SELECT cm.user_id FROM public.club_members cm WHERE cm.club_id='a41434bb-8d0c-400a-8f0d-e8b3d65afed4' AND cm.status='active' LIMIT 1),'00000000-0000-4000-8000-000000000001'::uuid))::text,true);
  PERFORM set_config('enable_seqscan','off',true);
  BEGIN
    PERFORM public.fn_get_leaderboard_settlement_status('fade0000-0000-0000-0000-000000000001'::uuid,'weekly','2026-12-27'::date);
  EXCEPTION WHEN no_data_found OR insufficient_privilege THEN
    -- Only a copy without Midway Union may refuse the read.
    IF EXISTS (SELECT 1 FROM public.union_clubs uc WHERE uc.club_id='a41434bb-8d0c-400a-8f0d-e8b3d65afed4' AND uc.union_id='fade0000-0000-0000-0000-000000000001')
      AND EXISTS (SELECT 1 FROM public.clubs x WHERE x.id='fade0000-0000-0000-0000-000000000001' AND x.is_union) THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_payout_leaderboard
DO $probe$
BEGIN
  PERFORM set_config('request.jwt.claims','{"role":"service_role"}',true);
  PERFORM set_config('enable_seqscan','off',true);
  BEGIN
    PERFORM public.fn_payout_leaderboard('fade0000-0000-0000-0000-000000000001'::uuid,'weekly','hands_played',timestamptz '2026-12-13 00:00Z',timestamptz '2026-12-20 00:00Z');
  EXCEPTION WHEN raise_exception OR check_violation THEN
    -- That week had no union program, so the payout must refuse it by name.
    IF SQLERRM NOT LIKE 'LEADERBOARD\_PROGRAM\_INVALID%' THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_credit_player_wallet_once
DO $probe$
BEGIN
  PERFORM set_config('request.jwt.claims','{"role":"service_role"}',true);
  PERFORM set_config('enable_seqscan','off',true);
  BEGIN
    PERFORM public.fn_credit_player_wallet_once('00000000-0000-4000-8000-000000000001'::uuid,1,'probe-leaderboard-prize');
  EXCEPTION WHEN raise_exception OR check_violation THEN
    -- No counterparty is declared here, so the credit must refuse by name.
    IF SQLERRM <> 'fn_credit_player_wallet_once_requires_a_declared_counterparty' THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: smarter_private.leaderboard_prize_notice
DO $probe$
BEGIN
  PERFORM smarter_private.leaderboard_prize_notice('probe','00000000-0000-4000-8000-000000000001'::uuid,'fade0000-0000-0000-0000-000000000001'::uuid,
    '00000000-0000-4000-8000-000000000002'::uuid,'weekly',1,1,false);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: smarter_private.leaderboard_decide_hold
DO $probe$
BEGIN
  PERFORM set_config('request.jwt.claims',json_build_object('role','authenticated','sub',COALESCE((SELECT cm.user_id FROM public.club_members cm WHERE cm.club_id='a41434bb-8d0c-400a-8f0d-e8b3d65afed4' AND cm.status='active' LIMIT 1),'00000000-0000-4000-8000-000000000001'::uuid))::text,true);
  PERFORM set_config('enable_seqscan','off',true);
  PERFORM smarter_private.leaderboard_decide_hold('00000000-0000-4000-8000-000000000001'::uuid);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: smarter_private.leaderboard_alert
DO $probe$
BEGIN
  PERFORM set_config('request.jwt.claims',json_build_object('role','authenticated','sub',COALESCE((SELECT cm.user_id FROM public.club_members cm WHERE cm.club_id='a41434bb-8d0c-400a-8f0d-e8b3d65afed4' AND cm.status='active' LIMIT 1),'00000000-0000-4000-8000-000000000001'::uuid))::text,true);
  PERFORM set_config('enable_seqscan','off',true);
  PERFORM smarter_private.leaderboard_alert('probe','probe','{}'::jsonb);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
