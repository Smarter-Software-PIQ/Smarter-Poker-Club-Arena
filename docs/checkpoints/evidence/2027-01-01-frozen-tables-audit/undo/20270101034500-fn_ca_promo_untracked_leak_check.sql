CREATE OR REPLACE FUNCTION public.fn_ca_promo_untracked_leak_check(p_since timestamp with time zone DEFAULT (clock_timestamp() - '24:00:00'::interval))
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  -- PROMO_HARDENING_20261221 / KINGS_CLUB_RAKEBACK_HARDENING_20261228
  c_kings_club_id constant uuid := 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4'::uuid;
  c_kingfish_id   constant uuid := '47965354-0e56-43ef-931c-ddaab82af765'::uuid;
  v_since         timestamptz := COALESCE(p_since, clock_timestamp() - interval '24 hours');
  v_leaks         jsonb := '[]'::jsonb;
  v_leak_count    integer := 0;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'service_role_required' USING ERRCODE = '42501';
  END IF;

  WITH candidate_credits AS (
    SELECT l.id AS ledger_id,
           l.created_at,
           l.club_id,
           l.to_entity_id AS user_id,
           l.from_type,
           l.category,
           l.amount,
           CASE
             WHEN l.from_type = 'leaderboard_round' AND l.category = 'leaderboard_payout' THEN 'leaderboard_payout'
             WHEN l.from_type = 'prize_liability' AND l.category IN ('tournament_prize', 'bounty')
                  AND public.fn_ca_promo_is_freeroll_tournament(COALESCE(l.from_entity_id, l.tournament_id))
               THEN 'freeroll_winnings'
             WHEN l.from_type = 'promo_wallet'
                  OR (l.from_type = 'union_wallet' AND l.from_label = 'union_wallets.promo_wallet')
               THEN 'direct_promo_wallet'
             WHEN l.club_id = c_kings_club_id
                  AND l.category = 'rakeback'
                  AND l.created_at >= '2026-12-28 08:40:00+00'::timestamptz
                  AND (l.from_type = 'club_treasury'
                       OR (l.from_type = 'agent_wallet' AND l.from_entity_id = c_kingfish_id))
                  AND NOT EXISTS (
                    SELECT 1 FROM public.profiles p
                     WHERE p.id = l.to_entity_id
                       AND COALESCE((to_jsonb(p) ->> 'is_horse')::boolean, false) = true
                  )
                  AND NOT EXISTS (
                    SELECT 1 FROM public.agents a
                     WHERE a.club_id = c_kings_club_id AND a.user_id = l.to_entity_id AND a.status = 'active'
                  )
                  AND NOT EXISTS (
                    SELECT 1 FROM public.club_members m
                     WHERE m.club_id = c_kings_club_id AND m.user_id = l.to_entity_id
                       AND m.role IN ('owner', 'co_owner', 'super_agent', 'agent', 'sub_agent')
                  )
               THEN 'kings_club_weekly_rakeback'
             WHEN l.club_id = c_kings_club_id
                  AND l.from_type = 'club_treasury'
                  AND l.category = 'treasury_transfer'
                  AND l.created_at >= '2026-12-28 15:00:00+00'::timestamptz
                  AND COALESCE(l.metadata ->> 'kind', '') IN (
                        'club_referral_downline_rakeback',
                        'club_referral_rake_manual_claim',
                        'club_referral_rake_monday_auto',
                        'club_referral_rake_claim'
                      )
                  AND NOT EXISTS (
                    SELECT 1 FROM public.profiles p
                     WHERE p.id = l.to_entity_id
                       AND COALESCE((to_jsonb(p) ->> 'is_horse')::boolean, false) = true
                  )
                  AND NOT EXISTS (
                    SELECT 1 FROM public.agents a
                     WHERE a.club_id = c_kings_club_id AND a.user_id = l.to_entity_id AND a.status = 'active'
                  )
                  AND NOT EXISTS (
                    SELECT 1 FROM public.club_members m
                     WHERE m.club_id = c_kings_club_id AND m.user_id = l.to_entity_id
                       AND m.role IN ('owner', 'co_owner', 'super_agent', 'agent', 'sub_agent')
                  )
               THEN 'kings_club_referral_rakeback'
             ELSE NULL
           END AS leak_source
      FROM public.chip_ledger l
     WHERE l.created_at >= v_since
       AND l.to_type = 'player_wallet'
       AND l.amount > 0
       AND COALESCE(l.status, 'posted') = 'posted'
       AND l.category NOT IN ('settlement', 'reversal', 'refund', 'tournament_refund', 'correction', 'adjustment')
  ),
  untracked AS (
    SELECT c.ledger_id, c.created_at, c.club_id, c.user_id, c.from_type, c.category, c.amount, c.leak_source
      FROM candidate_credits c
     WHERE c.leak_source IS NOT NULL
       AND NOT EXISTS (
         SELECT 1 FROM public.ca_promo_play_through_grants g WHERE g.source_ledger_id = c.ledger_id
       )
       AND NOT EXISTS (
         SELECT 1 FROM public.ca_promo_daily_prizes d WHERE d.ledger_id = c.ledger_id
       )
       AND NOT EXISTS (
         SELECT 1 FROM public.ca_promo_freeroll_payout_receipts r WHERE r.ledger_id = c.ledger_id
       )
       AND NOT (
         c.category IN ('wheel_prize', 'plinko_prize', 'crash_prize', 'mines_prize', 'crossing_prize')
         AND public.fn_ca_promo_prize_was_bought(c.ledger_id)
       )
       AND NOT (
         c.leak_source = 'freeroll_winnings'
         AND (
           COALESCE((SELECT r.principal FROM public.ca_promo_event_realization_receipts r WHERE r.ledger_id = c.ledger_id), 0)
           + COALESCE((SELECT w.returned FROM public.ca_promo_profit_event_winnings_receipts w WHERE w.ledger_id = c.ledger_id), 0)
           + COALESCE((SELECT i.principal FROM public.ca_promo_integrity_event_receipts i WHERE i.ledger_id = c.ledger_id), 0)
           - COALESCE((SELECT sum(o.amount) FROM public.ca_promo_profit_event_integrity_overlap_returns o WHERE o.ledger_id = c.ledger_id), 0)
         ) >= c.amount
       )
     ORDER BY c.created_at DESC, c.ledger_id DESC
     LIMIT 50
  )
  SELECT count(*)::integer,
         COALESCE(jsonb_agg(to_jsonb(u)), '[]'::jsonb)
    INTO v_leak_count, v_leaks
    FROM untracked u;

  RETURN jsonb_build_object(
    'ok', (v_leak_count = 0),
    'since', v_since,
    'leak_count', v_leak_count,
    'leaks', v_leaks
  );
END;
$function$;
