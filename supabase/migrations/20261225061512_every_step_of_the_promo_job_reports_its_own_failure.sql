-- The 15 minute promo job reports a failed step as an incident, but two of its
-- steps still kept a failure to themselves: the hourly zero-leak audit, which
-- wrote the error into a return value nobody reads, and the notification
-- cleanup, which answered 0. A leak audit that stops is the one to hear about.
-- Both now report like the other three.
--
-- @replaces-md5: public.fn_ca_promo_expire_principal(integer)=0cda578e771df07bda68deb3dd51cc06
-- @live-proof: position('fn_ca_promo_step_failed(''leak_audit''' in (SELECT prosrc FROM pg_proc WHERE oid = to_regprocedure('public.fn_ca_promo_expire_principal(integer)'))) > 0

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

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

REVOKE ALL ON FUNCTION public.fn_ca_promo_expire_principal(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_expire_principal(integer) TO service_role;

-- The one call this adds, run for real and undone.
-- @probe-for: public.fn_ca_promo_step_failed
DO $probe$
BEGIN
  PERFORM public.fn_ca_promo_step_failed('leak_audit', '00000', 'probe');
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
-- @probe-exempt: public.fn_ca_promo_expire_principal is the 15 minute money job; its new call is probed above and tests/every-promo-job-step-reports-its-failure.law.test.ts runs the whole job

COMMIT;
