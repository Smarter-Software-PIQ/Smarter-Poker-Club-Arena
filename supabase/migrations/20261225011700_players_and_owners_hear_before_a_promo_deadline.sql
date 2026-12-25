-- A Promo-Only player was never told that idle winnings were about to go back,
-- or that he could now cash out. Owners were never told how much was due on the
-- 15th, and the big-winner alert repeated every 24 hours. The two sweeps in the
-- 15 minute promo job swallowed their own failures, so the job read "succeeded"
-- while nothing was swept, and nothing noticed if the job stopped running.
--
-- One claimed row per notice makes each of these go out once.
--
-- @replaces-md5: public.fn_ca_promo_only_heater_scan(integer)=c96ae713d95c60a23f92d2ebb93f01ae
-- @replaces-md5: public.fn_ca_promo_expire_principal(integer)=bb610f75a23270b788836c2d634a46ef
-- @replaces-md5: public.fn_notify_overdue_cashouts(integer,integer)=47e296511acd4da23aa32311bb95b89c
-- @live-proof: to_regclass('public.ca_promo_rule_notices') IS NOT NULL AND position('fn_ca_promo_send_rule_notices' in (SELECT prosrc FROM pg_proc WHERE oid = to_regprocedure('public.fn_ca_promo_expire_principal(integer)'))) > 0

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

CREATE TABLE IF NOT EXISTS public.ca_promo_rule_notices (
  kind text NOT NULL CHECK (kind IN ('idle_7d', 'idle_48h', 'can_cash_out', 'payout_due')),
  subject text NOT NULL,
  user_id uuid NOT NULL,
  notification_id uuid NOT NULL,
  sent_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (kind, subject)
);
ALTER TABLE public.ca_promo_rule_notices ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.ca_promo_rule_notices FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON TABLE public.ca_promo_rule_notices IS
  'One row per promo deadline notice sent, so each goes out once. Written only by fn_ca_promo_send_rule_notices.';

