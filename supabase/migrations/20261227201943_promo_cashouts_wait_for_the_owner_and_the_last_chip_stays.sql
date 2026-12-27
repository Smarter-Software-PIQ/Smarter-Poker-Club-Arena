-- 20261227201943_promo_cashouts_wait_for_the_owner_and_the_last_chip_stays.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- WHAT THIS CHANGES, AND WHY:
--
-- 1. PROMO_WAITS_FOR_THE_OWNER_20261227. Only an owner, co-owner or admin can approve
--    a cashout that carries a payout date, and only from the 15th. Three jobs were
--    written for cashouts an agent approves within hours and only had their clock
--    moved to the 15th: the two stale-cashout jobs would have sent the request back
--    hours after it could first be approved (the player then waits a month), and the
--    overdue alert would have told his agent at 3 AM to pay within the hour, and the
--    owner at 4 AM that the agent had not, except where the owner IS the agent, when
--    nobody was told. A request with a payout date now belongs to none of them. The
--    owner and co-owners hear once a day, 9 AM to 8 PM Central, from the day before
--    the payout date until nothing is waiting.
-- 2. LAST_CHIP_STAYS_20261227. Owner: "7 days never used = expired. if they played one
--    cent = never expired". One chip or less left of a mostly lost promo went back to
--    the fund. It now stays with the player, and the promo closes as spent, so its
--    fees are no longer owed and a later refund of an entry it paid for is still held
--    to its play-through.
-- 3. The branches for promo chips with an expiry date go: no open promo can have one
--    (CHECK ca_promo_open_grants_never_expire).
-- 4. fn_ca_promo_payout_forecast: what the owner may be asked for on the next payout
--    date, by whom, and what those players have paid in fees.
-- 5. fn_ca_promo_rules: the rule numbers in force, for the pages that print them.
-- 6. fn_ca_accept_terms_revision accepts the Terms that say 2, and every earlier one.
--
-- @replaces-md5: public.fn_expire_stale_cashouts(integer)=613de9dcfe01ef5132e6e0590aa4f9c7
-- @replaces-md5: public.fn_ca_expire_club_stale_cashouts(integer)=f8efa306e90b245c6c8ad724780300b4
-- @replaces-md5: public.fn_notify_overdue_cashouts(integer,integer)=9264a0903817f9e354168cf6b1c3f92f
-- @replaces-md5: public.fn_ca_promo_send_rule_notices(integer)=294292442163b0052e0be3e3d139e427
-- @replaces-md5: public.fn_ca_promo_expire_principal(integer)=3bab35b410f9dd01de0f19281ac005c6
-- @replaces-md5: public.fn_ca_accept_terms_revision(uuid,text)=b58b6d2c0d31b740732c37bd3d93336f
-- @live-proof: position('PROMO_WAITS_FOR_THE_OWNER_20261227' in pg_get_functiondef('public.fn_expire_stale_cashouts(integer)'::regprocedure)) > 0 AND position('PROMO_WAITS_FOR_THE_OWNER_20261227' in pg_get_functiondef('public.fn_ca_expire_club_stale_cashouts(integer)'::regprocedure)) > 0 AND position('PROMO_WAITS_FOR_THE_OWNER_20261227' in pg_get_functiondef('public.fn_notify_overdue_cashouts(integer,integer)'::regprocedure)) > 0 AND position('PROMO_WAITS_FOR_THE_OWNER_20261227' in pg_get_functiondef('public.fn_ca_promo_send_rule_notices(integer)'::regprocedure)) > 0 AND position('LAST_CHIP_STAYS_20261227' in pg_get_functiondef('public.fn_ca_promo_expire_principal(integer)'::regprocedure)) > 0 AND to_regprocedure('public.fn_ca_promo_keep_last_chip(integer)') IS NOT NULL AND to_regprocedure('public.fn_ca_promo_payout_forecast(uuid)') IS NOT NULL AND to_regprocedure('public.fn_ca_promo_rules()') IS NOT NULL AND position('2026-12-31-e4384b1d0f6d5a65' in pg_get_functiondef('public.fn_ca_accept_terms_revision(uuid,text)'::regprocedure)) > 0

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $preimage$
BEGIN
  IF md5(pg_get_functiondef('public.fn_expire_stale_cashouts(integer)'::regprocedure)) IS DISTINCT FROM '613de9dcfe01ef5132e6e0590aa4f9c7' THEN
    RAISE EXCEPTION 'promo-waits-20261227: pre-image drift on fn_expire_stale_cashouts';
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_expire_club_stale_cashouts(integer)'::regprocedure)) IS DISTINCT FROM 'f8efa306e90b245c6c8ad724780300b4' THEN
    RAISE EXCEPTION 'promo-waits-20261227: pre-image drift on fn_ca_expire_club_stale_cashouts';
  END IF;
  IF md5(pg_get_functiondef('public.fn_notify_overdue_cashouts(integer,integer)'::regprocedure)) IS DISTINCT FROM '9264a0903817f9e354168cf6b1c3f92f' THEN
    RAISE EXCEPTION 'promo-waits-20261227: pre-image drift on fn_notify_overdue_cashouts';
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_promo_send_rule_notices(integer)'::regprocedure)) IS DISTINCT FROM '294292442163b0052e0be3e3d139e427' THEN
    RAISE EXCEPTION 'promo-waits-20261227: pre-image drift on fn_ca_promo_send_rule_notices';
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_promo_expire_principal(integer)'::regprocedure)) IS DISTINCT FROM '3bab35b410f9dd01de0f19281ac005c6' THEN
    RAISE EXCEPTION 'promo-waits-20261227: pre-image drift on fn_ca_promo_expire_principal';
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_accept_terms_revision(uuid,text)'::regprocedure)) IS DISTINCT FROM 'b58b6d2c0d31b740732c37bd3d93336f' THEN
    RAISE EXCEPTION 'promo-waits-20261227: pre-image drift on fn_ca_accept_terms_revision';
  END IF;
