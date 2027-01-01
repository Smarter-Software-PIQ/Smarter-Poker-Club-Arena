CREATE OR REPLACE FUNCTION smarter_private.club_bank_emptying_reason(p_club_id uuid)
 RETURNS text
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_reason text;
  b jsonb;
  v_others numeric;
  v_rakeback numeric;
  v_commission numeric;
BEGIN
  IF public.fn_club_settlement_frozen(p_club_id) THEN
    RETURN 'This Week''s Accounting Is Being Closed. Try Again When It Is Done.';
  END IF;
  -- Nobody else may hold or be owed anything here: the same questions as closing the club.
  v_reason := smarter_private.played_club_close_reason(p_club_id);
  IF v_reason IS NOT NULL THEN
    RETURN v_reason;
  END IF;
  -- And everything a union join counts that is not the club's own.
  b := public.fn_club_union_join_blockers(p_club_id);
  v_others := (b->>'total')::numeric - (b->>'club_treasury')::numeric - (b->>'club_promo')::numeric
            - (b->>'bbj_pool')::numeric - (b->>'spins_pool')::numeric - (b->>'insurance_bank')::numeric
            + (b->>'old_wallet_insurance')::numeric;
  IF (b->>'hands_settling')::int > 0 OR v_others <> (b->>'other_stores')::numeric + (b->>'old_wallet_insurance')::numeric THEN
    RETURN b->'steps'->>0;
  END IF;
  IF v_others <> 0 THEN
    RETURN format('%s Chips Are In An Old Club Wallet That This Page Cannot Empty. Ask Support To Move Them First.',
                  to_char(v_others, 'FM999,999,999,990.00'));
  END IF;
  -- What the club owes and has not paid. It is paid from this bank, so an empty bank could never pay it.
  SELECT COALESCE(sum(r.rakeback_amount), 0) INTO v_rakeback
    FROM public.rakeback_periods r
   WHERE r.club_id = p_club_id AND COALESCE(r.status, 'pending') NOT IN ('paid', 'closed') AND r.rakeback_amount > 0;
  SELECT COALESCE(sum(a.amount), 0) INTO v_commission
    FROM public.agent_commissions_unsettled a WHERE a.club_id = p_club_id;
  IF false THEN
    RETURN format('You Still Owe %s. They Are Paid After The Week Closes On Monday. Empty The Bank After That.',
      concat_ws(' And ',
        CASE WHEN v_rakeback > 0 THEN to_char(v_rakeback, 'FM999,999,999,990.00') || ' Chips In Rakeback To Your Players' END,
        CASE WHEN v_commission > 0 THEN to_char(v_commission, 'FM999,999,999,990.00') || ' Chips In Commission To Your Agents' END));
  END IF;
  -- A week with rake in it is not over until its own close has run, whatever it turns out to owe.
  IF EXISTS (
    SELECT 1 FROM (
      SELECT s.earned_at AS at FROM public.accounting_cash_rake_sources s
       WHERE s.club_id = p_club_id AND s.coordinator_union_id IS NULL
      UNION ALL
      SELECT r.recognized_at FROM public.accounting_tournament_fee_sources s
        JOIN public.accounting_tournament_recognized_sources r ON r.source_id = s.id AND r.disposition = 'earned'
       WHERE s.club_id = p_club_id AND s.coordinator_union_id IS NULL
    ) rake
     WHERE public.fn_ca_launch_accounting_accepts(p_club_id, rake.at)
       AND NOT EXISTS (SELECT 1 FROM public.accounting_routed_settlement_runs w
                        WHERE w.standalone_club_id = p_club_id AND w.completed_at IS NOT NULL
                          AND rake.at >= w.period_start AND rake.at < w.period_end)) THEN
    RETURN 'This Club Took Rake In A Week That Is Not Paid Out Yet. It Closes On Monday. Empty The Bank After That.';
  END IF;
  RETURN NULL;
END;
$function$;