-- A failed step of the promo job becomes an incident, never a silent success.
CREATE OR REPLACE FUNCTION public.fn_ca_promo_step_failed(p_step text, p_state text, p_error text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  RAISE WARNING 'promo_job_step_failed: % % %', p_step, p_state, p_error;
  PERFORM public.fn_ca_raise_drift_incident(
    p_source => 'promo_job:' || p_step, p_classification => 'unknown', p_severity => 'critical',
    p_dedupe_key => 'promo-job-step:' || p_step || ':' || CURRENT_DATE::text,
    p_layer => 'reporting', p_entity_type => 'promo',
    p_suspected_cause => 'Promo job step ' || p_step || ' failed (' || p_state || '): ' || left(p_error, 300),
    p_metadata => jsonb_build_object('step', p_step, 'sqlstate', p_state, 'error', left(p_error, 300)));
END;
$function$;

-- The promo job runs every 15 minutes. An hour without one finished success is
-- an incident, whether it was switched off, removed or never started.
CREATE OR REPLACE FUNCTION public.fn_ca_promo_job_watch()
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET lock_timeout TO '2s'
AS $function$
DECLARE
  v_last timestamptz;
BEGIN
  SELECT max(d.end_time) INTO v_last
    FROM cron.job_run_details d
    JOIN cron.job j ON j.jobid = d.jobid
   WHERE j.jobname = 'promo-principal-product-expiry' AND j.active AND d.status = 'succeeded'
     AND d.runid > (SELECT COALESCE(max(x.runid), 0) - 20000 FROM cron.job_run_details x);
  IF v_last >= clock_timestamp() - interval '60 minutes' THEN
    RETURN true;
  END IF;
  PERFORM public.fn_ca_raise_drift_incident(
    p_source => 'promo_job:stopped', p_classification => 'unknown', p_severity => 'critical',
    p_dedupe_key => 'promo-job-stopped:' || CURRENT_DATE::text,
    p_layer => 'reporting', p_entity_type => 'cron.job',
    p_suspected_cause => 'Promo job promo-principal-product-expiry has not finished in the last hour (last success '
      || COALESCE(v_last::text, 'not found') || '). Promo expiry, big-winner alerts and payout reminders are not running.',
    p_metadata => jsonb_build_object('jobname', 'promo-principal-product-expiry', 'last_success', v_last));
  RETURN false;
END;
$function$;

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
  v_day integer;
  v_local timestamp := v_now AT TIME ZONE 'America/Chicago';
  v_id uuid;
  v_idle integer := 0;
  v_ready integer := 0;
  v_due integer := 0;
  r record;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'service_role_required' USING ERRCODE = '42501';
  END IF;
  SELECT s.promo_only_profit_inactivity_days, s.profit_inactivity_counts_from,
         s.promo_only_min_account_age_days, s.promo_only_payout_day_of_month
    INTO v_days, v_from, v_age, v_day FROM public.ca_promo_only_policy s WHERE s.id;
  IF v_days IS NULL OR v_from IS NULL THEN
    RETURN jsonb_build_object('skipped', 'no_policy');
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
        SELECT h.*, GREATEST(v_from, h.granted_at, spent.at, received.at) + make_interval(days => v_days) AS due_at
          FROM held h
          LEFT JOIN LATERAL (
            SELECT l.created_at AS at FROM public.chip_ledger l
             WHERE l.club_id = h.club_id AND l.from_entity_id = h.user_id AND l.from_type = 'player_wallet'
             ORDER BY l.created_at DESC LIMIT 1) spent ON true
          LEFT JOIN LATERAL (
            SELECT l.created_at AS at FROM public.chip_ledger l
             WHERE l.club_id = h.club_id AND l.to_entity_id = h.user_id AND l.to_type = 'player_wallet'
             ORDER BY l.created_at DESC LIMIT 1) received ON true
      )
      SELECT d.*, CASE WHEN d.due_at <= v_now + interval '48 hours' THEN 'idle_48h' ELSE 'idle_7d' END AS kind
        FROM due d
       WHERE d.due_at > v_now AND d.due_at <= v_now + interval '7 days'
         AND public.fn_ca_is_promo_only_player(d.club_id, d.user_id)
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
      'Your Promo Requirements Are Met. Request Your Cashout In The Cashier.',
      '/hub/club-arena/clubs/' || r.club_id || '/cashier?view=cashout',
      '/hub/club-arena/clubs/' || r.club_id || '/cashier?view=cashout',
      jsonb_build_object('club_id', r.club_id, 'milestone', 'can_cash_out', 'balance', r.chip_balance));
    v_ready := v_ready + 1;
  END LOOP;

  -- 3. Owners and co-owners: the day before the payout day and on it, from 9 AM.
  IF EXTRACT(day FROM v_local + interval '1 day') = v_day OR EXTRACT(day FROM v_local) = v_day THEN
    IF EXTRACT(hour FROM v_local) >= 9 THEN
      FOR r IN
        WITH owed AS (
          SELECT cr.club_id, count(*) AS n, round(sum(cr.amount), 2) AS total
            FROM public.cashout_requests cr
           WHERE cr.status = 'pending' AND cr.payout_opens_at IS NOT NULL
             AND cr.payout_opens_at <= v_now + interval '1 day'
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
          CASE WHEN EXTRACT(day FROM v_local) = v_day THEN 'Promo Cashouts Are Due Today' ELSE 'Promo Cashouts Are Due Tomorrow' END,
          r.n || CASE WHEN r.n = 1 THEN ' Promo Cashout Totaling ' ELSE ' Promo Cashouts Totaling ' END
            || trim(to_char(r.total, 'FM999,999,990.00')) || ' Chips In ' || COALESCE(NULLIF(btrim(r.name), ''), 'Your Club') || '.',
          '/hub/club-arena/clubs/' || r.club_id || '/cashier', '/hub/club-arena/clubs/' || r.club_id || '/cashier',
          jsonb_build_object('club_id', r.club_id, 'count', r.n, 'total', r.total));
        v_due := v_due + 1;
      END LOOP;
    END IF;
  END IF;

  RETURN jsonb_build_object('idle', v_idle, 'can_cash_out', v_ready, 'payout_due', v_due);
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_only_heater_scan(p_limit integer DEFAULT 25)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_mult numeric;
  v_sent integer := 0;
  v_name text;
  r record;
