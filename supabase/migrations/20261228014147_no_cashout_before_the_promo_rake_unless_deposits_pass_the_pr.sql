-- 20261228014147_no_cashout_before_the_promo_rake_unless_deposits_pass_the_pr.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- WHAT THIS CHANGES, AND WHY:
--
-- RAKE_BEFORE_CASHOUT_20261228. Owner, December 27, 2026: "IT CAN'T EVEN ALLOW A REQUEST TO BE
-- REQUESTED IF THEY AREN'T ELGIBLE!", then YES to blocking every cashout request until the fees on
-- a player's free chips are paid, and "THEY NEED TO DEPOSIT MORE THEN THEY RECEIVED IN PROMO CHIPS".
-- Until now only the free chips themselves, and what they won, waited for their fees: a player with
-- an unfinished promo could still ask for everything else in his wallet.
--
-- 1. fn_ca_promo_cashout_block is the one answer: the fees still owed on a player's open free chips
--    in a club, or 0 when nothing is owed or his net deposits are MORE than the promo chips he received.
-- 2. The request guard refuses while that is above 0, whatever the amount and whoever asks for him.
--    A request already waiting is not touched: there were none when this was written.
-- 3. The wallet read and the owner's payout forecast give the same answer from the same function.
-- 4. The other doors out of a player wallet follow it. A player with 25 or more deposited, but not
--    more than his promo, could still have moved his chips out by ticket or transfer.
-- 5. fn_ca_accept_terms_revision accepts the Terms that say this, and every earlier one.
--    The acceptance endpoint still turns current_terms_revision_required into
--    "Terms have changed. Refresh Club Arena", which PlayersLockedOutByTerms counts.
--
-- @replaces-md5: public.fn_ca_promo_cashout_eligibility_guard(text,uuid,uuid,uuid,numeric)=40e751fb14853219444222103a6518df
-- @replaces-md5: public.fn_ca_my_cashout_timeline(uuid,integer)=efd264083c81bac18f9b9aa9aa98b2de
-- @replaces-md5: public.fn_ca_promo_payout_forecast(uuid)=28e21795b984a9f3d0a1eda452941d16
-- @replaces-md5: smarter_private.promo_side_door_guard(uuid)=e48e1c551172347b3a4a4a984021be4a
-- @replaces-md5: public.fn_ca_accept_terms_revision(uuid,text)=67eb6d1361b256c9257896549c5e2d95
-- @live-proof: to_regprocedure('public.fn_ca_promo_cashout_block(uuid,uuid)') IS NOT NULL AND position('RAKE_BEFORE_CASHOUT_20261228' in pg_get_functiondef('public.fn_ca_promo_cashout_eligibility_guard(text,uuid,uuid,uuid,numeric)'::regprocedure)) > 0 AND position('RAKE_BEFORE_CASHOUT_20261228' in pg_get_functiondef('public.fn_ca_my_cashout_timeline(uuid,integer)'::regprocedure)) > 0 AND position('RAKE_BEFORE_CASHOUT_20261228' in pg_get_functiondef('public.fn_ca_promo_payout_forecast(uuid)'::regprocedure)) > 0 AND position('RAKE_BEFORE_CASHOUT_20261228' in pg_get_functiondef('smarter_private.promo_side_door_guard(uuid)'::regprocedure)) > 0 AND position('2027-01-01-f0c8d82ff7328c13' in pg_get_functiondef('public.fn_ca_accept_terms_revision(uuid,text)'::regprocedure)) > 0

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $preimage$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_promo_cashout_eligibility_guard(text,uuid,uuid,uuid,numeric)'::regprocedure)) IS DISTINCT FROM '40e751fb14853219444222103a6518df' THEN
    RAISE EXCEPTION 'rake-before-cashout-20261228: pre-image drift on fn_ca_promo_cashout_eligibility_guard';
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_my_cashout_timeline(uuid,integer)'::regprocedure)) IS DISTINCT FROM 'efd264083c81bac18f9b9aa9aa98b2de' THEN
    RAISE EXCEPTION 'rake-before-cashout-20261228: pre-image drift on fn_ca_my_cashout_timeline';
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_promo_payout_forecast(uuid)'::regprocedure)) IS DISTINCT FROM '28e21795b984a9f3d0a1eda452941d16' THEN
    RAISE EXCEPTION 'rake-before-cashout-20261228: pre-image drift on fn_ca_promo_payout_forecast';
  END IF;
  IF md5(pg_get_functiondef('smarter_private.promo_side_door_guard(uuid)'::regprocedure)) IS DISTINCT FROM 'e48e1c551172347b3a4a4a984021be4a' THEN
    RAISE EXCEPTION 'rake-before-cashout-20261228: pre-image drift on promo_side_door_guard';
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_accept_terms_revision(uuid,text)'::regprocedure)) IS DISTINCT FROM '67eb6d1361b256c9257896549c5e2d95' THEN
    RAISE EXCEPTION 'rake-before-cashout-20261228: pre-image drift on fn_ca_accept_terms_revision';
  END IF;
