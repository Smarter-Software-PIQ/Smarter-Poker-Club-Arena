-- Added to the activity cap fixture for test-streak-protection-postgres.mjs: the wallet debit and the
-- Trivia streak as production held them on 2026-12-23, and what they read. Test fixture only.
CREATE UNIQUE INDEX IF NOT EXISTS trivia_item_transactions_reference ON public.trivia_item_transactions(user_id,reference_id);
CREATE TABLE public.trivia_streak_freeze_consumptions(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid NOT NULL,
 missed_date date NOT NULL,consumed_at timestamptz NOT NULL DEFAULT now(),UNIQUE(user_id,missed_date));
ALTER TABLE public.diamond_bonus_spin_tickets ADD COLUMN IF NOT EXISTS funded_at timestamptz;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS diamond_balance bigint, ADD COLUMN IF NOT EXISTS updated_at timestamptz;
-- The debit asks for purchased lots to be consumed; no member here bought any.
DO $$ BEGIN IF to_regprocedure('public.fn_ca_consume_purchase_lots(uuid,bigint)') IS NULL THEN
 CREATE FUNCTION public.fn_ca_consume_purchase_lots(uuid,bigint) RETURNS void LANGUAGE sql AS 'SELECT NULL::void'; END IF; END $$;
-- The entitlement's state, read from the profile and this table. Its feature list is the real one.
CREATE TABLE public.test_entitlements(user_id uuid PRIMARY KEY,state text NOT NULL);
CREATE FUNCTION public.fn_vip_entitlement(p_user_id uuid,p_at timestamptz DEFAULT now())
RETURNS TABLE(state text,is_vip boolean,features jsonb) LANGUAGE sql STABLE AS $$
 SELECT s.state,s.state IN ('lifetime','vip'),public.fn_vip_entitlement_features(s.state)
 FROM (SELECT coalesce((SELECT t.state FROM public.test_entitlements t WHERE t.user_id=p.id),
   CASE WHEN p.is_vip AND p.vip_tier='lifetime' THEN 'lifetime' WHEN p.is_vip AND p.vip_expires_at>p_at THEN 'vip' ELSE 'none' END) AS state
  FROM public.profiles p WHERE p.id=p_user_id) s $$;
CREATE OR REPLACE FUNCTION public.deduct_diamonds(p_user_id uuid, p_wide_amount bigint, p_description text DEFAULT ''::text, p_transaction_type text DEFAULT 'game_cost'::text, p_source text DEFAULT NULL::text, p_metadata jsonb DEFAULT '{}'::jsonb, p_reference_id text DEFAULT NULL::text, p_cooldown_seconds integer DEFAULT 0)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
    v_current bigint;
    v_new_balance bigint;
    v_effective_type text;
    v_issuance_class text;
    v_counterparty text;
    v_existing_amount numeric;
    v_existing_type text;
    v_existing_counterparty text;
    v_existing_issuance_class text;