BEGIN
  SELECT s.promo_only_heater_alert_multiplier INTO v_mult FROM public.ca_promo_only_policy s WHERE s.id;
  v_mult := COALESCE(v_mult, 10);

  FOR r IN
    WITH granted AS MATERIALIZED (
      SELECT g.club_id, g.user_id, sum(g.amount) AS promo
        FROM public.ca_promo_play_through_grants g
        JOIN public.profiles p ON p.id = g.user_id
       WHERE NOT COALESCE(p.is_horse, false)
       GROUP BY g.club_id, g.user_id
    ), held AS MATERIALIZED (
      SELECT x.club_id, x.user_id, x.promo,
             COALESCE(m.chip_balance, 0) + COALESCE((
               SELECT sum(ts.stack) FROM public.table_seats ts
                 JOIN public.tables t ON t.id = ts.table_id
                WHERE ts.user_id = x.user_id AND ts.club_id = x.club_id
                  AND ts.left_at IS NULL AND t.tournament_id IS NULL), 0) AS chips
        FROM granted x
        JOIN public.club_members m ON m.club_id = x.club_id AND m.user_id = x.user_id
    ), hot AS MATERIALIZED (
      SELECT h.* FROM held h WHERE h.chips >= GREATEST(h.promo * v_mult, 100)
    )
    SELECT h.club_id, h.user_id, h.promo, h.chips, c.owner_id,
           COALESCE(NULLIF(btrim(c.name), ''), 'Club') AS club_name
      FROM hot h
      JOIN public.clubs c ON c.id = h.club_id
     WHERE c.owner_id IS NOT NULL
       AND public.fn_ca_is_promo_only_player(h.club_id, h.user_id)
       AND NOT EXISTS (
         SELECT 1 FROM public.notifications n
          WHERE n.user_id = c.owner_id
            AND n.type = 'promo_heater_alert'
            AND n.data ->> 'player_id' = h.user_id::text
            AND n.data ->> 'club_id' = h.club_id::text
            -- Once, then again only when the run has doubled since the last one.
            AND h.chips < 2 * COALESCE((n.data ->> 'balance')::numeric, h.chips))
     ORDER BY h.chips DESC
     LIMIT LEAST(GREATEST(COALESCE(p_limit, 25), 1), 100)
  LOOP
    v_name := public.fn_notify_display_name(r.user_id);
    INSERT INTO public.notifications (user_id, type, title, message, link, action_url, data)
    VALUES (
      r.owner_id,
      'promo_heater_alert',
      'Promo-Only Heater: ' || v_name,
      v_name || ' (0 Deposits) Has ' || trim(to_char(r.chips, 'FM999,999,990.00')) || ' Chips In '
        || r.club_name || ' From ' || trim(to_char(r.promo, 'FM999,999,990.00')) || ' Promo Chips.',
      '/hub/club-arena/club/' || r.club_id::text,
      '/hub/club-arena/club/' || r.club_id::text,
      jsonb_build_object('club_id', r.club_id, 'player_id', r.user_id,
                         'balance', round(r.chips, 2), 'promo_granted', round(r.promo, 2))
    );
    v_sent := v_sent + 1;
  END LOOP;
  RETURN v_sent;
