CREATE OR REPLACE FUNCTION public.fn_effective_bbj_drop(p_bb numeric, p_players_dealt integer, p_saw_flop boolean, p_club_id uuid, p_table_id uuid DEFAULT NULL::uuid, p_variant text DEFAULT 'nlh'::text, p_sb numeric DEFAULT NULL::numeric, p_pot numeric DEFAULT NULL::numeric, p_rake numeric DEFAULT NULL::numeric)
 RETURNS numeric
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $function$
DECLARE
  r         public.ca_rake_rules%ROWTYPE;
  v_fee_bb  numeric;
  v_fee     numeric;
  v_tblpct  numeric := 100;
  v_over    numeric;
BEGIN
  SELECT * INTO r FROM public.ca_rake_rules WHERE id = 1;

  IF lower(COALESCE(p_variant, 'nlh')) = ANY (r.bbj_ineligible_variants) THEN RETURN 0; END IF;
  IF NOT COALESCE(p_saw_flop, false) THEN RETURN 0; END IF;
  IF COALESCE(p_players_dealt, 0) < r.bbj_min_players_dealt THEN RETURN 0; END IF;

  -- Club-level BBJ switch (single source of truth, 20261229034500):
  -- delegates to fn_club_bbj_switch_allows_drop(p_club_id), shared with
  -- fn_rake_law_violations and fn_ca_remeasure_entity.
  IF NOT public.fn_club_bbj_switch_allows_drop(p_club_id) THEN RETURN 0; END IF;

  IF p_table_id IS NOT NULL THEN
    SELECT COALESCE(t.bbj_percent, 100) INTO v_tblpct FROM public.tables t WHERE t.id = p_table_id;
    IF NOT COALESCE(v_tblpct, 100) > 0 THEN RETURN 0; END IF;
  END IF;

  SELECT p.bbj_fee_bb INTO v_fee_bb FROM public.fn_rake_stake_price(p_bb, p_sb) p;
  IF v_fee_bb IS NULL THEN
    SELECT t.bbj_fee_bb INTO v_fee_bb FROM public.fn_rake_tier_price(p_bb) t;
  END IF;
  v_fee := round(p_bb * COALESCE(v_fee_bb, 0), 2);

  IF p_pot IS NOT NULL AND p_rake IS NOT NULL AND p_rake + v_fee > p_pot THEN
    v_over := round(p_rake + v_fee - p_pot, 2);
    v_fee := CASE WHEN v_over <= v_fee THEN round(v_fee - v_over, 2) ELSE 0 END;
  END IF;
  RETURN v_fee;
END;
$function$