BEGIN
    IF p_wide_amount IS NULL OR p_wide_amount <= 0 THEN
        RETURN jsonb_build_object('success', false, 'error', 'Amount must be a positive integer');
    END IF;
    IF COALESCE(auth.role(), '') <> 'service_role'
       AND (auth.uid() IS NULL OR auth.uid() IS DISTINCT FROM p_user_id) THEN
        RETURN jsonb_build_object('success', false, 'error', 'Cannot deduct diamonds for another user');
    END IF;

    v_effective_type := COALESCE(p_source, p_transaction_type);

    -- Derive the destination before the replay check so the same reference
    -- cannot be moved to another recipient or revenue account.
    -- A DEBIT THAT NAMES WHERE THE MONEY WENT IS A TRANSFER. This used to be
    -- decided by the source list below alone, so every new transfer path had to
    -- remember to add itself to it - and on 2026-09-11 the Diamond Wheel did not,
    -- so its spin price was journaled a spend, the register retired 100 diamonds
    -- that were sitting in the host owner's balance, and the hourly detector read
    -- 100 of unexplained supply. The classification follows the money now.
    IF COALESCE(p_metadata->>'recipient_id', '') <> ''
       OR COALESCE(p_source, '') IN ('wallet_transfer', 'wallet_diamond_transfer', 'stream_gift')
       OR COALESCE(p_transaction_type, '') IN ('diamond_gift_sent', 'live_gift_sent') THEN
        v_issuance_class := 'transferred';
        v_counterparty := 'player:' || COALESCE(p_metadata->>'recipient_id', 'unknown');
    ELSE
        v_issuance_class := 'spend';
        v_counterparty := 'revenue:' || COALESCE(p_source, p_transaction_type, 'unknown');
    END IF;

    -- The profile lock serializes the first attempt and every concurrent
    -- replay. A second request cannot pass an early lookup, wait for the first
    -- debit to commit, and then fall through to a duplicate insert error.
    SELECT COALESCE(diamonds, 0)
      INTO v_current
      FROM public.profiles
     WHERE id = p_user_id
       FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'error', 'User not found');
    END IF;

    IF p_reference_id IS NOT NULL THEN
        SELECT dt.amount,
               COALESCE(dt.transaction_type, dt.type),
               dt.counterparty,
               dt.issuance_class
          INTO v_existing_amount,
               v_existing_type,
               v_existing_counterparty,
               v_existing_issuance_class
          FROM public.diamond_transactions AS dt
         WHERE dt.reference_id = p_reference_id
           AND dt.user_id = p_user_id
         LIMIT 1;

        IF FOUND THEN
            IF v_existing_amount IS DISTINCT FROM -p_wide_amount
               OR v_existing_type IS DISTINCT FROM v_effective_type
               OR v_existing_counterparty IS DISTINCT FROM v_counterparty
               OR v_existing_issuance_class IS DISTINCT FROM v_issuance_class THEN
                RETURN jsonb_build_object(
                    'success', false,
                    'error', 'idempotency_conflict',
                    'balance', v_current,
                    'reference_id', p_reference_id
                );
            END IF;

            RETURN jsonb_build_object(
                'success', true,
                'balance', v_current,
                'charged', (-v_existing_amount)::bigint,
                'transaction_type', v_existing_type,
                'reference_id', p_reference_id,
                'counterparty', v_existing_counterparty,
                'issuance_class', v_existing_issuance_class,
                'idempotent', true
            );
        END IF;
    END IF;

    IF v_current < p_wide_amount THEN
        RETURN jsonb_build_object(
            'success', false,
            'error', 'Insufficient diamonds',
            'balance', v_current
        );
    END IF;

    IF p_cooldown_seconds > 0 THEN
        IF EXISTS (
            SELECT 1
              FROM public.diamond_transactions
             WHERE user_id = p_user_id
               AND transaction_type = v_effective_type
               AND created_at >= now() - make_interval(secs => p_cooldown_seconds)
        ) THEN
            RETURN jsonb_build_object(
                'success', false,
                'error', 'Please wait before sending again',
                'cooldown_active', true
            );
        END IF;
    END IF;

    UPDATE public.profiles
       SET diamonds = diamonds - p_wide_amount,
           diamond_balance = diamonds - p_wide_amount,
           updated_at = now()
     WHERE id = p_user_id
     RETURNING diamonds INTO v_new_balance;

    -- DIAMOND-RULINGS 1: purchased lots are consumed FIFO before promotional balance at every
    -- sink, so a refund or chargeback knows what is left of what was paid for.
    -- A claimed free-spin entry is freshly minted for this one transfer. It
    -- must not consume purchased lots the player already owned. The exception
    -- requires the actual ticket trigger and its exact canonical Mint receipt.
    IF NOT COALESCE((pg_trigger_depth()>0 AND p_wide_amount=100 AND p_source='diamond_game'
      AND p_transaction_type='daily_bonus_spin'
      AND p_reference_id='daily-bonus-spin:'||(p_metadata->>'ticket_id')||':custody'
      AND EXISTS(SELECT 1 FROM public.diamond_bonus_spin_tickets t JOIN public.ca_mint_ledger m
        ON m.op_id='daily-bonus-spin:'||t.id
        WHERE t.id::text=p_metadata->>'ticket_id' AND t.user_id=p_user_id AND t.funded_at IS NULL
          AND m.action='mint' AND m.asset='diamonds' AND m.holder_type='player'
          AND m.holder_id=p_user_id AND m.amount=100)),false) THEN
      PERFORM public.fn_ca_consume_purchase_lots(p_user_id, p_wide_amount);
    END IF;

    INSERT INTO public.diamond_transactions
        (user_id, amount, transaction_type, type, description, balance_after, metadata,
         reference_id, created_at, counterparty, issuance_class)
    VALUES
        (p_user_id, -p_wide_amount, v_effective_type, v_effective_type, p_description,
         v_new_balance, p_metadata, p_reference_id, now(), v_counterparty, v_issuance_class);

    RETURN jsonb_build_object(
        'success', true,
        'balance', v_new_balance,
        'charged', p_wide_amount,
        'transaction_type', v_effective_type,
        'reference_id', p_reference_id,
        'counterparty', v_counterparty,
        'issuance_class', v_issuance_class,
        'idempotent', false
    );