END;
$function$;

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
  reminders_sent  integer := 0;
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
    RETURN jsonb_build_object('enabled', false, 'wallets', 0, 'returned', 0, 'reminders', 0, 'dust_closed', 0, 'horse_purged', 0);
  END IF;
  IF NOT pg_try_advisory_xact_lock(hashtextextended('promo-principal-product-expiry', 0)) THEN
    RETURN jsonb_build_object('enabled', true, 'already_running', true);
  END IF;
  IF public.fn_platform_frozen() THEN
    RETURN jsonb_build_object('enabled', true, 'frozen', true);
  END IF;

  reminders_sent := public.fn_ca_promo_send_expiry_reminders(p_limit);
  dust_closed := public.fn_ca_promo_close_busted_dust_grants(p_limit);

  -- Bounded horse notification retention & hourly zero-leak watchdog ride the
  -- existing 15-minute promo-principal-product-expiry cron without adding new
  -- pg_cron slots (preserving docs/attestation/cron-roster.tsv).
  BEGIN
    horse_purged := public.fn_ca_purge_horse_notifications(1500);
  EXCEPTION WHEN OTHERS THEN
    horse_purged := 0;
  END;

  IF NOT EXISTS (
    SELECT 1 FROM public.ca_promo_leak_audit_runs lar
     WHERE lar.checked_at >= clock_timestamp() - interval '55 minutes'
  ) THEN
    BEGIN
      leak_audit := public.fn_ca_promo_run_scheduled_leak_audit(2);
    EXCEPTION WHEN OTHERS THEN
      leak_audit := jsonb_build_object('error', left(SQLERRM, 200));
    END;
  END IF;

  -- NEW: tell the owner about a Promo-Only run at 10x (#8).
  BEGIN
    heater_alerts := public.fn_ca_promo_only_heater_scan(25);
  EXCEPTION WHEN OTHERS THEN
    heater_alerts := -1;
    PERFORM public.fn_ca_promo_step_failed('heater_scan', SQLSTATE, SQLERRM);
  END;

  -- Expiry warnings, "you can cash out" and the owners' payout reminders.
  BEGIN
    rule_notices := public.fn_ca_promo_send_rule_notices(50);
  EXCEPTION WHEN OTHERS THEN
    rule_notices := jsonb_build_object('error', left(SQLERRM, 200));
    PERFORM public.fn_ca_promo_step_failed('rule_notices', SQLSTATE, SQLERRM);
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
    RETURN jsonb_build_object('enabled', true, 'wallets', 0, 'returned', 0, 'reminders', reminders_sent,
      'dust_closed', dust_closed, 'horse_purged', horse_purged, 'leak_audit', leak_audit,
      'heater_alerts', heater_alerts, 'rule_notices', rule_notices, 'profit_expiry', profit_expiry);
  END IF;

  SELECT g.club_id INTO scope_club
    FROM public.ca_promo_play_through_grants g
   WHERE g.closed_at IS NULL
     AND (g.expires_at <= clock_timestamp()
       -- CRUMBS_20261224: a promo all but lost never keeps its whole fee bill.
       OR (g.remaining <= 1 AND g.granted_at <= clock_timestamp() - interval '1 hour'
            AND g.amount - g.remaining - COALESCE((SELECT sum(u.chips) FROM public.ca_promo_unlock_receipts u WHERE u.grant_id = g.id), 0) >= g.amount * 0.75
            AND NOT EXISTS (SELECT 1 FROM public.ca_promo_principal_custody x WHERE x.grant_id = g.id AND x.amount > 0 AND x.kind NOT IN ('player_wallet', 'agent_wallet'))))
     AND EXISTS (
       SELECT 1 FROM public.ca_promo_principal_custody c
        WHERE c.grant_id = g.id AND c.amount > 0 AND c.kind IN ('player_wallet', 'agent_wallet')
     )
   ORDER BY g.expires_at, g.id
   LIMIT 1;

  IF scope_club IS NULL THEN
    RETURN jsonb_build_object(
      'enabled', true,
      'wallets', 0,
      'returned', 0,
      'reminders', reminders_sent,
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
         AND (g.expires_at <= clock_timestamp()
           OR (g.remaining <= 1 AND g.granted_at <= clock_timestamp() - interval '1 hour'
            AND g.amount - g.remaining - COALESCE((SELECT sum(u.chips) FROM public.ca_promo_unlock_receipts u WHERE u.grant_id = g.id), 0) >= g.amount * 0.75
            AND NOT EXISTS (SELECT 1 FROM public.ca_promo_principal_custody x WHERE x.grant_id = g.id AND x.amount > 0 AND x.kind NOT IN ('player_wallet', 'agent_wallet'))))
         AND EXISTS (
           SELECT 1 FROM public.ca_promo_principal_custody c
            WHERE c.grant_id = g.id AND c.amount > 0 AND c.kind IN ('player_wallet', 'agent_wallet')
         )
       ORDER BY g.expires_at, g.id
       LIMIT p_limit
    ) selected;

  PERFORM public.fn_ca_promo_lock_grant_funds(COALESCE(grants, ARRAY[]::uuid[]));

  FOR r IN
    SELECT g.id, g.club_id, g.user_id, g.remaining, c.kind, g.expires_at <= clock_timestamp() AS expired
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
      r.id, r.kind, CASE WHEN r.expired THEN 'expired' ELSE 'returned' END, NULL,
      CASE WHEN r.expired THEN 'expiry:' ELSE 'crumb:' END || r.kind || ':' || r.remaining::text
    );
    n := n + 1;
  END LOOP;

  RETURN jsonb_build_object(
    'enabled', true,
    'wallets', n,
    'returned', amount_returned,
    'reminders', reminders_sent,
    'dust_closed', dust_closed,
    'horse_purged', horse_purged,
    'leak_audit', leak_audit,
    'heater_alerts', heater_alerts, 'rule_notices', rule_notices,
    'profit_expiry', profit_expiry
  );
