CREATE OR REPLACE FUNCTION public.fn_rake_attribution_drift(p_hours integer DEFAULT 24)
 RETURNS TABLE(hand_id uuid, rake_amount numeric, allocated numeric, difference numeric)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
 SET plan_cache_mode TO 'force_custom_plan'
AS $function$
#variable_conflict use_column
DECLARE
  v_since timestamptz := now() - make_interval(hours => GREATEST(COALESCE(p_hours, 24), 1));
BEGIN
  /* THE WINDOW IS A VALUE WHEN THE QUERY IS PLANNED (2026-10-22). As a
     LANGUAGE sql SECURITY DEFINER function this query was planned with the
     window as an unknown parameter, priced at a million hands, and hash-joined
     every one of the 9.2M rake_attributions rows: 105 s for the 9,000 hands
     of a two-hour window (rake-attribution-drift-audit-hourly, 97 s average).
     Planned with the window's value (force_custom_plan), each hand reads its
     own attributions through idx_rake_attributions_hand_id: about 4 s.
     The query, its rows, columns and rounding are unchanged.

     THE ATTRIBUTIONS ARE READ AS ONE RANGE (2026-11-27). Even planned with
     its value, a day is about 30,000 hands, and one probe of
     idx_rake_attributions_hand_id per hand is one random read per hand (hand
     ids are random uuids): 7.5 s with 23,500 pages from disk, past the
     service role's 8 s. The attributions written from a day before the
     window on are now one range of idx_rake_attributions_created_cover,
     grouped by hand, and a hand that range holds nothing for is still summed
     by hand id with no time window at all, so a late or back-dated
     attribution still belongs to its hand. On production every attribution
     carries its rake row's created_at exactly (29,880 hands checked, lead and
     lag both 0), so no hand has rows on both sides of the range start.
     rake_records holds one row per hand (uq_rake_records_hand_id), so one row
     per hand is exactly the old GROUP BY. Same rows, columns and rounding. */
  RETURN QUERY
  WITH r AS MATERIALIZED (
    SELECT rr.hand_id, rr.rake_amount
      FROM public.rake_records rr
     WHERE rr.rake_method = 'WEIGHTED_CONTRIBUTED'
       AND rr.hand_id IS NOT NULL
       AND rr.rake_amount > 0
       AND rr.player_contributions IS NOT NULL
       AND rr.created_at > v_since
  ), ra_window AS MATERIALIZED (
    SELECT ra.hand_id, sum(ra.weighted_rake_credit) AS credit
      FROM public.rake_attributions ra
     WHERE ra.created_at >= v_since - interval '1 day'
       AND ra.hand_id IN (SELECT r.hand_id FROM r)
     GROUP BY ra.hand_id
  ), j AS MATERIALIZED (
    SELECT r.hand_id,
           r.rake_amount,
           CASE WHEN w.hand_id IS NOT NULL THEN COALESCE(w.credit, 0)
                ELSE COALESCE((SELECT sum(a.weighted_rake_credit)
                                 FROM public.rake_attributions a
                                WHERE a.hand_id = r.hand_id), 0) END AS allocated
      FROM r
      LEFT JOIN ra_window w ON w.hand_id = r.hand_id
  )
  SELECT j.hand_id,
         j.rake_amount,
         j.allocated,
         round(j.rake_amount - j.allocated, 2) AS difference
    FROM j
   WHERE round(j.rake_amount - j.allocated, 2) <> 0;
END
$function$
