-- The union owner sees Monday before it happens, a Monday check that never ran says
-- so, and an overdue notice opens its invoice (owner, 2026-12-31: "FULLY BUILD, FIX AND
-- ENHANCE ALL OF THESE").
--
-- 1. fn_weekly_accounting_preflight_tick wrote to the owner only when something was
--    wrong, so a quiet Sunday and a dead job looked the same, and the numbers were first
--    seen on the invoices themselves. It now always sends one Monday Preview on Sunday
--    night: what each side would owe, how many clubs or agents look unusual, and the
--    old pre-flight faults when there are any. It opens Messenger, Invoices, Weekly.
--    Nothing waits for it: invoices go out on time whether or not it is read.
-- 2. fn_accounting_overdue_invoice_reminder_tick wrote no action_url, so tapping the
--    notice opened nothing. It now opens the invoice's own conversation, respects the
--    issuer's reminder switch for that club, and the unread ones already sent get
--    their link.
-- 3. fn_weekly_close_check_ran: every weekly-close check reports what it finds, and none
--    could report that it was not running. World Hub's push-dispatch job (Open Claw, not
--    pg_cron) asks this; a union with no check in two hours from 11 AM Monday to the end
--    of the checked week raises one critical alert and one Messenger post, and clears
--    when the check runs again.
-- LOCKS: rows in public.notifications. MONEY: none moved. ENGINE: not used by it.
--
-- @replaces-md5: public.fn_weekly_accounting_preflight_tick()=82fb8394a1a464ac00bee6bbace042f1
-- @replaces-md5: public.fn_accounting_overdue_invoice_reminder_tick()=c993efd3f2ecbc2ab1e9f8b2433d4da1
-- @probe-exempt: public.fn_weekly_accounting_preflight_tick Executed and verified in scripts/ci/test-union-promo-carryover-and-accounting-ops.py; it notifies real owners.
-- @probe-exempt: public.fn_accounting_overdue_invoice_reminder_tick Executed and verified in scripts/ci/test-union-promo-carryover-and-accounting-ops.py; it notifies real players.
-- @probe-exempt: public.fn_weekly_close_check_ran Executed and verified in scripts/ci/test-union-promo-carryover-and-accounting-ops.py; it can post to a real owner.
-- @live-proof: position('fn_invoice_running_week' in pg_get_functiondef('public.fn_weekly_accounting_preflight_tick()'::regprocedure)) > 0 AND to_regprocedure('public.fn_weekly_close_check_ran(timestamptz)') IS NOT NULL

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

DO $pre$
BEGIN
  IF md5(pg_get_functiondef('public.fn_weekly_accounting_preflight_tick()'::regprocedure)) <> '82fb8394a1a464ac00bee6bbace042f1'
     OR md5(pg_get_functiondef('public.fn_accounting_overdue_invoice_reminder_tick()'::regprocedure)) <> 'c993efd3f2ecbc2ab1e9f8b2433d4da1' THEN
    RAISE EXCEPTION 'a weekly accounting reminder is not the definition this was written against';
  END IF;
END $pre$;

CREATE OR REPLACE FUNCTION public.fn_weekly_accounting_preflight_tick()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  v_week_start timestamptz := public.fn_union_week_start(now());
  v_union record;
  v_check jsonb;
  v_ok boolean;
  v_week jsonb;
  v_numbers text;
  v_alerted integer := 0;
