-- 20261221163822_bankroll_challenge_vip_promo_1500_and_bubbaflex.sql
--
-- Owner direction (Dan, 2026-12-21):
--   1. When a player is active in the 25 To 1,000 Bankroll Challenge and signs
--      up for the $1 First Month of VIP (which awards 500 Diamonds and 25 more
--      chips), those 500 Diamonds and 25 chips must NOT end or disqualify their
--      Bankroll Challenge.
--   2. Instead, accepting the $1 VIP signup promo increases their Bankroll
--      Challenge payout target from 1,000 to 1,500 chips (for the same 2,500
--      chip bonus within the 45-day cap).
--   3. Support starter 0 -> 25 provenance from both sp_signup_welcome_back_awards
--      and club_invite_promo_offers (chips25), plus at most one 25-chip paid $1
--      VIP signup credit during an active challenge.
--   4. Reinstate bubbaflex (f975e08f-63f9-471a-802a-1ca1011df4a2), whose active
--      challenge was ended by the 500-Diamond $1 VIP signup mint on 2026-12-21,
--      to status = 'active' with target_amount = 1500.
--
-- @live-proof: to_regprocedure('smarter_private.bankroll_challenge_is_vip_signup_chip_credit(uuid,uuid,text,uuid,text,text,numeric,text)') IS NOT NULL AND NOT has_function_privilege('anon','smarter_private.bankroll_challenge_is_vip_signup_chip_credit(uuid,uuid,text,uuid,text,text,numeric,text)'::regprocedure,'EXECUTE') AND EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.ca_bankroll_challenge_entries'::regclass AND conname='bankroll_challenge_fixed_terms' AND convalidated AND position('1500' IN pg_get_constraintdef(oid)) > 0) AND position('vip-signup:' IN pg_get_functiondef('public.fn_ca_bankroll_challenge_on_diamonds()'::regprocedure)) > 0 AND position('bankroll_challenge_is_vip_signup_chip_credit' IN pg_get_functiondef('public.fn_ca_bankroll_challenge_on_ledger()'::regprocedure)) > 0 AND position('club_invite_promo_offers' IN pg_get_functiondef('smarter_private.bankroll_challenge_proven_balance(uuid,uuid,uuid)'::regprocedure)) > 0 AND position('1500' IN pg_get_functiondef('public.fn_ca_bankroll_challenge_pay_bonus(uuid)'::regprocedure)) > 0

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

-- 1. Allow target_amount IN (1000, 1500) on ca_bankroll_challenge_entries.
ALTER TABLE public.ca_bankroll_challenge_entries
  DROP CONSTRAINT IF EXISTS bankroll_challenge_fixed_terms;

ALTER TABLE public.ca_bankroll_challenge_entries
  ADD CONSTRAINT bankroll_challenge_fixed_terms
  CHECK (start_amount = 25 AND target_amount IN (1000, 1500) AND bonus_amount = 2500)
  NOT VALID;

ALTER TABLE public.ca_bankroll_challenge_entries
  VALIDATE CONSTRAINT bankroll_challenge_fixed_terms;

-- 2. Private read-only predicate identifying the 25-chip paid $1 VIP signup credit.
CREATE OR REPLACE FUNCTION smarter_private.bankroll_challenge_is_vip_signup_chip_credit(
  p_user uuid,
  p_club uuid,
  p_from_type text,
  p_from_entity uuid,
  p_to_type text,
  p_category text,
  p_amount numeric,
  p_op text
)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path TO 'pg_catalog', 'public'
AS $vip_chip$
  SELECT
    p_user IS NOT NULL
    AND p_club IS NOT NULL
    AND p_to_type = 'player_wallet'
    AND p_from_type = 'union_wallet'
    AND p_from_entity = 'fade0000-0000-0000-0000-000000000001'::uuid
    AND p_category = 'promo'
    AND p_amount = 25
    AND COALESCE(p_op, '') IN (
      pg_catalog.md5('kingfish-signup-bonus:' || p_user::text)::uuid::text,
      pg_catalog.md5('signup-welcome-back:' || p_user::text)::uuid::text,
      pg_catalog.md5('vip-signup-challenge-chips:' || p_user::text)::uuid::text
    )
    AND smarter_private.vip_signup_promo_qualified(p_user)
$vip_chip$;
REVOKE ALL ON FUNCTION smarter_private.bankroll_challenge_is_vip_signup_chip_credit(uuid, uuid, text, uuid, text, text, numeric, text) FROM PUBLIC, anon, authenticated;

-- 3. Diamond trigger: exempt the 500-Diamond $1 VIP signup promo mint from ending
-- an active Bankroll Challenge and step the entry's target up from 1,000 to 1,500.
CREATE OR REPLACE FUNCTION public.fn_ca_bankroll_challenge_on_diamonds()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_claims text;
  v_role   text;
  v_sub    text;
BEGIN
  IF NEW.user_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.ca_bankroll_challenge_entries e
     WHERE e.user_id = NEW.user_id AND e.status = 'active'
  ) THEN
    RETURN NULL;
  END IF;

  BEGIN
    IF NEW.transaction_type = 'mint'
       AND NEW.amount = 500
       AND (
         COALESCE(NEW.reference_id, '') = 'vip-signup:' || NEW.user_id::text
         OR COALESCE(NEW.metadata ->> 'op_id', '') = 'vip-signup:' || NEW.user_id::text
       )
       AND smarter_private.vip_signup_promo_qualified(NEW.user_id) THEN
      UPDATE public.ca_bankroll_challenge_entries
         SET target_amount = 1500,
             updated_at = clock_timestamp()
       WHERE user_id = NEW.user_id
         AND status = 'active'
         AND target_amount < 1500;
      RETURN NULL;
    END IF;

    v_claims := current_setting('request.jwt.claims', true);
    v_role := current_setting('request.jwt.claim.role', true);
    v_sub := current_setting('request.jwt.claim.sub', true);
    PERFORM set_config('request.jwt.claim.role', 'service_role', true);
    PERFORM set_config('request.jwt.claim.sub', '', true);
    PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
    PERFORM public.fn_ca_bankroll_challenge_end(
      NEW.user_id,
      CASE WHEN NEW.transaction_type = 'purchase' THEN 'diamond_purchase' ELSE 'diamond_transfer' END,
      NEW.transaction_type);
    PERFORM set_config('request.jwt.claim.role', COALESCE(v_role, ''), true);
    PERFORM set_config('request.jwt.claim.sub', COALESCE(v_sub, ''), true);
    PERFORM set_config('request.jwt.claims', COALESCE(v_claims, ''), true);
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'bankroll challenge diamond check for % failed: %', NEW.user_id, SQLERRM;
  END;
  RETURN NULL;
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_bankroll_challenge_on_diamonds() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_bankroll_challenge_on_diamonds() TO service_role;

