-- =============================================================================
-- WEEKLY ACCOUNTING OPS HARDENING (2026-12-28)
-- =============================================================================
-- 1. Auto-mark superseded weekly invoice bell notifications read + updated copy
--    inside smarter_private.reconcile_union_promo_statement (and backfill any
--    already-superseded invoices' unread notifications idempotently).
-- 2. Monday 4:30 AM CST (10:30 UTC) automated owner "All-Clear / Exception"
--    summary receipt (fn_weekly_accounting_owner_summary / _tick).
-- 3. Sunday 11:00 PM CST (05:00 UTC Mon) automated pre-flight watchdog
--    (fn_weekly_accounting_preflight_check / _tick).
-- 4. Daily 9:00 AM CST (15:00 UTC) idempotent overdue-invoice reminder
--    (fn_accounting_overdue_invoice_reminder_tick), max 1 per unpaid invoice,
--    never firing on paid, cancelled, superseded, or carried-over invoices.
--
-- periodic-work: owner-requested weekly close receipt, Sunday pre-flight alert, and daily overdue-invoice reminder schedules are user-facing operational notifications (not retry/compensation loops)
-- @replaces-md5: smarter_private.reconcile_union_promo_statement(uuid, jsonb) = 06df7549a4fe583415ac54b5af2dc2db
-- @probe-exempt: smarter_private.reconcile_union_promo_statement Executed and verified in scripts/ci/test-union-promo-carryover-and-accounting-ops.py; multi-table reconciliation stays out of install transaction.
-- @probe-exempt: public.fn_weekly_accounting_owner_summary Executed and verified in scripts/ci/test-union-promo-carryover-and-accounting-ops.py; operational read-only digest stays out of install transaction.
-- @probe-exempt: public.fn_weekly_accounting_owner_summary_tick Executed and verified in scripts/ci/test-union-promo-carryover-and-accounting-ops.py; pg_cron tick stays out of install transaction.
-- @probe-exempt: public.fn_weekly_accounting_preflight_check Executed and verified in scripts/ci/test-union-promo-carryover-and-accounting-ops.py; operational read-only preflight stays out of install transaction.
-- @probe-exempt: public.fn_weekly_accounting_preflight_tick Executed and verified in scripts/ci/test-union-promo-carryover-and-accounting-ops.py; pg_cron tick stays out of install transaction.
-- @probe-exempt: public.fn_accounting_overdue_invoice_reminder_tick Executed and verified in scripts/ci/test-union-promo-carryover-and-accounting-ops.py; pg_cron tick stays out of install transaction.
-- @live-proof: SELECT EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname='fn_weekly_accounting_owner_summary') AND EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname='fn_weekly_accounting_preflight_check') AND EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname='fn_accounting_overdue_invoice_reminder_tick')
-- =============================================================================

BEGIN;

SET LOCAL lock_timeout = '5s';