END $preimage$;

CREATE FUNCTION public.fn_ca_promo_cashout_block(p_club_id uuid, p_user_id uuid)
 RETURNS TABLE(fees_left numeric, promo_received numeric)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  fees_left := 0;
  SELECT COALESCE(sum(g.amount), 0) INTO promo_received
    FROM public.ca_promo_play_through_grants g
   WHERE g.club_id = p_club_id AND g.user_id = p_user_id;
  IF EXISTS (SELECT 1 FROM public.ca_promo_play_through_grants g
              WHERE g.club_id = p_club_id AND g.user_id = p_user_id AND g.closed_at IS NULL)
     AND public.fn_ca_net_deposits(p_club_id, p_user_id) <= promo_received THEN
    -- The same fees the wallet says are left on his free chips.
    SELECT CASE WHEN COALESCE(sum(s.remaining) FILTER (WHERE s.state IN ('locked', 'expired_pending')), 0) > 0
                THEN GREATEST(COALESCE(max(s.cum_target), 0) - COALESCE(max(s.cycle_fees), 0), 0) ELSE 0 END
      INTO fees_left
      FROM public.fn_ca_promo_play_through_state(p_club_id, p_user_id) s;
  END IF;
  RETURN NEXT;
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_promo_cashout_block(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_cashout_block(uuid, uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_cashout_eligibility_guard(p_action text, p_club_id uuid, p_player_id uuid, p_actor_id uuid, p_amount numeric)
 RETURNS void
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_is_promo_only boolean := false;
  v_has_any_promo boolean := false;
  v_profile_created_at timestamptz;
  v_min_age_days integer := 14;
  v_max_mult numeric := 100;
  v_age_eligible_at timestamptz;
  v_promo_cap numeric := 0;
  v_already_cashed numeric := 0;
  v_actor_role text;
  v_fees_left numeric := 0;
BEGIN
  IF p_club_id IS NULL OR p_player_id IS NULL THEN
    RETURN;
  END IF;

  SELECT COALESCE(s.promo_only_min_account_age_days, 14),
         COALESCE(s.promo_only_max_cashout_multiplier, 100)
    INTO v_min_age_days, v_max_mult
    FROM public.ca_promo_only_policy s
   LIMIT 1;
  v_min_age_days := COALESCE(v_min_age_days, 14);
  v_max_mult := COALESCE(v_max_mult, 100);

  v_is_promo_only := public.fn_ca_is_promo_only_player(p_club_id, p_player_id);

  IF p_action = 'hold' THEN
    SELECT EXISTS (
      SELECT 1 FROM public.ca_promo_play_through_grants g
       WHERE g.club_id = p_club_id AND g.user_id = p_player_id
    ) INTO v_has_any_promo;

    -- #2: 14-day minimum account age from signup for promo accounts.
    IF v_is_promo_only OR v_has_any_promo THEN
      SELECT p.created_at INTO v_profile_created_at
        FROM public.profiles p WHERE p.id = p_player_id;
      IF v_profile_created_at IS NOT NULL AND v_min_age_days > 0 THEN
        v_age_eligible_at := v_profile_created_at + make_interval(days => v_min_age_days);
        IF clock_timestamp() < v_age_eligible_at THEN
          RAISE EXCEPTION 'cashier_promo_account_age_min'
            USING ERRCODE = '23514',
                  DETAIL = to_char(v_age_eligible_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
                  HINT = 'cashier_promo_account_age_min';
        END IF;
      END IF;
    END IF;

    -- RAKE_BEFORE_CASHOUT_20261228: no request at all while his free chips still need fees,
    -- unless he has deposited more than the promo chips he received.
    IF v_has_any_promo THEN
      SELECT b.fees_left INTO v_fees_left FROM public.fn_ca_promo_cashout_block(p_club_id, p_player_id) b;
      IF v_fees_left > 0 THEN
        RAISE EXCEPTION 'cashier_promo_rake_unpaid'
          USING ERRCODE = '23514', DETAIL = round(v_fees_left, 2)::text, HINT = 'cashier_promo_rake_unpaid';
      END IF;
    END IF;

    -- #6: 100x lifetime limit. One limit for a person across every club and
    -- every linked account.
    IF v_max_mult > 0 AND public.fn_ca_promo_is_capped(p_club_id, p_player_id) THEN
      SELECT k.cap, k.used INTO v_promo_cap, v_already_cashed FROM public.fn_ca_promo_cap_state(p_player_id) k;
      IF v_promo_cap > 0 AND v_already_cashed + p_amount > v_promo_cap THEN
        RAISE EXCEPTION 'cashier_promo_only_max_cap'
          USING ERRCODE = '23514',
                DETAIL = round(GREATEST(v_promo_cap - v_already_cashed, 0), 2)::text,
                HINT = 'cashier_promo_only_max_cap';
      END IF;
    END IF;
  ELSIF p_action = 'approval' THEN
    -- #3 & #7: every Promo-Only cashout, clustered or not, needs Club Owner/Admin
    -- approval, and so does any request stamped with a payout date. The card names
    -- the cluster so the owner can judge it.
    IF v_is_promo_only OR EXISTS (
         SELECT 1 FROM public.cashout_requests cr
          WHERE cr.club_id = p_club_id AND cr.player_id = p_player_id
            AND cr.status = 'pending' AND cr.payout_opens_at IS NOT NULL) THEN
      v_actor_role := COALESCE(public.fn_club_notice_role(p_club_id, p_actor_id), '');
      IF v_actor_role NOT IN ('owner', 'co_owner', 'admin') THEN
        RAISE EXCEPTION 'Promo-Only Cashouts Require Club Owner Or Admin Approval (Paid On The 15th Of Every Month).'
          USING ERRCODE = '42501', HINT = 'cashier_promo_only_owner_required';
      END IF;
    END IF;
  END IF;
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_promo_cashout_eligibility_guard(text,uuid,uuid,uuid,numeric) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_cashout_eligibility_guard(text,uuid,uuid,uuid,numeric) TO service_role;

CREATE OR REPLACE FUNCTION public.fn_ca_my_cashout_timeline(p_club_id uuid, p_limit integer DEFAULT 10)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_me uuid := auth.uid();
  v_limit integer := LEAST(GREATEST(COALESCE(p_limit, 10), 1), 25);
  v_now timestamptz := clock_timestamp();
  v_min_cashout numeric := 50.00;
  v_cooldown_hours integer := 0;
  v_club_settings jsonb;
  v_union_id uuid;
  v_union_settings jsonb;
  v_max_per_request numeric := NULL;
  v_max_daily numeric := NULL;
  v_raw text;
  v_val numeric;
  v_used_24h numeric := 0;
  v_pending_count integer := 0;
  v_last_approved_at timestamptz := NULL;
  v_cooldown_next_eligible_at timestamptz := NULL;
  v_items jsonb := '[]'::jsonb;
  v_is_promo_only boolean := false;
  v_has_any_promo boolean := false;
  v_profile_created_at timestamptz := NULL;
  v_min_age_days integer := 14;
  v_max_mult numeric := 100;
  v_account_age_eligible_at timestamptz := NULL;
  v_promo_max_cap numeric := NULL;
  v_promo_cashed_total numeric := 0;
  v_own_now numeric := NULL;
  v_block record;
BEGIN
  IF v_me IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Not Authenticated');
  END IF;

  IF NOT public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'SESSION_REVOKED: this session is signed out - sign in again' USING ERRCODE = '28000';
  END IF;

  IF p_club_id IS NULL OR NOT EXISTS (
       SELECT 1
         FROM public.club_members m
        WHERE m.club_id = p_club_id
          AND m.user_id = v_me
          AND COALESCE(m.status, 'active') IN ('active', 'approved')
     ) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Not A Member Of This Club');
  END IF;

  v_min_cashout := public.fn_club_effective_min_cashout(p_club_id);
  v_cooldown_hours := public.fn_club_effective_cashout_cooldown_hours(p_club_id);

  SELECT COALESCE(s.promo_only_min_account_age_days, 14),
         COALESCE(s.promo_only_max_cashout_multiplier, 100)
    INTO v_min_age_days, v_max_mult
    FROM public.ca_promo_only_policy s
   LIMIT 1;
  v_min_age_days := COALESCE(v_min_age_days, 14);
  v_max_mult := COALESCE(v_max_mult, 100);

  v_is_promo_only := public.fn_ca_is_promo_only_player(p_club_id, v_me);
  SELECT EXISTS (
    SELECT 1 FROM public.ca_promo_play_through_grants g
     WHERE g.club_id = p_club_id AND g.user_id = v_me
  ) INTO v_has_any_promo;

  SELECT p.created_at INTO v_profile_created_at
    FROM public.profiles p WHERE p.id = v_me;

  IF (v_is_promo_only OR v_has_any_promo) AND v_profile_created_at IS NOT NULL THEN
    v_account_age_eligible_at := v_profile_created_at + make_interval(days => v_min_age_days);
  END IF;

  -- One limit for one person, across his clubs and linked accounts.
  IF v_max_mult > 0 AND public.fn_ca_promo_is_capped(p_club_id, v_me) THEN
    SELECT k.cap, k.used INTO v_promo_max_cap, v_promo_cashed_total
      FROM public.fn_ca_promo_cap_state(v_me) k;
  END IF;

  -- A depositor with unlocked promo money: what leaves on ordinary terms today.
  IF NOT v_is_promo_only AND public.fn_ca_promo_unlocked_unpaid(p_club_id, v_me) > 0 THEN
    v_own_now := public.fn_ca_promo_own_cashable(p_club_id, v_me, 0);
  END IF;

  -- RAKE_BEFORE_CASHOUT_20261228: the answer the request itself will be given.
  SELECT b.fees_left, b.promo_received INTO v_block FROM public.fn_ca_promo_cashout_block(p_club_id, v_me) b;

  SELECT c.settings, c.union_id
    INTO v_club_settings, v_union_id
    FROM public.clubs c
   WHERE c.id = p_club_id;

  IF v_union_id IS NULL THEN
    SELECT uc.union_id
      INTO v_union_id
      FROM public.union_clubs uc
     WHERE uc.club_id = p_club_id
     ORDER BY uc.joined_at ASC
     LIMIT 1;
  END IF;

  IF v_union_id IS NOT NULL THEN
    SELECT u.settings
      INTO v_union_settings
      FROM public.unions u
     WHERE u.id = v_union_id;
  END IF;

  IF v_union_settings IS NOT NULL
     AND v_union_settings ? 'max_cashout_per_request'
     AND jsonb_typeof(v_union_settings -> 'max_cashout_per_request') = 'number' THEN
    v_raw := v_union_settings ->> 'max_cashout_per_request';
    BEGIN
      v_val := v_raw::numeric;
      IF v_val IS NOT NULL AND v_val::text NOT IN ('NaN', 'Infinity', '-Infinity') AND v_val > 0 AND v_val <= 1000000000 THEN
        v_max_per_request := round(v_val, 2);
      END IF;
    EXCEPTION WHEN OTHERS THEN NULL;
    END;
  END IF;

  IF v_club_settings IS NOT NULL
     AND v_club_settings ? 'max_cashout_per_request'
     AND jsonb_typeof(v_club_settings -> 'max_cashout_per_request') = 'number' THEN
    v_raw := v_club_settings ->> 'max_cashout_per_request';
    BEGIN
      v_val := v_raw::numeric;
      IF v_val IS NOT NULL AND v_val::text NOT IN ('NaN', 'Infinity', '-Infinity') AND v_val > 0 AND v_val <= 1000000000 THEN
        v_max_per_request := round(v_val, 2);
      ELSIF v_val = 0 THEN
        v_max_per_request := NULL;
      END IF;
    EXCEPTION WHEN OTHERS THEN NULL;
    END;
  END IF;

  IF v_union_settings IS NOT NULL
     AND v_union_settings ? 'max_daily_cashout'
     AND jsonb_typeof(v_union_settings -> 'max_daily_cashout') = 'number' THEN
    v_raw := v_union_settings ->> 'max_daily_cashout';
    BEGIN
      v_val := v_raw::numeric;
      IF v_val IS NOT NULL AND v_val::text NOT IN ('NaN', 'Infinity', '-Infinity') AND v_val > 0 AND v_val <= 1000000000 THEN
        v_max_daily := round(v_val, 2);
      END IF;
    EXCEPTION WHEN OTHERS THEN NULL;
    END;
  END IF;

  IF v_club_settings IS NOT NULL
     AND v_club_settings ? 'max_daily_cashout'
     AND jsonb_typeof(v_club_settings -> 'max_daily_cashout') = 'number' THEN
    v_raw := v_club_settings ->> 'max_daily_cashout';
    BEGIN
      v_val := v_raw::numeric;
      IF v_val IS NOT NULL AND v_val::text NOT IN ('NaN', 'Infinity', '-Infinity') AND v_val > 0 AND v_val <= 1000000000 THEN
        v_max_daily := round(v_val, 2);
      ELSIF v_val = 0 THEN
        v_max_daily := NULL;
      END IF;
    EXCEPTION WHEN OTHERS THEN NULL;
    END;
  END IF;

  SELECT COALESCE(round(sum(cr.amount), 2), 0)
    INTO v_used_24h
    FROM public.cashout_requests cr
   WHERE cr.club_id = p_club_id
     AND cr.player_id = v_me
     AND cr.status IN ('approved', 'pending', 'completed')
     AND COALESCE(cr.completed_at, cr.created_at) >= v_now - interval '24 hours';

  SELECT count(*)::integer
    INTO v_pending_count
    FROM public.cashout_requests cr
   WHERE cr.club_id = p_club_id
     AND cr.player_id = v_me
     AND cr.status = 'pending';

  IF v_cooldown_hours > 0 THEN
    SELECT max(COALESCE(cr.completed_at, cr.updated_at, cr.created_at))
      INTO v_last_approved_at
      FROM public.cashout_requests cr
     WHERE cr.club_id = p_club_id
       AND cr.player_id = v_me
       AND cr.status = 'approved'
       AND COALESCE(cr.completed_at, cr.updated_at, cr.created_at) > v_now - make_interval(hours => v_cooldown_hours);

    IF v_last_approved_at IS NOT NULL THEN
      v_cooldown_next_eligible_at := v_last_approved_at + make_interval(hours => v_cooldown_hours);
    END IF;
  END IF;

  SELECT COALESCE(jsonb_agg(item_obj ORDER BY created_at DESC, id DESC), '[]'::jsonb)
    INTO v_items
    FROM (
      SELECT cr.id, cr.created_at,
        jsonb_build_object(
          'id', cr.id,
          'amount', round(cr.amount, 2),
          'status', cr.status,
          'player_note', cr.player_note,
          'agent_note', cr.agent_note,
          'created_at', cr.created_at,
          'acknowledged_at', cr.acknowledged_at,
          'completed_at', cr.completed_at,
          'cancelled_at', cr.cancelled_at,
          'updated_at', cr.updated_at,
          'payout_opens_at', cr.payout_opens_at
        ) AS item_obj
        FROM public.cashout_requests cr
       WHERE cr.club_id = p_club_id
         AND cr.player_id = v_me
       ORDER BY cr.created_at DESC, cr.id DESC
       LIMIT v_limit
    ) sub;

  RETURN jsonb_build_object(
    'success', true,
    'club_id', p_club_id,
    'min_cashout', v_min_cashout,
    'cooldown_hours', v_cooldown_hours,
    'cooldown_next_eligible_at', v_cooldown_next_eligible_at,
    'last_approved_at', v_last_approved_at,
    'max_cashout_per_request', v_max_per_request,
    'max_daily_cashout', v_max_daily,
    'used_24h', v_used_24h,
    'pending_count', v_pending_count,
    'has_pending_request', (v_pending_count > 0),
    'is_promo_only', v_is_promo_only,
    'account_created_at', v_profile_created_at,
    'account_age_eligible_at', v_account_age_eligible_at,
    'promo_only_max_cap', v_promo_max_cap,
    'promo_only_remaining_cap', CASE WHEN v_promo_max_cap IS NULL THEN NULL ELSE GREATEST(round(v_promo_max_cap - v_promo_cashed_total, 2), 0) END,
    'payout_schedule', CASE WHEN v_is_promo_only THEN '15th_of_month' ELSE 'standard' END,
    'payout_opens_at', CASE WHEN v_is_promo_only THEN public.fn_ca_promo_payout_opens_at(v_now) END,
    'own_cashable_now', v_own_now,
    'promo_part_opens_at', CASE WHEN v_own_now IS NOT NULL THEN public.fn_ca_promo_payout_opens_at(v_now) END,
    'promo_cap_lifts_at_deposit', CASE WHEN v_promo_max_cap IS NOT NULL THEN public.fn_ca_promo_cap_lift_deposit() END,
    'promo_fees_first', CASE WHEN v_block.fees_left > 0 THEN round(v_block.fees_left, 2) END,
    'promo_received', CASE WHEN v_block.fees_left > 0 THEN round(v_block.promo_received, 2) END,
    'items', v_items
  );
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_my_cashout_timeline(uuid,integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_my_cashout_timeline(uuid,integer) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_payout_forecast(p_club_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_opens timestamptz := public.fn_ca_promo_payout_opens_at(clock_timestamp());
  v_min numeric;
  v_age integer;
  v_out jsonb;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_signed_in');
  END IF;
  IF p_club_id IS NULL OR public.fn_ca_is_club_staff(p_club_id, v_uid) IS NOT TRUE THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_authorized');
  END IF;
  v_min := public.fn_club_effective_min_cashout(p_club_id);
  SELECT s.promo_only_min_account_age_days INTO v_age FROM public.ca_promo_only_policy s WHERE s.id;

  WITH asked AS MATERIALIZED (
    SELECT cr.player_id AS user_id, round(sum(cr.amount), 2) AS amount
      FROM public.cashout_requests cr
     WHERE cr.club_id = p_club_id AND cr.status = 'pending' AND cr.payout_opens_at IS NOT NULL
     GROUP BY cr.player_id
  ), who AS MATERIALIZED (
    -- Old enough by the end of the payout day, enough chips to ask, and nothing asked yet.
    SELECT DISTINCT g.user_id, m.chip_balance, p.created_at + make_interval(days => COALESCE(v_age, 14)) AS opens_at
      FROM public.ca_promo_play_through_grants g
      JOIN public.club_members m ON m.club_id = g.club_id AND m.user_id = g.user_id
       AND COALESCE(m.status, 'active') IN ('active', 'approved') AND m.chip_balance >= v_min
      JOIN public.profiles p ON p.id = g.user_id AND NOT COALESCE(p.is_horse, false)
       AND p.created_at + make_interval(days => COALESCE(v_age, 14)) < v_opens + interval '1 day'
     WHERE g.club_id = p_club_id
       AND NOT EXISTS (SELECT 1 FROM public.cashout_requests cr
                        WHERE cr.club_id = p_club_id AND cr.player_id = g.user_id AND cr.status = 'pending')
  ), can AS MATERIALIZED (
    SELECT w.user_id, w.opens_at, GREATEST(w.chip_balance - public.fn_ca_promo_restricted_at(p_club_id, w.user_id, 'player_wallet', w.user_id), 0) AS cashable
      FROM who w
  ), held AS MATERIALIZED (
    -- RAKE_BEFORE_CASHOUT_20261228: he cannot ask for anything until his promo fees are paid.
    SELECT c.*, b.fees_left FROM can c CROSS JOIN LATERAL public.fn_ca_promo_cashout_block(p_club_id, c.user_id) b
     WHERE c.cashable >= v_min
  ), could AS MATERIALIZED (
    -- Only the part that waits for the payout date, and never more than his limit leaves.
    SELECT c.user_id, c.opens_at, round(LEAST(
             CASE WHEN public.fn_ca_is_promo_only_player(p_club_id, c.user_id) THEN c.cashable
                  WHEN public.fn_ca_promo_unlocked_unpaid(p_club_id, c.user_id) > 0
                  THEN GREATEST(c.cashable - public.fn_ca_promo_own_cashable(p_club_id, c.user_id, 0), 0)
                  ELSE 0 END,
             CASE WHEN public.fn_ca_promo_is_capped(p_club_id, c.user_id)
                  THEN (SELECT GREATEST(k.cap - k.used, 0) FROM public.fn_ca_promo_cap_state(c.user_id) k) END), 2) AS amount
      FROM held c WHERE c.fees_left <= 0
  ), listed AS (
    SELECT a.user_id, a.amount, true AS asked, NULL::timestamptz AS opens_at FROM asked a
    UNION ALL
    SELECT c.user_id, c.amount, false, c.opens_at FROM could c WHERE c.amount > 0
  ), priced AS MATERIALIZED (
    SELECT l.*, COALESCE((SELECT sum(u.rake_cents) FROM public.ca_club_rake_daily_user u
                           WHERE u.club_id = p_club_id AND u.user_id = l.user_id), 0)::numeric / 100 AS fees
      FROM listed l
  )
  SELECT jsonb_build_object(
    'asked_count', count(*) FILTER (WHERE asked), 'asked_total', round(COALESCE(sum(amount) FILTER (WHERE asked), 0), 2),
    'could_count', count(*) FILTER (WHERE NOT asked), 'could_total', round(COALESCE(sum(amount) FILTER (WHERE NOT asked), 0), 2),
    'fees_paid', round(COALESCE(sum(fees), 0), 2),
    'blocked_count', (SELECT count(*) FROM held h WHERE h.fees_left > 0),
    'blocked_total', (SELECT round(COALESCE(sum(h.cashable), 0), 2) FROM held h WHERE h.fees_left > 0),
    'players', COALESCE((SELECT jsonb_agg(jsonb_build_object('player_id', t.user_id,
        'player_name', public.fn_notify_display_name(t.user_id), 'amount', t.amount, 'asked', t.asked,
        'fees_paid', round(t.fees, 2),
        'can_ask_from', CASE WHEN t.opens_at > clock_timestamp() THEN t.opens_at END) ORDER BY t.asked DESC, t.amount DESC, t.user_id)
      FROM (SELECT * FROM priced ORDER BY asked DESC, amount DESC, user_id LIMIT 50) t), '[]'::jsonb))
    INTO v_out FROM priced;
  RETURN jsonb_build_object('ok', true, 'contract', 'promo_payout_forecast.v1', 'club_id', p_club_id,
    'payout_opens_at', v_opens) || v_out;
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_promo_payout_forecast(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_payout_forecast(uuid) TO authenticated, service_role;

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
  -- RAKE_BEFORE_CASHOUT_20261228: a player who may not ask for a cashout has no other door either.
  IF v_wait = '' AND NOT public.fn_ca_is_promo_only_player(l.club_id, l.from_entity_id)
     AND (SELECT b.fees_left FROM public.fn_ca_promo_cashout_block(l.club_id, l.from_entity_id) b) <= 0 THEN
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
REVOKE ALL ON FUNCTION smarter_private.promo_side_door_guard(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.fn_ca_accept_terms_revision(p_user_id uuid, p_terms_revision text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  c_accepted CONSTANT text[] := ARRAY[
    '2026-12-23-18f2aacce0a36ac0',
    '2026-12-24-8dec828dc0465029',
    '2026-12-25-b78e4875a8dde5a0',
    '2026-12-26-c88157f0fe748ea6',
    '2026-12-27-933ec00bf051248d',
    '2026-12-28-c47fc49f60793053',
    '2026-12-29-ca4c1f3f27a805e6',
    '2026-12-30-32230ede92f20add',
    '2026-12-31-e4384b1d0f6d5a65',
    '2027-01-01-f0c8d82ff7328c13'
  ];
  accepted_at timestamptz;
  revision text;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'terms_acceptance_service_role_required' USING ERRCODE = '42501';
  END IF;
  IF p_user_id IS NULL OR p_terms_revision IS NULL OR array_position(c_accepted, p_terms_revision) IS NULL THEN
    RAISE EXCEPTION 'current_terms_revision_required' USING ERRCODE = '22023';
  END IF;
  SELECT p.club_arena_tos_accepted_at, p.club_arena_tos_revision
    INTO accepted_at, revision
    FROM public.profiles p
   WHERE p.id = p_user_id
     FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'terms_acceptance_profile_missing' USING ERRCODE = 'P0002';
  END IF;
  IF array_position(c_accepted, revision) > array_position(c_accepted, p_terms_revision) THEN
    RAISE EXCEPTION 'current_terms_revision_required' USING ERRCODE = '22023';
  END IF;
  IF revision IS DISTINCT FROM p_terms_revision OR accepted_at IS NULL OR NOT isfinite(accepted_at) THEN
    UPDATE public.profiles
       SET club_arena_tos_accepted_at = clock_timestamp(),
           club_arena_tos_revision = p_terms_revision
     WHERE id = p_user_id
     RETURNING club_arena_tos_accepted_at, club_arena_tos_revision INTO accepted_at, revision;
  END IF;
  RETURN jsonb_build_object('termsRevision', revision, 'acceptedAt', accepted_at);
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_accept_terms_revision(uuid,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_accept_terms_revision(uuid,text) TO service_role;

DO $postimage$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_promo_cashout_eligibility_guard(text,uuid,uuid,uuid,numeric)'::regprocedure)) IS DISTINCT FROM 'a056191fe38c362729988cb627032c43' THEN
    RAISE EXCEPTION 'rake-before-cashout-20261228: post-image mismatch on fn_ca_promo_cashout_eligibility_guard';
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_my_cashout_timeline(uuid,integer)'::regprocedure)) IS DISTINCT FROM 'a7660b21a898f241438ff675e9279cd0' THEN
    RAISE EXCEPTION 'rake-before-cashout-20261228: post-image mismatch on fn_ca_my_cashout_timeline';
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_promo_payout_forecast(uuid)'::regprocedure)) IS DISTINCT FROM '5b2424fbee79d034e0b4447880ee7763' THEN
    RAISE EXCEPTION 'rake-before-cashout-20261228: post-image mismatch on fn_ca_promo_payout_forecast';
  END IF;
  IF md5(pg_get_functiondef('smarter_private.promo_side_door_guard(uuid)'::regprocedure)) IS DISTINCT FROM 'ac024a01946c9ec008db84eee31404e9' THEN
    RAISE EXCEPTION 'rake-before-cashout-20261228: post-image mismatch on promo_side_door_guard';
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_accept_terms_revision(uuid,text)'::regprocedure)) IS DISTINCT FROM '1a0d5692834cfb54dc3aff95c41cab37' THEN
    RAISE EXCEPTION 'rake-before-cashout-20261228: post-image mismatch on fn_ca_accept_terms_revision';
  END IF;
END $postimage$;
-- @probe-for: public.fn_ca_promo_cashout_block
-- @probe-for: public.fn_ca_promo_cashout_eligibility_guard
-- @probe-for: public.fn_ca_promo_payout_forecast
-- @probe-exempt: public.fn_ca_my_cashout_timeline answers only a signed-in member; tests/no-cashout-before-the-promo-rake.law.test.ts plays it on PostgreSQL
-- @probe-exempt: smarter_private.promo_side_door_guard reads one posted wallet move; tests/no-cashout-before-the-promo-rake.law.test.ts plays it on PostgreSQL
-- @probe-exempt: public.fn_ca_accept_terms_revision writes a real player's agreement; tests/the-promo-limit-is-one-number.law.test.ts exercises the acceptance on isolated PostgreSQL
DO $probe$
BEGIN
  IF (SELECT b.fees_left FROM public.fn_ca_promo_cashout_block(gen_random_uuid(), gen_random_uuid()) b) <> 0 THEN
    RAISE EXCEPTION 'probe_a_stranger_is_blocked';
  END IF;
  PERFORM public.fn_ca_promo_cashout_eligibility_guard('hold', gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), 50);
  PERFORM public.fn_ca_promo_payout_forecast(gen_random_uuid());
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