END;
$function$;
CREATE OR REPLACE FUNCTION public.deduct_diamonds(p_user_id uuid, p_amount integer, p_description text DEFAULT ''::text, p_transaction_type text DEFAULT 'game_cost'::text, p_source text DEFAULT NULL::text, p_metadata jsonb DEFAULT '{}'::jsonb, p_reference_id text DEFAULT NULL::text, p_cooldown_seconds integer DEFAULT 0)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$BEGIN RETURN public.deduct_diamonds(p_user_id,p_amount::bigint,p_description,p_transaction_type,p_source,p_metadata,p_reference_id,p_cooldown_seconds); END;$function$;
CREATE OR REPLACE FUNCTION public.trivia_streak_apply_daily_v1(p_user_id uuid, p_played_date date DEFAULT NULL::date)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
    ITEM_KEY constant text := 'streak_shield';
    v_today date := COALESCE(p_played_date, (now() AT TIME ZONE 'America/Chicago')::date);
    v_missed_date date := v_today - 1;
    v_streak public.trivia_streaks%ROWTYPE;
    v_gap integer := NULL;
    v_new_streak integer := 1;
    v_new_best integer := 1;
    v_item_qty integer := 0;
    v_remaining_qty integer := 0;
    v_already_consumed boolean := false;
    v_freeze_consumed boolean := false;
    v_action text := 'initialized';
    v_consume_ref text;
