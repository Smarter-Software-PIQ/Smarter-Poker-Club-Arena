-- 20270101185500_a_promo_leak_takes_the_one_door_to_the_owner.sql
--
-- A PROMO LEAK TAKES THE ONE DOOR TO THE OWNER (2027-01-01). Installs after
-- 20270101185000_promo_recheck_firing_gate_and_summary_line (#15765) and
-- 20270101170500_a_money_alert_proves_itself_before_it_reaches_the_owner, and
-- refuses without either.
--
-- WHAT WAS TRUE. On December 31 at 10:35, 11:35 AM and 12:35 PM the hourly promo
-- audit told him "Untracked Promo Credit Detected": 6.51, 10.01 and 3.50 chips.
-- All three were false. They were ten prizes of one player, every one from a spin
-- paid with bought Diamonds, which pays regular chips and needs no play-through.
-- 20261231171047 corrected the check that afternoon. The audit wrote to his bell
-- and phone itself, so nothing read it again and each hour was a new message.
--
-- WHAT THIS CHANGES (no chips, grants or players):
--   The audit files one finding, promo_job:untracked_leak, and sends nothing.
--     The door of every money finding decides, as for any other.
--   Its check is read again after 30 seconds, for the same window and the same
--     ledger rows. What is gone by then, or only test accounts, stays with the agents.
--   The same leak an hour later is the same finding: one message, not one an hour.
--   It closes when its own credits are read again and every one is accounted for.
-- On the wrong check this alone would have sent one message, not none: it would have
-- been wrong again 30 seconds later. With the rule of 20261231171047 in place that
-- morning sends none.
--
-- Messenger: this file sends nothing. It adds no all-clear.
--
-- @replaces-md5: public.fn_ca_promo_run_scheduled_leak_audit(integer)=e1489177ada7b57ee793e9dee0073686
-- @replaces-md5: smarter_private.ca_money_second_look_after(text,jsonb)=1e807d008cd163b47a358aaa0ececa15
-- @replaces-md5: smarter_private.ca_money_finding_read(public.ca_drift_incidents)=5c3d8457e17b05a2e3ac96275ffd008c
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_promo_run_scheduled_leak_audit(integer)'::regprocedure)) = '8473e6cfa02df73a99148b629daabead'
-- @live-proof: md5(pg_get_functiondef('smarter_private.ca_money_second_look_after(text,jsonb)'::regprocedure)) = 'bac6b9f26d77b3afda17edb3620993a1'
-- @live-proof: md5(pg_get_functiondef('smarter_private.ca_money_finding_read(public.ca_drift_incidents)'::regprocedure)) = 'ec25ac358538018f1544974bd0fa9049'

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $pre$
DECLARE r record;
BEGIN
  IF to_regprocedure('smarter_private.ca_money_second_look_after(text,jsonb)') IS NULL OR to_regprocedure('smarter_private.ca_money_finding_read(public.ca_drift_incidents)') IS NULL
     OR to_regprocedure('smarter_private.ca_money_page_gate(public.ca_drift_incidents,text,text,boolean)') IS NULL THEN
    RAISE EXCEPTION 'A_PROMO_LEAK_TAKES_THE_ONE_DOOR_20270101: install 20270101170500_a_money_alert_proves_itself_before_it_reaches_the_owner first';
  END IF;
  IF strpos(pg_get_functiondef('public.fn_ca_promo_run_scheduled_leak_audit(integer)'::regprocedure), 'alert is actually firing') = 0 THEN
    RAISE EXCEPTION 'A_PROMO_LEAK_TAKES_THE_ONE_DOOR_20270101: install 20270101185000_promo_recheck_firing_gate_and_summary_line first';
  END IF;
  FOR r IN SELECT * FROM (VALUES
    ('public.fn_ca_promo_run_scheduled_leak_audit(integer)', 'e1489177ada7b57ee793e9dee0073686'),
    ('smarter_private.ca_money_second_look_after(text,jsonb)', '1e807d008cd163b47a358aaa0ececa15'),
    ('smarter_private.ca_money_finding_read(public.ca_drift_incidents)', '5c3d8457e17b05a2e3ac96275ffd008c')
  ) AS installed(signature, pre) LOOP
    IF md5(pg_get_functiondef(r.signature::regprocedure)) IS DISTINCT FROM r.pre THEN
      RAISE EXCEPTION 'A_PROMO_LEAK_TAKES_THE_ONE_DOOR_20270101: pre-image drift on %', r.signature;
    END IF;
  END LOOP;
END
$pre$;

CREATE FUNCTION pg_temp.ca_promo_door_subst(p_signature regprocedure, p_old text[], p_new text[])
RETURNS void LANGUAGE plpgsql AS $h$
DECLARE
  v_def text := pg_get_functiondef(p_signature);
BEGIN
  FOR i IN 1..array_length(p_old, 1) LOOP
    IF (length(v_def) - length(replace(v_def, p_old[i], ''))) / length(p_old[i]) <> 1 THEN
      RAISE EXCEPTION 'A_PROMO_LEAK_TAKES_THE_ONE_DOOR_20270101: anchor % of % is not there once', i, p_signature;
    END IF;
    v_def := replace(v_def, p_old[i], p_new[i]);
  END LOOP;
  EXECUTE v_def;
END $h$;

SELECT pg_temp.ca_promo_door_subst('public.fn_ca_promo_run_scheduled_leak_audit(integer)'::regprocedure,
  ARRAY[$o1$    -- Emit a single deduplicated financial_incident alert to affected club/union owners.
    FOR v_owner_id IN
      SELECT DISTINCT u.owner_id
        FROM (
          SELECT c.owner_id
            FROM public.clubs c
           WHERE c.id IN (
             SELECT DISTINCT (elem ->> 'club_id')::uuid
               FROM jsonb_array_elements(v_sample) elem
              WHERE elem ->> 'club_id' IS NOT NULL
           )
          UNION
          SELECT un.owner_id
            FROM public.unions un
            JOIN public.clubs c ON c.union_id = un.id
           WHERE c.id IN (
             SELECT DISTINCT (elem ->> 'club_id')::uuid
               FROM jsonb_array_elements(v_sample) elem
              WHERE elem ->> 'club_id' IS NOT NULL
           )
        ) u
        JOIN public.profiles p ON p.id = u.owner_id
       WHERE u.owner_id IS NOT NULL
         AND COALESCE((to_jsonb(p) ->> 'is_horse')::boolean, false) = false
    LOOP
      IF NOT EXISTS (
        SELECT 1 FROM public.notifications n
         WHERE n.user_id = v_owner_id
           AND n.type = 'financial_incident'
           AND n.data ->> 'incident_kind' = 'promo_untracked_leak'
           AND n.created_at >= clock_timestamp() - interval '1 hour'
      ) THEN
        INSERT INTO public.notifications (
          user_id, type, title, message, link, action_url, data
        ) VALUES (
          v_owner_id,
          'financial_incident',
          'Untracked Promo Credit Detected',
          format(
            'Promo Leak Watchdog Detected %s Untracked Credit(s) Totaling %s Chips In The Last %s Hours.',
            v_count,
            trim(to_char(round(v_total, 2), 'FM999,999,990.00')),
            v_hours
          ),
          '/hub/club-arena',
          '/hub/club-arena',
          jsonb_build_object(
            'incident_kind', 'promo_untracked_leak',
            'audit_run_id', v_run_id,
            'leak_count', v_count,
            'total_leak_amount', round(v_total, 2),
            'window_since', v_since
          )
        );
      END IF;
    END LOOP;
$o1$, $o2$    IF v_recheck_cnt = 0 AND to_regclass('public.operational_alert_events') IS NOT NULL THEN$o2$],
  ARRAY[$n1$    -- A_PROMO_LEAK_TAKES_THE_ONE_DOOR_20270101. It used to write to his bell and
    -- phone itself, every hour the leak stood. It is filed once as a finding, and
    -- the door of every money finding decides who hears of it: its own check is
    -- read again first, and a later hour that finds it again is the same finding.
    PERFORM public.fn_ca_raise_drift_incident(
      p_source => 'promo_job:untracked_leak', p_classification => 'ledger_imbalance', p_severity => 'critical',
      p_dedupe_key => 'promo-untracked-leak:active', p_discrepancy => round(v_total, 2),
      p_layer => 'ledger', p_entity_type => 'promo',
      p_suspected_cause => format('%s promo credit(s), %s chips, reached players with no play-through record.', v_count, round(v_total, 2)),
      p_metadata => jsonb_build_object('incident_kind', 'promo_untracked_leak', 'audit_run_id', v_run_id,
        'window_since', v_since, 'row_count', v_count, 'rows', v_sample));
$n1$, $n2$    -- The finding closes when its own credits are read again and none is a leak. The
    -- count above is only taken while the agents' alert is firing, so it proves nothing
    -- about a finding that is still open without one. He is told nothing.
    BEGIN
      PERFORM public.fn_ca_incident_action(i.id, 'resolve',
                'The scheduled promo audit read the flagged credits again and every one is accounted for.', NULL,
                'The promo credits this audit flagged have a play-through record or a bought prize behind them now.',
                'verified: fn_ca_promo_untracked_leak_check over ' || (i.metadata ->> 'window_since') || ' finds none of them')
         FROM public.ca_drift_incidents i
        WHERE i.source = 'promo_job:untracked_leak' AND i.status <> 'resolved'
          AND smarter_private.ca_money_finding_read(i) ->> 'state' = 'gone';
    EXCEPTION WHEN OTHERS THEN
      PERFORM public.fn_ca_promo_step_failed('untracked_leak_close', SQLSTATE, SQLERRM);
    END;

    IF v_recheck_cnt = 0 AND to_regclass('public.operational_alert_events') IS NOT NULL THEN$n2$]);

SELECT pg_temp.ca_promo_door_subst('smarter_private.ca_money_second_look_after(text,jsonb)'::regprocedure,
  ARRAY[$o1$    WHEN p_source = 'money-alert-drill' THEN interval '30 seconds'
$o1$],
  ARRAY[$n1$    WHEN p_source = 'money-alert-drill' THEN interval '30 seconds'
    WHEN p_source = 'promo_job:untracked_leak' AND p_metadata ?& ARRAY['window_since', 'rows'] THEN interval '30 seconds'
$n1$]);

SELECT pg_temp.ca_promo_door_subst('smarter_private.ca_money_finding_read(public.ca_drift_incidents)'::regprocedure,
  ARRAY[$o1$  RETURN jsonb_build_object('state', 'unreadable', 'why', 'nothing reads this check again');$o1$],
  ARRAY[$n1$  IF p_inc.source = 'promo_job:untracked_leak' AND p_inc.metadata ?& ARRAY['window_since', 'rows'] THEN
    -- The window it was found in, and only the credits it flagged.
    v_rows := COALESCE(public.fn_ca_promo_untracked_leak_check((p_inc.metadata ->> 'window_since')::timestamptz) -> 'leaks', '[]'::jsonb);
    v_n := jsonb_array_length(v_rows);
    SELECT jsonb_agg(w), sum((w ->> 'amount')::numeric) INTO v_rows, v_amount FROM jsonb_array_elements(v_rows) w
     WHERE EXISTS (SELECT 1 FROM jsonb_array_elements(p_inc.metadata -> 'rows') o WHERE o ->> 'ledger_id' = w ->> 'ledger_id');
    IF v_rows IS NULL THEN
      -- The check lists fifty. When it is full, the flagged ones may be past its end.
      RETURN CASE WHEN v_n >= 50 THEN jsonb_build_object('state', 'unreadable', 'why', 'the list of leaks is full')
                  ELSE jsonb_build_object('state', 'gone') END;
    END IF;
    RETURN jsonb_build_object('state', 'stands', 'rows', v_rows, 'amount', v_amount);
  END IF;

  RETURN jsonb_build_object('state', 'unreadable', 'why', 'nothing reads this check again');$n1$]);

-- @probe-for: smarter_private.ca_money_second_look_after
-- @probe-for: smarter_private.ca_money_finding_read
-- @probe-exempt: public.fn_ca_promo_run_scheduled_leak_audit writes audit runs and alerts; verified on PostgreSQL in tests/unit/aPromoLeakTakesTheOneDoor.pg.test.ts
DO $probe$
DECLARE
  v_inc public.ca_drift_incidents;
  v_read jsonb;
BEGIN
  v_inc.source := 'promo_job:untracked_leak';
  v_inc.metadata := jsonb_build_object('window_since', now() - interval '2 hours', 'rows', '[{"ledger_id": "probe"}]'::jsonb);
  v_read := smarter_private.ca_money_finding_read(v_inc);
  IF v_read ->> 'state' NOT IN ('gone', 'unreadable')
     OR smarter_private.ca_money_second_look_after(v_inc.source, v_inc.metadata) IS DISTINCT FROM interval '30 seconds' THEN
    RAISE EXCEPTION 'the promo audit cannot be read a second time: %', v_read;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

DO $post$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.fn_ca_promo_run_scheduled_leak_audit(integer)', '8473e6cfa02df73a99148b629daabead'),
    ('smarter_private.ca_money_second_look_after(text,jsonb)', 'bac6b9f26d77b3afda17edb3620993a1'),
    ('smarter_private.ca_money_finding_read(public.ca_drift_incidents)', 'ec25ac358538018f1544974bd0fa9049')
  ) AS installed(signature, post) LOOP
    IF md5(pg_get_functiondef(r.signature::regprocedure)) IS DISTINCT FROM r.post THEN
      RAISE EXCEPTION 'A_PROMO_LEAK_TAKES_THE_ONE_DOOR_20270101: post-image mismatch on %: %', r.signature, md5(pg_get_functiondef(r.signature::regprocedure));
    END IF;
  END LOOP;
END $post$;

COMMIT;
