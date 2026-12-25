-- The Terms and every screen say Promo-Only cashouts are collected on the 15th.
-- Nothing enforced it: an owner could approve one on any day.
--
-- The payout date is stamped on the request when it is made, and the approval is
-- refused before it. Every clock that measures how long a request has waited
-- (overdue alerts, agent warnings, auto-escalation and both stale refunds) counts
-- from that date, or a request held for the 15th would be nagged or refunded.
-- Declining and cancelling are allowed at any time.
--
-- @locks: public.cashout_requests
-- @replaces-md5: public.fn_notify_overdue_cashouts(integer,integer)=c21caa3abcc33188d8e81164a0ff3ab2
-- @replaces-md5: public.fn_expire_stale_cashouts(integer)=5b48aee716fbc147b1b4992a3d791d85
-- @replaces-md5: public.fn_ca_expire_club_stale_cashouts(integer)=03a69fff4a007ab96895c966f70ff55f
-- @replaces-md5: public.fn_notice_cashout_card(uuid,uuid)=c081ab24c9a449afd24db2bb66d6e7e7
-- @replaces-md5: public.fn_ca_my_cashout_timeline(uuid,integer)=96e5466cf9fca9c1715460e24b0fc6d9
-- @live-proof: EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'cashout_requests' AND column_name = 'payout_opens_at') AND to_regprocedure('public.fn_ca_promo_payout_opens_at(timestamp with time zone)') IS NOT NULL
-- @nullable: cashout_requests.payout_opens_at
-- @replaces-md5: public.fn_cashier_player_cashout_verification(uuid,uuid)=d62a10374e504b63a8621f36da71029c
-- @replaces-md5: public.fn_ca_promo_cashout_requests_trigger()=11c5a1fa6d43a7bb789e2f3702205375

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

ALTER TABLE public.cashout_requests ADD COLUMN IF NOT EXISTS payout_opens_at timestamptz;
COMMENT ON COLUMN public.cashout_requests.payout_opens_at IS
  'Earliest moment a Promo-Only cashout can be approved (Chicago midnight of the payout day). NULL: no payout date applies.';

