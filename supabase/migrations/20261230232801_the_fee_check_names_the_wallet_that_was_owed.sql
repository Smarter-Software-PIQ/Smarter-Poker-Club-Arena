-- The check compared how much of a tournament's fees was banked, not where. Fees
-- banked to another club or union matched to the cent and passed. The settlement's
-- club, union and destination are now compared with the tournament's own. All
-- 3,485 settlements of the 30 days to 2026-12-30 agree.
-- @replaces-md5: public.fn_tournament_rake_settlement_check(integer,integer)=053ae51d371e451abe10b662764ae74c
-- @live-proof: position('misrouted' in pg_get_functiondef('public.fn_tournament_rake_settlement_check(integer,integer)'::regprocedure)) > 0
BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='8s';
CREATE OR REPLACE FUNCTION public.fn_tournament_rake_settlement_check(p_grace_minutes integer DEFAULT 30, p_since_days integer DEFAULT 7)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_grace    integer := GREATEST(COALESCE(p_grace_minutes, 30), 1);
  v_days     integer := GREATEST(COALESCE(p_since_days, 7), 1);
  v_missing  integer := 0;
  v_mismatch integer := 0;
  v_excess numeric := 0;
  v_owed     numeric := 0;
  v_oldest   timestamptz;
  v_ids      uuid[];
  v_verdict  text := 'pass';
  v_severity text;
  v_message  text;
  v_context  jsonb;
  v_alerts   integer := 0;
BEGIN
  WITH evidence AS (
    SELECT t.id, t.ended_at, t.total_rake, r.net, s.amount, s.settled_at,
           /* WHERE IT WENT, NOT ONLY HOW MUCH (2026-12-30). */
           COALESCE(s.amount <> 0 AND (
             s.club_id IS DISTINCT FROM t.club_id OR s.union_id IS DISTINCT FROM t.union_id
             OR s.destination IS DISTINCT FROM CASE WHEN t.union_id IS NOT NULL
                  THEN 'union:' || t.union_id ELSE 'chip_retirement:' || t.club_id END), false) AS misrouted,
           public.fn_poker_diamond_tournament(t.id) AS diamond
    FROM public.tournaments t
    LEFT JOIN public.tournament_rake_settlements s ON s.tournament_id=t.id
    CROSS JOIN LATERAL (
      SELECT sum(q.rake_amount) AS net FROM public.rake_records q
      WHERE q.tournament_id=t.id AND q.is_tournament
    ) r
    WHERE upper(COALESCE(t.status,'')) IN ('COMPLETED','CANCELLED','CANCELED')
      AND t.ended_at > now() - make_interval(days => v_days)
      AND t.ended_at < now() - make_interval(mins => v_grace)
      AND (r.net IS NOT NULL OR t.total_rake <> 0 OR s.amount <> 0)
  ), unsettled AS (
    SELECT e.id, e.ended_at,
           COALESCE(e.net,e.total_rake,0) - COALESCE(e.amount,0) AS delta,
           e.settled_at IS NOT NULL AS amount_mismatch
    FROM evidence e
    WHERE (
      -- Diamond tournaments keep separate charge evidence. Never total it
      -- with chips or loosen the existing check for an unbanked rake row.
      (e.diamond AND e.net IS NOT NULL AND e.settled_at IS NULL)
      OR (NOT e.diamond AND (e.settled_at IS NULL OR e.net IS NULL
          OR e.amount IS DISTINCT FROM e.net OR e.total_rake IS DISTINCT FROM e.net OR e.misrouted))
    )
    AND NOT (
      e.settled_at IS NULL AND e.net IS NOT DISTINCT FROM 0
      AND e.total_rake IS NOT DISTINCT FROM 0 AND COALESCE(e.amount,0)=0
      AND EXISTS (
        SELECT 1 FROM public.tournament_cancellation_receipts c
        JOIN public.accounting_tournament_fee_recognitions a ON a.tournament_id=c.tournament_id
        WHERE c.tournament_id=e.id AND c.total_rake_after=0
          AND c.fees_reversed=c.total_rake_before AND a.net_rake=0
          AND a.status IN('cancelled','banked_accrual_deferred')
          AND public.fn_accounting_tournament_terminal_fee_receipt(e.id)->>'bank_receipt_kind'='none'
      )
    )
  )
  SELECT count(*), COALESCE(sum(greatest(delta,0)),0),
         COALESCE(sum(greatest(-delta,0)),0), count(*) FILTER (WHERE amount_mismatch),
         min(ended_at), COALESCE((array_agg(id ORDER BY ended_at,id))[1:20], ARRAY[]::uuid[])
    INTO v_missing, v_owed, v_excess, v_mismatch, v_oldest, v_ids
    FROM unsettled;

  IF v_missing > 0 THEN
    v_verdict := CASE WHEN v_mismatch > 0 THEN 'rake_settlement_mismatch' ELSE 'rake_never_settled' END;
    v_severity := CASE WHEN v_mismatch > 0 OR v_missing >= 5 OR v_owed >= 50 THEN 'critical' ELSE 'warning' END;
    v_message  := format(
      '%s terminal tournaments lack matching fee evidence after %s minutes. '
      'Unpaid %s, excess %s, conflicting receipts %s. Oldest finished %s.',
      v_missing, v_grace, round(v_owed, 2), round(v_excess,2), v_mismatch, v_oldest);
  END IF;

  v_context := jsonb_build_object(
    'grace_minutes',  v_grace,
    'window_days',    v_days,
    'missing_count',  v_missing,
    'receipt_mismatch_count', v_mismatch,
    'rake_excess', round(v_excess,2),
    'rake_unpaid',    round(v_owed, 2),
    'oldest_ended_at', v_oldest,
    'sample_games',   to_jsonb(v_ids),
    'verdict',        v_verdict,
    'detail',         'the canonical tournament terminal authority owns fee banking and recognition; this detector reports missing or inconsistent custody receipts. Deferred accrual remains blocked by weekly source-quality checks');

  IF v_severity IS NOT NULL THEN
    INSERT INTO public.financial_alerts (severity, source, message, context)
    SELECT v_severity, 'fn_tournament_rake_settlement_check', v_message, v_context
     WHERE NOT EXISTS (
       SELECT 1 FROM public.financial_alerts fa
        WHERE fa.source = 'fn_tournament_rake_settlement_check'
          AND fa.resolved IS NOT TRUE
          AND fa.context->>'verdict' = v_verdict);
    IF FOUND THEN v_alerts := 1; END IF;
  END IF;

  RETURN v_context || jsonb_build_object('ok', true, 'alerts_raised', v_alerts);
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_tournament_rake_settlement_check(integer,integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_tournament_rake_settlement_check(integer,integer) TO service_role;
-- @probe-for: public.fn_tournament_rake_settlement_check
DO $probe$
BEGIN
  PERFORM public.fn_tournament_rake_settlement_check(1441,1);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
COMMIT;
