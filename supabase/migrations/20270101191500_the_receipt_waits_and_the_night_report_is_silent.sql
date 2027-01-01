-- 20270101191500_the_receipt_waits_and_the_night_report_is_silent.sql
--
-- THE RECEIPT WAITS FOR THE CLOSE, AND THE NIGHT REPORT IS SILENT (2027-01-01). Installs after
-- 20270101190500_the_monday_close_is_judged_when_it_is_finished, and refuses without it.
--
-- WHAT WAS TRUE. A money finding now proves itself before he hears of it. Two
-- reports went round that:
--   fn_ca_daily_attestation, 12:10 AM, 32 sent. 14 said "all green" and 18 "attention
--     needed", which was a count of open incidents, held and unproven ones included.
--   fn_weekly_accounting_owner_summary_tick, Mondays at 4:30 AM, first due January 4.
--     It is the weekly close receipt he asked for (20261228210500, 20261229004200). On
--     the last four Mondays the close was complete at 4:47, 4:52, 4:34 and 8:17 AM, so
--     at 4:30 it would have said "Weekly Close Needs Attention" every time.
--
-- WHAT THIS CHANGES (no chips, no Diamonds, no players):
--   The attestation files a finding when ledger writes failed, the chain of rows is
--     broken or chips moved unclassified, and is otherwise silent.
--   The receipt is sent once per union and week, when the union's run is complete and
--     the Monday check has read its payouts and square-ups: the check sends it on its own
--     half hour, and the 4:30 job asks too. It waits for a finding the gate has not
--     decided. A difference he was told of is in it, in the same words. It gives the
--     week's totals and never says that all is well.
--
-- Messenger: this file sends nothing when it installs. It removes the nightly all-clear.
-- The receipt is his bell, once a week. The week of December 21 to 27 is marked as closed
-- before it, so no late receipt is sent for it.
--
-- The receipt goes to the union's owner, as before.
-- @notification-audience: accounting_summary=club
--
-- @replaces-md5: public.fn_ca_daily_attestation()=124ba38b7f5e42164770d543c4a5fb8b
-- @replaces-md5: public.fn_weekly_accounting_owner_summary_tick()=a8eb9e590a1f03048f01b8fbab271b3b
-- @replaces-md5: smarter_private.weekly_close_tick(timestamptz,boolean,boolean,uuid)=89181b47a7f543fca7e17bd67462e7b5
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_daily_attestation()'::regprocedure)) = '4846e888393192e70ee63cb0025cebd7'
-- @live-proof: md5(pg_get_functiondef('public.fn_weekly_accounting_owner_summary_tick()'::regprocedure)) = 'ef31e6fe21f8bd9a819774b26baeb9b4'
-- @live-proof: md5(pg_get_functiondef('smarter_private.weekly_close_tick(timestamptz,boolean,boolean,uuid)'::regprocedure)) = '77faa40ffc2f030544b98ad440e3ecbf'

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $pre$
DECLARE r record;
BEGIN
  IF to_regprocedure('smarter_private.weekly_close_part_now(uuid,timestamptz,text)') IS NULL THEN
    RAISE EXCEPTION 'THE_RECEIPT_WAITS_FOR_THE_CLOSE_20270101: install 20270101190500_the_monday_close_is_judged_when_it_is_finished first';
  END IF;
  FOR r IN SELECT * FROM (VALUES
    ('public.fn_ca_daily_attestation()', '124ba38b7f5e42164770d543c4a5fb8b'),
    ('public.fn_weekly_accounting_owner_summary_tick()', 'a8eb9e590a1f03048f01b8fbab271b3b'),
    ('smarter_private.weekly_close_tick(timestamptz,boolean,boolean,uuid)', '89181b47a7f543fca7e17bd67462e7b5')
  ) AS installed(signature, pre) LOOP
    IF md5(pg_get_functiondef(r.signature::regprocedure)) IS DISTINCT FROM r.pre THEN
      RAISE EXCEPTION 'THE_RECEIPT_WAITS_FOR_THE_CLOSE_20270101: pre-image drift on %', r.signature;
    END IF;
  END LOOP;
END
$pre$;

