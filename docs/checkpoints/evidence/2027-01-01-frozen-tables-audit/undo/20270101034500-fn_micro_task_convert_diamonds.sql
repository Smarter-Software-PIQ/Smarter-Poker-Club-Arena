CREATE OR REPLACE FUNCTION public.fn_micro_task_convert_diamonds(p_user_id uuid, p_option_id text, p_request_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_union    constant uuid := 'fade0000-0000-0000-0000-000000000001';
  v_kings    constant uuid := 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4';
  v_kind     text;
  v_diamonds integer;
  v_earned   bigint;
  v_rate     numeric;
  v_chips    numeric;
  v_prior    public.micro_task_chip_conversions%ROWTYPE;
  v_debit    jsonb;
  v_payment  jsonb;
  v_error    text;
  v_state    text;
  v_try      integer := 0;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'fn_micro_task_convert_diamonds is service_role only' USING ERRCODE = '42501';
  END IF;

  -- The price of every option lives here. The website only draws it.
  SELECT o.kind, o.diamonds INTO v_kind, v_diamonds
    FROM (VALUES ('chips_100', 'pack', 100), ('chips_500', 'pack', 500), ('chips_1000', 'pack', 1000),
                 ('milestone_500', 'milestone', 500), ('milestone_2000', 'milestone', 2000),
                 ('milestone_5000', 'milestone', 5000), ('milestone_10000', 'milestone', 10000)
         ) AS o(id, kind, diamonds)
   WHERE o.id = p_option_id;
  IF p_user_id IS NULL OR p_request_id IS NULL OR v_kind IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'A Player, A Request And A Listed Option Are Required');
  END IF;

  -- One conversion at a time for each player. A second request waits here and
  -- then reads what the first one saved.
  PERFORM pg_advisory_xact_lock(hashtextextended('micro-task-convert:' || p_user_id::text, 0));

  SELECT * INTO v_prior FROM public.micro_task_chip_conversions c
   WHERE c.user_id = p_user_id AND c.request_id = p_request_id;
  IF FOUND THEN
    IF v_prior.option_id <> p_option_id THEN
      RETURN jsonb_build_object('success', false, 'error', 'That Request Was Already Used For Another Option');
    END IF;
    RETURN jsonb_build_object('success', true, 'replayed', true, 'diamonds', v_prior.diamonds,
      'chips', v_prior.chips, 'rate', v_prior.rate);
  END IF;

  IF public.fn_platform_frozen() THEN
    RETURN jsonb_build_object('success', false, 'error', 'Chips Are Paused For A Short Break. Try Again In A Few Minutes.');
  END IF;

  IF v_kind = 'milestone' THEN
    IF EXISTS (SELECT 1 FROM public.micro_task_chip_conversions c
                WHERE c.user_id = p_user_id AND c.kind = 'milestone' AND c.option_id = p_option_id) THEN
      RETURN jsonb_build_object('success', false, 'error', 'That Conversion Was Already Used');
    END IF;
    SELECT COALESCE(sum(GREATEST(l.diamonds, 0)), 0) INTO v_earned
      FROM public.offerwall_ledger l
     WHERE l.user_id = p_user_id AND l.kind = 'credit' AND l.status = 'credited';
    IF v_earned < v_diamonds THEN
      RETURN jsonb_build_object('success', false, 'error', 'That Milestone Is Not Unlocked Yet.');
    END IF;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.club_members m
                  WHERE m.club_id = v_kings AND m.user_id = p_user_id
                    AND COALESCE(m.status, 'active') IN ('active', 'approved')) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Join Kings Club Before Converting Diamonds To Chips');
  END IF;

  v_rate := public.fn_ca_bridge_rate();
  IF v_rate IS NULL OR v_rate < 1 OR v_rate <> trunc(v_rate) OR mod(v_diamonds, v_rate) <> 0 THEN
    RETURN jsonb_build_object('success', false, 'error', 'That Amount Does Not Convert At Today''s Rate');
  END IF;
  v_chips := div(v_diamonds::numeric, v_rate);

  LOOP
    v_try := v_try + 1;
    BEGIN
      -- The Diamonds, the chips and the receipt are one piece of work. Any
      -- refusal below undoes all three, so there is never a refund to make.
      v_debit := public.deduct_diamonds(
        p_user_id => p_user_id, p_amount => v_diamonds,
        p_description => 'Earn Diamonds Chip Conversion',
        p_transaction_type => 'chip_conversion', p_source => 'chip_conversion',
        p_metadata => jsonb_build_object('option_id', p_option_id, 'chips', v_chips,
                                         'rate', v_rate, 'request_id', p_request_id),
        p_reference_id => 'micro-task-chips:' || p_user_id::text || ':' || p_request_id::text,
        p_cooldown_seconds => 0);
      IF COALESCE((v_debit ->> 'success')::boolean, false) IS NOT TRUE
         OR COALESCE((v_debit ->> 'idempotent')::boolean, false) THEN
        RAISE EXCEPTION '%', COALESCE(v_debit ->> 'error', 'That Diamond Deduction Did Not Go Through')
          USING ERRCODE = 'PPT02';
      END IF;

      v_payment := public.fn_promo_disburse(
        'union', v_union, 'player', p_user_id, v_chips,
        'Earn Diamonds - ' || v_diamonds || ' Diamonds converted to promo chips in KINGS CLUB',
        v_kings, md5('micro-task-chips:' || p_user_id::text || ':' || p_request_id::text)::uuid);
      IF COALESCE((v_payment ->> 'success')::boolean, false) IS NOT TRUE
         OR COALESCE((v_payment ->> 'replayed')::boolean, false) THEN
        RAISE EXCEPTION 'Chips Could Not Be Credited. Your Diamonds Were Not Taken.' USING ERRCODE = 'PPT02';
      END IF;

      INSERT INTO public.micro_task_chip_conversions
        (user_id, request_id, kind, option_id, diamonds, chips, rate)
      VALUES (p_user_id, p_request_id, v_kind, p_option_id, v_diamonds, v_chips, v_rate::integer);

      RETURN jsonb_build_object('success', true, 'replayed', false, 'diamonds', v_diamonds,
        'chips', v_chips, 'rate', v_rate);
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_error = MESSAGE_TEXT, v_state = RETURNED_SQLSTATE;
      -- The cashier lane of a busy club is held for milliseconds at a time.
      IF v_state = '55P03' AND v_try < 8 THEN
        PERFORM pg_sleep(0.15);
        CONTINUE;
      END IF;
      IF v_state <> 'PPT02' THEN
        RAISE;
      END IF;
      RETURN jsonb_build_object('success', false, 'error', v_error);
    END;
  END LOOP;
END;
$function$;