-- -----------------------------------------------------------------------------
-- 1. Auto-clear superseded invoice notifications on reconciliation
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION smarter_private.reconcile_union_promo_statement(p_invoice uuid, p_expected jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
 inv public.settlement_invoices%ROWTYPE; b jsonb; u uuid; a timestamptz; z timestamptz;
 proof jsonb; total numeric; signed_due numeric; revised uuid; docno text; direction text;
BEGIN
 SELECT * INTO STRICT inv FROM public.settlement_invoices WHERE id=p_invoice FOR UPDATE;
 SELECT replacement_id INTO revised FROM smarter_private.union_promo_revisions WHERE original_id=p_invoice;
 IF FOUND THEN RETURN jsonb_build_object('replacement',revised,'already_issued',true); END IF;
 b:=inv.breakdown; u:=(b->>'union_id')::uuid;
 a:=(b->>'period_start')::timestamptz; z:=(b->>'period_end')::timestamptz;
 IF (inv.invoice_type='union_weekly_squareup' AND b#>>'{weekly_collection,basis}'='player_result_plus_rakeback'
  AND NOT (b->'weekly_collection' ? 'union_promo_credit') AND u IS NOT NULL
  AND a>='2026-12-21 08:00Z' AND z<=now() AND z=public.fn_union_week_start(a+interval '8 days')
  AND inv.club_id<>u AND inv.status IN ('generated','overdue','pending') AND NOT inv.chips_transferred
  AND coalesce((b->>'paid_total')::numeric,0)=0 AND NOT EXISTS(SELECT FROM public.accounting_received_payments WHERE invoice_id=inv.id)
  AND EXISTS(SELECT FROM public.union_accounting_runs WHERE scope_id=u AND period_start=a AND period_end=z AND status='complete')
  AND NOT EXISTS(SELECT FROM public.settlement_invoices WHERE adjusts_invoice_id=inv.id)
  AND NOT EXISTS(SELECT FROM public.settlement_invoices i WHERE i.club_id=inv.club_id AND i.invoice_type='union_weekly_squareup'
    AND i.breakdown->>'union_id'=u::text AND (i.breakdown->>'period_start')::timestamptz>=z)
  AND (b->>'outstanding')::numeric=(b->>'players_won')::numeric+(b->>'rakeback_due')::numeric+(b->>'presettled')::numeric
  AND (b->>'outstanding')::numeric=CASE WHEN inv.from_entity_type='union' THEN inv.net_amount ELSE -inv.net_amount END
 ) IS NOT TRUE THEN RAISE EXCEPTION 'promo_statement_ineligible_or_adjusted'; END IF;
 proof:=smarter_private.union_promo_statement_basis(u,inv.club_id,a,z);
 IF proof IS DISTINCT FROM p_expected OR (proof->>'invalid')::int IS DISTINCT FROM 0 THEN
  RAISE EXCEPTION 'promo_statement_evidence_changed';
 END IF;
 total:=(proof->>'union_promo_credit')::numeric;
 IF total=0 THEN RETURN jsonb_build_object('unchanged',inv.id); END IF;
 signed_due:=(b->>'outstanding')::numeric+total;
 direction:=CASE WHEN signed_due>0 THEN 'union owes club' WHEN signed_due<0 THEN 'club owes union' ELSE 'square' END;
 revised:=gen_random_uuid(); docno:=public.fn_next_invoice_number(u,now());
 INSERT INTO smarter_private.union_promo_revisions(original_id,replacement_id,original_document,evidence)
 VALUES(inv.id,revised,to_jsonb(inv),proof);
 UPDATE public.settlement_invoices SET invoice_type='union_weekly_superseded',status='cancelled' WHERE id=inv.id;
 -- Mark the superseded invoice's bell notifications read so club owners do not
 -- see conflicting dollar amounts next to the replacement invoice.
 UPDATE public.notifications n
    SET is_read = true,
        read = true,
        read_at = COALESCE(n.read_at, now()),
        message = 'Superseded By ' || docno
   FROM public.accounting_invoice_deliveries d
  WHERE d.invoice_id = inv.id
    AND n.id = d.notification_id;
 b:=b||jsonb_build_object('replaces_invoice',inv.invoice_number,'outstanding',signed_due,'direction',direction,
   'weekly_collection',(b->'weekly_collection')||proof||jsonb_build_object('promo_credit_carried',0,
   'net_before_advances',-signed_due+(b->>'presettled')::numeric,'net_after_advances',-signed_due));
 INSERT INTO public.settlement_invoices(id,club_id,period_id,invoice_type,invoice_number,
  from_entity_type,from_entity_id,to_entity_type,to_entity_id,gross_amount,net_amount,deductions,breakdown,status,chips_transferred,due_at,notes)
 VALUES(revised,inv.club_id,inv.period_id,'union_weekly_squareup',docno,
  CASE WHEN signed_due>=0 THEN 'union' ELSE 'club' END,CASE WHEN signed_due>=0 THEN u ELSE inv.club_id END,
  CASE WHEN signed_due>=0 THEN 'club' ELSE 'union' END,CASE WHEN signed_due>=0 THEN inv.club_id ELSE u END,
  abs(signed_due),abs(signed_due),0,b,'generated',false,inv.due_at,'Replaces '||inv.invoice_number||' for the same week. Includes union promo principal.');
 IF NOT EXISTS(SELECT FROM public.accounting_invoice_deliveries d WHERE d.invoice_id=revised)
 OR NOT EXISTS(SELECT FROM public.settlement_invoices s WHERE s.id=revised AND s.net_amount=abs(signed_due)
   AND s.breakdown=b AND s.message_sent) THEN RAISE EXCEPTION 'promo_replacement_not_delivered'; END IF;
 RETURN jsonb_build_object('replacement',revised,'number',docno,'direction',direction,'amount',abs(signed_due));
END $function$;

REVOKE ALL ON FUNCTION smarter_private.reconcile_union_promo_statement(uuid, jsonb) FROM PUBLIC, anon, authenticated, service_role;

-- Idempotent one-time cleanup of unread notifications for already-superseded invoices
DO $backfill$
BEGIN
  UPDATE public.notifications n
     SET is_read = true,
         read = true,
         read_at = COALESCE(n.read_at, now()),
         message = 'Superseded By ' || rep.invoice_number
    FROM smarter_private.union_promo_revisions r
    JOIN public.settlement_invoices rep ON rep.id = r.replacement_id
    JOIN public.accounting_invoice_deliveries d ON d.invoice_id = r.original_id
   WHERE n.id = d.notification_id
     AND (COALESCE(n.is_read, false) = false OR COALESCE(n.read, false) = false OR n.message IS DISTINCT FROM 'Superseded By ' || rep.invoice_number);
END $backfill$;

-- -----------------------------------------------------------------------------
-- 2. Automated Monday 4:30 AM CST Owner All-Clear / Exception Summary
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_weekly_accounting_owner_summary(
  p_union_id uuid,
  p_period_end timestamptz DEFAULT public.fn_union_week_start(now())
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$
DECLARE
  v_run_status text;
  v_open_alerts integer := 0;
  v_leak_check jsonb;
  v_invoices jsonb;
  v_promo_offset_total numeric := 0;
  v_carried_total numeric := 0;
  v_net_union_receivable numeric := 0;
  v_kings_weekly_count integer := 0;
  v_kings_weekly_total numeric := 0;
  v_kings_referral_count integer := 0;
  v_kings_referral_total numeric := 0;
  v_all_clear boolean := false;
BEGIN
  SELECT r.status
    INTO v_run_status
    FROM public.union_accounting_runs r
   WHERE r.union_id = p_union_id
     AND r.period_end = p_period_end
   LIMIT 1;

  SELECT count(*)::integer
    INTO v_open_alerts
    FROM public.financial_alerts a
   WHERE a.source = 'union_accounting_scheduler'
     AND NOT COALESCE(a.resolved, false)
     AND a.context ->> 'union_id' = p_union_id::text;

  v_leak_check := public.fn_ca_promo_untracked_leak_check(p_period_end - interval '1 hour');

  SELECT
    COALESCE(jsonb_agg(jsonb_build_object(
      'club_name', c.name,
      'invoice_number', i.invoice_number,
      'direction', i.breakdown ->> 'direction',
      'net_amount', i.net_amount,
      'promo_credit', COALESCE((i.breakdown #>> '{weekly_collection,union_promo_credit}')::numeric, 0),
      'promo_carried', COALESCE((i.breakdown #>> '{weekly_collection,promo_credit_carried}')::numeric, 0),
      'status', i.status
    ) ORDER BY i.invoice_number), '[]'::jsonb),
    COALESCE(sum(COALESCE((i.breakdown #>> '{weekly_collection,union_promo_credit}')::numeric, 0)), 0),
    COALESCE(sum(COALESCE((i.breakdown #>> '{weekly_collection,promo_credit_carried}')::numeric, 0)), 0),
    COALESCE(sum(CASE WHEN i.from_entity_type = 'union' THEN -i.net_amount ELSE i.net_amount END), 0)
    INTO v_invoices, v_promo_offset_total, v_carried_total, v_net_union_receivable
    FROM public.settlement_invoices i
    JOIN public.clubs c ON c.id = i.club_id
   WHERE i.invoice_type = 'union_weekly_squareup'
     AND i.breakdown ->> 'union_id' = p_union_id::text
     AND (i.breakdown ->> 'period_end')::timestamptz = p_period_end;

  SELECT
    count(*) FILTER (WHERE g.source_ref LIKE 'weekly_rakeback:%')::integer,
    COALESCE(sum(g.amount) FILTER (WHERE g.source_ref LIKE 'weekly_rakeback:%'), 0),
    count(*) FILTER (WHERE g.source_ref LIKE 'referral_rakeback:%')::integer,
    COALESCE(sum(g.amount) FILTER (WHERE g.source_ref LIKE 'referral_rakeback:%'), 0)
    INTO v_kings_weekly_count, v_kings_weekly_total, v_kings_referral_count, v_kings_referral_total
    FROM public.ca_promo_play_through_grants g
   WHERE g.granted_at >= p_period_end
     AND g.granted_at < p_period_end + interval '24 hours'
     AND (g.source_ref LIKE 'weekly_rakeback:%' OR g.source_ref LIKE 'referral_rakeback:%');

  v_all_clear := (
    v_run_status = 'complete'
    AND v_open_alerts = 0
    AND COALESCE((v_leak_check ->> 'ok')::boolean, false)
    AND jsonb_array_length(v_invoices) > 0
  );

  RETURN jsonb_build_object(
    'union_id', p_union_id,
    'period_end', p_period_end,
    'all_clear', v_all_clear,
    'union_run_status', COALESCE(v_run_status, 'missing'),
    'open_scheduler_alerts', v_open_alerts,
    'promo_leak_count', COALESCE((v_leak_check ->> 'leak_count')::integer, -1),
    'promo_offset_total', round(v_promo_offset_total, 2),
    'promo_carried_total', round(v_carried_total, 2),
    'net_union_receivable', round(v_net_union_receivable, 2),
    'kings_club_weekly_promo', jsonb_build_object('count', v_kings_weekly_count, 'amount', round(v_kings_weekly_total, 2)),
    'kings_club_referral_promo', jsonb_build_object('count', v_kings_referral_count, 'amount', round(v_kings_referral_total, 2)),
    'active_invoices', v_invoices
  );
END $function$;

CREATE OR REPLACE FUNCTION public.fn_weekly_accounting_owner_summary_tick()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$
DECLARE
  v_period_end timestamptz := public.fn_union_week_start(now());
  v_union record;
  v_summary jsonb;
  v_sent integer := 0;
  v_title text;
  v_msg text;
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
         AND n.metadata ->> 'weekly_accounting_summary_union_id' = v_union.id::text
         AND n.metadata ->> 'weekly_accounting_summary_period_end' = v_period_end::text
    ) THEN
      CONTINUE;
    END IF;

    v_summary := public.fn_weekly_accounting_owner_summary(v_union.id, v_period_end);

    IF (v_summary ->> 'all_clear')::boolean THEN
      v_title := COALESCE(v_union.name, 'Union') || ' Weekly Close All-Clear';
      v_msg := 'Run complete · 0 promo leaks · Promo offsets '
        || to_char((v_summary ->> 'promo_offset_total')::numeric, 'FM999,999,990.00')
        || ' · Net union receivable '
        || to_char((v_summary ->> 'net_union_receivable')::numeric, 'FM999,999,990.00')
        || ' chips.';
    ELSE
      v_title := COALESCE(v_union.name, 'Union') || ' Weekly Close Needs Attention';
      v_msg := 'Status: ' || (v_summary ->> 'union_run_status')
        || ' · Alerts: ' || (v_summary ->> 'open_scheduler_alerts')
        || ' · Promo leaks: ' || (v_summary ->> 'promo_leak_count') || '.';
    END IF;

    INSERT INTO public.notifications (user_id, type, title, message, metadata, read, is_read)
    VALUES (
      v_union.owner_id,
      'accounting_summary',
      v_title,
      v_msg,
      jsonb_build_object(
        'weekly_accounting_summary_union_id', v_union.id::text,
        'weekly_accounting_summary_period_end', v_period_end::text,
        'all_clear', (v_summary ->> 'all_clear')::boolean,
        'summary', v_summary
      ),
      false,
      false
    );
    v_sent := v_sent + 1;
  END LOOP;

  RETURN jsonb_build_object('ok', true, 'period_end', v_period_end, 'sent', v_sent);
END $function$;

-- -----------------------------------------------------------------------------
-- 3. Sunday 11:00 PM CST Pre-Flight Watchdog (5 Hours Before Monday 4 AM)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_weekly_accounting_preflight_check(
  p_union_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$
DECLARE
  v_week_start timestamptz := public.fn_union_week_start(now());
  v_blocked_cash integer := 0;
  v_open_alerts integer := 0;
  v_leak_check jsonb;
  v_ok boolean := false;
BEGIN
  SELECT count(*)::integer
    INTO v_blocked_cash
    FROM public.union_pnl_cash_outcomes o
   WHERE o.recognized_at >= v_week_start
     AND o.evidence ->> 'status' = 'blocked'
     AND NOT public.fn_union_pnl_cash_outcome_accepted(o)
     AND (p_union_id IS NULL OR o.game_scope ->> 'game_union_id' = p_union_id::text);

  SELECT count(*)::integer
    INTO v_open_alerts
    FROM public.financial_alerts a
   WHERE a.source = 'union_accounting_scheduler'
     AND NOT COALESCE(a.resolved, false)
     AND (p_union_id IS NULL OR a.context ->> 'union_id' = p_union_id::text);

  v_leak_check := public.fn_ca_promo_untracked_leak_check(v_week_start);

  v_ok := (
    v_blocked_cash = 0
    AND v_open_alerts = 0
    AND COALESCE((v_leak_check ->> 'ok')::boolean, false)
  );

  RETURN jsonb_build_object(
    'ok', v_ok,
    'week_start', v_week_start,
    'union_id', p_union_id,
    'blocked_cash_outcomes', v_blocked_cash,
    'open_scheduler_alerts', v_open_alerts,
    'promo_leak_count', COALESCE((v_leak_check ->> 'leak_count')::integer, -1)
  );
END $function$;

CREATE OR REPLACE FUNCTION public.fn_weekly_accounting_preflight_tick()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $function$
DECLARE
  v_week_start timestamptz := public.fn_union_week_start(now());
  v_union record;
  v_check jsonb;
  v_alerted integer := 0;
BEGIN
  FOR v_union IN
    SELECT u.id, u.name, u.owner_id
      FROM public.unions u
     WHERE u.owner_id IS NOT NULL
  LOOP
    v_check := public.fn_weekly_accounting_preflight_check(v_union.id);
    IF COALESCE((v_check ->> 'ok')::boolean, false) THEN
      CONTINUE;
    END IF;

    IF EXISTS (
      SELECT 1
        FROM public.notifications n
       WHERE n.user_id = v_union.owner_id
         AND n.metadata ->> 'weekly_preflight_union_id' = v_union.id::text
         AND n.metadata ->> 'weekly_preflight_week_start' = v_week_start::text
    ) THEN
      CONTINUE;
    END IF;

    INSERT INTO public.notifications (user_id, type, title, message, metadata, read, is_read)
    VALUES (
      v_union.owner_id,
      'accounting_preflight',
      COALESCE(v_union.name, 'Union') || ' Monday Pre-Flight Alert',
      'Blocked cash hands: ' || (v_check ->> 'blocked_cash_outcomes')
        || ' · Open alerts: ' || (v_check ->> 'open_scheduler_alerts')
        || ' · Promo leaks: ' || (v_check ->> 'promo_leak_count') || '.',
      jsonb_build_object(
        'weekly_preflight_union_id', v_union.id::text,
        'weekly_preflight_week_start', v_week_start::text,
        'check', v_check
      ),
      false,
      false
    );
    v_alerted := v_alerted + 1;
  END LOOP;

  RETURN jsonb_build_object('ok', true, 'week_start', v_week_start, 'alerted', v_alerted);
END $function$;

-- -----------------------------------------------------------------------------
-- 4. Idempotent Overdue-Invoice Reminder (Max 1 Per Open Unpaid Invoice)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_accounting_overdue_invoice_reminder_tick()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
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

    INSERT INTO public.notifications (user_id, type, title, message, metadata, read, is_read)
    SELECT DISTINCT d.recipient_id,
           'invoice_overdue_reminder',
           'Overdue Invoice ' || v_inv.invoice_number,
           to_char(v_remaining, 'FM999,999,990.00') || ' Chips Still Unpaid Past Due Date.',
           jsonb_build_object(
             'overdue_reminder_invoice_id', v_inv.id::text,
             'invoice_number', v_inv.invoice_number,
             'remaining', v_remaining
           ),
           false,
           false
      FROM public.accounting_invoice_deliveries d
     WHERE d.invoice_id = v_inv.id
       AND d.recipient_id IS NOT NULL;

    IF FOUND THEN
      v_reminded := v_reminded + 1;
    END IF;
  END LOOP;

  RETURN jsonb_build_object('ok', true, 'reminded', v_reminded);
END $function$;

REVOKE ALL ON FUNCTION public.fn_weekly_accounting_owner_summary(uuid, timestamptz) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_weekly_accounting_owner_summary_tick() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_weekly_accounting_preflight_check(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_weekly_accounting_preflight_tick() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_accounting_overdue_invoice_reminder_tick() FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.fn_weekly_accounting_owner_summary(uuid, timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.fn_weekly_accounting_owner_summary_tick() TO service_role;
GRANT EXECUTE ON FUNCTION public.fn_weekly_accounting_preflight_check(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.fn_weekly_accounting_preflight_tick() TO service_role;
GRANT EXECUTE ON FUNCTION public.fn_accounting_overdue_invoice_reminder_tick() TO service_role;

-- -----------------------------------------------------------------------------
-- 5. Schedule Autonomous Operational Jobs (pg_cron, idempotent)
-- -----------------------------------------------------------------------------
DO $cron$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'cron') THEN
    IF NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'weekly-accounting-owner-summary') THEN
      PERFORM cron.schedule('weekly-accounting-owner-summary', '30 10 * * 1', 'SELECT public.fn_weekly_accounting_owner_summary_tick();');
    END IF;
    IF NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'weekly-accounting-sunday-preflight') THEN
      PERFORM cron.schedule('weekly-accounting-sunday-preflight', '0 5 * * 1', 'SELECT public.fn_weekly_accounting_preflight_tick();');
    END IF;
    IF NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'accounting-overdue-invoice-reminder') THEN
      PERFORM cron.schedule('accounting-overdue-invoice-reminder', '0 15 * * *', 'SELECT public.fn_accounting_overdue_invoice_reminder_tick();');
    END IF;
  END IF;
END $cron$;

COMMIT;