CREATE OR REPLACE FUNCTION public.fn_ca_daily_attestation()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_open integer; v_critical integer; v_resolved integer; v_suspense numeric;
  v_failures integer; v_chain record; v_rows bigint; v_wrong text;
BEGIN
  SELECT count(*) FILTER (WHERE status <> 'resolved'),
         count(*) FILTER (WHERE status <> 'resolved' AND severity = 'critical'),
         count(*) FILTER (WHERE status = 'resolved' AND resolved_at > now() - interval '24 hours')
    INTO v_open, v_critical, v_resolved
    FROM public.ca_drift_incidents;
  SELECT COALESCE(sum(amount), 0) INTO v_suspense FROM public.chip_ledger
   WHERE (from_type='settlement_suspense' OR to_type='settlement_suspense')
     AND created_at > now() - interval '24 hours';
  SELECT count(*) INTO v_failures FROM public.ca_ledger_write_failures
   WHERE occurred_at > now() - interval '24 hours';
  SELECT * INTO v_chain FROM public.fn_ca_verify_ledger_chain(20000);
  SELECT count(*) INTO v_rows FROM public.chip_ledger WHERE created_at > now() - interval '24 hours';

  -- THE ONE DOOR (2027-01-01). This told him every night, green or not. It files what
  -- only it reads; an open incident has been through the door already.
  v_wrong := concat_ws('; ',
    CASE WHEN v_failures > 0 THEN v_failures || ' ledger write(s) failed' END,
    CASE WHEN COALESCE(v_chain.breaks, 0) > 0 THEN v_chain.breaks || ' break(s) in the last ' || COALESCE(v_chain.checked, 0) || ' ledger rows' END,
    CASE WHEN v_suspense >= 50 THEN round(v_suspense, 2) || ' chips moved without a classification' END);
  IF v_wrong <> '' THEN
    PERFORM public.fn_ca_raise_drift_incident(
      p_source => 'ca_daily_attestation', p_classification => 'ledger_imbalance', p_severity => 'critical',
      p_dedupe_key => 'ca-daily-attestation:active', p_layer => 'ledger', p_entity_type => 'chip_ledger',
      p_discrepancy => CASE WHEN v_suspense >= 50 THEN round(v_suspense, 2) END,
      p_suspected_cause => 'The chip ledger, last 24 hours: ' || v_wrong || '.',
      p_metadata => jsonb_build_object('write_failures', v_failures, 'chain_breaks', COALESCE(v_chain.breaks, 0), 'suspense', round(v_suspense, 2),
        'row_count', v_failures + COALESCE(v_chain.breaks, 0) + (v_suspense >= 50)::integer));
  END IF;

  RETURN jsonb_build_object('green', v_open = 0 AND v_wrong = '', 'recipients', 0, 'open', v_open,
    'critical', v_critical, 'resolved_24h', v_resolved, 'suspense_24h', round(v_suspense,2),
    'write_failures_24h', v_failures, 'chain_checked', COALESCE(v_chain.checked,0),
    'chain_breaks', COALESCE(v_chain.breaks,0), 'ledger_rows_24h', v_rows);
END $function$;
REVOKE ALL ON FUNCTION public.fn_ca_daily_attestation() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_daily_attestation() TO service_role;

-- One receipt per union and week, whatever happens to the notification later.
CREATE TABLE smarter_private.weekly_close_receipts (
  period_end timestamptz NOT NULL,
  union_id uuid NOT NULL,
  recipient_id uuid,
  sent_at timestamptz,
  body text NOT NULL,
  PRIMARY KEY (period_end, union_id)
);
ALTER TABLE smarter_private.weekly_close_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON smarter_private.weekly_close_receipts FROM PUBLIC, anon, authenticated;
COMMENT ON TABLE smarter_private.weekly_close_receipts IS
  'The weekly close receipt each union owner was sent, once per week. sent_at NULL: the week closed before receipts were sent this way.';
INSERT INTO smarter_private.weekly_close_receipts (period_end, union_id, body)
SELECT '2026-12-28 08:00:00+00', u.id, 'Closed before receipts were sent this way.' FROM public.unions u;

