CREATE OR REPLACE FUNCTION public.fn_rake_law_check(p_window interval DEFAULT '02:00:00'::interval)
 RETURNS integer
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  v_new integer;
BEGIN
  WITH v AS (
    SELECT * FROM public.fn_rake_law_violations(p_window)
  ), ins AS (
    INSERT INTO public.ledger_reconcile_log
      (run_date, run_ts, entity_type, entity_id, ledger_balance, stored_balance,
       severity, metadata, notes)
    SELECT CURRENT_DATE, now(), 'rake_law', v.table_id,
           v.allowed, v.rake,
           CASE WHEN v.kind IN (('board_not_' || 'recorded'), 'players_not_recorded', 'bbj_club_switch_ignored')
                THEN 'warn' ELSE 'critical' END,
           jsonb_strip_nulls(jsonb_build_object(
             'kind', v.kind,
             'hand_id', v.hand_id,
             'table_id', v.table_id,
             'club_id', t.club_id,
             'occurred_at', v.occurred_at,
             'stake', v.small_blind::text || '/' || v.big_blind::text,
             'pot', v.pot,
             'spec_checksum', public.fn_rake_spec_checksum()))
           -- An amount this hand record cannot produce is recorded as absent
           -- and explained, never as a number. board_not_recorded,
           -- players_not_recorded and impossible_showdown all return NULL for
           -- the allowed rake on purpose, and until 2026-09-19 that NULL hit a
           -- NOT NULL column and took the WHOLE statement down with it: one
           -- warn-level row with no board cost every over_spec and under_spec
           -- violation found in the same window. rake-law-adherence-hourly had
           -- succeeded once in twenty-four runs and rake-law-wide-daily never.
           || CASE WHEN v.allowed IS NULL OR v.rake IS NULL THEN
                jsonb_build_object('unknowable',
                  (CASE WHEN v.allowed IS NULL
                        THEN jsonb_build_object('ledger_balance',
                               v.kind || ': the hand record is incomplete, so the amount the spec allows cannot be computed')
                        ELSE '{}'::jsonb END)
                  ||
                  (CASE WHEN v.rake IS NULL
                        THEN jsonb_build_object('stored_balance',
                               v.kind || ': the hand record does not carry the amount actually taken')
                        ELSE '{}'::jsonb END))
              ELSE '{}'::jsonb END,
           CASE WHEN v.allowed IS NULL
                THEN v.kind || ': took ' || COALESCE(v.rake::text, 'an amount this record does not carry')
                     || ' and the spec amount cannot be computed from this hand record'
                ELSE v.kind || ': took ' || COALESCE(v.rake::text, 'an amount this record does not carry')
                     || ' where the spec says ' || v.allowed::text END
      FROM v
      LEFT JOIN public.tables t ON t.id = v.table_id
     WHERE NOT EXISTS (
       SELECT 1 FROM public.ledger_reconcile_log l
        WHERE l.entity_type = 'rake_law'
          AND l.metadata->>'hand_id' = v.hand_id::text
          AND l.metadata->>'kind' = v.kind)
    RETURNING 1
  )
  SELECT count(*) INTO v_new FROM ins;
  RETURN v_new;
END;
$function$
