-- What must be true at the end. Any line that is not stops the run.
\set ON_ERROR_STOP 1
DO $$
DECLARE v text;
BEGIN
  IF j.chips() IS DISTINCT FROM j.minted() THEN RAISE EXCEPTION 'chips %, minted %', j.chips(), j.minted(); END IF;
  SELECT string_agg(format('%s %s', CASE WHEN book THEN 'union' ELSE 'club' END, trim_scale(rake)), ', ' ORDER BY wk) INTO v
    FROM (SELECT coordinator_union_id IS NOT NULL AS book, public.fn_union_week_start(earned_at) AS wk, sum(rake_credit) AS rake
            FROM public.accounting_cash_rake_sources GROUP BY 1, 2) r;
  IF v IS DISTINCT FROM 'club 4, union 2, club 2' THEN RAISE EXCEPTION 'each week in one book: %', v; END IF;
  IF EXISTS (SELECT 1 FROM public.union_clubs WHERE club_id = j.u(902)) OR (SELECT union_id FROM public.clubs WHERE id = j.u(902)) IS NOT NULL THEN
    RAISE EXCEPTION 'the club is still in the union'; END IF;
  IF (SELECT status FROM public.union_leave_requests) IS DISTINCT FROM 'approved' THEN RAISE EXCEPTION 'the request was not answered'; END IF;
  -- A week's commission and rakeback, from the book that week's rake is in.
  SELECT string_agg(trim_scale(paid)::text, ' ' ORDER BY period_start) INTO v FROM (
    SELECT p.period_start, sum(COALESCE(r.receipt ->> 'amount', r.receipt ->> 'total_rakeback')::numeric) AS paid
      FROM smarter_private.weekly_payout_round_receipts r JOIN public.weekly_accounting_payout_pauses p USING (run_id) GROUP BY 1) w WHERE paid > 0;
  RAISE NOTICE 'paid by week: %', v;
END $$;
SELECT 'chips ' || trim_scale(j.chips()) || ' = minted ' || trim_scale(j.minted());