-- 4. Proven balance: recognize 0 -> 25 starter seeds from BOTH sp_signup_welcome_back_awards
-- and club_invite_promo_offers (chips25), and permit at most one 25-chip paid $1 VIP
-- signup promo credit after start_seq when vip_signup_promo_qualified(p_user) holds.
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
  edges AS (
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
  SELECT CASE WHEN incoming.clean AND incoming.vip_chip_credits <= 1 THEN 25 + incoming.credits - outgoing.debits END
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

-- 5. End helper: format expired notice with the entry's target (1,000 or 1,500).
CREATE OR REPLACE FUNCTION public.fn_ca_bankroll_challenge_end(p_user_id uuid, p_reason text, p_detail text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_why    text;
  v_target numeric := 1000;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'fn_ca_bankroll_challenge_end is service_role only' USING ERRCODE = '42501';
  END IF;
  UPDATE public.ca_bankroll_challenge_entries
     SET status = 'ended', ended_reason = p_reason, ended_detail = left(p_detail, 200),
         ended_at = clock_timestamp(), updated_at = clock_timestamp()
   WHERE user_id = p_user_id AND status = 'active'
   RETURNING target_amount INTO v_target;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  v_why := CASE p_reason
    WHEN 'transfer' THEN 'Chips Were Transferred Into Your Wallet'
    WHEN 'diamond_purchase' THEN 'Diamonds Were Purchased On Your Account'
    WHEN 'diamond_transfer' THEN 'Diamonds Were Received That You Did Not Earn'
    WHEN 'busted' THEN 'Your 25 Starting Chips Are Gone'
    WHEN 'expired' THEN format(
      'The 45-Day Challenge Time Limit Expired Before Reaching %s Chips',
      CASE WHEN v_target = 1500 THEN '1,500' ELSE '1,000' END
    )
    WHEN 'chip_dumping' THEN 'Chip Dumping Or Receiving Dumped Chips Was Detected, Disqualifying The Account From The Promotion And Bonus'
    ELSE 'A Challenge Rule Was Broken' END;
  BEGIN
    PERFORM public.fn_raise_notification(
      p_user_id, 'bankroll_challenge_ended', 'Bankroll Challenge Ended',
      format('Your 25 To 1K Bankroll Challenge Has Ended Because %s.', v_why),
      '/hub/club-arena/bankroll-challenge',
      jsonb_build_object('reason', p_reason, 'promotion', 'bankroll_challenge', 'target_amount', v_target));
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'bankroll challenge end notice for % failed: %', p_user_id, SQLERRM;
  END;
  RETURN true;
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_bankroll_challenge_end(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_bankroll_challenge_end(uuid, text, text) TO service_role;

-- @probe-for: public.fn_ca_bankroll_challenge_end
DO $probe$
BEGIN
  IF public.fn_ca_bankroll_challenge_end(gen_random_uuid(), 'expired', 'probe') IS NOT FALSE THEN
    RAISE EXCEPTION 'bankroll challenge end probe: a player with no entry was ended';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- 6. Ledger trigger: exempt the 25-chip paid $1 VIP signup promo inflow from ending
-- an active entry, step target_amount up to 1,500, and keep zero shared writes on the hand path.
CREATE OR REPLACE FUNCTION public.fn_ca_bankroll_challenge_on_ledger()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  -- BANKROLL_CHALLENGE_LEDGER_20261202
  -- BANKROLL_CHALLENGE_45D_AND_CHIP_DUMPING_20261206
  -- BANKROLL_CHALLENGE_VIP_1500_20261221
  v_inflow  boolean := NEW.to_type IN ('player_wallet', 'promo_wallet');
  v_user    uuid := CASE WHEN NEW.to_type IN ('player_wallet', 'promo_wallet')
                         THEN NEW.to_entity_id ELSE NEW.from_entity_id END;
  v_entry   record;
  v_source  text := COALESCE(NEW.from_type, '') || ':' || COALESCE(NEW.category, '');
  v_op      text := COALESCE(NEW.correlation_id::text, NEW.metadata ->> 'op_id', '');
  v_balance numeric;
  v_pre     numeric;
  v_post    numeric;
  v_proven  numeric;
  v_claims  text;
  v_role    text;
  v_sub     text;
BEGIN
  -- Every player who is not in the challenge leaves here, on the primary key.
  IF NEW.status IS DISTINCT FROM 'posted' OR v_user IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.ca_bankroll_challenge_entries e
     WHERE e.user_id = v_user AND e.status = 'active'
  ) THEN
    RETURN NULL;
  END IF;

  BEGIN
    SELECT * INTO v_entry FROM public.ca_bankroll_challenge_entries
     WHERE user_id = v_user AND status = 'active'
     FOR UPDATE;
    IF NOT FOUND OR COALESCE(NEW.amount, 0) <= 0 THEN
      RETURN NULL;
    END IF;

    v_claims := current_setting('request.jwt.claims', true);
    v_role := current_setting('request.jwt.claim.role', true);
    v_sub := current_setting('request.jwt.claim.sub', true);
    PERFORM set_config('request.jwt.claim.role', 'service_role', true);
    PERFORM set_config('request.jwt.claim.sub', '', true);
    PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);

    IF COALESCE(NEW.created_at, clock_timestamp()) > v_entry.started_at + interval '45 days'
       OR clock_timestamp() > v_entry.started_at + interval '45 days' THEN
      -- Hard-coded 45-day cap: if they do not reach their target within 45 days, they are not eligible.
      PERFORM public.fn_ca_bankroll_challenge_end(v_user, 'expired', '45_day_cap_exceeded');
    ELSIF smarter_private.bankroll_challenge_has_chip_dumping(v_user) THEN
      -- Hard-coded chip-dumping contingency: dumping or receiving dumping disqualifies the player.
      PERFORM public.fn_ca_bankroll_challenge_end(v_user, 'chip_dumping', 'chip_dumping_detected');
    ELSIF NOT v_inflow THEN
      IF NEW.to_type NOT IN ('table_stack', 'prize_liability', 'escrow')
         AND NEW.club_id = v_entry.club_id
         AND COALESCE((SELECT cm.chip_balance FROM public.club_members cm
                        WHERE cm.club_id = v_entry.club_id AND cm.user_id = v_user), 0) <= 0
         AND NOT EXISTS (SELECT 1 FROM public.table_seats s
                          WHERE s.user_id = v_user AND s.left_at IS NULL AND COALESCE(s.stack, 0) > 0)
         AND NOT EXISTS (SELECT 1 FROM public.tournament_players tp
                          WHERE tp.user_id = v_user AND tp.status IN ('registered', 'playing')) THEN
        PERFORM public.fn_ca_bankroll_challenge_end(v_user, 'busted', 'outflow:' || v_source);
      END IF;
    ELSIF NEW.club_id = v_entry.club_id
          AND smarter_private.bankroll_challenge_is_vip_signup_chip_credit(
            v_user, v_entry.club_id, NEW.from_type, NEW.from_entity_id,
            NEW.to_type, NEW.category, NEW.amount, v_op
          ) THEN
      -- Paid $1 VIP signup 25-chip promo: keep the challenge active and raise target to 1,500.
      SELECT COALESCE(cm.chip_balance, 0) INTO v_balance
        FROM public.club_members cm
       WHERE cm.club_id = v_entry.club_id AND cm.user_id = v_user;
      v_post := GREATEST(COALESCE(v_balance, 0), COALESCE(NEW.post_to_balance, 0), NEW.amount);
      UPDATE public.ca_bankroll_challenge_entries
         SET target_amount = 1500,
             peak_balance = GREATEST(peak_balance, v_post),
             updated_at = clock_timestamp()
       WHERE user_id = v_user AND status = 'active';
    ELSIF NEW.to_type = 'promo_wallet' OR NOT smarter_private.bankroll_challenge_earned_credit(NEW.from_type, NEW.category) THEN
      PERFORM public.fn_ca_bankroll_challenge_end(v_user, 'transfer', NEW.to_type || ':' || v_source);
    ELSIF NEW.club_id = v_entry.club_id THEN
      SELECT COALESCE(cm.chip_balance, 0) INTO v_balance
        FROM public.club_members cm
       WHERE cm.club_id = v_entry.club_id AND cm.user_id = v_user;
      v_balance := COALESCE(v_balance, 0);
      v_pre := v_balance - NEW.amount;
      IF v_pre < 0 THEN
        v_pre := v_balance;
        v_post := v_balance + NEW.amount;
      ELSE
        v_post := v_balance;
      END IF;

      IF NEW.from_type NOT IN ('table_stack', 'prize_liability')
         AND v_pre <= 0
         AND NOT EXISTS (SELECT 1 FROM public.table_seats s
                          WHERE s.user_id = v_user AND s.left_at IS NULL AND COALESCE(s.stack, 0) > 0)
         AND NOT EXISTS (SELECT 1 FROM public.tournament_players tp
                          WHERE tp.user_id = v_user AND tp.status IN ('registered', 'playing')) THEN
        PERFORM public.fn_ca_bankroll_challenge_end(v_user, 'busted', v_source);
      ELSE
        UPDATE public.ca_bankroll_challenge_entries
           SET peak_balance = GREATEST(peak_balance, v_post), updated_at = clock_timestamp()
         WHERE user_id = v_user;

        IF GREATEST(v_post, v_balance + NEW.amount) >= v_entry.target_amount THEN
          v_proven := smarter_private.bankroll_challenge_proven_balance(v_user, v_entry.club_id, NEW.id);
        END IF;
        IF v_proven >= v_entry.target_amount THEN
          UPDATE public.ca_bankroll_challenge_entries
             SET status = 'completed',
                 qualifying_ledger_id = NEW.id,
                 peak_balance = GREATEST(peak_balance, v_proven),
                 completed_at = clock_timestamp(),
                 updated_at = clock_timestamp()
           WHERE user_id = v_user AND status = 'active';
        END IF;
      END IF;
    END IF;

    PERFORM set_config('request.jwt.claim.role', COALESCE(v_role, ''), true);
    PERFORM set_config('request.jwt.claim.sub', COALESCE(v_sub, ''), true);
    PERFORM set_config('request.jwt.claims', COALESCE(v_claims, ''), true);
  EXCEPTION WHEN OTHERS THEN
    -- A challenge can never fail a wallet write.
    RAISE WARNING 'bankroll challenge ledger check for % failed: %', v_user, SQLERRM;
  END;
  RETURN NULL;
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_bankroll_challenge_on_ledger() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_bankroll_challenge_on_ledger() TO service_role;

-- 7. Bonus payout door: support target_amount IN (1000, 1500), require 1,500 whenever
-- the $1 VIP signup promo was awarded during the challenge, and format notifications.
CREATE OR REPLACE FUNCTION public.fn_ca_bankroll_challenge_pay_bonus(p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  -- BANKROLL_CHALLENGE_PAY_BONUS_20261203
  -- BANKROLL_CHALLENGE_45D_AND_CHIP_DUMPING_20261206
  -- BANKROLL_CHALLENGE_VIP_1500_20261221
  v_union           constant uuid := 'fade0000-0000-0000-0000-000000000001';
  v_entry           record;
  v_club_name       text;
  v_payment         jsonb;
  v_err             text;
  v_state           text;
  v_try             integer := 0;
  v_vip_upgraded    boolean := false;
  v_required_target numeric;
  v_target_label    text;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'fn_ca_bankroll_challenge_pay_bonus is service_role only' USING ERRCODE = '42501';
  END IF;

  IF p_user_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'status', 'missing_user');
  END IF;

  SELECT * INTO v_entry
    FROM public.ca_bankroll_challenge_entries
   WHERE user_id = p_user_id
     AND status = 'completed'
     AND bonus_transaction_id IS NULL
   FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'status', 'not_payable');
  END IF;

  -- Chip dumping (dumper or receiver) disqualifies the player from receiving the bonus.
  IF smarter_private.bankroll_challenge_has_chip_dumping(p_user_id) THEN
    UPDATE public.ca_bankroll_challenge_entries
       SET status = 'ended',
           ended_reason = 'chip_dumping',
           ended_detail = COALESCE(ended_detail, 'chip_dumping_detected_before_payout'),
           ended_at = clock_timestamp(),
           completed_at = NULL,
           updated_at = clock_timestamp()
     WHERE user_id = p_user_id
       AND status = 'completed'
       AND bonus_transaction_id IS NULL;
    RETURN jsonb_build_object('success', false, 'status', 'chip_dumping_disqualified');
  END IF;

  -- 45-day cap: completion after 45 days is never eligible for the bonus.
  IF v_entry.completed_at IS NULL
     OR v_entry.completed_at > v_entry.started_at + interval '45 days' THEN
    UPDATE public.ca_bankroll_challenge_entries
       SET status = 'ended',
           ended_reason = 'expired',
           ended_detail = COALESCE(ended_detail, '45_day_cap_exceeded_before_payout'),
           ended_at = clock_timestamp(),
           completed_at = NULL,
           updated_at = clock_timestamp()
     WHERE user_id = p_user_id
       AND status = 'completed'
       AND bonus_transaction_id IS NULL;
    RETURN jsonb_build_object('success', false, 'status', 'expired');
  END IF;

  -- If the player accepted the $1 VIP signup promo during their active challenge,
  -- their payout target is strictly 1,500 chips.
  v_vip_upgraded := EXISTS (
    SELECT 1 FROM public.vip_signup_promo_awards v
     WHERE v.user_id = p_user_id
       AND v.reversed_at IS NULL
       AND v.amount_paid_cents = 100
       AND v.paid_at >= v_entry.started_at
  ) OR EXISTS (
    SELECT 1 FROM public.diamond_transactions dt
     WHERE dt.user_id = p_user_id
       AND dt.transaction_type = 'mint'
       AND dt.amount = 500
       AND (
         COALESCE(dt.reference_id, '') = 'vip-signup:' || p_user_id::text
         OR COALESCE(dt.metadata ->> 'op_id', '') = 'vip-signup:' || p_user_id::text
       )
       AND dt.created_at >= v_entry.started_at
  );
  v_required_target := CASE WHEN v_vip_upgraded THEN 1500 ELSE v_entry.target_amount END;
  v_target_label := CASE WHEN v_entry.target_amount = 1500 THEN '1,500' ELSE '1,000' END;

  -- Recheck the posted starter, 45-day window, clean provenance, and qualifying movement.
  IF v_entry.start_amount <> 25
     OR v_entry.target_amount NOT IN (1000, 1500)
     OR v_entry.target_amount < v_required_target
     OR v_entry.bonus_amount <> 2500
     OR v_entry.peak_balance < v_required_target
     OR v_entry.completed_at IS NULL
     OR COALESCE(smarter_private.bankroll_challenge_proven_balance(
          p_user_id, v_entry.club_id, v_entry.qualifying_ledger_id), 0) < v_required_target THEN
    RETURN jsonb_build_object('success', false, 'status', 'qualification_unverified');
  END IF;

  LOOP
    v_try := v_try + 1;
    BEGIN
      v_payment := public.fn_promo_disburse(
        'union', v_union, 'player', p_user_id, v_entry.bonus_amount,
        format('Bankroll Challenge Bonus - 25 Chips Turned Into %s, 2,500 Chip Bonus From The Midway Union', v_target_label),
        v_entry.club_id, md5('bankroll-challenge-bonus:' || p_user_id::text)::uuid);
      IF COALESCE((v_payment ->> 'success')::boolean, false) IS NOT TRUE THEN
        RAISE EXCEPTION '%', COALESCE(v_payment ->> 'error', 'Bankroll Challenge Bonus Was Refused')
          USING ERRCODE = 'PPT02';
      END IF;
      IF NULLIF(v_payment ->> 'transaction_id', '') IS NULL THEN
        RAISE EXCEPTION 'Bankroll challenge bonus has no transaction receipt' USING ERRCODE = 'PPT02';
      END IF;
      UPDATE public.ca_bankroll_challenge_entries
         SET bonus_transaction_id = NULLIF(v_payment ->> 'transaction_id', '')::uuid,
             last_error = NULL,
             updated_at = clock_timestamp()
       WHERE user_id = p_user_id
         AND status = 'completed'
         AND bonus_transaction_id IS NULL;
      v_err := NULL;
      EXIT;
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT, v_state = RETURNED_SQLSTATE;
      IF v_state = '55P03' AND v_try < 4 THEN
        PERFORM pg_sleep(0.05);
        CONTINUE;
      END IF;
      EXIT;
    END;
  END LOOP;

  IF v_err IS NOT NULL THEN
    UPDATE public.ca_bankroll_challenge_entries
       SET last_error = left('bonus: ' || v_err, 300),
           updated_at = clock_timestamp()
     WHERE user_id = p_user_id;
    RETURN jsonb_build_object('success', false, 'status', 'refused', 'error', v_err);
  END IF;

  BEGIN
    SELECT c.name INTO v_club_name FROM public.clubs c WHERE c.id = v_entry.club_id;
    PERFORM public.fn_raise_notification(
      p_user_id, 'bankroll_challenge_completed', 'Bankroll Challenge Complete',
      format('You Turned 25 Chips Into %s. Your 2,500 Chip Bonus Has Been Added To Your %s Wallet.',
             v_target_label, COALESCE(v_club_name, 'Club')),
      '/hub/club-arena/bankroll-challenge',
      jsonb_build_object('bonus', v_entry.bonus_amount, 'target_amount', v_entry.target_amount, 'promotion', 'bankroll_challenge'));
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'bankroll challenge completion notice for % failed: %', p_user_id, SQLERRM;
  END;

  RETURN jsonb_build_object(
    'success', true,
    'status', 'paid',
    'transaction_id', v_payment ->> 'transaction_id',
    'amount', v_entry.bonus_amount
  );
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_bankroll_challenge_pay_bonus(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_bankroll_challenge_pay_bonus(uuid) TO service_role;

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

-- 8. Signup bonus door: prefer the player's active Bankroll Challenge club when
-- disbursing the 25 $1 VIP signup chips so the addon chips always land in their
-- challenge wallet.
CREATE OR REPLACE FUNCTION public.fn_ca_signup_bonus(p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'extensions', 'pg_temp'
AS $function$
DECLARE
  -- SIGNUP_BONUS_FOR_EVERYONE_20261202
  -- BANKROLL_CHALLENGE_ENROLLMENT_20261202
  -- NEW_PLAYERS_ONLY_20261203
  -- OWNER_REVIEW_20261203
  -- BANKROLL_CHALLENGE_45D_AND_CHIP_DUMPING_20261206
  -- PHONE_NOT_EMAIL_20261208: verifying the phone earns the 25 chips; the email is not a condition.
  -- PAID_SIGNUP_ALWAYS_PAYS_CHIPS_20261217: a paid 1 USD VIP signup always gets its 25
  -- promo chips. No older-account phone/device refusal and no shared phone/device
  -- claim: the purchase itself (one first month per card, one award per account,
  -- verified phone, chip-dumping and owner-denial checks) is the gate.
  -- VIP_TRANSIENT_CONCURRENCY_PROPAGATION_20261221: deadlock/serialization/lock-timeout
  -- SQLSTATEs propagate cleanly so the caller retries without false critical alerts.
  -- BANKROLL_CHALLENGE_VIP_1500_20261221: land VIP signup chips in the player's active
  -- Bankroll Challenge club when enrolled, raising their payout target to 1,500.
  v_union     constant uuid := 'fade0000-0000-0000-0000-000000000001';
  v_kings     constant uuid := 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4';
  v_kf_from   constant timestamptz := '2026-12-03 00:55:00+00';
  v_open_from constant timestamptz := '2026-12-03 05:30:00+00';
  v_open_to   constant timestamptz := '2027-01-02 05:30:00+00';
  v_amount    constant numeric := 25;
  v_kingfish uuid;
  v_kings_lifecycle text;
  v_kings_approval boolean;
  v_profile record;
  v_open boolean;
  v_kf boolean;
  v_human record;
  v_email text;
  v_club uuid;
  v_club_name text;
  v_member record;
  v_active_count integer;
  v_admission jsonb;
  v_prev_source text := coalesce(current_setting('app.club_membership_source', true), '');
  v_prev_lifecycle text := coalesce(current_setting('app.club_membership_lifecycle_write', true), '');
  v_op uuid;
  v_payment jsonb;
  v_err text;
  v_state text;
  v_try integer := 0;
  v_clean boolean;
  v_auth_created timestamptz;
  v_review text;
  v_had_active_challenge boolean := false;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'fn_ca_signup_bonus is service_role only' USING ERRCODE = '42501';
  END IF;
  IF p_user_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'status', 'invalid_user', 'amount', 0);
  END IF;

  SELECT c.owner_id, COALESCE(to_jsonb(c) ->> 'lifecycle_status', 'active'), COALESCE(c.requires_approval, false)
    INTO v_kingfish, v_kings_lifecycle, v_kings_approval
    FROM public.clubs c
   WHERE c.id = v_kings;
  IF NOT FOUND OR v_kingfish IS NULL OR v_kings_lifecycle = 'retired' THEN
    RETURN jsonb_build_object('success', false, 'status', 'club_unavailable', 'amount', 0);
  END IF;

  SELECT p.id, p.created_at, p.phone, p.phone_verified, p.email_verified, p.referred_by
    INTO v_profile
    FROM public.profiles p
   WHERE p.id = p_user_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'status', 'invalid_user', 'amount', 0);
  END IF;

  SELECT u.created_at INTO v_auth_created FROM auth.users u WHERE u.id = p_user_id;
  -- VIP_SIGNUP_PROMO_ALL_PLAYERS_NO_EXPIRY_20261215: Dan (2026-12-15) removed the
  -- new-player cutoff and 2027-01-02 expiry so every player (new or existing)
  -- can claim the 25 chips once upon verified phone + paid 1 USD VIP signup.
  v_open := v_auth_created IS NOT NULL;
  v_kf := v_auth_created IS NOT NULL
    AND v_profile.referred_by = v_kingfish
    AND LEAST(v_profile.created_at, v_auth_created) >= v_kf_from
    AND p_user_id <> v_kingfish;
  IF NOT COALESCE(v_open, false) AND NOT COALESCE(v_kf, false) THEN
    RETURN jsonb_build_object('success', false, 'amount', 0, 'status',
      CASE WHEN v_profile.referred_by IS DISTINCT FROM v_kingfish OR p_user_id = v_kingfish
           THEN 'not_signed_up_under_kingfish' ELSE 'signed_up_before_the_law' END);
  END IF;
  IF v_profile.phone_verified IS DISTINCT FROM true THEN
    RETURN jsonb_build_object('success', false, 'status', 'phone_not_verified', 'amount', 0);
  END IF;

  -- The email is kept on the award record only; it is not a condition.
  SELECT u.email INTO v_email FROM auth.users u WHERE u.id = p_user_id;

  IF public.fn_platform_frozen() OR public.fn_entry_purchases_frozen() THEN
    RETURN jsonb_build_object('success', false, 'status', 'frozen', 'amount', 0);
  END IF;

  -- Players caught dumping or receiving dumped chips are not eligible for the promo.
  IF smarter_private.bankroll_challenge_has_chip_dumping(p_user_id) THEN
    RETURN jsonb_build_object('success', false, 'status', 'chip_dumping_disqualified', 'amount', 0);
  END IF;

  PERFORM public.fn_club_membership_lock(p_user_id);
  PERFORM pg_advisory_xact_lock(hashtextextended('weekly-welcome-history:' || p_user_id::text, 0));

  -- An original promo-request retry can retry a failed event already recorded
  -- for this player without replaying a chip payment or historical cohort.
  PERFORM public.fn_club_invite_emit_joined(j.club_id, p_user_id)
    FROM smarter_private.club_invite_join_notifications j
   WHERE j.member_user_id = p_user_id AND j.state IN ('pending', 'failed');

  IF EXISTS (
    SELECT 1 FROM public.sp_signup_welcome_back_awards a
     WHERE a.user_id = p_user_id AND a.status = 'awarded'
  ) THEN
    RETURN jsonb_build_object('success', false, 'status', 'already_claimed', 'amount', 0);
  END IF;

  SELECT h.id, h.created_at INTO v_human
    FROM smarter_private.sp_real_humans h
   WHERE h.id = p_user_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'status', 'ineligible_account', 'amount', 0);
  END IF;

  SELECT r.decision INTO v_review FROM public.ca_signup_bonus_reviews r WHERE r.user_id = p_user_id;
  IF v_review = 'denied' THEN
    RETURN jsonb_build_object('success', false, 'status', 'review_denied', 'amount', 0);
  END IF;

  -- If the player already holds an active Bankroll Challenge in a Midway Union
  -- club, pay the 25 VIP signup chips into that exact challenge club.
  SELECT e.club_id, true INTO v_club, v_had_active_challenge
    FROM public.ca_bankroll_challenge_entries e
    JOIN public.union_clubs uc ON uc.club_id = e.club_id AND uc.union_id = v_union
    JOIN public.club_members cm ON cm.club_id = e.club_id AND cm.user_id = e.user_id
   WHERE e.user_id = p_user_id AND e.status = 'active'
     AND cm.role <> 'owner' AND COALESCE(cm.is_active, true)
     AND COALESCE(cm.status, 'active') IN ('active', 'approved')
     AND COALESCE(cm.membership_lifecycle_status::text, 'active') = 'active'
   LIMIT 1;

  IF v_club IS NULL THEN
    SELECT a.club_id INTO v_club
      FROM public.club_invite_attributions a
      JOIN public.union_clubs uc ON uc.club_id = a.club_id AND uc.union_id = v_union
      JOIN public.club_members cm ON cm.club_id = a.club_id AND cm.user_id = a.user_id
     WHERE a.user_id = p_user_id AND a.status = 'joined'
       AND cm.role <> 'owner' AND COALESCE(cm.is_active, true)
       AND COALESCE(cm.status, 'active') IN ('active', 'approved')
       AND COALESCE(cm.membership_lifecycle_status::text, 'active') = 'active'
     ORDER BY a.joined_at DESC NULLS LAST
     LIMIT 1;
  END IF;
  IF v_club IS NULL THEN
    SELECT cm.club_id INTO v_club
      FROM public.club_members cm
      JOIN public.union_clubs uc ON uc.club_id = cm.club_id AND uc.union_id = v_union
     WHERE cm.user_id = p_user_id
       AND cm.role <> 'owner' AND COALESCE(cm.is_active, true)
       AND COALESCE(cm.status, 'active') IN ('active', 'approved')
       AND COALESCE(cm.membership_lifecycle_status::text, 'active') = 'active'
     ORDER BY cm.joined_at DESC NULLS LAST, cm.created_at DESC NULLS LAST
     LIMIT 1;
  END IF;

  IF v_club IS NULL THEN
    IF EXISTS (SELECT 1 FROM public.club_invite_attributions a
                WHERE a.user_id = p_user_id AND a.status IN ('signed_up', 'verified')) THEN
      RETURN jsonb_build_object('success', false, 'status', 'waiting_for_club_join', 'amount', 0);
    END IF;
    IF NOT v_open THEN
      RETURN jsonb_build_object('success', false, 'status', 'not_a_member_yet', 'amount', 0);
    END IF;

    SELECT cm.status, COALESCE(cm.membership_lifecycle_status::text, 'active') AS lifecycle_status, cm.role
      INTO v_member
      FROM public.club_members cm
     WHERE cm.club_id = v_kings AND cm.user_id = p_user_id
     FOR UPDATE;
    IF NOT FOUND THEN
      v_active_count := public.fn_club_membership_count(p_user_id, v_kings);
      IF v_active_count >= public.fn_club_membership_cap() THEN
        RETURN jsonb_build_object('success', false, 'status', 'club_cap_reached', 'amount', 0);
      END IF;
      v_admission := public.fn_ca_commerce_admit('club', v_kings, 'join_member', 'fn_ca_signup_bonus', p_user_id);
      IF NOT COALESCE((v_admission ->> 'allowed')::boolean, true) THEN
        RETURN jsonb_build_object('success', false, 'status', 'commerce_refused', 'error', v_admission ->> 'message', 'amount', 0);
      END IF;
      PERFORM set_config('app.club_membership_source', 'join_club', true);
      PERFORM set_config('app.signup_bonus_door', '1', true);
      BEGIN
        INSERT INTO public.club_members
          (club_id, user_id, role, status, tier, rank_level, orange_ball_status, chip_balance, agent_id)
        VALUES
          (v_kings, p_user_id, 'player',
           CASE WHEN NOT v_kings_approval THEN 'active' ELSE 'pending' END,
           'bronze', 0, 'cold', 0, COALESCE(public.fn_club_recorded_upline(v_kings, p_user_id), v_kingfish))
        ON CONFLICT (club_id, user_id) DO NOTHING;
        IF FOUND THEN
          PERFORM smarter_private.remember_club_referral(v_kings, p_user_id,
            smarter_private.club_placement_referrer(v_kings, p_user_id), public.fn_club_recorded_upline(v_kings, p_user_id));
        END IF;
        PERFORM set_config('app.club_membership_source', v_prev_source, true);
        PERFORM set_config('app.signup_bonus_door', '', true);
      EXCEPTION WHEN OTHERS THEN
        PERFORM set_config('app.club_membership_source', v_prev_source, true);
        PERFORM set_config('app.signup_bonus_door', '', true);
        RAISE;
      END;
    ELSIF v_member.lifecycle_status = 'departed' THEN
      v_active_count := public.fn_club_membership_count(p_user_id, v_kings);
      IF v_active_count >= public.fn_club_membership_cap() THEN
        RETURN jsonb_build_object('success', false, 'status', 'club_cap_reached', 'amount', 0);
      END IF;
      PERFORM set_config('app.club_membership_source', 'join_club', true);
      PERFORM set_config('app.club_membership_lifecycle_write', 'rejoin', true);
      PERFORM set_config('app.signup_bonus_door', '1', true);
      BEGIN
        UPDATE public.club_members cm
           SET membership_lifecycle_status = 'active',
               status = CASE WHEN NOT v_kings_approval THEN 'active' ELSE 'pending' END,
               is_active = true, departed_at = NULL, departed_by = NULL, departure_reason = NULL,
               updated_at = clock_timestamp()
         WHERE cm.club_id = v_kings AND cm.user_id = p_user_id
           AND cm.membership_lifecycle_status = 'departed';
        PERFORM set_config('app.club_membership_source', v_prev_source, true);
        PERFORM set_config('app.club_membership_lifecycle_write', v_prev_lifecycle, true);
        PERFORM set_config('app.signup_bonus_door', '', true);
      EXCEPTION WHEN OTHERS THEN
        PERFORM set_config('app.club_membership_source', v_prev_source, true);
        PERFORM set_config('app.club_membership_lifecycle_write', v_prev_lifecycle, true);
        PERFORM set_config('app.signup_bonus_door', '', true);
        RAISE;
      END;
    END IF;

    -- Membership and its notice are independent of whether the bonus pays.
    PERFORM public.fn_club_invite_emit_joined(v_kings, p_user_id);

    IF NOT EXISTS (
      SELECT 1 FROM public.club_members cm
       WHERE cm.club_id = v_kings AND cm.user_id = p_user_id AND cm.role <> 'owner'
         AND COALESCE(cm.is_active, true)
         AND COALESCE(cm.status, 'active') IN ('active', 'approved')
         AND COALESCE(cm.membership_lifecycle_status::text, 'active') = 'active'
    ) THEN
      RETURN jsonb_build_object('success', false, 'status', 'membership_not_active_player', 'amount', 0);
    END IF;
    v_club := v_kings;
  END IF;

  -- Only this recent membership event or its existing failed receipt. A bonus
  -- retry is not a blanket historical notification backfill.
  PERFORM public.fn_club_invite_emit_joined(v_club, p_user_id)
    FROM public.club_members cm
   WHERE cm.club_id = v_club AND cm.user_id = p_user_id
     AND (cm.created_at > now() - interval '1 hour' OR EXISTS (
       SELECT 1 FROM smarter_private.club_invite_join_notifications j
        WHERE j.club_id = v_club AND j.member_user_id = p_user_id AND j.state IN ('pending', 'failed')));

  SELECT c.name INTO v_club_name FROM public.clubs c WHERE c.id = v_club;
  -- VIP_SIGNUP_PROMO_GATE_20261214: the 25 signup chips are part of the paid 1 USD
  -- VIP signup (Dan, 2026-12-14). Phone verification alone earns the free VIP month only.
  IF NOT smarter_private.vip_signup_promo_qualified(p_user_id) THEN
    RETURN jsonb_build_object('success', false, 'status', 'vip_signup_required', 'amount', 0);
  END IF;

  v_op := md5('kingfish-signup-bonus:' || p_user_id::text)::uuid;

  LOOP
    v_try := v_try + 1;
    BEGIN
      v_payment := public.fn_promo_disburse(
        'union', v_union, 'player', p_user_id, v_amount,
        format('VIP Signup - 25 promo chips from the Midway Union promo fund in %s', COALESCE(v_club_name, 'your club')),
        v_club, v_op
      );
      IF COALESCE((v_payment ->> 'success')::boolean, false) IS NOT TRUE THEN
        RAISE EXCEPTION '%', COALESCE(v_payment ->> 'error', 'Signup Bonus Credit Was Refused')
          USING ERRCODE = 'PPT02';
      END IF;
      v_err := NULL;
      EXIT;
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT, v_state = RETURNED_SQLSTATE;
      IF v_state = '55P03' AND v_try < 8 THEN
        PERFORM pg_sleep(0.15);
        CONTINUE;
      END IF;
      IF v_state IN ('40P01', '40001', '55P03', '57014', '53300', '57P01', '57P02', '57P03') THEN
        RAISE;
      END IF;
      EXIT;
    END;
  END LOOP;

  IF v_err IS NOT NULL THEN
    INSERT INTO public.sp_signup_welcome_back_awards AS a
      (user_id, signed_up_at, status, amount, union_id, club_id, op_id, email, phone, last_error, failed_at)
    VALUES
      (p_user_id, v_human.created_at, 'failed', v_amount, v_union, v_club, v_op, v_email,
       NULLIF(btrim(v_profile.phone), ''), 'signup bonus: ' || v_err, clock_timestamp())
    ON CONFLICT (user_id) DO UPDATE
      SET status = 'failed',
          last_error = EXCLUDED.last_error,
          failed_at = EXCLUDED.failed_at,
          updated_at = clock_timestamp()
      WHERE a.status <> 'awarded';
    RETURN jsonb_build_object('success', false, 'status', 'disburse_refused', 'error', v_err, 'amount', 0);
  END IF;

  INSERT INTO public.sp_signup_welcome_back_awards AS a
    (user_id, signed_up_at, status, amount, union_id, club_id, op_id, transaction_id, awarded_at, email, phone, last_error)
  VALUES
    (p_user_id, v_human.created_at, 'awarded',
     COALESCE(NULLIF(v_payment ->> 'amount', '')::numeric, v_amount),
     v_union, v_club, v_op,
     NULLIF(v_payment ->> 'transaction_id', '')::uuid,
     clock_timestamp(), v_email, NULLIF(btrim(v_profile.phone), ''), NULL)
  ON CONFLICT (user_id) DO UPDATE
    SET status = 'awarded',
        amount = EXCLUDED.amount,
        union_id = EXCLUDED.union_id,
        club_id = EXCLUDED.club_id,
        op_id = EXCLUDED.op_id,
        transaction_id = EXCLUDED.transaction_id,
        awarded_at = EXCLUDED.awarded_at,
        email = EXCLUDED.email,
        phone = EXCLUDED.phone,
        last_error = NULL,
        failed_at = NULL,
        updated_at = clock_timestamp();

  IF NOT COALESCE((v_payment ->> 'replayed')::boolean, false) AND NOT COALESCE(v_had_active_challenge, false) THEN
    v_clean := COALESCE(NULLIF(v_payment ->> 'recipient_after', '')::numeric, v_amount) <= v_amount
      AND COALESCE((SELECT cm.promo_balance FROM public.club_members cm
                     WHERE cm.club_id = v_club AND cm.user_id = p_user_id), 0) <= 0
      AND NOT EXISTS (
        SELECT 1 FROM public.chip_ledger l
         WHERE l.to_entity_id = p_user_id
           AND l.to_type IN ('player_wallet', 'promo_wallet')
           AND l.amount > 0
           AND COALESCE(l.correlation_id::text, l.metadata ->> 'op_id', '') <> v_op::text
           AND NOT (l.to_type = 'player_wallet'
                    AND smarter_private.bankroll_challenge_earned_credit(l.from_type, l.category)));
    INSERT INTO public.ca_bankroll_challenge_entries
      (user_id, club_id, started_at, time_limit_days, status, ended_reason, ended_detail, ended_at)
    VALUES (p_user_id, v_club, clock_timestamp(), 45,
            CASE WHEN v_clean THEN 'active' ELSE 'ended' END,
            CASE WHEN v_clean THEN NULL ELSE 'transfer' END,
            CASE WHEN v_clean THEN NULL ELSE 'chips_before_signup_bonus' END,
            CASE WHEN v_clean THEN NULL ELSE clock_timestamp() END)
    ON CONFLICT (user_id) DO NOTHING;
  ELSIF COALESCE(v_had_active_challenge, false) THEN
    UPDATE public.ca_bankroll_challenge_entries
       SET target_amount = 1500,
           updated_at = clock_timestamp()
     WHERE user_id = p_user_id
       AND status = 'active'
       AND target_amount < 1500;
  END IF;

  BEGIN
    PERFORM public.fn_raise_notification(
      p_user_id,
      'welcome_back_chips',
      format('25 Free Chips Added To Your %s Wallet', COALESCE(v_club_name, 'Club')),
      CASE
        WHEN COALESCE(v_had_active_challenge, false) THEN
          format('Your 25 VIP Signup Chips From The Midway Union Are Ready In %s. Your Bankroll Challenge Remains Active With A 1,500 Chip Target Within 45 Days To Claim A 2,500 Chip Bonus.', COALESCE(v_club_name, 'Your Club'))
        ELSE
          format('Your 25 Free Signup Chips From The Midway Union Are Ready In %s. Turn Them Into 1,000 Within 45 Days To Claim A 2,500 Chip Bonus.', COALESCE(v_club_name, 'Your Club'))
      END,
      '/hub/club-arena/bankroll-challenge',
      jsonb_build_object('amount', v_amount, 'club_id', v_club, 'club', v_club_name, 'op_id', v_op,
                         'promotion', CASE WHEN v_open THEN 'open_signup_bonus' ELSE 'kingfish_signup_bonus' END)
    );
    UPDATE public.sp_signup_welcome_back_awards
       SET notification_at = clock_timestamp(), updated_at = clock_timestamp()
     WHERE user_id = p_user_id;
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT;
    UPDATE public.sp_signup_welcome_back_awards
       SET last_error = 'notification: ' || v_err, updated_at = clock_timestamp()
     WHERE user_id = p_user_id;
  END;

  RETURN jsonb_build_object(
    'success', true,
    'status', CASE WHEN COALESCE((v_payment ->> 'replayed')::boolean, false) THEN 'already_claimed' ELSE 'granted' END,
    'amount', COALESCE(NULLIF(v_payment ->> 'amount', '')::numeric, v_amount),
    'club_id', v_club,
    'club', v_club_name,
    'law', CASE WHEN v_open THEN 'open_signup' ELSE 'kingfish' END,
    'transaction_id', NULLIF(v_payment ->> 'transaction_id', '')::uuid,
    'op_id', v_op,
    'replayed', COALESCE((v_payment ->> 'replayed')::boolean, false)
  );
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_signup_bonus(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_signup_bonus(uuid) TO service_role;

-- @probe-for: public.fn_ca_signup_bonus
DO $probe$
DECLARE
  v_answer jsonb;
BEGIN
  v_answer := public.fn_ca_signup_bonus(NULL::uuid);
  IF v_answer ->> 'status' IS DISTINCT FROM 'invalid_user' THEN
    RAISE EXCEPTION 'signup bonus probe answered %', v_answer;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- 9. VIP signup promo chip claim: also disburse the 25 $1 VIP promo chips when a
-- pre-Dec-14 active Bankroll Challenge starter already holds a pre-VIP row in
-- sp_signup_welcome_back_awards, stepping their challenge target up to 1,500.
CREATE OR REPLACE FUNCTION public.fn_sp_vip_signup_promo_claim_chips(p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_union constant uuid := 'fade0000-0000-0000-0000-000000000001';
  v_row record;
  v_entry record;
  v_profile record;
  v_review text;
  v_club_name text;
  v_op uuid;
  v_payment jsonb;
  v_chips jsonb;
  v_err text;
  v_state text;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'fn_sp_vip_signup_promo_claim_chips is service_role only' USING ERRCODE = '42501';
  END IF;
  -- Canonical per-user lock order: lock profiles FOR NO KEY UPDATE before
  -- fn_club_membership_lock and VIP award tables.
  IF p_user_id IS NOT NULL THEN
    PERFORM 1 FROM public.profiles p WHERE p.id = p_user_id FOR NO KEY UPDATE;
  END IF;
  PERFORM public.fn_club_membership_lock(p_user_id);
  PERFORM pg_advisory_xact_lock(hashtextextended('weekly-welcome-history:' || p_user_id::text, 0));
  SELECT * INTO v_row FROM public.vip_signup_promo_awards a WHERE a.user_id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'status', 'vip_signup_required', 'amount', 0);
  END IF;
  IF v_row.reversed_at IS NOT NULL THEN
    RETURN jsonb_build_object('success', false, 'status', 'payment_reversed', 'amount', 0);
  END IF;
  IF v_row.chips_status = 'granted' THEN
    RETURN jsonb_build_object('success', true, 'status', 'already_granted', 'replayed', true,
      'amount', COALESCE(NULLIF(v_row.chips_detail ->> 'amount', '')::numeric, 25));
  END IF;

  BEGIN
    SELECT e.* INTO v_entry
      FROM public.ca_bankroll_challenge_entries e
     WHERE e.user_id = p_user_id
       AND e.status = 'active'
       AND e.started_at < v_row.paid_at - interval '1 minute';

    IF FOUND AND EXISTS (
      SELECT 1 FROM public.sp_signup_welcome_back_awards w
       WHERE w.user_id = p_user_id
         AND w.status = 'awarded'
         AND COALESCE(w.awarded_at, w.signed_up_at) < v_row.paid_at - interval '1 minute'
    ) THEN
      -- Pre-Dec-14 Bankroll Challenge player joining $1 VIP: disburse their 25
      -- VIP signup promo chips into their challenge club and raise target to 1,500.
      SELECT p.phone_verified INTO v_profile FROM public.profiles p WHERE p.id = p_user_id;
      SELECT r.decision INTO v_review FROM public.ca_signup_bonus_reviews r WHERE r.user_id = p_user_id;
      IF v_profile.phone_verified IS DISTINCT FROM true THEN
        v_chips := jsonb_build_object('success', false, 'status', 'phone_not_verified', 'amount', 0);
      ELSIF public.fn_platform_frozen() OR public.fn_entry_purchases_frozen() THEN
        v_chips := jsonb_build_object('success', false, 'status', 'frozen', 'amount', 0);
      ELSIF smarter_private.bankroll_challenge_has_chip_dumping(p_user_id) THEN
        v_chips := jsonb_build_object('success', false, 'status', 'chip_dumping_disqualified', 'amount', 0);
      ELSIF NOT EXISTS (SELECT 1 FROM smarter_private.sp_real_humans h WHERE h.id = p_user_id) THEN
        v_chips := jsonb_build_object('success', false, 'status', 'ineligible_account', 'amount', 0);
      ELSIF v_review = 'denied' THEN
        v_chips := jsonb_build_object('success', false, 'status', 'review_denied', 'amount', 0);
      ELSE
        SELECT c.name INTO v_club_name FROM public.clubs c WHERE c.id = v_entry.club_id;
        v_op := md5('vip-signup-challenge-chips:' || p_user_id::text)::uuid;
        v_payment := public.fn_promo_disburse(
          'union', v_union, 'player', p_user_id, 25,
          format('VIP Signup - 25 promo chips from the Midway Union promo fund in %s', COALESCE(v_club_name, 'your club')),
          v_entry.club_id, v_op
        );
        IF COALESCE((v_payment ->> 'success')::boolean, false) IS TRUE THEN
          UPDATE public.ca_bankroll_challenge_entries
             SET target_amount = 1500,
                 updated_at = clock_timestamp()
           WHERE user_id = p_user_id AND status = 'active';
          v_chips := jsonb_build_object(
            'success', true,
            'status', CASE WHEN COALESCE((v_payment ->> 'replayed')::boolean, false) THEN 'already_granted' ELSE 'granted' END,
            'replayed', COALESCE((v_payment ->> 'replayed')::boolean, false),
            'amount', 25,
            'club_id', v_entry.club_id,
            'club', v_club_name,
            'op_id', v_op,
            'transaction_id', NULLIF(v_payment ->> 'transaction_id', '')::uuid
          );
        ELSE
          v_chips := jsonb_build_object(
            'success', false,
            'status', 'disburse_refused',
            'error', COALESCE(v_payment ->> 'error', 'VIP Signup Chip Credit Was Refused'),
            'amount', 0
          );
        END IF;
      END IF;
    ELSE
      SELECT jsonb_build_object('success', true, 'status', 'already_granted',
         'replayed', true, 'amount', 25, 'club_id', w.club_id, 'op_id', w.op_id,
         'transaction_id', w.transaction_id, 'chip_ledger_id', l.id)
        INTO v_chips
        FROM public.sp_signup_welcome_back_awards w
        JOIN public.chip_ledger l ON l.to_entity_id = w.user_id AND l.club_id = w.club_id
         AND l.from_entity_id = w.union_id AND l.amount = w.amount
         AND l.from_type = 'union_wallet' AND l.to_type = 'player_wallet'
         AND l.category = 'promo' AND l.status = 'posted'
         AND (l.correlation_id = w.op_id OR l.created_at = w.awarded_at)
       WHERE w.user_id = p_user_id AND w.status = 'awarded' AND w.amount = 25
         AND w.union_id = 'fade0000-0000-0000-0000-000000000001'::uuid
       ORDER BY l.created_at LIMIT 1;
      IF NOT FOUND THEN
        v_chips := public.fn_ca_signup_bonus(p_user_id);
      END IF;
      IF NOT COALESCE((v_chips ->> 'success')::boolean, false)
         AND v_chips ->> 'status' IN ('not_signed_up_under_kingfish', 'signed_up_before_the_law') THEN
        v_chips := public.fn_sp_grant_promo_signup_chips(p_user_id, NULL);
      END IF;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT, v_state = RETURNED_SQLSTATE;
    IF v_state IN ('40P01', '40001', '55P03', '57014', '53300', '57P01', '57P02', '57P03') THEN
      RAISE;
    END IF;
    v_chips := jsonb_build_object('success', false, 'status', 'error', 'error', v_err, 'sqlstate', v_state);
  END;
  PERFORM smarter_private.vip_signup_promo_note_chips(p_user_id, v_chips);
  IF COALESCE((v_chips ->> 'success')::boolean, false) AND v_row.diamonds_status = 'granted' THEN
    PERFORM smarter_private.vip_resolve_paid_invoice_alert(v_row.stripe_invoice_id);
  END IF;
  RETURN v_chips;
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_sp_vip_signup_promo_claim_chips(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_sp_vip_signup_promo_claim_chips(uuid) TO service_role;

-- @probe-for: public.fn_sp_vip_signup_promo_claim_chips
DO $probe$
DECLARE
  v_answer jsonb;
BEGIN
  v_answer := public.fn_sp_vip_signup_promo_claim_chips(NULL::uuid);
  IF v_answer ->> 'status' IS DISTINCT FROM 'vip_signup_required' THEN
    RAISE EXCEPTION 'vip signup promo claim chips probe answered %', v_answer;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- 10. Player status RPC: expose vip_target_upgraded alongside target_amount.
CREATE OR REPLACE FUNCTION public.fn_bankroll_challenge_my_status()
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_entry record;
  v_club_name text;
  v_balance numeric;
  v_on_table numeric;
  v_in_event boolean;
  v_claims text;
  v_role   text;
  v_sub    text;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('signed_in', false, 'enrolled', false,
      'start_amount', 25, 'target_amount', 1000, 'bonus_amount', 2500, 'time_limit_days', 45,
      'vip_target_upgraded', false);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.sp_signup_welcome_back_awards a
                  WHERE a.user_id = v_uid AND a.status = 'awarded')
     AND EXISTS (SELECT 1 FROM public.profiles p
                  WHERE p.id = v_uid AND p.phone_verified IS TRUE
                    -- VIP_SIGNUP_PROMO_ALL_PLAYERS_NO_EXPIRY_20261215
                    AND smarter_private.vip_signup_promo_qualified(v_uid)) THEN
    v_claims := current_setting('request.jwt.claims', true);
    v_role := current_setting('request.jwt.claim.role', true);
    v_sub := current_setting('request.jwt.claim.sub', true);
    BEGIN
      PERFORM set_config('request.jwt.claim.role', 'service_role', true);
      PERFORM set_config('request.jwt.claim.sub', '', true);
      PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
      PERFORM public.fn_ca_signup_bonus(v_uid);
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'fn_ca_signup_bonus(%) from status failed: %', v_uid, SQLERRM;
    END;
    PERFORM set_config('request.jwt.claim.role', COALESCE(v_role, ''), true);
    PERFORM set_config('request.jwt.claim.sub', COALESCE(v_sub, ''), true);
    PERFORM set_config('request.jwt.claims', COALESCE(v_claims, ''), true);
  END IF;

  SELECT * INTO v_entry FROM public.ca_bankroll_challenge_entries WHERE user_id = v_uid;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('signed_in', true, 'enrolled', false,
      'start_amount', 25, 'target_amount', 1000, 'bonus_amount', 2500, 'time_limit_days', 45,
      'vip_target_upgraded', false);
  END IF;

  -- Enforce chip-dumping disqualification and 45-day cap on status read as well,
  -- so an expired or disqualified active entry ends without any scheduled job.
  IF v_entry.status = 'active' THEN
    IF smarter_private.bankroll_challenge_has_chip_dumping(v_uid) THEN
      v_claims := current_setting('request.jwt.claims', true);
      v_role := current_setting('request.jwt.claim.role', true);
      v_sub := current_setting('request.jwt.claim.sub', true);
      BEGIN
        PERFORM set_config('request.jwt.claim.role', 'service_role', true);
        PERFORM set_config('request.jwt.claim.sub', '', true);
        PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
        PERFORM public.fn_ca_bankroll_challenge_end(v_uid, 'chip_dumping', 'chip_dumping_detected_on_status');
      EXCEPTION WHEN OTHERS THEN
        RAISE WARNING 'fn_ca_bankroll_challenge_end(%) chip_dumping from status failed: %', v_uid, SQLERRM;
      END;
      PERFORM set_config('request.jwt.claim.role', COALESCE(v_role, ''), true);
      PERFORM set_config('request.jwt.claim.sub', COALESCE(v_sub, ''), true);
      PERFORM set_config('request.jwt.claims', COALESCE(v_claims, ''), true);
      SELECT * INTO v_entry FROM public.ca_bankroll_challenge_entries WHERE user_id = v_uid;
    ELSIF clock_timestamp() > v_entry.started_at + interval '45 days' THEN
      v_claims := current_setting('request.jwt.claims', true);
      v_role := current_setting('request.jwt.claim.role', true);
      v_sub := current_setting('request.jwt.claim.sub', true);
      BEGIN
        PERFORM set_config('request.jwt.claim.role', 'service_role', true);
        PERFORM set_config('request.jwt.claim.sub', '', true);
        PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
        PERFORM public.fn_ca_bankroll_challenge_end(v_uid, 'expired', '45_day_cap_exceeded');
      EXCEPTION WHEN OTHERS THEN
        RAISE WARNING 'fn_ca_bankroll_challenge_end(%) expired from status failed: %', v_uid, SQLERRM;
      END;
      PERFORM set_config('request.jwt.claim.role', COALESCE(v_role, ''), true);
      PERFORM set_config('request.jwt.claim.sub', COALESCE(v_sub, ''), true);
      PERFORM set_config('request.jwt.claims', COALESCE(v_claims, ''), true);
      SELECT * INTO v_entry FROM public.ca_bankroll_challenge_entries WHERE user_id = v_uid;
    END IF;
  END IF;

  IF v_entry.status = 'completed' AND v_entry.bonus_transaction_id IS NULL THEN
    v_claims := current_setting('request.jwt.claims', true);
    v_role := current_setting('request.jwt.claim.role', true);
    v_sub := current_setting('request.jwt.claim.sub', true);
    BEGIN
      PERFORM set_config('request.jwt.claim.role', 'service_role', true);
      PERFORM set_config('request.jwt.claim.sub', '', true);
      PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
      PERFORM public.fn_ca_bankroll_challenge_pay_bonus(v_uid);
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'fn_ca_bankroll_challenge_pay_bonus(%) from status failed: %', v_uid, SQLERRM;
    END;
    PERFORM set_config('request.jwt.claim.role', COALESCE(v_role, ''), true);
    PERFORM set_config('request.jwt.claim.sub', COALESCE(v_sub, ''), true);
    PERFORM set_config('request.jwt.claims', COALESCE(v_claims, ''), true);
    SELECT * INTO v_entry FROM public.ca_bankroll_challenge_entries WHERE user_id = v_uid;
  END IF;

  SELECT COALESCE(cm.chip_balance, 0) INTO v_balance
    FROM public.club_members cm WHERE cm.club_id = v_entry.club_id AND cm.user_id = v_uid;
  SELECT c.name INTO v_club_name FROM public.clubs c WHERE c.id = v_entry.club_id;
  SELECT COALESCE(sum(s.stack), 0) INTO v_on_table
    FROM public.table_seats s WHERE s.user_id = v_uid AND s.left_at IS NULL;
  SELECT EXISTS (SELECT 1 FROM public.tournament_players tp
                  WHERE tp.user_id = v_uid AND tp.status IN ('registered', 'playing')) INTO v_in_event;
  RETURN jsonb_build_object(
    'signed_in', true,
    'enrolled', true,
    'status', v_entry.status,
    'club_id', v_entry.club_id,
    'club_name', v_club_name,
    'ended_reason', v_entry.ended_reason,
    'started_at', v_entry.started_at,
    'expires_at', v_entry.started_at + interval '45 days',
    'time_limit_days', COALESCE(v_entry.time_limit_days, 45),
    'ended_at', v_entry.ended_at,
    'completed_at', v_entry.completed_at,
    'start_amount', v_entry.start_amount,
    'target_amount', v_entry.target_amount,
    'vip_target_upgraded', (v_entry.target_amount = 1500),
    'bonus_amount', v_entry.bonus_amount,
    'bonus_paid', v_entry.bonus_transaction_id IS NOT NULL,
    'wallet_balance', round(COALESCE(v_balance, 0), 2),
    'on_table', round(COALESCE(v_on_table, 0), 2),
    'in_tournament', COALESCE(v_in_event, false),
    'peak_balance', round(v_entry.peak_balance, 2),
    'chips_gone', v_entry.status = 'active' AND COALESCE(v_balance, 0) <= 0
                  AND COALESCE(v_on_table, 0) <= 0 AND NOT COALESCE(v_in_event, false)
  );
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_bankroll_challenge_my_status() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_bankroll_challenge_my_status() TO authenticated, service_role;

-- @probe-for: public.fn_bankroll_challenge_my_status
DO $probe$
DECLARE
  v_answer jsonb;
BEGIN
  v_answer := public.fn_bankroll_challenge_my_status();
  IF (v_answer ->> 'target_amount')::numeric IS DISTINCT FROM 1000
     OR (v_answer ->> 'bonus_amount')::numeric IS DISTINCT FROM 2500
     OR (v_answer ->> 'time_limit_days')::integer IS DISTINCT FROM 45 THEN
    RAISE EXCEPTION 'bankroll challenge status probe answered %', v_answer;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- 11. Owner Monitoring board: expose target_amount on each challenge entry row.
CREATE OR REPLACE FUNCTION public.fn_bankroll_challenge_board()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_kings     constant uuid := 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4';
  v_union     constant uuid := 'fade0000-0000-0000-0000-000000000001';
  v_law_from  constant timestamptz := '2026-12-03 00:55:00+00';
  v_open_from constant timestamptz := '2026-12-03 05:30:00+00';
  v_open_to   constant timestamptz := '2027-01-02 05:30:00+00';
  v_uid uuid := auth.uid();
  v_kingfish uuid;
  v_signups jsonb;
  v_entries jsonb;
  v_totals jsonb;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('allowed', false);
  END IF;
  SELECT c.owner_id INTO v_kingfish FROM public.clubs c WHERE c.id = v_kings;
  IF NOT (
    v_uid = v_kingfish
    OR EXISTS (SELECT 1 FROM public.club_members cm
                WHERE cm.club_id = v_kings AND cm.user_id = v_uid
                  AND cm.role IN ('owner', 'co_owner', 'admin')
                  AND COALESCE(cm.status, 'active') IN ('active', 'approved'))
    OR EXISTS (SELECT 1 FROM public.unions u WHERE u.id = v_union AND u.owner_id = v_uid)
  ) THEN
    RETURN jsonb_build_object('allowed', false);
  END IF;

  WITH s AS (
    SELECT p.id, COALESCE(NULLIF(btrim(p.alias), ''), p.username) AS username, p.created_at,
           (p.created_at >= v_open_from AND p.created_at < v_open_to) AS open_window,
           COALESCE(NULLIF(btrim(r.alias), ''), r.username) AS signed_up_under,
           COALESCE(ac.name, mc.name) AS signup_club,
           COALESCE(p.phone_verified, false) AS phone_verified,
           (COALESCE(p.email_verified, false)
            OR (u.email_confirmed_at IS NOT NULL AND u.raw_app_meta_data ->> 'provider' IN ('google', 'apple'))) AS email_verified,
           (m.club_id IS NOT NULL) AS member,
           (at.status IN ('signed_up', 'verified')) AS invite_pending,
           EXISTS (SELECT 1 FROM smarter_private.sp_real_humans h WHERE h.id = p.id) AS real_human,
           a.status AS award_status, a.amount AS award_amount, a.awarded_at, a.last_error,
           pc.name AS paid_club,
           a.op_id = md5('kingfish-signup-bonus:' || p.id::text)::uuid AS signup_award
      FROM public.profiles p
      JOIN auth.users u ON u.id = p.id
      LEFT JOIN public.profiles r ON r.id = p.referred_by
      LEFT JOIN LATERAL (
        SELECT x.club_id, x.status FROM public.club_invite_attributions x
         WHERE x.user_id = p.id ORDER BY COALESCE(x.joined_at, x.verified_at, x.claimed_at, x.first_clicked_at) DESC NULLS LAST LIMIT 1) at ON true
      LEFT JOIN public.clubs ac ON ac.id = at.club_id
      LEFT JOIN LATERAL (
        SELECT cm.club_id FROM public.club_members cm
          JOIN public.union_clubs uc ON uc.club_id = cm.club_id AND uc.union_id = v_union
         WHERE cm.user_id = p.id AND cm.role <> 'owner' AND COALESCE(cm.is_active, true)
           AND COALESCE(cm.status, 'active') IN ('active', 'approved')
           AND COALESCE(cm.membership_lifecycle_status::text, 'active') = 'active'
         ORDER BY cm.joined_at DESC NULLS LAST LIMIT 1) m ON true
      LEFT JOIN public.clubs mc ON mc.id = m.club_id
      LEFT JOIN public.sp_signup_welcome_back_awards a ON a.user_id = p.id
      LEFT JOIN public.clubs pc ON pc.id = a.club_id
     WHERE (p.created_at >= v_open_from AND p.created_at < v_open_to)
        OR (p.referred_by = v_kingfish AND p.created_at >= v_law_from)
     ORDER BY p.created_at DESC
     LIMIT 500
  ),
  t AS (
    SELECT s.*,
           CASE WHEN s.phone_verified AND s.real_human AND s.award_status IS DISTINCT FROM 'awarded'
                THEN public.fn_ca_signup_bonus_existing_player(s.id) END AS existing_reason,
           CASE WHEN s.phone_verified AND s.real_human AND s.award_status IS DISTINCT FROM 'awarded'
                THEN public.fn_ca_signup_bonus_same_network(s.id) END AS same_network,
           CASE WHEN s.award_status IS DISTINCT FROM 'awarded'
                THEN smarter_private.bankroll_challenge_has_chip_dumping(s.id) ELSE false END AS chip_dumping,
           rv.decision AS review_decision, rv.decided_at AS review_decided_at
      FROM s
      LEFT JOIN public.ca_signup_bonus_reviews rv ON rv.user_id = s.id
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'user_id', s.id, 'username', s.username, 'signed_up_at', s.created_at,
           'law', CASE WHEN s.open_window THEN 'open_signup' ELSE 'kingfish' END,
           'signed_up_under', s.signed_up_under,
           'club', COALESCE(s.paid_club, s.signup_club),
           'phone_verified', s.phone_verified, 'email_verified', s.email_verified,
           'member', s.member,
           'existing_reason', s.existing_reason,
           'same_network', COALESCE(s.same_network, false),
           'review', CASE WHEN s.review_decision IS NOT NULL
                          THEN jsonb_build_object('decision', s.review_decision, 'decided_at', s.review_decided_at) END,
           'bonus', CASE
             WHEN s.award_status = 'awarded' AND s.signup_award THEN 'paid'
             WHEN s.award_status = 'awarded' THEN 'paid_by_signup_campaign'
             WHEN COALESCE(s.chip_dumping, false) THEN 'chip_dumping_disqualified'
             WHEN NOT s.phone_verified THEN 'phone_not_verified'
             WHEN NOT s.real_human THEN 'ineligible_account'
             WHEN s.review_decision = 'denied' THEN 'review_denied'
             WHEN s.existing_reason IS NOT NULL AND s.review_decision IS DISTINCT FROM 'approved' THEN 'existing_player'
             WHEN NOT s.member AND COALESCE(s.invite_pending, false) THEN 'waiting_for_club_join'
             WHEN NOT s.member AND NOT s.open_window THEN 'not_a_member_yet'
             WHEN s.award_status = 'failed' THEN 'refused'
             WHEN s.review_decision = 'approved' THEN 'approved_by_owner'
             ELSE 'waiting' END,
           'bonus_amount', CASE WHEN s.award_status = 'awarded' THEN s.award_amount END,
           'bonus_paid_at', CASE WHEN s.award_status = 'awarded' THEN s.awarded_at END,
           'bonus_error', CASE WHEN s.award_status = 'failed' THEN left(s.last_error, 160) END)
         ORDER BY s.created_at DESC), '[]'::jsonb)
    INTO v_signups
    FROM t s;

  WITH e AS (
    SELECT e.*, COALESCE(NULLIF(btrim(p.alias), ''), p.username) AS username,
           (SELECT c.name FROM public.clubs c WHERE c.id = e.club_id) AS club_name,
           (SELECT COALESCE(cm.chip_balance, 0) FROM public.club_members cm
             WHERE cm.club_id = e.club_id AND cm.user_id = e.user_id) AS wallet,
           (SELECT COALESCE(sum(ts.stack), 0) FROM public.table_seats ts
             WHERE ts.user_id = e.user_id AND ts.left_at IS NULL) AS on_table
      FROM public.ca_bankroll_challenge_entries e
      LEFT JOIN public.profiles p ON p.id = e.user_id
     ORDER BY e.started_at DESC
     LIMIT 500
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'user_id', e.user_id, 'username', e.username, 'club', e.club_name,
           'started_at', e.started_at,
           'expires_at', e.started_at + interval '45 days',
           'time_limit_days', COALESCE(e.time_limit_days, 45),
           'target_amount', e.target_amount,
           'status', e.status, 'ended_reason', e.ended_reason, 'ended_detail', e.ended_detail,
           'ended_at', e.ended_at, 'completed_at', e.completed_at,
           'bonus_transaction_id', e.bonus_transaction_id, 'last_error', e.last_error,
           'wallet_balance', round(COALESCE(e.wallet, 0), 2),
           'on_table', round(COALESCE(e.on_table, 0), 2),
           'peak_balance', round(e.peak_balance, 2),
           'progress_pct', LEAST(100, round(100 * COALESCE(e.wallet, 0) / NULLIF(e.target_amount, 0), 1)))
         ORDER BY e.started_at DESC), '[]'::jsonb)
    INTO v_entries
    FROM e;

  SELECT jsonb_build_object(
    'signups', (SELECT count(*) FROM jsonb_array_elements(v_signups)),
    'verified', (SELECT count(*) FROM jsonb_array_elements(v_signups) x
                  WHERE (x ->> 'phone_verified')::boolean),
    'paid', (SELECT count(*) FROM jsonb_array_elements(v_signups) x WHERE x ->> 'bonus' = 'paid'),
    'active', (SELECT count(*) FROM public.ca_bankroll_challenge_entries WHERE status = 'active'),
    'completed', (SELECT count(*) FROM public.ca_bankroll_challenge_entries WHERE status = 'completed'),
    'ended', (SELECT COALESCE(jsonb_object_agg(r, n), '{}'::jsonb)
                FROM (SELECT ended_reason r, count(*) n FROM public.ca_bankroll_challenge_entries
                       WHERE status = 'ended' GROUP BY 1) q),
    'signup_bonus_chips_paid', (SELECT COALESCE(sum(a.amount), 0) FROM public.sp_signup_welcome_back_awards a
                                 WHERE a.status = 'awarded'
                                   AND a.op_id = md5('kingfish-signup-bonus:' || a.user_id::text)::uuid),
    'challenge_bonus_chips_paid', (SELECT COALESCE(sum(bonus_amount), 0) FROM public.ca_bankroll_challenge_entries
                                    WHERE bonus_transaction_id IS NOT NULL),
    'union_promo_wallet', (SELECT round(w.promo_wallet, 2) FROM public.union_wallets w WHERE w.union_id = v_union)
  ) INTO v_totals;

  RETURN jsonb_build_object('allowed', true, 'read_at', clock_timestamp(),
    'can_review', (v_uid = v_kingfish
                   OR EXISTS (SELECT 1 FROM public.unions u WHERE u.id = v_union AND u.owner_id = v_uid)),
    'totals', v_totals, 'signups', v_signups, 'entries', v_entries);
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_bankroll_challenge_board() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_bankroll_challenge_board() TO authenticated, service_role;