CREATE OR REPLACE FUNCTION smarter_private.weekly_close_receipt(p_union uuid, p_period_end timestamptz)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_owner uuid;
  v_name text;
  v_sum jsonb;
  v_waits boolean;
  v_differs text;
  v_body text;
BEGIN
  SELECT u.owner_id, u.name INTO v_owner, v_name FROM public.unions u WHERE u.id = p_union;
  IF v_owner IS NULL THEN RETURN jsonb_build_object('sent', false, 'reason', 'no_owner'); END IF;
  IF EXISTS (SELECT 1 FROM smarter_private.weekly_close_receipts r WHERE r.period_end = p_period_end AND r.union_id = p_union) THEN
    RETURN jsonb_build_object('sent', false, 'reason', 'already_sent');
  END IF;
  IF NOT smarter_private.weekly_close_finished(p_union, p_period_end) THEN
    RETURN jsonb_build_object('sent', false, 'reason', 'close_not_finished');
  END IF;
  IF (SELECT count(*) FROM smarter_private.weekly_close_checks w
       WHERE w.union_id = p_union AND w.period_end = p_period_end AND w.part IN ('payouts', 'square_ups')) < 2 THEN
    RETURN jsonb_build_object('sent', false, 'reason', 'not_checked_yet');
  END IF;
  -- A difference waits for the gate, and is then told in the words of its finding. One
  -- the gate kept for the agents is not told here either.
  SELECT bool_or(f.verdict IS NULL), string_agg(f.says, ' ' ORDER BY w.part) FILTER (WHERE f.verdict = 'page')
    INTO v_waits, v_differs
    FROM smarter_private.weekly_close_checks w
    LEFT JOIN LATERAL (
      SELECT i.suspected_cause AS says, r.verdict FROM public.ca_drift_incidents i
        JOIN smarter_private.ca_money_second_readings r ON r.incident_id = i.id
       WHERE i.source = 'weekly-close:' || w.part AND i.status <> 'resolved' AND i.union_id = p_union
         AND (i.metadata ->> 'period_end')::timestamptz = p_period_end ORDER BY i.created_at DESC LIMIT 1) f ON true
   WHERE w.union_id = p_union AND w.period_end = p_period_end AND NOT w.all_match;
  IF v_waits THEN RETURN jsonb_build_object('sent', false, 'reason', 'a_difference_is_being_read_again'); END IF;

  v_sum := public.fn_weekly_accounting_owner_summary(p_union, p_period_end);
  v_body := format('Week Of %s. Net Union Receivable: %s Chips. Promo Offsets: %s. Horse Rakeback: %s. Agent Commission: %s.%s',
    smarter_private.weekly_close_week_label(p_period_end),
    smarter_private.weekly_close_figure((v_sum ->> 'net_union_receivable')::numeric), smarter_private.weekly_close_figure((v_sum ->> 'promo_offset_total')::numeric),
    smarter_private.weekly_close_figure((v_sum ->> 'horse_rakeback_total')::numeric), smarter_private.weekly_close_figure((v_sum ->> 'agent_commission_total')::numeric),
    COALESCE(' The Books Do Not Agree Yet: ' || v_differs, ''));

  INSERT INTO smarter_private.weekly_close_receipts (period_end, union_id, recipient_id, sent_at, body)
  VALUES (p_period_end, p_union, v_owner, clock_timestamp(), v_body) ON CONFLICT DO NOTHING;
  IF NOT FOUND THEN RETURN jsonb_build_object('sent', false, 'reason', 'already_sent'); END IF;
  INSERT INTO public.notifications (user_id, type, title, message, metadata, read, is_read)
  VALUES (v_owner, 'accounting_summary', COALESCE(v_name, 'Union') || ' Weekly Close Receipt', v_body,
    jsonb_build_object('weekly_accounting_summary_union_id', p_union::text, 'weekly_accounting_summary_period_end', p_period_end::text,
      'books_agree', v_differs IS NULL, 'summary', v_sum - 'all_clear' - 'promo_leak_count'), false, false);
  RETURN jsonb_build_object('sent', true, 'body', v_body);
