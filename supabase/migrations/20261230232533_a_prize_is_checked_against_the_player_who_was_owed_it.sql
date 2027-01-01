-- Once an event's whole prize pool had left, the check only counted a place that
-- was paid nothing and raised no alert, so a prize sent to the wrong player passed.
-- It also never compared a player's credits with the prize recorded for them, so a
-- prize paid twice or a cent out passed too. In the 14 days to 2026-12-30 none of
-- 10,707 paid places received nothing, and every credit equalled its recorded prize.
-- @replaces-md5: public.fn_payout_guarantee_check(integer)=a095d9b3d4656db23aed959fd2403121
-- @live-proof: position('prize_not_as_recorded' in pg_get_functiondef('public.fn_payout_guarantee_check(integer)'::regprocedure)) > 0
BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='8s';
CREATE OR REPLACE FUNCTION public.fn_payout_guarantee_check(p_since_days integer DEFAULT 7)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_days     integer := LEAST(GREATEST(COALESCE(p_since_days, 7), 1), 400);
  v_since    timestamptz;
  v_vacant   integer := 0;
  v_vac_chips numeric := 0;
  v_short    integer := 0;
  v_short_chips numeric := 0;
  v_gap      integer := 0;
  v_gap_chips numeric := 0;
  v_bounty   integer := 0;
  v_bounty_chips numeric := 0;
  v_alerts   integer := 0;
  v_cleared  integer := 0;
  v_labelled integer := 0;
  v_misplaced integer := 0;
  v_misplaced_chips numeric := 0;
  v_row      record;