-- @probe-for: public.fn_bankroll_challenge_board
DO $probe$
DECLARE
  v_answer jsonb;
BEGIN
  v_answer := public.fn_bankroll_challenge_board();
  IF COALESCE((v_answer ->> 'allowed')::boolean, true) IS NOT FALSE THEN
    RAISE EXCEPTION 'bankroll challenge board probe answered %', v_answer;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- 12. Reinstate bubbaflex (f975e08f-63f9-471a-802a-1ca1011df4a2) as active with
-- target_amount = 1500 following his paid $1 VIP signup on 2026-12-21.
DO $reinstate_bubbaflex$
DECLARE
  v_bubbaflex constant uuid := 'f975e08f-63f9-471a-802a-1ca1011df4a2';
  v_club      uuid;
  v_club_name text;
BEGIN
  UPDATE public.ca_bankroll_challenge_entries AS e
     SET status = 'active',
         target_amount = 1500,
         ended_reason = NULL,
         ended_detail = NULL,
         ended_at = NULL,
         peak_balance = GREATEST(
           e.peak_balance,
           COALESCE((
             SELECT cm.chip_balance
               FROM public.club_members cm
              WHERE cm.club_id = e.club_id
                AND cm.user_id = e.user_id
           ), 0)
         ),
         last_error = NULL,
         updated_at = clock_timestamp()
   WHERE e.user_id = v_bubbaflex
     AND e.status = 'ended'
     AND e.ended_reason IN ('diamond_transfer', 'transfer')
     AND e.bonus_transaction_id IS NULL
     AND EXISTS (
       SELECT 1 FROM public.vip_signup_promo_awards v
        WHERE v.user_id = v_bubbaflex
          AND v.reversed_at IS NULL
          AND v.amount_paid_cents = 100
     )
  RETURNING e.club_id INTO v_club;

  IF v_club IS NOT NULL THEN
    SELECT c.name INTO v_club_name FROM public.clubs c WHERE c.id = v_club;
    BEGIN
      PERFORM public.fn_raise_notification(
        v_bubbaflex,
        'welcome_back_chips',
        'Bankroll Challenge Reinstated At 1,500 Target',
        format(
          'Your Bankroll Challenge In %s Is Active Again Following Your First-Month VIP Signup Promo (500 Diamonds And 25 Chips). Reach 1,500 Chips Within Your 45-Day Window To Claim The 2,500 Chip Bonus.',
          COALESCE(v_club_name, 'Club')
        ),
        '/hub/club-arena/bankroll-challenge',
        jsonb_build_object(
          'promotion', 'bankroll_challenge',
          'target_amount', 1500,
          'bonus_amount', 2500
        )
      );
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'bubbaflex reinstatement notification failed: %', SQLERRM;
    END;
  END IF;
END
$reinstate_bubbaflex$;

COMMIT;