BEGIN
  FOR v_union IN
    SELECT u.id, u.name, u.owner_id
      FROM public.unions u
     WHERE u.owner_id IS NOT NULL
  LOOP
    IF EXISTS (
      SELECT 1
        FROM public.notifications n
       WHERE n.user_id = v_union.owner_id
         AND n.metadata ->> 'weekly_preflight_union_id' = v_union.id::text
         AND n.metadata ->> 'weekly_preflight_week_start' = v_week_start::text
    ) THEN
      CONTINUE;
    END IF;

    v_check := public.fn_weekly_accounting_preflight_check(v_union.id);
    v_ok := COALESCE((v_check ->> 'ok')::boolean, false);

    -- The owner's own Weekly view. Numbers that cannot be read never hide a fault
    -- found above, and are said to be missing rather than left out.
    BEGIN
      v_week := public.fn_invoice_running_week(v_union.owner_id, v_union.id);
      SELECT count(*) || CASE WHEN count(*) = 1 THEN ' Club' ELSE ' Clubs' END
             || ' · Likely To Collect ' || to_char(COALESCE(sum(abs((c ->> 'estimate')::numeric)) FILTER (WHERE c ->> 'direction' = 'owes_union'), 0), 'FM999,999,990.00')
             || ' · Likely To Pay ' || to_char(COALESCE(sum(abs((c ->> 'estimate')::numeric)) FILTER (WHERE c ->> 'direction' = 'union_owes'), 0), 'FM999,999,990.00')
             || CASE WHEN (v_week ->> 'flags_ready')::boolean IS NOT TRUE THEN ''
                     WHEN jsonb_array_length(COALESCE(v_week -> 'flags', '[]'::jsonb)) = 0 THEN ' · Nothing Unusual'
                     ELSE ' · ' || jsonb_array_length(v_week -> 'flags') || ' Worth A Look' END || '.'
        INTO v_numbers
        FROM jsonb_array_elements(COALESCE(v_week -> 'clubs', '[]'::jsonb)) c;
    EXCEPTION WHEN OTHERS THEN
      v_numbers := 'This Week''s Numbers Could Not Be Read. Open Invoices, Weekly.';
      RAISE WARNING 'monday preview numbers failed for union %: %', v_union.id, SQLERRM;
    END;

    INSERT INTO public.notifications (user_id, type, title, message, metadata, read, is_read, action_url)
    VALUES (
      v_union.owner_id,
      'accounting_preflight',
      COALESCE(v_union.name, 'Union') || CASE WHEN v_ok THEN ' Monday Preview' ELSE ' Monday Preview · Check First' END,
      CASE WHEN v_ok THEN '' ELSE 'Blocked Cash Hands: ' || COALESCE(v_check ->> 'blocked_cash_outcomes', 'Unknown')
        || ' · Open Alerts: ' || COALESCE(v_check ->> 'open_scheduler_alerts', 'Unknown')
        || ' · Promo Leaks: ' || COALESCE(v_check ->> 'promo_leak_count', 'Unknown') || '. ' END || v_numbers,
      jsonb_build_object(
        'weekly_preflight_union_id', v_union.id::text,
        'weekly_preflight_week_start', v_week_start::text,
        'check', v_check
      ),
      false,
      false,
      '/hub/messenger?clubId=' || v_union.id::text || '&folder=invoices&view=week'
    );
    v_alerted := v_alerted + 1;
  END LOOP;

  RETURN jsonb_build_object('ok', true, 'week_start', v_week_start, 'alerted', v_alerted);
END $function$;

CREATE OR REPLACE FUNCTION public.fn_accounting_overdue_invoice_reminder_tick()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  v_inv record;
  v_remaining numeric;
  v_reminded integer := 0;