-- The next payout day on or after a moment, in the clubs' own time zone.
CREATE OR REPLACE FUNCTION public.fn_ca_promo_payout_opens_at(p_at timestamptz)
 RETURNS timestamptz
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT (d.day + CASE WHEN (p_at AT TIME ZONE 'America/Chicago')::date > d.day::date
                       THEN interval '1 month' ELSE interval '0' END) AT TIME ZONE 'America/Chicago'
    FROM (SELECT date_trunc('month', p_at AT TIME ZONE 'America/Chicago')
                 + make_interval(days => COALESCE(
                     (SELECT s.promo_only_payout_day_of_month FROM public.ca_promo_only_policy s WHERE s.id), 15) - 1) AS day) d
   WHERE p_at IS NOT NULL;
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_promo_payout_opens_at(timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_payout_opens_at(timestamptz) TO service_role;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_cashout_requests_trigger()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.payout_opens_at := NULL;
    IF NEW.status = 'pending' THEN
      PERFORM public.fn_ca_promo_cashout_eligibility_guard(
        'hold', NEW.club_id, NEW.player_id, COALESCE(auth.uid(), NEW.player_id), NEW.amount
      );
      IF public.fn_ca_is_promo_only_player(NEW.club_id, NEW.player_id) THEN
        NEW.payout_opens_at := public.fn_ca_promo_payout_opens_at(clock_timestamp());
      END IF;
    END IF;
    RETURN NEW;
  END IF;
  -- The date a player was given never moves.
  NEW.payout_opens_at := OLD.payout_opens_at;
  IF OLD.status = 'pending' AND NEW.status = 'approved' THEN
    PERFORM public.fn_ca_promo_cashout_eligibility_guard(
      'approval', NEW.club_id, NEW.player_id, COALESCE(auth.uid(), NEW.agent_id), NEW.amount
    );
    IF NEW.payout_opens_at > clock_timestamp() THEN
      RAISE EXCEPTION 'This Promo Cashout Can Be Approved From %.',
        trim(to_char(NEW.payout_opens_at AT TIME ZONE 'America/Chicago', 'FMMonth FMDD, YYYY'))
        USING ERRCODE = 'P0001', HINT = 'cashier_promo_payout_not_open',
              DETAIL = to_char(NEW.payout_opens_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"');
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_expire_stale_cashouts(p_ttl_hours integer DEFAULT 72)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE r record;n integer:=0;
BEGIN
 -- SECURITY DEFINER changes current_user; the invoking role and NULL user are
 -- still checked. Only this existing service entry can choose a system action.
 IF COALESCE(NULLIF(NULLIF(current_setting('role',true),''),'none'),session_user) NOT IN('service_role','postgres') OR auth.uid() IS NOT NULL
 THEN RAISE EXCEPTION 'cashier_expiry_service_required' USING ERRCODE='42501';END IF;
 IF p_ttl_hours IS NULL OR p_ttl_hours<1 OR p_ttl_hours>8760 THEN RAISE EXCEPTION 'cashier_invalid_expiry_hours' USING ERRCODE='22023';END IF;
 -- Bound one transaction to 100 canonical requests. Unsupported pre-cutover
 -- requests stay visible in the reconciliation inventory and cannot starve
 -- proven holds. Any anomaly in an admitted event still aborts this batch.
 -- A request that waits for its payout date is not stale before that date.
 FOR r IN SELECT c.id,c.club_id,c.amount,s.id AS escrow_id FROM public.cashout_requests c
   LEFT JOIN public.chip_escrow s ON s.cashout_request_id=c.id
   WHERE c.status='pending' AND EXISTS(SELECT 1 FROM public.accounting_cashier_events ce WHERE ce.cashout_id=c.id)
    AND (GREATEST(c.created_at,c.payout_opens_at)<transaction_timestamp()-make_interval(hours=>p_ttl_hours) OR c.created_at IS NULL OR NOT isfinite(c.created_at))
   ORDER BY c.club_id,c.id LIMIT 100 LOOP
  IF r.escrow_id IS NULL THEN RAISE EXCEPTION 'cashier_escrow_unverified' USING ERRCODE='23514';END IF;
  PERFORM public.fn_cashier_cashout_transition('expiry_refund',r.club_id,r.id,r.amount,NULL,r.escrow_id,NULL);
  n:=n+1;
 END LOOP;
 RETURN n;
END $function$;

CREATE OR REPLACE FUNCTION public.fn_ca_expire_club_stale_cashouts(p_limit integer DEFAULT 100)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_limit integer := LEAST(GREATEST(COALESCE(p_limit, 100), 1), 500);
  v_now timestamptz := clock_timestamp();
  v_row record;
  v_caps jsonb;
  v_ttl integer;
  v_expired integer := 0;
  v_failed integer := 0;
  v_expired_ids uuid[] := '{}'::uuid[];
BEGIN
  -- PROMO_P2_OPERATOR_RISK_20261221
  IF NOT pg_try_advisory_xact_lock(hashtextextended('ca-expire-club-stale-cashouts', 0)) THEN
    RETURN jsonb_build_object(
      'ok', true,
      'skipped', true,
      'reason', 'already_running',
      'expired_count', 0,
      'failed_count', 0,
      'expired_ids', '[]'::jsonb
    );
  END IF;

  FOR v_row IN
    SELECT cr.id, cr.club_id, cr.amount, GREATEST(cr.created_at, cr.payout_opens_at) AS created_at
      FROM public.cashout_requests cr
     WHERE cr.status = 'pending'
     ORDER BY cr.created_at ASC, cr.id ASC
     LIMIT v_limit * 4
  LOOP
    EXIT WHEN v_expired + v_failed >= v_limit;
    v_caps := public.fn_ca_resolve_club_cashout_caps_internal(v_row.club_id);
    v_ttl := COALESCE((v_caps ->> 'cashout_auto_expire_hours')::integer, 0);
    IF v_ttl > 0 AND v_row.created_at <= v_now - make_interval(hours => v_ttl) THEN
      BEGIN
        PERFORM public.fn_cashier_cashout_transition(
          'expiry_refund',
          v_row.club_id,
          v_row.id,
          v_row.amount,
          NULL,
          gen_random_uuid(),
          'Stale Cash Out Auto-Returned After ' || v_ttl::text || 'h Club TTL'
        );
        v_expired := v_expired + 1;
        v_expired_ids := array_append(v_expired_ids, v_row.id);
      EXCEPTION WHEN OTHERS THEN
        v_failed := v_failed + 1;
      END;
    END IF;
  END LOOP;

  RETURN jsonb_build_object(
    'ok', true,
    'skipped', false,
    'expired_count', v_expired,
    'failed_count', v_failed,
    'expired_ids', to_jsonb(v_expired_ids)
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_notify_overdue_cashouts(p_threshold_hours integer DEFAULT 4, p_limit integer DEFAULT 200)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_default_hours integer := GREATEST(1, LEAST(COALESCE(p_threshold_hours, 4), 168));
  v_limit integer := GREATEST(1, LEAST(COALESCE(p_limit, 200), 1000));
  v_now timestamptz := transaction_timestamp();
  v_rec record;
  v_pre record;
  v_sched record;
  v_player_name text;
  v_agent_name text;
  v_club_name text;
  v_author_name text;
  v_amount_text text;
  v_elapsed_hours integer;
  v_notice_id uuid;
  v_action_url text;
  v_prebreach_warned integer := 0;
  v_notified integer := 0;
  v_followups integer := 0;
  v_auto_escalated integer := 0;
  v_scheduled_dispatched integer := 0;
  v_recipients uuid[];
  v_recipient uuid;
  v_mention_uid uuid;
  v_stage text;
  v_stage_threshold integer;
  v_inserted integer;
  v_in_quiet_window boolean;
  v_local_hour integer;
  v_auto_cashouts uuid[] := ARRAY[]::uuid[];
  v_auto_clubs uuid[] := ARRAY[]::uuid[];
  v_auto_owners uuid[] := ARRAY[]::uuid[];
  v_idx integer;
  v_esc_cashout_id uuid;
  v_esc_club_id uuid;
  v_esc_owner_id uuid;
  v_esc_notice_id uuid;
  v_hold_event_id uuid;
  v_live_status text;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('cashout-overdue-owner-notify', 0));

  -- Pass 0: Pre-breach warning to the ASSIGNED UPLINE AGENT ONLY at (threshold - 1) hours
  -- (default >3h unfulfilled when club threshold is 4h). Never notifies club.owner_id.
  FOR v_pre IN
    SELECT
      cr.id, cr.club_id, cr.player_id, cr.agent_id, cr.amount, GREATEST(cr.created_at, cr.payout_opens_at) AS created_at, cr.created_at AS requested_at,
      c.name AS club_name,
      COALESCE(s.overdue_threshold_hours, v_default_hours) AS initial_hours,
      GREATEST(1, COALESCE(s.overdue_threshold_hours, v_default_hours) - 1) AS prebreach_hours
    FROM public.cashout_requests cr
    JOIN public.clubs c ON c.id = cr.club_id
    LEFT JOIN public.club_payout_alert_settings s ON s.club_id = cr.club_id
    WHERE cr.status = 'pending'
      AND cr.agent_id IS NOT NULL
      AND c.owner_id IS NOT NULL
      AND cr.agent_id IS DISTINCT FROM c.owner_id
      AND COALESCE(s.overdue_threshold_hours, v_default_hours) >= 2
      AND GREATEST(cr.created_at, cr.payout_opens_at) < v_now - make_interval(hours => GREATEST(1, COALESCE(s.overdue_threshold_hours, v_default_hours) - 1))
      AND GREATEST(cr.created_at, cr.payout_opens_at) >= v_now - make_interval(hours => COALESCE(s.overdue_threshold_hours, v_default_hours))
      AND NOT EXISTS (
        SELECT 1 FROM public.cashout_prebreach_agent_warnings w WHERE w.cashout_id = cr.id
      )
      AND EXISTS (
        SELECT 1 FROM public.profiles ap WHERE ap.id = cr.agent_id AND COALESCE(ap.status, 'active') <> 'deleted'
      )
    ORDER BY cr.created_at ASC, cr.id ASC
    LIMIT v_limit
  LOOP
    SELECT status INTO v_live_status
    FROM public.cashout_requests
    WHERE id = v_pre.id
      AND status = 'pending'
      AND GREATEST(created_at, payout_opens_at) < v_now - make_interval(hours => v_pre.prebreach_hours)
    -- @lifecycle-exclusive-lock: locks only this pending cashout_requests row, unchanged from the live body
    FOR SHARE SKIP LOCKED;
    IF NOT FOUND OR v_live_status IS DISTINCT FROM 'pending' THEN
      CONTINUE;
    END IF;

    INSERT INTO public.cashout_prebreach_agent_warnings (
      cashout_id, club_id, agent_id, player_id, threshold_hours, warned_at
    )
    VALUES (v_pre.id, v_pre.club_id, v_pre.agent_id, v_pre.player_id, v_pre.prebreach_hours, v_now)
    ON CONFLICT (cashout_id) DO NOTHING;

    GET DIAGNOSTICS v_inserted = ROW_COUNT;
    IF v_inserted = 1 THEN
      v_player_name := COALESCE(NULLIF(btrim(public.fn_notify_display_name(v_pre.player_id)), ''), 'A Player');
      v_club_name := COALESCE(NULLIF(btrim(v_pre.club_name), ''), 'Your Club');
      v_amount_text := to_char(round(v_pre.amount, 2), 'FM999,999,999,990.00');
      v_action_url := '/hub/messenger?clubId=' || v_pre.club_id::text || '&folder=invoices';

      INSERT INTO public.notifications (user_id, actor_id, type, title, message, data, metadata, read, action_url)
      VALUES (
        v_pre.agent_id,
        v_pre.player_id,
        'cashout_prebreach_warning',
        'Payout Pending ' || v_pre.prebreach_hours || 'h · ' || v_player_name,
        v_player_name || '''s Payout Request Of ' || v_amount_text || ' Chips In ' || v_club_name
          || ' Has Been Pending Over ' || v_pre.prebreach_hours || ' Hours. Fulfill Within 1 Hour Before The Club Owner Is Alerted.',
        jsonb_build_object(
          'cashout_id', v_pre.id,
          'club_id', v_pre.club_id,
          'player_id', v_pre.player_id,
          'agent_id', v_pre.agent_id,
          'amount', round(v_pre.amount, 2)::text,
          'threshold_hours', v_pre.initial_hours,
          'prebreach_hours', v_pre.prebreach_hours,
          'requested_at', v_pre.requested_at
        ),
        jsonb_build_object(
          'cashout_id', v_pre.id,
          'club_id', v_pre.club_id,
          'player_id', v_pre.player_id,
          'agent_id', v_pre.agent_id,
          'amount', round(v_pre.amount, 2)::text,
          'threshold_hours', v_pre.initial_hours,
          'prebreach_hours', v_pre.prebreach_hours
        ),
        false,
        v_action_url
      )
      RETURNING id INTO v_notice_id;

      UPDATE public.cashout_prebreach_agent_warnings
         SET notification_id = v_notice_id
       WHERE cashout_id = v_pre.id;

      v_prebreach_warned := v_prebreach_warned + 1;
    END IF;
  END LOOP;

  -- Pass 1: Overdue alert delivery (strictly > threshold_hours, FOR SHARE SKIP LOCKED
  -- race protection against concurrent fulfillment) + collect auto-escalation candidates.
  FOR v_rec IN
    SELECT
      cr.id, cr.club_id, cr.player_id, cr.agent_id, cr.amount, GREATEST(cr.created_at, cr.payout_opens_at) AS created_at, cr.created_at AS requested_at,
      c.owner_id, c.name AS club_name,
      COALESCE(s.overdue_threshold_hours, v_default_hours) AS initial_hours,
      s.followup_threshold_hours AS followup_hours,
      COALESCE(s.notify_admins, false) AS notify_admins,
      s.auto_escalate_hours AS auto_escalate_hours,
      s.quiet_hours_start,
      s.quiet_hours_end,
      COALESCE(NULLIF(btrim(s.quiet_hours_tz), ''), 'America/Chicago') AS quiet_hours_tz,
      s.quiet_hours_backup_role
    FROM public.cashout_requests cr
    JOIN public.clubs c ON c.id = cr.club_id
    LEFT JOIN public.club_payout_alert_settings s ON s.club_id = cr.club_id
    WHERE cr.status = 'pending'
      AND cr.agent_id IS NOT NULL
      AND c.owner_id IS NOT NULL
      AND cr.agent_id IS DISTINCT FROM c.owner_id
      AND GREATEST(cr.created_at, cr.payout_opens_at) < v_now - make_interval(hours => COALESCE(s.overdue_threshold_hours, v_default_hours))
    ORDER BY cr.created_at ASC, cr.id ASC
    LIMIT v_limit
  LOOP
    SELECT status INTO v_live_status
    FROM public.cashout_requests
    WHERE id = v_rec.id
      AND status = 'pending'
      AND GREATEST(created_at, payout_opens_at) < v_now - make_interval(hours => v_rec.initial_hours)
    -- @lifecycle-exclusive-lock: locks only this pending cashout_requests row, unchanged from the live body
    FOR SHARE SKIP LOCKED;
    IF NOT FOUND OR v_live_status IS DISTINCT FROM 'pending' THEN
      CONTINUE;
    END IF;

    v_player_name := COALESCE(NULLIF(btrim(public.fn_notify_display_name(v_rec.player_id)), ''), 'A Player');
    v_agent_name := COALESCE(NULLIF(btrim(public.fn_notify_display_name(v_rec.agent_id)), ''), 'The Upline Agent');
    v_club_name := COALESCE(NULLIF(btrim(v_rec.club_name), ''), 'Your Club');
    v_amount_text := to_char(round(v_rec.amount, 2), 'FM999,999,999,990.00');
    v_elapsed_hours := GREATEST(v_rec.initial_hours, FLOOR(EXTRACT(EPOCH FROM (v_now - v_rec.created_at)) / 3600.0)::integer);
    v_action_url := '/hub/messenger?clubId=' || v_rec.club_id::text || '&folder=notice-board';

    v_in_quiet_window := false;
    IF v_rec.quiet_hours_start IS NOT NULL AND v_rec.quiet_hours_end IS NOT NULL AND v_rec.quiet_hours_backup_role IS NOT NULL THEN
      BEGIN
        v_local_hour := EXTRACT(HOUR FROM (v_now AT TIME ZONE v_rec.quiet_hours_tz))::integer;
      EXCEPTION WHEN OTHERS THEN
        v_local_hour := EXTRACT(HOUR FROM (v_now AT TIME ZONE 'America/Chicago'))::integer;
      END;
      IF v_rec.quiet_hours_start = v_rec.quiet_hours_end THEN
        v_in_quiet_window := true;
      ELSIF v_rec.quiet_hours_start < v_rec.quiet_hours_end THEN
        v_in_quiet_window := (v_local_hour >= v_rec.quiet_hours_start AND v_local_hour < v_rec.quiet_hours_end);
      ELSE
        v_in_quiet_window := (v_local_hour >= v_rec.quiet_hours_start OR v_local_hour < v_rec.quiet_hours_end);
      END IF;
    END IF;

    SELECT array_agg(DISTINCT uid ORDER BY uid) INTO v_recipients
    FROM (
      SELECT v_rec.owner_id AS uid
      WHERE EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = v_rec.owner_id AND COALESCE(p.status, 'active') <> 'deleted')
      UNION
      SELECT m.user_id AS uid
      FROM public.club_members m
      WHERE m.club_id = v_rec.club_id
        AND (
          (v_rec.notify_admins AND public.fn_club_notice_role(v_rec.club_id, m.user_id) IN ('co_owner', 'admin'))
          OR (v_in_quiet_window AND v_rec.quiet_hours_backup_role = 'co_owner' AND public.fn_club_notice_role(v_rec.club_id, m.user_id) = 'co_owner')
          OR (v_in_quiet_window AND v_rec.quiet_hours_backup_role = 'admin' AND public.fn_club_notice_role(v_rec.club_id, m.user_id) IN ('co_owner', 'admin'))
        )
        AND m.user_id IS DISTINCT FROM v_rec.agent_id
        AND m.user_id IS DISTINCT FROM v_rec.player_id
        AND EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = m.user_id AND COALESCE(p.status, 'active') <> 'deleted')
    ) recips;

    FOREACH v_stage IN ARRAY ARRAY['initial', 'followup'] LOOP
      IF v_stage = 'initial' THEN
        v_stage_threshold := v_rec.initial_hours;
      ELSE
        IF v_rec.followup_hours IS NULL OR v_rec.created_at >= v_now - make_interval(hours => v_rec.followup_hours) THEN
          CONTINUE;
        END IF;
        v_stage_threshold := v_rec.followup_hours;
      END IF;

      FOREACH v_recipient IN ARRAY COALESCE(v_recipients, '{}'::uuid[]) LOOP
        IF EXISTS (
          SELECT 1 FROM public.cashout_overdue_alert_deliveries d
          WHERE d.cashout_id = v_rec.id AND d.recipient_id = v_recipient AND d.stage = v_stage
        ) THEN
          CONTINUE;
        END IF;

        IF v_stage = 'initial' AND v_recipient = v_rec.owner_id AND EXISTS (
          SELECT 1 FROM public.cashout_overdue_owner_notifications old_n WHERE old_n.cashout_id = v_rec.id
        ) THEN
          CONTINUE;
        END IF;

        INSERT INTO public.notifications (user_id, actor_id, type, title, message, data, metadata, read, action_url)
        VALUES (
          v_recipient,
          v_rec.agent_id,
          'cashout_overdue',
          CASE WHEN v_stage = 'followup'
               THEN 'Still Unfulfilled Payout · ' || v_player_name
               ELSE 'Unfulfilled Payout · ' || v_player_name END,
          v_player_name || '''s Payout Request Of ' || v_amount_text || ' Chips In ' || v_club_name
            || ' Has Been Unfulfilled By ' || v_agent_name || ' For Over ' || v_elapsed_hours || ' Hours.',
          jsonb_build_object(
            'cashout_id', v_rec.id,
            'club_id', v_rec.club_id,
            'player_id', v_rec.player_id,
            'agent_id', v_rec.agent_id,
            'amount', round(v_rec.amount, 2)::text,
            'threshold_hours', v_stage_threshold,
            'elapsed_hours', v_elapsed_hours,
            'alert_stage', v_stage,
            'quiet_hours_routed', v_in_quiet_window,
            'requested_at', v_rec.requested_at
          ),
          jsonb_build_object(
            'cashout_id', v_rec.id,
            'club_id', v_rec.club_id,
            'player_id', v_rec.player_id,
            'agent_id', v_rec.agent_id,
            'amount', round(v_rec.amount, 2)::text,
            'threshold_hours', v_stage_threshold,
            'elapsed_hours', v_elapsed_hours,
            'alert_stage', v_stage
          ),
          false,
          v_action_url
        )
        RETURNING id INTO v_notice_id;

        INSERT INTO public.cashout_overdue_alert_deliveries (
          cashout_id, recipient_id, stage, club_id, notification_id, threshold_hours, notified_at
        )
        VALUES (v_rec.id, v_recipient, v_stage, v_rec.club_id, v_notice_id, v_stage_threshold, v_now)
        ON CONFLICT (cashout_id, recipient_id, stage) DO NOTHING;

        GET DIAGNOSTICS v_inserted = ROW_COUNT;
        IF v_inserted = 1 THEN
          IF v_stage = 'initial' AND v_recipient = v_rec.owner_id THEN
            INSERT INTO public.cashout_overdue_owner_notifications (
              cashout_id, club_id, owner_id, assigned_agent_id, player_id, notification_id, threshold_hours, notified_at
            )
            VALUES (v_rec.id, v_rec.club_id, v_rec.owner_id, v_rec.agent_id, v_rec.player_id, v_notice_id, v_stage_threshold, v_now)
            ON CONFLICT (cashout_id) DO NOTHING;
          END IF;
          IF v_stage = 'followup' THEN v_followups := v_followups + 1;
          ELSE v_notified := v_notified + 1;
          END IF;
        END IF;
      END LOOP;
    END LOOP;

    IF v_rec.auto_escalate_hours IS NOT NULL
       AND v_rec.created_at < v_now - make_interval(hours => v_rec.auto_escalate_hours)
       AND NOT EXISTS (SELECT 1 FROM public.club_cashout_escalations ce WHERE ce.cashout_id = v_rec.id) THEN
      v_auto_cashouts := array_append(v_auto_cashouts, v_rec.id);
      v_auto_clubs := array_append(v_auto_clubs, v_rec.club_id);
      v_auto_owners := array_append(v_auto_owners, v_rec.owner_id);
    END IF;
  END LOOP;

  -- Pass 2: Canonical lock-ordered, receipt-verified auto-escalation in isolated subtransactions.
  FOR v_idx IN 1..COALESCE(array_length(v_auto_cashouts, 1), 0) LOOP
    v_esc_cashout_id := v_auto_cashouts[v_idx];
    v_esc_club_id := v_auto_clubs[v_idx];
    v_esc_owner_id := v_auto_owners[v_idx];
    BEGIN
      PERFORM pg_advisory_xact_lock(hashtextextended('agent-agreement:' || v_esc_club_id::text, 0));
      PERFORM pg_advisory_xact_lock(hashtextextended('cashier-hierarchy:' || v_esc_club_id::text, 0));
      -- @lifecycle-exclusive-lock: canonical cashier lock order for one auto-escalation, unchanged from the live body
      PERFORM 1 FROM public.clubs WHERE id = v_esc_club_id FOR UPDATE;
      SELECT status INTO v_live_status FROM public.cashout_requests WHERE id = v_esc_cashout_id FOR UPDATE SKIP LOCKED;
      IF v_live_status IS DISTINCT FROM 'pending' THEN
        CONTINUE;
      END IF;
      IF EXISTS (SELECT 1 FROM public.club_cashout_escalations ce WHERE ce.cashout_id = v_esc_cashout_id) THEN
        CONTINUE;
      END IF;

      SELECT id INTO v_hold_event_id
      FROM public.accounting_cashier_events
      WHERE cashout_id = v_esc_cashout_id AND event_slot = 'hold';
      IF v_hold_event_id IS NULL THEN
        CONTINUE;
      END IF;
      PERFORM public.fn_cashier_operation_receipt(v_hold_event_id, true);

      v_esc_notice_id := gen_random_uuid();
      INSERT INTO public.club_notice_board(id, club_id, author_id, content, status, is_pinned, cashout_id)
      VALUES (v_esc_notice_id, v_esc_club_id, v_esc_owner_id, 'Overdue Cashout Auto-Escalated To Club Bank', 'pending_payout', true, v_esc_cashout_id);

      INSERT INTO public.club_cashout_escalations(cashout_id, notice_id, club_id, actor_id, op_id)
      VALUES (v_esc_cashout_id, v_esc_notice_id, v_esc_club_id, v_esc_owner_id, gen_random_uuid());

      INSERT INTO public.club_notice_board_audit(notice_id, actor_id, action, after_row)
      SELECT id, v_esc_owner_id, 'auto_escalate', to_jsonb(n)
      FROM public.club_notice_board n WHERE id = v_esc_notice_id;
      v_auto_escalated := v_auto_escalated + 1;
    EXCEPTION WHEN OTHERS THEN
      NULL;
    END;
  END LOOP;

  -- Pass 3: Dispatch due scheduled notices (emits held @mentions once and triggers realtime visibility).
  FOR v_sched IN
    SELECT n.id, n.club_id, n.author_id, n.content, n.mentions, c.name AS club_name
    FROM public.club_notice_board n
    JOIN public.clubs c ON c.id = n.club_id
    WHERE n.scheduled_for IS NOT NULL
      AND n.scheduled_for <= v_now
      AND n.mentions_dispatched_at IS NULL
      AND NOT n.is_deleted
    ORDER BY n.scheduled_for ASC, n.id ASC
    LIMIT 50
    FOR UPDATE OF n SKIP LOCKED
  LOOP
    v_author_name := COALESCE(NULLIF(btrim(public.fn_notify_display_name(v_sched.author_id)), ''), 'Club Management');
    v_club_name := COALESCE(NULLIF(btrim(v_sched.club_name), ''), 'Your Club');
    v_action_url := '/hub/messenger?clubId=' || v_sched.club_id::text || '&folder=notice-board&noticeId=' || v_sched.id::text;

    IF cardinality(COALESCE(v_sched.mentions, '{}'::uuid[])) > 0 THEN
      FOREACH v_mention_uid IN ARRAY v_sched.mentions LOOP
        IF v_mention_uid IS DISTINCT FROM v_sched.author_id
           AND public.fn_club_notice_role(v_sched.club_id, v_mention_uid) IS NOT NULL
           AND EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = v_mention_uid AND COALESCE(p.status, 'active') <> 'deleted') THEN
          INSERT INTO public.notifications (user_id, actor_id, type, title, message, data, metadata, read, action_url)
          VALUES (
            v_mention_uid,
            v_sched.author_id,
            'notice_board_mention',
            'Mentioned On Notice Board · ' || v_club_name,
            v_author_name || ': ' || left(v_sched.content, 180),
            jsonb_build_object('club_id', v_sched.club_id, 'notice_id', v_sched.id, 'scheduled', true),
            jsonb_build_object('club_id', v_sched.club_id, 'notice_id', v_sched.id, 'scheduled', true),
            false,
            v_action_url
          );
        END IF;
      END LOOP;
    END IF;

    UPDATE public.club_notice_board
       SET mentions_dispatched_at = v_now,
           updated_at = clock_timestamp()
     WHERE id = v_sched.id;

    v_scheduled_dispatched := v_scheduled_dispatched + 1;
  END LOOP;

  RETURN jsonb_build_object(
    'success', true,
    'prebreach_warned', v_prebreach_warned,
    'notified', v_notified,
    'followups', v_followups,
    'auto_escalated', v_auto_escalated,
    'scheduled_dispatched', v_scheduled_dispatched,
    'threshold_hours', v_default_hours,
    'checked_at', v_now
  );
END $function$;

CREATE OR REPLACE FUNCTION public.fn_notice_cashout_card(p_actor uuid, p_cashout uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  r public.cashout_requests;
  c public.clubs;
  n uuid;
  role text;
  can_decide boolean;
  can_escalate boolean;
  v_threshold integer := 4;
  v_is_promo_only boolean := false;
  v_lifetime_rake numeric := 0;
  v_promo_granted numeric := 0;
  v_cluster jsonb;
  v_cluster_matched boolean := false;
BEGIN
  SELECT * INTO r FROM public.cashout_requests WHERE id = p_cashout;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO c FROM public.clubs WHERE id = r.club_id;
  SELECT notice_id INTO n FROM public.club_cashout_escalations WHERE cashout_id = r.id;
  role := public.fn_club_notice_role(r.club_id, p_actor);
  SELECT COALESCE(s.overdue_threshold_hours, 4) INTO v_threshold
    FROM public.club_payout_alert_settings s
   WHERE s.club_id = r.club_id;
  v_threshold := COALESCE(v_threshold, 4);

  v_is_promo_only := public.fn_ca_is_promo_only_player(r.club_id, r.player_id);
  SELECT COALESCE(round(sum(u.rake_cents)::numeric / 100.0, 2), 0)
    INTO v_lifetime_rake
    FROM public.ca_club_rake_daily_user u
   WHERE u.club_id = r.club_id AND u.user_id = r.player_id;
  SELECT COALESCE(round(sum(g.amount), 2), 0)
    INTO v_promo_granted
    FROM public.ca_promo_play_through_grants g
   WHERE g.club_id = r.club_id AND g.user_id = r.player_id;

  IF v_is_promo_only THEN
    v_cluster := public.fn_ca_promo_cluster_matches(r.player_id);
    v_cluster_matched := COALESCE((v_cluster ->> 'matched')::boolean, false);
  ELSE
    v_cluster := jsonb_build_object('matched', false, 'match_count', 0, 'signals', '[]'::jsonb);
  END IF;

  can_decide := r.status = 'pending' AND p_actor <> r.player_id AND
    CASE WHEN n IS NOT NULL OR v_is_promo_only THEN role IN ('owner', 'co_owner', 'admin')
      ELSE public.fn_club_cashier_can_transact(r.club_id, p_actor, r.player_id)
    END;
  can_escalate := n IS NULL AND r.status = 'pending' AND p_actor <> r.player_id AND role IS NOT NULL AND (
    p_actor = r.agent_id
    OR (
      role IN ('owner', 'co_owner', 'admin')
      AND r.agent_id IS NOT NULL
      AND r.agent_id IS DISTINCT FROM c.owner_id
      AND GREATEST(r.created_at, r.payout_opens_at) < transaction_timestamp() - make_interval(hours => v_threshold)
    )
  );
  RETURN jsonb_build_object(
    'cashout_id', r.id,
    'club_id', r.club_id,
    'player_id', r.player_id,
    'agent_id', r.agent_id,
    'player_name', public.fn_notify_display_name(r.player_id),
    'agent_name', CASE WHEN r.agent_id IS NULL THEN NULL ELSE public.fn_notify_display_name(r.agent_id) END,
    'amount', round(r.amount, 2)::text,
    'status', r.status,
    'player_note', r.player_note,
    'agent_note', r.agent_note,
    'created_at', r.created_at,
    'is_escalated', n IS NOT NULL,
    'notice_id', n,
    'can_escalate', coalesce(can_escalate, false),
    'can_decide', coalesce(can_decide, false),
    'approval_destination', CASE WHEN n IS NOT NULL THEN 'club_bank' ELSE 'agent_wallet' END,
    'is_promo_only', v_is_promo_only,
    'lifetime_rake', v_lifetime_rake,
    'promo_granted_total', v_promo_granted,
    'payout_schedule', CASE WHEN v_is_promo_only THEN '15th_of_month' ELSE 'standard' END,
    'payout_opens_at', r.payout_opens_at,
    'cluster_matched', v_cluster_matched,
    'cluster_signals', COALESCE(v_cluster -> 'signals', '[]'::jsonb)
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_cashier_player_cashout_verification(p_club_id uuid, p_player_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_summary jsonb;
  v_pending_rakeback numeric := 0;
  v_min_cashout numeric;
  v_cooldown_hours integer;
  v_is_promo_only boolean := false;
  v_lifetime_rake numeric := 0;
  v_promo_granted numeric := 0;
  v_cluster jsonb;
  v_deposits numeric := 0;
  v_paid_total numeric := 0;
  v_paid_count integer := 0;
  v_used numeric := 0;
  v_opens_at timestamptz;
  v_multiplier numeric;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_signed_in');
  END IF;
  IF p_club_id IS NULL OR p_player_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'incomplete');
  END IF;
  IF NOT (
    public.fn_ca_is_club_staff(p_club_id, v_uid)
    OR (
      COALESCE(public.fn_club_bank_role(p_club_id, v_uid), '') IN ('owner', 'co_owner', 'admin', 'super_agent', 'agent', 'sub_agent')
      AND public.fn_club_cashier_can_transact(p_club_id, v_uid, p_player_id) IS TRUE
    )
  ) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_authorized');
  END IF;

  v_summary := COALESCE(public.fn_ca_promo_play_through_summary(p_club_id, p_player_id), '{}'::jsonb);

  SELECT round(COALESCE(sum(rp.rakeback_amount), 0), 2)
    INTO v_pending_rakeback
    FROM public.rakeback_periods rp
   WHERE rp.club_id = p_club_id
     AND rp.user_id = p_player_id
     AND rp.status = 'pending';

  v_min_cashout := public.fn_club_effective_min_cashout(p_club_id);
  v_cooldown_hours := public.fn_club_effective_cashout_cooldown_hours(p_club_id);
  v_is_promo_only := public.fn_ca_is_promo_only_player(p_club_id, p_player_id);

  SELECT COALESCE(round(sum(u.rake_cents)::numeric / 100.0, 2), 0)
    INTO v_lifetime_rake
    FROM public.ca_club_rake_daily_user u
   WHERE u.club_id = p_club_id AND u.user_id = p_player_id;

  SELECT COALESCE(round(sum(g.amount), 2), 0)
    INTO v_promo_granted
    FROM public.ca_promo_play_through_grants g
   WHERE g.club_id = p_club_id AND g.user_id = p_player_id;

  -- WHAT_A_CASHOUT_MAY_PAY_20261224: the same rules the cashout itself is held to.
  v_deposits := public.fn_ca_net_deposits(p_club_id, p_player_id);
  SELECT COALESCE(sum(cr.amount) FILTER (WHERE cr.status IN ('approved', 'completed')), 0),
         count(*) FILTER (WHERE cr.status IN ('approved', 'completed')),
         COALESCE(sum(cr.amount) FILTER (WHERE cr.status IN ('approved', 'completed', 'pending')), 0)
    INTO v_paid_total, v_paid_count, v_used
    FROM public.cashout_requests cr
   WHERE cr.club_id = p_club_id AND cr.player_id = p_player_id;
  SELECT CASE WHEN v_promo_granted > 0 THEN pr.created_at + make_interval(days => COALESCE(s.promo_only_min_account_age_days, 14)) END,
         COALESCE(s.promo_only_max_cashout_multiplier, 10)
    INTO v_opens_at, v_multiplier
    FROM public.profiles pr LEFT JOIN public.ca_promo_only_policy s ON s.id
   WHERE pr.id = p_player_id;

  v_cluster := CASE WHEN v_is_promo_only
    THEN public.fn_ca_promo_cluster_matches(p_player_id)
    ELSE jsonb_build_object('matched', false, 'match_count', 0, 'signals', '[]'::jsonb)
  END;

  RETURN jsonb_build_object(
    'ok', true,
    'contract', 'cashier_player_cashout_verification.v1',
    'club_id', p_club_id,
    'player_id', p_player_id,
    'wallet', COALESCE((v_summary ->> 'wallet')::numeric, 0),
    'cashable', COALESCE((v_summary ->> 'cashable')::numeric, 0),
    'locked', COALESCE((v_summary ->> 'locked')::numeric, 0),
    'profit_locked', COALESCE((v_summary ->> 'profit_locked')::numeric, 0),
    'percent', COALESCE((v_summary ->> 'percent')::numeric, 100),
    'fee_remaining', COALESCE((v_summary ->> 'fee_remaining')::numeric, 0),
    'open_grants', COALESCE((v_summary ->> 'open_grants')::integer, 0),
    'integrity_held', COALESCE((v_summary ->> 'integrity_held')::numeric, 0),
    'pending_rakeback', COALESCE(v_pending_rakeback, 0),
    'effective_min_cashout', v_min_cashout,
    'cashout_cooldown_hours', v_cooldown_hours,
    'is_promo_only', v_is_promo_only,
    'lifetime_rake', v_lifetime_rake,
    'promo_granted_total', v_promo_granted,
    'payout_schedule', CASE WHEN v_is_promo_only THEN '15th_of_month' ELSE 'standard' END,
    'net_deposits', round(v_deposits, 2),
    'cashouts_paid_total', round(v_paid_total, 2),
    'cashouts_paid_count', v_paid_count,
    'cashout_opens_at', v_opens_at,
    'promo_cap_remaining', CASE WHEN v_is_promo_only THEN GREATEST(round(v_promo_granted * v_multiplier - v_used, 2), 0) END,
    'payout_opens_at', COALESCE(
      (SELECT cr.payout_opens_at FROM public.cashout_requests cr
        WHERE cr.club_id = p_club_id AND cr.player_id = p_player_id AND cr.status = 'pending' LIMIT 1),
      CASE WHEN v_is_promo_only THEN public.fn_ca_promo_payout_opens_at(clock_timestamp()) END),
    'cluster_matched', COALESCE((v_cluster ->> 'matched')::boolean, false),
    'cluster_signals', COALESCE(v_cluster -> 'signals', '[]'::jsonb)
  );
END;
$function$;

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
  v_max_mult numeric := 10;
  v_account_age_eligible_at timestamptz := NULL;
  v_promo_granted numeric := 0;
  v_promo_max_cap numeric := NULL;
  v_promo_cashed_total numeric := 0;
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
         COALESCE(s.promo_only_max_cashout_multiplier, 10)
    INTO v_min_age_days, v_max_mult
    FROM public.ca_promo_only_policy s
   LIMIT 1;
  v_min_age_days := COALESCE(v_min_age_days, 14);
  v_max_mult := COALESCE(v_max_mult, 10);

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

  IF v_is_promo_only AND v_max_mult > 0 THEN
    SELECT COALESCE(sum(g.amount), 0) INTO v_promo_granted
      FROM public.ca_promo_play_through_grants g
     WHERE g.club_id = p_club_id AND g.user_id = v_me;
    IF v_promo_granted > 0 THEN
      v_promo_max_cap := round(v_promo_granted * v_max_mult, 2);
      SELECT COALESCE(round(sum(cr.amount), 2), 0) INTO v_promo_cashed_total
        FROM public.cashout_requests cr
       WHERE cr.club_id = p_club_id
         AND cr.player_id = v_me
         AND cr.status IN ('approved', 'completed', 'pending');
    END IF;
  END IF;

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
    'items', v_items
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_notify_overdue_cashouts(integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_notify_overdue_cashouts(integer, integer) TO service_role;
REVOKE ALL ON FUNCTION public.fn_expire_stale_cashouts(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_expire_stale_cashouts(integer) TO service_role;
REVOKE ALL ON FUNCTION public.fn_ca_expire_club_stale_cashouts(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_expire_club_stale_cashouts(integer) TO service_role;
REVOKE ALL ON FUNCTION public.fn_notice_cashout_card(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_notice_cashout_card(uuid, uuid) TO service_role;
REVOKE ALL ON FUNCTION public.fn_ca_promo_cashout_requests_trigger() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_cashout_requests_trigger() TO service_role;
REVOKE ALL ON FUNCTION public.fn_cashier_player_cashout_verification(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_cashier_player_cashout_verification(uuid, uuid) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_ca_my_cashout_timeline(uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_my_cashout_timeline(uuid, integer) TO authenticated, service_role;

-- @probe-for: public.fn_ca_promo_payout_opens_at
DO $probe$
BEGIN
  IF public.fn_ca_promo_payout_opens_at('2026-12-24T18:00:00Z') <> '2027-01-15T06:00:00Z'::timestamptz
     OR public.fn_ca_promo_payout_opens_at('2027-01-15T18:00:00Z') <> '2027-01-15T06:00:00Z'::timestamptz THEN
    RAISE EXCEPTION USING MESSAGE = 'payout date is wrong', ERRCODE = '23514';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
-- @probe-for: public.fn_notice_cashout_card
DO $probe$
BEGIN
  PERFORM public.fn_notice_cashout_card('00000000-0000-0000-0000-000000000000'::uuid,'00000000-0000-0000-0000-000000000000'::uuid);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
-- @probe-for: public.fn_cashier_player_cashout_verification
DO $probe$
BEGIN
  PERFORM public.fn_cashier_player_cashout_verification('00000000-0000-0000-0000-000000000000'::uuid,'00000000-0000-0000-0000-000000000000'::uuid);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
-- @probe-for: public.fn_ca_my_cashout_timeline
DO $probe$
BEGIN
  PERFORM public.fn_ca_my_cashout_timeline('00000000-0000-0000-0000-000000000000'::uuid,1);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
-- @probe-exempt: public.fn_ca_promo_cashout_requests_trigger is a trigger; tests/promo-only-payout-date.law.test.ts runs it on real requests
-- @probe-exempt: public.fn_notify_overdue_cashouts sends notices to real owners; only its clock column changed
-- @probe-exempt: public.fn_expire_stale_cashouts refunds real requests; only its clock column changed
-- @probe-exempt: public.fn_ca_expire_club_stale_cashouts refunds real requests; only its clock column changed

COMMIT;