END $preimage$;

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
 -- PROMO_WAITS_FOR_THE_OWNER_20261227: a promo cashout is never stale. It waits for the
 -- owner from the 15th on; sending it back would cost the player a month.
 FOR r IN SELECT c.id,c.club_id,c.amount,s.id AS escrow_id FROM public.cashout_requests c
   LEFT JOIN public.chip_escrow s ON s.cashout_request_id=c.id
   WHERE c.status='pending' AND c.payout_opens_at IS NULL AND EXISTS(SELECT 1 FROM public.accounting_cashier_events ce WHERE ce.cashout_id=c.id)
    AND (c.created_at<transaction_timestamp()-make_interval(hours=>p_ttl_hours) OR c.created_at IS NULL OR NOT isfinite(c.created_at))
   ORDER BY c.club_id,c.id LIMIT 100 LOOP
  IF r.escrow_id IS NULL THEN RAISE EXCEPTION 'cashier_escrow_unverified' USING ERRCODE='23514';END IF;
  PERFORM public.fn_cashier_cashout_transition('expiry_refund',r.club_id,r.id,r.amount,NULL,r.escrow_id,NULL);
  n:=n+1;
 END LOOP;
 RETURN n;
END $function$;
REVOKE ALL ON FUNCTION public.fn_expire_stale_cashouts(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_expire_stale_cashouts(integer) TO service_role;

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
    SELECT cr.id, cr.club_id, cr.amount, cr.created_at
      FROM public.cashout_requests cr
     WHERE cr.status = 'pending'
       -- PROMO_WAITS_FOR_THE_OWNER_20261227: a promo cashout is never stale.
       AND cr.payout_opens_at IS NULL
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
REVOKE ALL ON FUNCTION public.fn_ca_expire_club_stale_cashouts(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_expire_club_stale_cashouts(integer) TO service_role;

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
      cr.id, cr.club_id, cr.player_id, cr.agent_id, cr.amount, cr.created_at, cr.created_at AS requested_at,
      c.name AS club_name,
      COALESCE(s.overdue_threshold_hours, v_default_hours) AS initial_hours,
      GREATEST(1, COALESCE(s.overdue_threshold_hours, v_default_hours) - 1) AS prebreach_hours
    FROM public.cashout_requests cr
    JOIN public.clubs c ON c.id = cr.club_id
    LEFT JOIN public.club_payout_alert_settings s ON s.club_id = cr.club_id
    WHERE cr.status = 'pending'
      -- PROMO_WAITS_FOR_THE_OWNER_20261227: only the owner can approve a promo cashout, so
      -- his agent is never warned or named for it. fn_ca_promo_send_rule_notices tells the owner.
      AND cr.payout_opens_at IS NULL
      AND cr.agent_id IS NOT NULL
      AND c.owner_id IS NOT NULL
      AND cr.agent_id IS DISTINCT FROM c.owner_id
      AND COALESCE(s.overdue_threshold_hours, v_default_hours) >= 2
      AND cr.created_at < v_now - make_interval(hours => GREATEST(1, COALESCE(s.overdue_threshold_hours, v_default_hours) - 1))
      AND cr.created_at >= v_now - make_interval(hours => COALESCE(s.overdue_threshold_hours, v_default_hours))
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
      AND created_at < v_now - make_interval(hours => v_pre.prebreach_hours)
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
      cr.id, cr.club_id, cr.player_id, cr.agent_id, cr.amount, cr.created_at, cr.created_at AS requested_at,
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
      -- PROMO_WAITS_FOR_THE_OWNER_20261227: only the owner can approve a promo cashout, so
      -- his agent is never warned or named for it. fn_ca_promo_send_rule_notices tells the owner.
      AND cr.payout_opens_at IS NULL
      AND cr.agent_id IS NOT NULL
      AND c.owner_id IS NOT NULL
      AND cr.agent_id IS DISTINCT FROM c.owner_id
      AND cr.created_at < v_now - make_interval(hours => COALESCE(s.overdue_threshold_hours, v_default_hours))
    ORDER BY cr.created_at ASC, cr.id ASC
    LIMIT v_limit
  LOOP
    SELECT status INTO v_live_status
    FROM public.cashout_requests
    WHERE id = v_rec.id
      AND status = 'pending'
      AND created_at < v_now - make_interval(hours => v_rec.initial_hours)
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

  -- This five minute payout clock also notices when the promo clock stops. A job
  -- that no longer runs has no failed run for the cron watch to find.
  BEGIN
    PERFORM public.fn_ca_promo_job_watch();
  EXCEPTION WHEN OTHERS THEN
    PERFORM public.fn_ca_promo_step_failed('job_watch', SQLSTATE, SQLERRM);
  END;

  -- And it sends any chip dump message that could not go out with its hand.
  BEGIN
    PERFORM public.fn_ca_chip_dump_alert_drain(20);
  EXCEPTION WHEN OTHERS THEN
    PERFORM public.fn_ca_promo_step_failed('chip_dump_alert', SQLSTATE, SQLERRM);
  END;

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
REVOKE ALL ON FUNCTION public.fn_notify_overdue_cashouts(integer,integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_notify_overdue_cashouts(integer,integer) TO service_role;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_send_rule_notices(p_limit integer DEFAULT 50)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_now timestamptz := clock_timestamp();
  v_limit integer := LEAST(GREATEST(COALESCE(p_limit, 50), 1), 200);
  v_days integer;
  v_from timestamptz;
  v_age integer;
  v_local timestamp := v_now AT TIME ZONE 'America/Chicago';
  v_id uuid;
  v_idle integer := 0;
  v_ready integer := 0;
  v_due integer := 0;
  v_weekly integer := 0;
  r record;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'service_role_required' USING ERRCODE = '42501';
  END IF;
  SELECT s.promo_only_profit_inactivity_days, s.profit_inactivity_counts_from,
         s.promo_only_min_account_age_days
    INTO v_days, v_from, v_age FROM public.ca_promo_only_policy s WHERE s.id;
  IF v_days IS NULL OR v_from IS NULL THEN
    RETURN jsonb_build_object('skipped', 'no_policy');
  END IF;
  -- NOTICES_KEEP_THE_DAY_20261226: 9 AM to 8 PM Central, for every message below.
  IF EXTRACT(hour FROM v_local) NOT BETWEEN 9 AND 19 THEN
    RETURN jsonb_build_object('skipped', 'night');
  END IF;

  -- 1. Locked winnings that will go back for inactivity: 7 days ahead, then 48 hours.
  --    The deadline is the one fn_ca_promo_expire_inactive_profits uses.
  IF v_now >= v_from + make_interval(days => v_days - 7) THEN
    FOR r IN
      WITH held AS MATERIALIZED (
        SELECT c.club_id, c.user_id, round(sum(c.amount), 2) AS amount, max(g.granted_at) AS granted_at
          FROM public.ca_promo_profit_custody c
          JOIN public.ca_promo_profit_gates w ON w.grant_id = c.grant_id AND w.unlocked_at IS NULL
          JOIN public.ca_promo_play_through_grants g ON g.id = c.grant_id
          JOIN public.profiles p ON p.id = c.user_id AND NOT COALESCE(p.is_horse, false)
         WHERE c.amount > 0
           AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = c.grant_id)
         GROUP BY c.club_id, c.user_id
        HAVING bool_and(c.kind = 'player_wallet' AND g.club_id = c.club_id)
      ), due AS (
        SELECT h.*, GREATEST(v_from, h.granted_at, public.fn_ca_promo_last_play(h.club_id, h.user_id),
                             CASE WHEN NOT public.fn_ca_is_promo_only_player(h.club_id, h.user_id)
                                  THEN (SELECT s.deposit_keeps_rules_from FROM public.ca_promo_only_policy s WHERE s.id) END)
                    + make_interval(days => v_days) AS due_at
          FROM held h
      )
      SELECT d.*, CASE WHEN d.due_at <= v_now + interval '48 hours' THEN 'idle_48h' ELSE 'idle_7d' END AS kind
        FROM due d
       WHERE d.due_at > v_now AND d.due_at <= v_now + interval '7 days'
         AND NOT EXISTS (
           SELECT 1 FROM public.ca_promo_rule_notices n
            WHERE n.kind = CASE WHEN d.due_at <= v_now + interval '48 hours' THEN 'idle_48h' ELSE 'idle_7d' END
              AND n.subject = d.club_id || ':' || d.user_id || ':' || d.due_at::date)
       ORDER BY d.due_at LIMIT v_limit
    LOOP
      v_id := gen_random_uuid();
      INSERT INTO public.ca_promo_rule_notices (kind, subject, user_id, notification_id)
      VALUES (r.kind, r.club_id || ':' || r.user_id || ':' || r.due_at::date, r.user_id, v_id)
      ON CONFLICT DO NOTHING;
      CONTINUE WHEN NOT FOUND;
      INSERT INTO public.notifications (id, user_id, type, title, message, link, action_url, data)
      VALUES (v_id, r.user_id, 'promo_play_through',
        CASE r.kind WHEN 'idle_48h' THEN 'Promo Winnings Go Back Within 48 Hours' ELSE 'Promo Winnings Go Back In 7 Days' END,
        trim(to_char(r.amount, 'FM999,999,990.00')) || ' Locked Promo Winnings Go Back On '
          || trim(to_char(r.due_at AT TIME ZONE 'America/Chicago', 'FMMonth FMDD')) || ' Unless You Play Before Then.',
        '/hub/club-arena/wallet?club=' || r.club_id, '/hub/club-arena/wallet?club=' || r.club_id,
        jsonb_build_object('club_id', r.club_id, 'milestone', r.kind, 'amount', r.amount, 'expires_at', r.due_at));
      v_idle := v_idle + 1;
    END LOOP;
  END IF;

  -- 2. Every promo requirement met, account old enough, enough to cash out.
  FOR r IN
    SELECT DISTINCT g.club_id, g.user_id, m.chip_balance
      FROM public.ca_promo_play_through_grants g
      JOIN public.profiles p ON p.id = g.user_id AND NOT COALESCE(p.is_horse, false)
      JOIN public.club_members m ON m.club_id = g.club_id AND m.user_id = g.user_id
       AND COALESCE(m.status, 'active') IN ('active', 'approved')
     WHERE g.close_reason = 'met'
       AND p.created_at <= v_now - make_interval(days => v_age)
       AND GREATEST(g.closed_at, p.created_at + make_interval(days => v_age)) >= v_from
       AND m.chip_balance >= public.fn_club_effective_min_cashout(g.club_id)
       AND NOT EXISTS (SELECT 1 FROM public.ca_promo_play_through_grants o
                        WHERE o.club_id = g.club_id AND o.user_id = g.user_id AND o.closed_at IS NULL)
       AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_custody c
                         JOIN public.ca_promo_profit_gates w ON w.grant_id = c.grant_id AND w.unlocked_at IS NULL
                        WHERE c.club_id = g.club_id AND c.user_id = g.user_id AND c.amount > 0)
       AND NOT EXISTS (SELECT 1 FROM public.ca_promo_rule_notices n
                        WHERE n.kind = 'can_cash_out' AND n.subject = g.club_id || ':' || g.user_id)
     LIMIT v_limit
  LOOP
    v_id := gen_random_uuid();
    INSERT INTO public.ca_promo_rule_notices (kind, subject, user_id, notification_id)
    VALUES ('can_cash_out', r.club_id || ':' || r.user_id, r.user_id, v_id) ON CONFLICT DO NOTHING;
    CONTINUE WHEN NOT FOUND;
    INSERT INTO public.notifications (id, user_id, type, title, message, link, action_url, data)
    VALUES (v_id, r.user_id, 'promo_play_through', 'You Can Cash Out Now',
      'Your Promo Requirements Are Met. Request Your Cashout In The Cashier.'
        || CASE WHEN public.fn_ca_promo_payout_opens_at(v_now) > v_now
                 AND public.fn_ca_promo_cashout_is_promo(r.club_id, r.user_id, r.chip_balance, 0)
                THEN ' Promo Cashouts Are Paid From '
                  || to_char(public.fn_ca_promo_payout_opens_at(v_now) AT TIME ZONE 'America/Chicago', 'FMMonth FMDD') || '.'
                ELSE '' END,
      '/hub/club-arena/clubs/' || r.club_id || '/cashier?view=cashout',
      '/hub/club-arena/clubs/' || r.club_id || '/cashier?view=cashout',
      jsonb_build_object('club_id', r.club_id, 'milestone', 'can_cash_out', 'balance', r.chip_balance));
    v_ready := v_ready + 1;
  END LOOP;

  -- 3. PROMO_WAITS_FOR_THE_OWNER_20261227: owners and co-owners, once a day from the day
  --    before the payout date until every promo cashout is approved or declined.
  FOR r IN
    WITH owed AS (
      SELECT cr.club_id, count(*) AS n, round(sum(cr.amount), 2) AS total,
             min((cr.payout_opens_at AT TIME ZONE 'America/Chicago')::date) AS opens_on
        FROM public.cashout_requests cr
       WHERE cr.status = 'pending'
         AND (cr.payout_opens_at AT TIME ZONE 'America/Chicago')::date <= v_local::date + 1
       GROUP BY cr.club_id
    ), staff AS (
      SELECT o.*, c.owner_id AS uid, c.name FROM owed o JOIN public.clubs c ON c.id = o.club_id WHERE c.owner_id IS NOT NULL
      UNION
      SELECT o.*, m.user_id, c.name FROM owed o JOIN public.clubs c ON c.id = o.club_id
        JOIN public.club_members m ON m.club_id = o.club_id
         AND public.fn_club_notice_role(o.club_id, m.user_id) = 'co_owner'
    )
    SELECT s.* FROM staff s
     WHERE NOT EXISTS (SELECT 1 FROM public.ca_promo_rule_notices n
            WHERE n.kind = 'payout_due' AND n.subject = s.club_id || ':' || s.uid || ':' || v_local::date)
     LIMIT v_limit
  LOOP
    v_id := gen_random_uuid();
    INSERT INTO public.ca_promo_rule_notices (kind, subject, user_id, notification_id)
    VALUES ('payout_due', r.club_id || ':' || r.uid || ':' || v_local::date, r.uid, v_id) ON CONFLICT DO NOTHING;
    CONTINUE WHEN NOT FOUND;
    INSERT INTO public.notifications (id, user_id, type, title, message, link, action_url, data)
    VALUES (v_id, r.uid, 'promo_payout_due',
      CASE WHEN r.opens_on > v_local::date THEN 'Promo Cashouts Are Due Tomorrow'
           WHEN r.opens_on = v_local::date THEN 'Promo Cashouts Are Due Today'
           ELSE 'Promo Cashouts Still Need Your Approval' END,
      r.n || CASE WHEN r.n = 1 THEN ' Promo Cashout Totaling ' ELSE ' Promo Cashouts Totaling ' END
        || trim(to_char(r.total, 'FM999,999,990.00')) || ' Chips In ' || COALESCE(NULLIF(btrim(r.name), ''), 'Your Club')
        || CASE WHEN r.opens_on < v_local::date
                THEN CASE WHEN r.n = 1 THEN ' Has' ELSE ' Have' END || ' Waited Since '
                  || to_char(r.opens_on, 'FMMonth FMDD') || '.' ELSE '.' END,
      '/hub/club-arena/clubs/' || r.club_id || '/cashier', '/hub/club-arena/clubs/' || r.club_id || '/cashier',
      jsonb_build_object('club_id', r.club_id, 'count', r.n, 'total', r.total, 'opens_on', r.opens_on));
    v_due := v_due + 1;
  END LOOP;

  -- First hand, chips gone back, first unlock and the limit.
  PERFORM public.fn_ca_promo_send_play_notices(v_limit);

  -- 4. The weekly promo report, Mondays from 9 AM.
  v_weekly := public.fn_ca_promo_send_weekly_reports(5);

  RETURN jsonb_build_object('idle', v_idle, 'can_cash_out', v_ready, 'payout_due', v_due, 'weekly_report', v_weekly);
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_promo_send_rule_notices(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_send_rule_notices(integer) TO service_role;

CREATE FUNCTION public.fn_ca_promo_keep_last_chip(p_limit integer DEFAULT 100)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  -- LAST_CHIP_STAYS_20261227
  v_closed integer := 0;
  r record;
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
     WHERE g.closed_at IS NULL AND g.remaining > 0 AND g.remaining <= 1
       AND g.granted_at <= clock_timestamp() - interval '1 hour'
       -- Chips already freed to him were not lost.
       AND g.amount - g.remaining - COALESCE((SELECT sum(u.chips) FROM public.ca_promo_unlock_receipts u WHERE u.grant_id = g.id), 0) >= g.amount * 0.75
       -- Nothing of it is still at a table, in an event or in a ticket.
       AND NOT EXISTS (SELECT 1 FROM public.ca_promo_principal_custody x
                        WHERE x.grant_id = g.id AND x.amount > 0 AND x.kind NOT IN ('player_wallet', 'agent_wallet'))
     ORDER BY g.granted_at, g.id
     LIMIT GREATEST(1, LEAST(COALESCE(p_limit, 100), 100))
  LOOP
    CONTINUE WHEN NOT pg_try_advisory_xact_lock(
      hashtextextended('ca_promo_play_through:' || r.club_id::text || ':' || r.user_id::text, 0));
    -- Fees that already paid for it close it the ordinary way.
    PERFORM public.fn_ca_promo_play_through_settle(r.club_id, r.user_id);
    BEGIN
      PERFORM 1 FROM public.ca_promo_play_through_grants g
       WHERE g.id = r.id AND g.closed_at IS NULL AND g.remaining > 0 AND g.remaining <= 1
         FOR UPDATE NOWAIT;
      CONTINUE WHEN NOT FOUND;
      -- He may have sat down, or been refunded, since the list was read.
      CONTINUE WHEN EXISTS (SELECT 1 FROM public.ca_promo_principal_custody x
                             WHERE x.grant_id = r.id AND x.amount > 0 AND x.kind NOT IN ('player_wallet', 'agent_wallet'));
      -- No chip moves. Closing the promo is what makes the chip his: nothing holds it now.
      UPDATE public.ca_promo_play_through_grants g
         SET closed_at = clock_timestamp(), close_reason = 'spent',
             close_note = 'Last Chip Kept: ' || g.remaining::text, remaining = 0
       WHERE g.id = r.id AND g.closed_at IS NULL;
      v_closed := v_closed + 1;
    EXCEPTION WHEN lock_not_available THEN
      CONTINUE;
    END;
  END LOOP;
  RETURN v_closed;
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_promo_keep_last_chip(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_keep_last_chip(integer) TO service_role;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_expire_principal(p_limit integer DEFAULT 100)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  -- PROMO_HARDENING_20261221 / PROMO_P2_20261221
  r               record;
  n               integer := 0;
  amount_returned numeric := 0;
  last_chips      integer := 0;
  dust_closed     integer := 0;
  horse_purged    integer := 0;
  leak_audit      jsonb := '{}'::jsonb;
  heater_alerts   integer := 0;
  profit_expiry   jsonb := '{}'::jsonb;
  rule_notices    jsonb := '{}'::jsonb;
  scope_club      uuid;
  grants          uuid[];
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'service_role_required' USING ERRCODE = '42501';
  END IF;
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 100 THEN
    RAISE EXCEPTION 'invalid_promo_expiry_batch';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.ca_promo_play_through_settings WHERE id AND enforced_from <= clock_timestamp()) THEN
    RETURN jsonb_build_object('enabled', false, 'wallets', 0, 'returned', 0, 'dust_closed', 0, 'horse_purged', 0);
  END IF;
  IF NOT pg_try_advisory_xact_lock(hashtextextended('promo-principal-product-expiry', 0)) THEN
    RETURN jsonb_build_object('enabled', true, 'already_running', true);
  END IF;
  IF public.fn_platform_frozen() THEN
    RETURN jsonb_build_object('enabled', true, 'frozen', true);
  END IF;

  dust_closed := public.fn_ca_promo_close_busted_dust_grants(p_limit);

  -- LAST_CHIP_STAYS_20261227: a promo played down to its last chip is over, and that chip is his.
  BEGIN
    last_chips := public.fn_ca_promo_keep_last_chip(p_limit);
  EXCEPTION WHEN OTHERS THEN
    last_chips := -1;
    PERFORM public.fn_ca_promo_step_failed('last_chip', SQLSTATE, SQLERRM);
  END;

  -- Bounded horse notification retention & hourly zero-leak watchdog ride the
  -- existing 15-minute promo-principal-product-expiry cron without adding new
  -- pg_cron slots (preserving docs/attestation/cron-roster.tsv).
  BEGIN
    horse_purged := public.fn_ca_purge_horse_notifications(1500);
  EXCEPTION WHEN OTHERS THEN
    horse_purged := -1;
    PERFORM public.fn_ca_promo_step_failed('notice_cleanup', SQLSTATE, SQLERRM);
  END;

  IF NOT EXISTS (
    SELECT 1 FROM public.ca_promo_leak_audit_runs lar
     WHERE lar.checked_at >= clock_timestamp() - interval '55 minutes'
  ) THEN
    BEGIN
      leak_audit := public.fn_ca_promo_run_scheduled_leak_audit(2);
    EXCEPTION WHEN OTHERS THEN
      leak_audit := jsonb_build_object('error', left(SQLERRM, 200));
      PERFORM public.fn_ca_promo_step_failed('leak_audit', SQLSTATE, SQLERRM);
    END;
  END IF;

  -- NEW: tell the owner about a big Promo-Only run (#8).
  BEGIN
    heater_alerts := public.fn_ca_promo_only_heater_scan(25);
  EXCEPTION WHEN OTHERS THEN
    heater_alerts := -1;
    PERFORM public.fn_ca_promo_step_failed('heater_scan', SQLSTATE, SQLERRM);
  END;

  -- Idle winnings, "you can cash out" and the owners' payout reminders.
  BEGIN
    rule_notices := public.fn_ca_promo_send_rule_notices(50);
  EXCEPTION WHEN OTHERS THEN
    rule_notices := jsonb_build_object('error', left(SQLERRM, 200));
    PERFORM public.fn_ca_promo_step_failed('rule_notices', SQLSTATE, SQLERRM);
  END;

  -- Owners and agents: who to follow up with today, from 10 AM.
  BEGIN
    rule_notices := rule_notices || jsonb_build_object('follow_up', public.fn_ca_promo_send_follow_up_notices());
  EXCEPTION WHEN OTHERS THEN
    rule_notices := rule_notices || jsonb_build_object('follow_up', -1);
    PERFORM public.fn_ca_promo_step_failed('follow_up_notices', SQLSTATE, SQLERRM);
  END;

  -- NEW: return one idle Promo-Only player's locked winnings (#9). It takes one
  -- club's money locks, so this tick then stops; principal expiry of another
  -- club waits for the next one and the lock order stays the same.
  BEGIN
    profit_expiry := public.fn_ca_promo_expire_inactive_profits(1);
  EXCEPTION WHEN OTHERS THEN
    profit_expiry := jsonb_build_object('error', left(SQLERRM, 200));
    PERFORM public.fn_ca_promo_step_failed('profit_expiry', SQLSTATE, SQLERRM);
  END;
  IF profit_expiry ? 'club_id' THEN
    RETURN jsonb_build_object('enabled', true, 'wallets', 0, 'returned', 0, 'last_chips', last_chips,
      'dust_closed', dust_closed, 'horse_purged', horse_purged, 'leak_audit', leak_audit,
      'heater_alerts', heater_alerts, 'rule_notices', rule_notices, 'profit_expiry', profit_expiry);
  END IF;

  SELECT g.club_id INTO scope_club
    FROM public.ca_promo_play_through_grants g
   WHERE g.closed_at IS NULL
     AND (g.remaining = g.amount AND g.source_kind IN ('union_promo', 'club_promo', 'agent_promo')
             -- UNPLAYED_20261225: sent, and not one hand or event played since.
             -- OLD_ENOUGH_20261226: only then is his play read, promo by promo.
             AND g.granted_at <= (SELECT clock_timestamp() - make_interval(days => s.promo_unplayed_return_days)
                                    FROM public.ca_promo_only_policy s WHERE s.id)
             AND g.granted_at >= (SELECT s.promo_unplayed_counts_from FROM public.ca_promo_only_policy s WHERE s.id)
             AND public.fn_ca_promo_unplayed_due_at(g.id) <= clock_timestamp())
     AND EXISTS (
       SELECT 1 FROM public.ca_promo_principal_custody c
        WHERE c.grant_id = g.id AND c.amount > 0 AND c.kind IN ('player_wallet', 'agent_wallet')
     )
   ORDER BY g.granted_at, g.id
   LIMIT 1;

  IF scope_club IS NULL THEN
    RETURN jsonb_build_object(
      'enabled', true,
      'wallets', 0,
      'returned', 0,
      'last_chips', last_chips,
      'dust_closed', dust_closed,
      'horse_purged', horse_purged,
      'leak_audit', leak_audit,
      'heater_alerts', heater_alerts, 'rule_notices', rule_notices,
      'profit_expiry', profit_expiry
    );
  END IF;

  -- One club per bounded transaction keeps the existing financial lock order.
  IF NOT pg_try_advisory_xact_lock(hashtextextended('agent-agreement:' || scope_club::text, 0))
     OR NOT pg_try_advisory_xact_lock(hashtextextended('cashier-hierarchy:' || scope_club::text, 0)) THEN
    RAISE EXCEPTION 'promo_cashier_lane_busy' USING ERRCODE = '55P03';
  END IF;

  SELECT array_agg(id) INTO grants
    FROM (
      SELECT g.id
        FROM public.ca_promo_play_through_grants g
       WHERE g.club_id = scope_club
         AND g.closed_at IS NULL
         AND (g.remaining = g.amount AND g.source_kind IN ('union_promo', 'club_promo', 'agent_promo')
             -- UNPLAYED_20261225: sent, and not one hand or event played since.
             -- OLD_ENOUGH_20261226: only then is his play read, promo by promo.
             AND g.granted_at <= (SELECT clock_timestamp() - make_interval(days => s.promo_unplayed_return_days)
                                    FROM public.ca_promo_only_policy s WHERE s.id)
             AND g.granted_at >= (SELECT s.promo_unplayed_counts_from FROM public.ca_promo_only_policy s WHERE s.id)
             AND public.fn_ca_promo_unplayed_due_at(g.id) <= clock_timestamp())
         AND EXISTS (
           SELECT 1 FROM public.ca_promo_principal_custody c
            WHERE c.grant_id = g.id AND c.amount > 0 AND c.kind IN ('player_wallet', 'agent_wallet')
         )
       ORDER BY g.granted_at, g.id
       LIMIT p_limit
    ) selected;

  PERFORM public.fn_ca_promo_lock_grant_funds(COALESCE(grants, ARRAY[]::uuid[]));

  FOR r IN
    SELECT g.id, g.club_id, g.user_id, g.remaining, c.kind
      FROM public.ca_promo_play_through_grants g
      JOIN public.ca_promo_principal_custody c ON c.grant_id = g.id
     WHERE g.id = ANY(grants)
       AND g.closed_at IS NULL
       AND c.amount > 0
       AND c.kind IN ('player_wallet', 'agent_wallet')
     ORDER BY g.user_id, g.granted_at, g.id, c.kind
  LOOP
    PERFORM public.fn_ca_promo_play_through_settle(r.club_id, r.user_id);
    amount_returned := amount_returned + public.fn_ca_promo_return_principal(
      r.id, r.kind, 'returned', NULL, 'unplayed:' || r.kind || ':' || r.remaining::text
    );
    n := n + 1;
  END LOOP;

  RETURN jsonb_build_object(
    'enabled', true,
    'wallets', n,
    'returned', amount_returned,
    'last_chips', last_chips,
    'dust_closed', dust_closed,
    'horse_purged', horse_purged,
    'leak_audit', leak_audit,
    'heater_alerts', heater_alerts, 'rule_notices', rule_notices,
    'profit_expiry', profit_expiry
  );
END $function$;
REVOKE ALL ON FUNCTION public.fn_ca_promo_expire_principal(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_expire_principal(integer) TO service_role;

CREATE FUNCTION public.fn_ca_promo_payout_forecast(p_club_id uuid)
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
    SELECT DISTINCT g.user_id, m.chip_balance
      FROM public.ca_promo_play_through_grants g
      JOIN public.club_members m ON m.club_id = g.club_id AND m.user_id = g.user_id
       AND COALESCE(m.status, 'active') IN ('active', 'approved') AND m.chip_balance >= v_min
      JOIN public.profiles p ON p.id = g.user_id AND NOT COALESCE(p.is_horse, false)
       AND p.created_at + make_interval(days => COALESCE(v_age, 14)) < v_opens + interval '1 day'
     WHERE g.club_id = p_club_id
       AND NOT EXISTS (SELECT 1 FROM public.cashout_requests cr
                        WHERE cr.club_id = p_club_id AND cr.player_id = g.user_id AND cr.status = 'pending')
  ), can AS MATERIALIZED (
    SELECT w.user_id, GREATEST(w.chip_balance - public.fn_ca_promo_restricted_at(p_club_id, w.user_id, 'player_wallet', w.user_id), 0) AS cashable
      FROM who w
  ), could AS MATERIALIZED (
    -- Only the part that waits for the payout date, and never more than his limit leaves.
    SELECT c.user_id, round(LEAST(
             CASE WHEN public.fn_ca_is_promo_only_player(p_club_id, c.user_id) THEN c.cashable
                  WHEN public.fn_ca_promo_unlocked_unpaid(p_club_id, c.user_id) > 0
                  THEN GREATEST(c.cashable - public.fn_ca_promo_own_cashable(p_club_id, c.user_id, 0), 0)
                  ELSE 0 END,
             CASE WHEN public.fn_ca_promo_is_capped(p_club_id, c.user_id)
                  THEN (SELECT GREATEST(k.cap - k.used, 0) FROM public.fn_ca_promo_cap_state(c.user_id) k) END), 2) AS amount
      FROM can c WHERE c.cashable >= v_min
  ), listed AS (
    SELECT a.user_id, a.amount, true AS asked FROM asked a
    UNION ALL
    SELECT c.user_id, c.amount, false FROM could c WHERE c.amount > 0
  ), priced AS MATERIALIZED (
    SELECT l.*, COALESCE((SELECT sum(u.rake_cents) FROM public.ca_club_rake_daily_user u
                           WHERE u.club_id = p_club_id AND u.user_id = l.user_id), 0)::numeric / 100 AS fees
      FROM listed l
  )
  SELECT jsonb_build_object(
    'asked_count', count(*) FILTER (WHERE asked), 'asked_total', round(COALESCE(sum(amount) FILTER (WHERE asked), 0), 2),
    'could_count', count(*) FILTER (WHERE NOT asked), 'could_total', round(COALESCE(sum(amount) FILTER (WHERE NOT asked), 0), 2),
    'fees_paid', round(COALESCE(sum(fees), 0), 2),
    'players', COALESCE((SELECT jsonb_agg(jsonb_build_object('player_id', t.user_id,
        'player_name', public.fn_notify_display_name(t.user_id), 'amount', t.amount, 'asked', t.asked,
        'fees_paid', round(t.fees, 2)) ORDER BY t.asked DESC, t.amount DESC, t.user_id)
      FROM (SELECT * FROM priced ORDER BY asked DESC, amount DESC, user_id LIMIT 50) t), '[]'::jsonb))
    INTO v_out FROM priced;
  RETURN jsonb_build_object('ok', true, 'contract', 'promo_payout_forecast.v1', 'club_id', p_club_id,
    'payout_opens_at', v_opens) || v_out;
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_promo_payout_forecast(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_payout_forecast(uuid) TO authenticated, service_role;

CREATE FUNCTION public.fn_ca_promo_rules()
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT jsonb_build_object(
    'fee_times', t.multiplier,
    'limit_times', p.promo_only_max_cashout_multiplier,
    'limit_ends_at_deposit', p.promo_cap_lifts_at_deposit,
    'depositor_at', p.promo_only_min_deposit,
    'account_age_days', p.promo_only_min_account_age_days,
    'payout_day', p.promo_only_payout_day_of_month,
    'unplayed_days', p.promo_unplayed_return_days,
    'idle_winnings_days', p.promo_only_profit_inactivity_days)
    FROM public.ca_promo_only_policy p JOIN public.ca_promo_play_through_settings t ON t.id
   WHERE p.id;
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_promo_rules() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_rules() TO authenticated, service_role;
INSERT INTO public.ca_browser_definer_allowlist (proname, reason)
VALUES ('fn_ca_promo_rules', 'Eight published promo rule numbers from the one policy row, for the rules page and the wallet. Reads nothing about any person or club.')
ON CONFLICT (proname) DO NOTHING;

-- The acceptance endpoint translates current_terms_revision_required into
-- "Terms have changed. Refresh Club Arena" for PlayersLockedOutByTerms.
-- Preserve every earlier revision for clients still serving the old terms.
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
    '2026-12-31-e4384b1d0f6d5a65'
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
  IF md5(pg_get_functiondef('public.fn_expire_stale_cashouts(integer)'::regprocedure)) IS DISTINCT FROM '5f46a2e4f8aa395478291acf1b68a67c' THEN
    RAISE EXCEPTION 'promo-waits-20261227: post-image mismatch on fn_expire_stale_cashouts';
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_expire_club_stale_cashouts(integer)'::regprocedure)) IS DISTINCT FROM '8eb2a8b58e785aec9b1968bc93955e6c' THEN
    RAISE EXCEPTION 'promo-waits-20261227: post-image mismatch on fn_ca_expire_club_stale_cashouts';
  END IF;
  IF md5(pg_get_functiondef('public.fn_notify_overdue_cashouts(integer,integer)'::regprocedure)) IS DISTINCT FROM 'a5d31e820dcb1d93feacf6d977602e5f' THEN
    RAISE EXCEPTION 'promo-waits-20261227: post-image mismatch on fn_notify_overdue_cashouts';
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_promo_send_rule_notices(integer)'::regprocedure)) IS DISTINCT FROM 'e5ba0f28626e2c9864fed7baabf20ca1' THEN
    RAISE EXCEPTION 'promo-waits-20261227: post-image mismatch on fn_ca_promo_send_rule_notices';
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_promo_expire_principal(integer)'::regprocedure)) IS DISTINCT FROM '79c8be4fac607e5aa68430d4b931e0ba' THEN
    RAISE EXCEPTION 'promo-waits-20261227: post-image mismatch on fn_ca_promo_expire_principal';
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_accept_terms_revision(uuid,text)'::regprocedure)) IS DISTINCT FROM '67eb6d1361b256c9257896549c5e2d95' THEN
    RAISE EXCEPTION 'promo-waits-20261227: post-image mismatch on fn_ca_accept_terms_revision';
  END IF;
END $postimage$;
-- @probe-for: public.fn_ca_promo_payout_forecast
-- @probe-for: public.fn_ca_promo_rules
-- @probe-exempt: public.fn_expire_stale_cashouts returns real held chips; tests/january-15-is-paid-and-nothing-comes-back.law.test.ts plays it on PostgreSQL
-- @probe-exempt: public.fn_ca_expire_club_stale_cashouts returns real held chips; tests/january-15-is-paid-and-nothing-comes-back.law.test.ts plays it on PostgreSQL
-- @probe-exempt: public.fn_notify_overdue_cashouts sends real payout notices; tests/january-15-is-paid-and-nothing-comes-back.law.test.ts plays it on PostgreSQL
-- @probe-exempt: public.fn_ca_promo_send_rule_notices sends real notices; tests/january-15-is-paid-and-nothing-comes-back.law.test.ts plays it on PostgreSQL
-- @probe-exempt: public.fn_ca_promo_keep_last_chip closes real promos; tests/january-15-is-paid-and-nothing-comes-back.law.test.ts plays it on PostgreSQL
-- @probe-exempt: public.fn_ca_promo_expire_principal returns real players' chips; tests/january-15-is-paid-and-nothing-comes-back.law.test.ts plays it on PostgreSQL
-- @probe-exempt: public.fn_ca_accept_terms_revision writes a real player's agreement; tests/the-promo-limit-is-one-number.law.test.ts exercises the acceptance on isolated PostgreSQL
DO $probe$
BEGIN
  PERFORM public.fn_ca_promo_payout_forecast(gen_random_uuid());
  -- The rehearsal copy holds no rows, so the numbers are required only where the policy row exists.
  IF EXISTS (SELECT 1 FROM public.ca_promo_only_policy WHERE id)
     AND (public.fn_ca_promo_rules() ->> 'payout_day') IS NULL THEN
    RAISE EXCEPTION 'probe_promo_rules_unreadable';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