BEGIN
  FOR v_inv IN
    SELECT i.id, i.invoice_number, i.invoice_type, i.club_id, i.net_amount,
           i.due_at, i.breakdown, i.from_entity_type, i.source_credit_invoice_id
      FROM public.settlement_invoices i
     WHERE (i.invoice_type = 'union_weekly_squareup' OR i.source_credit_invoice_id IS NOT NULL)
       AND i.status IN ('generated', 'pending', 'overdue')
       AND NOT COALESCE(i.chips_transferred, false)
       AND i.due_at IS NOT NULL
       AND i.due_at < now() - interval '24 hours'
       AND NOT EXISTS (
         SELECT 1 FROM smarter_private.union_promo_statement_credits c
          WHERE c.invoice_id = i.id
       )
       AND NOT EXISTS (
         SELECT 1 FROM public.notifications n
          WHERE n.metadata ->> 'overdue_reminder_invoice_id' = i.id::text
       )
       -- The issuer switched this club's payment reminders off.
       AND NOT EXISTS (
         SELECT 1 FROM public.invoice_reminder_club_switches w
          WHERE w.club_id = i.club_id AND NOT w.reminders_on
            AND w.invoice_kind = CASE WHEN i.invoice_type = 'union_weekly_squareup' THEN 'union' ELSE 'credit' END
       )
     ORDER BY i.due_at ASC
     LIMIT 100
  LOOP
    v_remaining := greatest(
      round(
        abs(v_inv.net_amount)
        - COALESCE((SELECT sum(cn.net_amount) FROM public.settlement_invoices cn
                     WHERE cn.adjusts_invoice_id = v_inv.id
                       AND cn.invoice_type = 'union_weekly_credit_note'
                       AND cn.status IS DISTINCT FROM 'cancelled'), 0)
        - COALESCE((v_inv.breakdown ->> 'paid_total')::numeric, 0)
        - COALESCE((SELECT sum(rp.amount) FROM public.accounting_received_payments rp
                     WHERE rp.invoice_id = v_inv.id), 0),
        2
      ),
      0
    );

    IF v_remaining <= 0 THEN
      CONTINUE;
    END IF;

    INSERT INTO public.notifications (user_id, type, title, message, metadata, read, is_read, action_url)
    SELECT DISTINCT ON (d.recipient_id) d.recipient_id,
           'invoice_overdue_reminder',
           'Overdue Invoice ' || v_inv.invoice_number,
           to_char(v_remaining, 'FM999,999,990.00') || ' Chips Still Unpaid Past Due Date.',
           jsonb_build_object(
             'overdue_reminder_invoice_id', v_inv.id::text,
             'invoice_number', v_inv.invoice_number,
             'remaining', v_remaining
           ),
           false,
           false,
           '/hub/messenger' || COALESCE('?conversation=' || sm.conversation_id::text, '')
      FROM public.accounting_invoice_deliveries d
      LEFT JOIN public.social_messages sm ON sm.id = d.message_id
     WHERE d.invoice_id = v_inv.id
       AND d.recipient_id IS NOT NULL
     ORDER BY d.recipient_id, sm.conversation_id NULLS LAST;

    IF FOUND THEN
      v_reminded := v_reminded + 1;
    END IF;
  END LOOP;

  RETURN jsonb_build_object('ok', true, 'reminded', v_reminded);
END $function$;

UPDATE public.notifications n
   SET action_url = '/hub/messenger' || COALESCE((
         SELECT '?conversation=' || sm.conversation_id::text
           FROM public.accounting_invoice_deliveries d
           JOIN public.social_messages sm ON sm.id = d.message_id
          WHERE d.invoice_id::text = n.metadata ->> 'overdue_reminder_invoice_id' AND d.recipient_id = n.user_id
          LIMIT 1), '')
 WHERE n.type = 'invoice_overdue_reminder' AND n.action_url IS NULL AND NOT COALESCE(n.read, false);

CREATE OR REPLACE FUNCTION public.fn_weekly_close_check_ran(p_now timestamptz DEFAULT now())
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  e timestamptz := public.fn_union_week_start(p_now);
  v_due timestamptz := public.fn_union_accounting_run_at(e);
  u record;
  v_last timestamptz;
  v_key text;
  v_open boolean;
  v_silent integer := 0;