END $function$;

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

  -- This five minute payout clock also notices when the promo clock stops. A job
  -- that no longer runs has no failed run for the cron watch to find.
  BEGIN
    PERFORM public.fn_ca_promo_job_watch();
  EXCEPTION WHEN OTHERS THEN
    PERFORM public.fn_ca_promo_step_failed('job_watch', SQLSTATE, SQLERRM);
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

REVOKE ALL ON FUNCTION public.fn_notify_overdue_cashouts(integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_notify_overdue_cashouts(integer, integer) TO service_role;
REVOKE ALL ON FUNCTION public.fn_ca_promo_only_heater_scan(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_only_heater_scan(integer) TO service_role;
REVOKE ALL ON FUNCTION public.fn_ca_promo_expire_principal(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_expire_principal(integer) TO service_role;
REVOKE ALL ON FUNCTION public.fn_ca_promo_step_failed(text, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_ca_promo_job_watch() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_ca_promo_send_rule_notices(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_step_failed(text, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_job_watch() TO service_role;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_send_rule_notices(integer) TO service_role;

-- @probe-for: public.fn_ca_promo_send_rule_notices
DO $probe$
BEGIN
  PERFORM public.fn_ca_promo_send_rule_notices(1);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
-- @probe-exempt: public.fn_ca_promo_job_watch reads the live cron history and may raise an incident; tests/promo-only-payout-date.law.test.ts runs it both ways
-- @probe-for: public.fn_ca_promo_step_failed
DO $probe$
BEGIN
  PERFORM public.fn_ca_promo_step_failed('probe', '00000', 'probe');
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
-- @probe-for: public.fn_ca_promo_only_heater_scan
DO $probe$
BEGIN
  PERFORM public.fn_ca_promo_only_heater_scan(1);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
-- @probe-exempt: public.fn_ca_promo_expire_principal is the 15 minute money job; its new call is probed above and the money steps are unchanged
-- @probe-exempt: public.fn_notify_overdue_cashouts sends notices to real owners; its one new call is probed above

COMMIT;