BEGIN
  v_since := now() - make_interval(days => v_days);

  /* ── CLEAR WHAT IS NO LONGER TRUE (2026-09-07) ─────────────────────────────
     This check could raise an earner_not_paid alert and never close one. Two
     of the six open on 2026-09-07 had been paid IN FULL at 04:10, hours after
     the alert, and the row still read critical. An alarm that cannot clear is
     an alarm that gets skimmed, and the one real case in that list - a player
     4.80 short - had been sitting in it for a day.
     An alert clears when either half of its claim stops holding: the player
     has since been credited to within five cents of the place, or the event's
     prize pool has left the escrow to the last chip, in which case there is
     nothing left to pay them with and this is not the alert for it. */
  WITH open_alerts AS (
    SELECT fa.id,
           (fa.context->>'tournament_id')::uuid AS tid,
           (fa.context->>'user_id')::uuid       AS uid,
           (fa.context->>'place_worth')::numeric AS place_worth
      FROM public.financial_alerts fa
     WHERE fa.source = 'fn_payout_guarantee_check'
       AND fa.resolved IS NOT TRUE
       AND fa.context->>'kind' = 'earner_not_paid'
       AND fa.context ? 'tournament_id'
       AND fa.context ? 'user_id'
  ), judged AS (
    SELECT a.id,
           COALESCE((SELECT sum(w.amount) FROM public.wallet_transactions w
                      WHERE w.related_entity_id = a.tid AND w.user_id = a.uid
                        AND w.type = 'credit' AND w.category IN ('prize','bounty')), 0)
           -- A DIAMOND PLACE IS PAID FROM THE DIAMOND BOOK (2026-10-09). A
           -- platform Diamond event never writes wallet_transactions: its
           -- prizes and bounties are poker_diamond_tournament_ledger legs. All
           -- 97 open earner_not_paid alerts on 2026-10-09 were Diamond places
           -- paid in full (72) or a whole-Diamond rounding of a pool paid out
           -- to the last Diamond (25).
           + COALESCE((SELECT sum(l.amount) FROM public.poker_diamond_tournament_ledger l
                        WHERE l.tournament_id = a.tid AND l.user_id = a.uid
                          AND l.kind IN ('prize','bounty')), 0) AS credited,
           a.place_worth,
           COALESCE(t.prize_pool, 0) AS pool,
           COALESCE((SELECT sum(w.amount) FROM public.wallet_transactions w
                      WHERE w.related_entity_id = a.tid
                        AND w.type = 'credit' AND w.category = 'prize'), 0)
           + COALESCE((SELECT sum(l.amount) FROM public.poker_diamond_tournament_ledger l
                        WHERE l.tournament_id = a.tid AND l.kind = 'prize'), 0) AS pool_paid
      FROM open_alerts a
      LEFT JOIN public.tournaments t ON t.id = a.tid
  )
  UPDATE public.financial_alerts fa
     SET resolved = true,
         resolved_at = now(),
         resolution = CASE
           WHEN j.credited + 0.05 >= j.place_worth
             THEN format('Cleared by fn_payout_guarantee_check: the player has since been credited %s against a place worth %s.',
                         round(j.credited, 2), round(j.place_worth, 2))
           ELSE format('Cleared by fn_payout_guarantee_check: the event''s prize pool of %s has been distributed in full (%s paid), so there is nothing left to pay this place with. A place that received less than the flat structure share of a fully distributed pool is a labelling, deal or obligation question, not an unpaid player.',
                         round(j.pool, 2), round(j.pool_paid, 2))
         END
    FROM judged j
   WHERE fa.id = j.id
     AND (j.credited + 0.05 >= j.place_worth
          OR (j.pool > 0 AND j.pool_paid + 0.01 >= j.pool));
  GET DIAGNOSTICS v_cleared = ROW_COUNT;

  FOR v_row IN
    WITH ev AS (
      SELECT t.id, t.name, t.club_id, t.tournament_type, t.ended_at,
             COALESCE(t.prize_pool, 0) AS pool,
             (SELECT count(*) FROM public.tournament_players tp
               WHERE tp.tournament_id = t.id) AS entrants,
             t.payout_structure
        FROM public.tournaments t
       WHERE t.status = 'COMPLETED'
         AND t.ended_at >= v_since
         AND COALESCE(t.prize_pool, 0) > 0
         AND COALESCE(t.satellite_seats, 0) = 0
         AND COALESCE(t.variant, '') <> 'satellite'
    ), places AS (
      SELECT ev.*, (elem->>'place')::int AS place, (elem->>'percentage')::numeric AS pct
        FROM ev
        CROSS JOIN LATERAL jsonb_array_elements(
          CASE WHEN jsonb_typeof(ev.payout_structure::jsonb) = 'array'
               THEN ev.payout_structure::jsonb ELSE '[]'::jsonb END) elem
    )
    SELECT p.id, p.name, p.club_id, p.tournament_type, p.ended_at, p.pool, p.entrants,
           array_agg(p.place ORDER BY p.place) AS vacant_places,
           round(sum(p.pool * p.pct / 100), 2) AS chips
      FROM places p
     WHERE p.place <= p.entrants
       AND NOT EXISTS (SELECT 1 FROM public.tournament_players tp
                        WHERE tp.tournament_id = p.id AND tp.position = p.place)
     GROUP BY p.id, p.name, p.club_id, p.tournament_type, p.ended_at, p.pool, p.entrants
  LOOP
    v_vacant := v_vacant + 1;
    v_vac_chips := v_vac_chips + COALESCE(v_row.chips, 0);
    INSERT INTO public.financial_alerts (severity, source, message, context)
    SELECT 'critical', 'fn_payout_guarantee_check',
           format('%s ranked a %s-player field but left paid place(s) %s with nobody in them, so %s chips were paid to no one',
                  COALESCE(v_row.name, v_row.id::text), v_row.entrants,
                  array_to_string(v_row.vacant_places, ', '), v_row.chips),
           jsonb_build_object('kind','vacant_paid_place','tournament_id',v_row.id,
             'club_id',v_row.club_id,'tournament_type',v_row.tournament_type,
             'entrants',v_row.entrants,'prize_pool',v_row.pool,
             'vacant_places',to_jsonb(v_row.vacant_places),'chips',v_row.chips,
             'ended_at',v_row.ended_at,
             'detail','whoever finished in those places was mislabelled; no money was moved by this check')
     WHERE NOT EXISTS (SELECT 1 FROM public.financial_alerts fa
                        WHERE fa.source = 'fn_payout_guarantee_check'
                          AND fa.resolved IS NOT TRUE
                          AND fa.context->>'kind' = 'vacant_paid_place'
                          AND fa.context->>'tournament_id' = v_row.id::text);
    IF FOUND THEN v_alerts := v_alerts + 1; END IF;
  END LOOP;

  FOR v_row IN
    WITH ev AS (
      SELECT t.id, t.name, t.club_id, t.tournament_type, t.ended_at,
             COALESCE(t.prize_pool, 0) AS pool, t.payout_structure,
             /* WHAT LEFT THE ESCROW. The discriminator between "a player is
                short and the money is still here" and "the pool is gone and
                this place got less than the flat share". Only the first is an
                unpaid player. */
             COALESCE((SELECT sum(w.amount) FROM public.wallet_transactions w
                        WHERE w.related_entity_id = t.id
                          AND w.type = 'credit' AND w.category = 'prize'), 0)
             -- A DIAMOND PLACE IS PAID FROM THE DIAMOND BOOK (2026-10-09).
             + COALESCE((SELECT sum(l.amount) FROM public.poker_diamond_tournament_ledger l
                          WHERE l.tournament_id = t.id AND l.kind = 'prize'), 0) AS pool_paid
        FROM public.tournaments t
       WHERE t.status = 'COMPLETED'
         AND t.ended_at >= v_since
         AND COALESCE(t.prize_pool, 0) > 0
         AND COALESCE(t.satellite_seats, 0) = 0
         AND COALESCE(t.variant, '') <> 'satellite'
    ), owed AS (
      SELECT ev.id, ev.name, ev.club_id, ev.tournament_type, ev.ended_at,
             ev.pool, ev.pool_paid,
             tp.user_id, tp.position,
             round(ev.pool * (elem->>'percentage')::numeric / 100, 2) AS place_worth
        FROM ev
        CROSS JOIN LATERAL jsonb_array_elements(
          CASE WHEN jsonb_typeof(ev.payout_structure::jsonb) = 'array'
               THEN ev.payout_structure::jsonb ELSE '[]'::jsonb END) elem
        JOIN public.tournament_players tp
          ON tp.tournament_id = ev.id AND tp.position = (elem->>'place')::int
    )
    SELECT o.*,
           COALESCE((SELECT sum(w.amount) FROM public.wallet_transactions w
                      WHERE w.related_entity_id = o.id AND w.user_id = o.user_id
                        AND w.type = 'credit'
                        AND w.category IN ('prize','bounty')), 0)
           + COALESCE((SELECT sum(l.amount) FROM public.poker_diamond_tournament_ledger l
                        WHERE l.tournament_id = o.id AND l.user_id = o.user_id
                          AND l.kind IN ('prize','bounty')), 0) AS credited,
           (o.pool_paid + 0.01 >= o.pool) AS pool_distributed
      FROM owed o
     /* FIVE CENTS, NOT ONE (2026-09-01). place_worth here is the flat
        pool * percentage. The engine allocates in whole cents and gives the
        last paid place the remainder, so a place can legitimately land a cent
        or two either side of the flat figure. */
     WHERE COALESCE((SELECT sum(w.amount) FROM public.wallet_transactions w
                      WHERE w.related_entity_id = o.id AND w.user_id = o.user_id
                        AND w.type = 'credit'
                        AND w.category IN ('prize','bounty')), 0)
          + COALESCE((SELECT sum(l.amount) FROM public.poker_diamond_tournament_ledger l
                       WHERE l.tournament_id = o.id AND l.user_id = o.user_id
                         AND l.kind IN ('prize','bounty')), 0) + 0.05 < o.place_worth
  LOOP
    /* THE POOL TEST (2026-09-07). Five of the six alerts open when this was
       written named events whose pool had already left the escrow to the last
       chip - two paid in full hours after the alert, one settled by a
       final_table_deal that replaced the structure, two off by 0.07 and 0.06
       on pools of 14,850 and 1,350. Counted, not alarmed: nothing can be paid
       out of a pool that is gone, and the reconciler reading this as an unpaid
       player tried to top one of them up by 23.75 - a real double payment,
       stopped only by the empty escrow it would have come from. */
    IF v_row.pool_distributed THEN
      v_labelled := v_labelled + 1;
      CONTINUE;
    END IF;

    v_short := v_short + 1;
    v_short_chips := v_short_chips + (v_row.place_worth - v_row.credited);
    INSERT INTO public.financial_alerts (severity, source, message, context)
    SELECT 'critical', 'fn_payout_guarantee_check',
           format('%s: the player who finished %s is owed %s and their wallet received %s',
                  COALESCE(v_row.name, v_row.id::text), v_row.position,
                  v_row.place_worth, v_row.credited),
           jsonb_build_object('kind','earner_not_paid','tournament_id',v_row.id,
             'club_id',v_row.club_id,'tournament_type',v_row.tournament_type,
             'user_id',v_row.user_id,'position',v_row.position,
             'place_worth',v_row.place_worth,'credited',v_row.credited,
             'short',round(v_row.place_worth - v_row.credited, 2),
             'prize_pool',v_row.pool,'pool_paid',v_row.pool_paid,
             'ended_at',v_row.ended_at,
             'detail','the prize pool has NOT been fully distributed, so these chips are still in the escrow and this player can be paid. No money was moved by this check')
     WHERE NOT EXISTS (SELECT 1 FROM public.financial_alerts fa
                        WHERE fa.source = 'fn_payout_guarantee_check'
                          AND fa.resolved IS NOT TRUE
                          AND fa.context->>'kind' = 'earner_not_paid'
                          AND fa.context->>'tournament_id' = v_row.id::text
                          AND fa.context->>'user_id' = v_row.user_id::text);
    IF FOUND THEN v_alerts := v_alerts + 1; END IF;
  END LOOP;

  /* THE RIGHT PLAYER AND THE RIGHT PRIZE (2026-12-30). Two readings of each
     finished event that is not a satellite: what every player was credited
     against the prize recorded for them, to the cent, and a paying place that
     was credited nothing at all, whether or not the pool has left. */
  FOR v_row IN
    WITH ev AS (
      SELECT t.id, t.name, t.club_id, t.ended_at, COALESCE(t.prize_pool, 0) AS pool, t.payout_structure
        FROM public.tournaments t
       WHERE t.status = 'COMPLETED' AND t.ended_at >= v_since
         AND COALESCE(t.prize_pool, 0) > 0
         AND COALESCE(t.satellite_seats, 0) = 0
         AND COALESCE(t.variant, '') <> 'satellite'
    ), credits AS (
      SELECT x.tid, x.user_id, sum(x.amount) AS credited FROM (
        SELECT w.related_entity_id AS tid, w.user_id, w.amount
          FROM public.wallet_transactions w JOIN ev ON ev.id = w.related_entity_id
         WHERE w.type = 'credit' AND w.category = 'prize'
        UNION ALL
        SELECT l.tournament_id, l.user_id, l.amount
          FROM public.poker_diamond_tournament_ledger l JOIN ev ON ev.id = l.tournament_id
         WHERE l.kind = 'prize') x
       GROUP BY 1, 2
    ), recorded AS (
      SELECT tp.tournament_id AS tid, tp.user_id, tp.position, COALESCE(tp.prize, 0) AS prize
        FROM public.tournament_players tp JOIN ev ON ev.id = tp.tournament_id
    ), worth AS (
      SELECT ev.id AS tid, (e->>'place')::int AS place,
             round(ev.pool * (e->>'percentage')::numeric / 100, 2) AS amount
        FROM ev CROSS JOIN LATERAL jsonb_array_elements(
          CASE WHEN jsonb_typeof(ev.payout_structure::jsonb) = 'array'
               THEN ev.payout_structure::jsonb ELSE '[]'::jsonb END) e
    ), wrong AS (
      SELECT COALESCE(r.tid, c.tid) AS tid, COALESCE(r.user_id, c.user_id) AS user_id, r.position,
             COALESCE(r.prize, 0) AS prize, COALESCE(c.credited, 0) AS credited,
             COALESCE(w.amount, 0) AS place_worth
        FROM recorded r
        FULL JOIN credits c ON c.tid = r.tid AND c.user_id = r.user_id
        LEFT JOIN worth w ON w.tid = r.tid AND w.place = r.position
       WHERE COALESCE(c.credited, 0) <> COALESCE(r.prize, 0)
          OR (COALESCE(c.credited, 0) = 0 AND COALESCE(w.amount, 0) > 0.05)
    )
    SELECT ev.id, ev.name, ev.club_id, ev.ended_at, count(*) AS players,
           sum(GREATEST(abs(x.credited - x.prize), CASE WHEN x.credited = 0 THEN x.place_worth ELSE 0 END)) AS chips,
           (jsonb_agg(jsonb_build_object('user_id', x.user_id, 'position', x.position, 'recorded', x.prize,
              'credited', x.credited, 'place_worth', x.place_worth)))->0 AS first_player
      FROM wrong x JOIN ev ON ev.id = x.tid
     GROUP BY ev.id, ev.name, ev.club_id, ev.ended_at
  LOOP
    v_misplaced := v_misplaced + 1;
    v_misplaced_chips := v_misplaced_chips + v_row.chips;
    INSERT INTO public.financial_alerts (severity, source, message, context)
    SELECT 'critical', 'fn_payout_guarantee_check',
           format('%s: %s player(s) were credited something other than the prize they finished with, %s chips in all',
                  COALESCE(v_row.name, v_row.id::text), v_row.players, v_row.chips),
           jsonb_build_object('kind','prize_not_as_recorded','tournament_id',v_row.id,'club_id',v_row.club_id,
             'players',v_row.players,'chips',v_row.chips,'first_player',v_row.first_player,
             'ended_at',v_row.ended_at,'detail','no money was moved by this check')
     WHERE NOT EXISTS (SELECT 1 FROM public.financial_alerts fa
                        WHERE fa.source = 'fn_payout_guarantee_check' AND fa.resolved IS NOT TRUE
                          AND fa.context->>'kind' = 'prize_not_as_recorded'
                          AND fa.context->>'tournament_id' = v_row.id::text);
    IF FOUND THEN v_alerts := v_alerts + 1; END IF;
  END LOOP;

  /* THE OTHER POOL (2026-09-01). Everything above reconciles the PRIZE pool,
     and a bounty event funds a SECOND pool out of the same buy-in. */
  FOR v_row IN
    SELECT t.id, t.name, t.club_id, t.ended_at,
           round(COALESCE(t.bounty_pool, 0), 2) AS pool,
           COALESCE((SELECT round(sum(w.amount), 2) FROM public.wallet_transactions w
                      WHERE w.related_entity_id = t.id AND w.type = 'credit'
                        AND w.category = 'bounty'), 0)
           -- DIAMOND PHASE 9: a Diamond bounty is a ledger row, not a wallet row.
           + COALESCE((SELECT sum(l.amount) FROM public.poker_diamond_tournament_ledger l
                        WHERE l.tournament_id = t.id AND l.kind = 'bounty'), 0) AS paid
      FROM public.tournaments t
     WHERE t.status = 'COMPLETED'
       AND t.ended_at >= v_since
       AND COALESCE(t.bounty_pool, 0) > 0
  LOOP
    CONTINUE WHEN v_row.paid + 0.01 >= v_row.pool;
    v_bounty := v_bounty + 1;
    v_bounty_chips := v_bounty_chips + (v_row.pool - v_row.paid);
    INSERT INTO public.financial_alerts (severity, source, message, context)
    SELECT 'critical', 'fn_payout_guarantee_check',
           format('%s funded a %s bounty pool and paid out %s, so %s chips of it reached no player',
                  COALESCE(v_row.name, v_row.id::text), v_row.pool, v_row.paid,
                  round(v_row.pool - v_row.paid, 2)),
           jsonb_build_object('kind','bounty_pool_retained','tournament_id',v_row.id,
             'club_id',v_row.club_id,'bounty_pool',v_row.pool,'paid',v_row.paid,
             'retained',round(v_row.pool - v_row.paid, 2),'ended_at',v_row.ended_at,
             'detail','the residual settles to the champion; fn_backpay_unfinalised_bounty_pools re-drives it. No money was moved by this check')
     WHERE NOT EXISTS (SELECT 1 FROM public.financial_alerts fa
                        WHERE fa.source = 'fn_payout_guarantee_check'
                          AND fa.resolved IS NOT TRUE
                          AND fa.context->>'kind' = 'bounty_pool_retained'
                          AND fa.context->>'tournament_id' = v_row.id::text);
    IF FOUND THEN v_alerts := v_alerts + 1; END IF;
  END LOOP;

  SELECT count(*), COALESCE(round(sum(gap), 2), 0) INTO v_gap, v_gap_chips
    FROM (
      SELECT t.id,
             COALESCE((SELECT sum(w.amount) FROM public.wallet_transactions w
                        WHERE w.related_entity_id = t.id AND w.type='credit'
                          AND w.category='prize'), 0)
           - COALESCE((SELECT sum(p.amount) FROM public.tournament_payouts p
                        WHERE p.tournament_id = t.id
                          AND p.source NOT IN ('bounty','own_bounty','mystery_bounty_residual')), 0)
             AS gap
        FROM public.tournaments t
       WHERE t.status='COMPLETED' AND t.ended_at >= v_since
         AND COALESCE(t.prize_pool,0) > 0
    ) g
   WHERE g.gap > 0.01;

  IF v_gap > 0 THEN
    INSERT INTO public.financial_alerts (severity, source, message, context)
    SELECT 'warning', 'fn_payout_guarantee_check',
           format('%s event(s) in the last %s days paid %s chips of prizes that were never written to tournament_payouts; the reconciler reads that record and will treat those chips as still owed',
                  v_gap, v_days, v_gap_chips),
           jsonb_build_object('kind','paid_but_unrecorded','events',v_gap,
             'chips',v_gap_chips,'since_days',v_days,
             'detail','no player is short; this is what arms a double-pay if the pool is ever funded')
     WHERE NOT EXISTS (SELECT 1 FROM public.financial_alerts fa
                        WHERE fa.source='fn_payout_guarantee_check'
                          AND fa.resolved IS NOT TRUE
                          AND fa.context->>'kind' = 'paid_but_unrecorded'
                          AND fa.created_at > now() - interval '20 hours');
    IF FOUND THEN v_alerts := v_alerts + 1; END IF;
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'since_days', v_days,
    'vacant_paid_place_events', v_vacant,
    'vacant_paid_place_chips', round(v_vac_chips, 2),
    'earners_not_paid', v_short,
    'earners_not_paid_chips', round(v_short_chips, 2),
    -- Counted, never alarmed: a place that received less than the flat
    -- structure share of a pool that is already fully distributed. Measured
    -- 2026-09-07 over 76,760 paid places on fully distributed events: median
    -- difference 0.0000, 1,056 over 0.05, 1,051 of those over 1.00.
    'short_of_structure_but_pool_distributed', v_labelled,
    'alerts_cleared', v_cleared,
    'bounty_pool_retained_events', v_bounty,
    'bounty_pool_retained_chips', round(v_bounty_chips, 2),
    'paid_but_unrecorded_events', v_gap,
    'paid_but_unrecorded_chips', v_gap_chips,
    'prizes_not_as_recorded_events', v_misplaced,
    'prizes_not_as_recorded_chips', round(v_misplaced_chips, 2),
    'alerts_raised', v_alerts);
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_payout_guarantee_check(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_payout_guarantee_check(integer) TO service_role;
-- @probe-for: public.fn_payout_guarantee_check
DO $probe$
BEGIN
  PERFORM public.fn_payout_guarantee_check(1);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
COMMIT;