END;
$function$;
REVOKE ALL ON FUNCTION smarter_private.weekly_close_receipt(uuid, timestamptz) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.fn_weekly_accounting_owner_summary_tick()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE
  v_period_end timestamptz := public.fn_union_week_start(now());
  v_unions jsonb;
BEGIN
  SELECT COALESCE(jsonb_agg(jsonb_build_object('union_id', u.id) || smarter_private.weekly_close_receipt(u.id, v_period_end) ORDER BY u.id), '[]'::jsonb)
    INTO v_unions
    FROM public.unions u
   WHERE EXISTS (SELECT 1 FROM public.union_clubs uc WHERE uc.union_id = u.id);
  RETURN jsonb_build_object('ok', true, 'period_end', v_period_end, 'unions', v_unions,
    'sent', (SELECT count(*) FROM jsonb_array_elements(v_unions) x WHERE (x ->> 'sent')::boolean));
END $function$;
REVOKE ALL ON FUNCTION public.fn_weekly_accounting_owner_summary_tick() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_weekly_accounting_owner_summary_tick() TO service_role;

-- The Monday check sends the receipt once it has read the finished week.
DO $edit$
DECLARE
  v_def text := pg_get_functiondef('smarter_private.weekly_close_tick(timestamptz,boolean,boolean,uuid)'::regprocedure);
  c_old constant text := $o$    -- The weekly settlement summary, once per recipient, on Monday.$o$;
  c_new constant text := $n$    -- The weekly close receipt, once. It never costs the week its checks.
    IF p_send THEN
      BEGIN
        PERFORM smarter_private.weekly_close_receipt(u.id, e);
      EXCEPTION WHEN OTHERS THEN
        RAISE WARNING 'the weekly close receipt of % was not sent: %', u.name, SQLERRM;
      END;
    END IF;

    -- The weekly settlement summary, once per recipient, on Monday.$n$;
BEGIN
  IF (length(v_def) - length(replace(v_def, c_old, ''))) / length(c_old) <> 1 THEN
    RAISE EXCEPTION 'THE_RECEIPT_WAITS_FOR_THE_CLOSE_20270101: the settlement summary is not there once';
  END IF;
  EXECUTE replace(v_def, c_old, c_new);
END
$edit$;

-- @probe-for: public.fn_weekly_accounting_owner_summary_tick
-- @probe-for: smarter_private.weekly_close_receipt
-- @probe-for: smarter_private.weekly_close_tick
-- @probe-exempt: public.fn_ca_daily_attestation reads 20,000 ledger rows; run on PostgreSQL in tests/unit/theReceiptWaitsForTheClose.pg.test.ts
DO $probe$
DECLARE
  v_receipt jsonb;
  v_tick jsonb;
BEGIN
  v_receipt := smarter_private.weekly_close_receipt(gen_random_uuid(), '1970-01-05 08:00:00+00');
  v_tick := smarter_private.weekly_close_tick('1970-01-05 09:00:00+00', false, false, NULL);
  IF (v_receipt ->> 'sent')::boolean OR v_tick ->> 'ran' = 'true' THEN
    RAISE EXCEPTION 'a week that does not exist was sent a receipt';
  END IF;
  -- This week's is marked, and a later week is not finished: nothing is sent, and the unwind undoes it if it were.
  PERFORM public.fn_weekly_accounting_owner_summary_tick();
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

DO $post$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.fn_ca_daily_attestation()', '4846e888393192e70ee63cb0025cebd7'),
    ('public.fn_weekly_accounting_owner_summary_tick()', 'ef31e6fe21f8bd9a819774b26baeb9b4'),
    ('smarter_private.weekly_close_tick(timestamptz,boolean,boolean,uuid)', '77faa40ffc2f030544b98ad440e3ecbf')
  ) AS installed(signature, post) LOOP
    IF md5(pg_get_functiondef(r.signature::regprocedure)) IS DISTINCT FROM r.post THEN
      RAISE EXCEPTION 'THE_RECEIPT_WAITS_FOR_THE_CLOSE_20270101: post-image mismatch on %: %', r.signature, md5(pg_get_functiondef(r.signature::regprocedure));
    END IF;
  END LOOP;
END $post$;

COMMIT;