BEGIN
    IF (SELECT auth.role()) IS DISTINCT FROM 'service_role' AND current_user <> 'postgres' THEN
        RAISE EXCEPTION 'service_role required' USING ERRCODE = '42501';
    END IF;

    IF p_user_id IS NULL THEN
        RETURN jsonb_build_object('success', false, 'error', 'authentication_required');
    END IF;

    PERFORM pg_advisory_xact_lock(hashtext('trivia_streak_apply:' || p_user_id::text));

    SELECT *
      INTO v_streak
      FROM public.trivia_streaks
     WHERE user_id = p_user_id
       FOR UPDATE;

    SELECT COALESCE(quantity, 0)
      INTO v_remaining_qty
      FROM public.trivia_user_items
     WHERE user_id = p_user_id
       AND item_type = ITEM_KEY;

    IF NOT FOUND THEN
        v_remaining_qty := 0;
    END IF;

    IF v_streak.user_id IS NULL THEN
        INSERT INTO public.trivia_streaks (
            user_id,
            current_streak,
            best_streak,
            last_play_date,
            total_games_played,
            total_correct,
            updated_at
        ) VALUES (
            p_user_id,
            1,
            1,
            v_today,
            1,
            0,
            now()
        )
        ON CONFLICT (user_id) DO UPDATE SET
            current_streak = GREATEST(public.trivia_streaks.current_streak, 1),
            best_streak = GREATEST(public.trivia_streaks.best_streak, 1),
            last_play_date = GREATEST(COALESCE(public.trivia_streaks.last_play_date, v_today), v_today),
            updated_at = now()
        RETURNING current_streak, best_streak INTO v_new_streak, v_new_best;

        RETURN jsonb_build_object(
            'success', true,
            'action', 'initialized',
            'idempotent', false,
            'playedDate', v_today,
            'lastPlayDate', v_today,
            'currentStreak', v_new_streak,
            'bestStreak', v_new_best,
            'freeze_consumed', false,
            'freezeConsumed', false,
            'missedDate', NULL,
            'remainingFreezes', v_remaining_qty
        );
    END IF;

    -- Already completed on today (or a later date): idempotent no-op.
    IF v_streak.last_play_date IS NOT NULL AND v_streak.last_play_date >= v_today THEN
        RETURN jsonb_build_object(
            'success', true,
            'action', 'noop',
            'idempotent', true,
            'playedDate', v_today,
            'lastPlayDate', v_streak.last_play_date,
            'currentStreak', COALESCE(v_streak.current_streak, 0),
            'bestStreak', COALESCE(v_streak.best_streak, 0),
            'freeze_consumed', false,
            'freezeConsumed', false,
            'missedDate', NULL,
            'remainingFreezes', v_remaining_qty
        );
    END IF;

    IF v_streak.last_play_date IS NOT NULL THEN
        v_gap := v_today - v_streak.last_play_date;
    END IF;

    IF v_gap = 1 THEN
        v_new_streak := GREATEST(COALESCE(v_streak.current_streak, 0), 0) + 1;
        v_action := 'incremented';
    ELSIF v_gap = 2 THEN
        SELECT EXISTS (
            SELECT 1
              FROM public.trivia_streak_freeze_consumptions c
             WHERE c.user_id = p_user_id
               AND c.missed_date = v_missed_date
        ) INTO v_already_consumed;

        SELECT quantity
          INTO v_item_qty
          FROM public.trivia_user_items
         WHERE user_id = p_user_id
           AND item_type = ITEM_KEY
           FOR UPDATE;

        IF NOT v_already_consumed AND FOUND AND COALESCE(v_item_qty, 0) >= 1 THEN
            UPDATE public.trivia_user_items
               SET quantity = quantity - 1,
                   updated_at = now()
             WHERE user_id = p_user_id
               AND item_type = ITEM_KEY
               AND quantity >= 1
         RETURNING quantity INTO v_remaining_qty;

            INSERT INTO public.trivia_streak_freeze_consumptions (
                user_id,
                missed_date,
                consumed_at
            ) VALUES (
                p_user_id,
                v_missed_date,
                now()
            );

            v_consume_ref := 'trivia_streak_freeze_consume:' || p_user_id::text || ':' || v_missed_date::text;
            INSERT INTO public.trivia_item_transactions (
                user_id,
                item_type,
                amount,
                balance_after,
                transaction_type,
                reference_id,
                metadata
            ) VALUES (
                p_user_id,
                ITEM_KEY,
                -1,
                v_remaining_qty,
                'streak_freeze_consumption',
                v_consume_ref,
                jsonb_build_object(
                    'missed_date', v_missed_date,
                    'played_date', v_today
                )
            )
            ON CONFLICT (user_id, reference_id) DO NOTHING;

            v_new_streak := GREATEST(COALESCE(v_streak.current_streak, 0), 0) + 1;
            v_freeze_consumed := true;
            v_action := 'freeze_consumed';
        ELSE
            v_new_streak := 1;
            v_action := 'reset';
        END IF;
    ELSE
        -- Missed 2+ days or no prior play date: reset without wasting any freeze.
        v_new_streak := 1;
        v_action := 'reset';
    END IF;

    v_new_best := GREATEST(COALESCE(v_streak.best_streak, 0), v_new_streak);

    UPDATE public.trivia_streaks
       SET current_streak = v_new_streak,
           best_streak = v_new_best,
           last_play_date = v_today,
           updated_at = now()
     WHERE user_id = p_user_id;

    RETURN jsonb_build_object(
        'success', true,
        'action', v_action,
        'idempotent', false,
        'playedDate', v_today,
        'lastPlayDate', v_today,
        'currentStreak', v_new_streak,
        'bestStreak', v_new_best,
        'freeze_consumed', v_freeze_consumed,
        'freezeConsumed', v_freeze_consumed,
        'missedDate', CASE WHEN v_freeze_consumed THEN v_missed_date ELSE NULL END,
        'remainingFreezes', v_remaining_qty
    );
END;
$function$;