BEGIN
  IF p_now < v_due + interval '7 hours' OR p_now >= v_due + interval '6 days' THEN
    RETURN jsonb_build_object('ok', true, 'due', false);
  END IF;
  IF NOT pg_try_advisory_xact_lock(hashtextextended('weekly-close-check-ran', 0)) THEN
    RETURN jsonb_build_object('ok', true, 'due', true, 'skipped', 'already_running');
  END IF;
  FOR u IN SELECT un.id, un.owner_id, un.name FROM public.unions un
            WHERE EXISTS (SELECT 1 FROM public.union_clubs uc WHERE uc.union_id = un.id) ORDER BY un.id
  LOOP
    SELECT max(w.checked_at) INTO v_last FROM smarter_private.weekly_close_checks w WHERE w.union_id = u.id AND w.period_end = e;
    v_key := 'close-check-ran:' || to_char(e AT TIME ZONE 'UTC', 'YYYY-MM-DD') || ':' || u.id::text;
    v_open := EXISTS (SELECT 1 FROM public.operational_alert_events ev
                       WHERE ev.source = 'weekly-payout' AND ev.event_key = v_key AND ev.status = 'firing');
    IF v_last IS NOT NULL AND v_last > p_now - interval '2 hours' THEN
      IF v_open THEN
        PERFORM public.fn_record_operational_alert('weekly-payout', v_key, 'MondayCloseCheckNotRunning', 'resolved', 'critical',
          jsonb_build_object('target_task_id','01a09b86-5ba8-7290-8657-1041f13dd3ca','union_id', u.id, 'period_end', e, 'last_checked_at', v_last, 'resolved_at', p_now, 'summary', 'The Monday close check is running again.'));
      END IF;
      CONTINUE;
    END IF;
    v_silent := v_silent + 1;
    CONTINUE WHEN v_open;
    PERFORM public.fn_record_operational_alert('weekly-payout', v_key, 'MondayCloseCheckNotRunning', 'firing', 'critical',
      jsonb_build_object('target_task_id','01a09b86-5ba8-7290-8657-1041f13dd3ca','union_id', u.id, 'period_end', e, 'last_checked_at', v_last,
        'summary', format('The Monday close check for %s has not run%s. Job: weekly-close-check (pg_cron, :07 and :37).', u.name,
          CASE WHEN v_last IS NULL THEN ' this week' ELSE ' since ' || to_char(v_last AT TIME ZONE 'America/Chicago', 'Dy Mon FMDD FMHH12:MI AM') || ' Chicago Time' END)));
    PERFORM smarter_private.weekly_close_post(u.owner_id,
      'Monday Close Check Has Not Run' || E'\n' || u.name || E'\n\nNobody Has Checked This Week''s Payouts And Invoices Against The Books'
        || CASE WHEN v_last IS NULL THEN '.' ELSE ' Since ' || to_char(v_last AT TIME ZONE 'America/Chicago', 'Dy Mon FMDD FMHH12:MI AM') || ' Chicago Time.' END
        || ' It Does Not Mean A Number Is Wrong.',
      'weekly_close_check', 'Monday Close Check Has Not Run', 'This Week''s Numbers Have Not Been Checked Against The Books.',
      jsonb_build_object('union_id', u.id, 'period_end', e, 'verdict', 'not_running'));
  END LOOP;
  RETURN jsonb_build_object('ok', v_silent = 0, 'due', true, 'period_end', e, 'silent', v_silent);
END $function$;
REVOKE ALL ON FUNCTION public.fn_weekly_accounting_preflight_tick() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_weekly_accounting_preflight_tick() TO service_role;
REVOKE ALL ON FUNCTION public.fn_accounting_overdue_invoice_reminder_tick() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_accounting_overdue_invoice_reminder_tick() TO service_role;
REVOKE ALL ON FUNCTION public.fn_weekly_close_check_ran(timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_weekly_close_check_ran(timestamptz) TO service_role;

DO $post$
DECLARE f record;
BEGIN
  FOR f IN SELECT * FROM (VALUES
    ('public.fn_weekly_accounting_preflight_tick()', '82fb8394a1a464ac00bee6bbace042f1', '548ff4943a784abb79d5e6604c5f84b1'),
    ('public.fn_accounting_overdue_invoice_reminder_tick()', 'c993efd3f2ecbc2ab1e9f8b2433d4da1', '112201eaad56995e863bb9377d56543b')
  ) v(sig, pre, post) LOOP
    IF md5(pg_get_functiondef(to_regprocedure(f.sig))) <> f.post THEN
      RAISE EXCEPTION '% does not match its post-image', f.sig;
    END IF;
  END LOOP;
END $post$;

COMMIT;
