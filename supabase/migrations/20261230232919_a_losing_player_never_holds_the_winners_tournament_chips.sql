-- The check adds up the chips of a finished spin or sit and go. When a player who
-- lost still holds chips the winner should have, the total is right and nothing
-- was said, though the winner is decided by those chips. The rule was
-- read against all 320,233 games finished in the 75 days to 2026-12-30: none differs.
-- @replaces-md5: public.fn_spin_chip_conservation_check(integer)=1ffa6a86ef038d9103a4035c02e2e3cc
-- @live-proof: position('chips_with_a_loser' in pg_get_functiondef('public.fn_spin_chip_conservation_check(integer)'::regprocedure)) > 0
BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='8s';
CREATE OR REPLACE FUNCTION public.fn_spin_chip_conservation_check(p_since_hours integer DEFAULT 6)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_hours     integer := GREATEST(COALESCE(p_since_hours, 6), 1);
  v_since     timestamptz := now() - make_interval(hours => v_hours);
  v_checked   integer := 0;
  v_minted    integer := 0;
  v_destroy   integer := 0;
  v_minted_c  numeric := 0;
  v_destroy_c numeric := 0;
  v_worst     numeric := 0;
  v_worst_id  uuid;
  v_ids       uuid[];
  v_lost_write integer := 0;
  v_in_play    integer := 0;
  v_unclear    integer := 0;
  v_misplaced  integer := 0;
  v_misplaced_ids uuid[];
  v_verdict   text := 'pass';
  v_severity  text;
  v_message   text;
  v_context   jsonb;
  v_alerts    integer := 0;
BEGIN
  -- Lane F (2026-09-02): expected = every chip the game issued. Each entrant
  -- was issued starting_chips; each rebuy / re-entry issued
  -- COALESCE(rebuy_chips, starting_chips) and each add-on
  -- COALESCE(addon_chips, starting_chips) - the exact grants
  -- process_tournament_rebuy makes. Rebuy/add-on games used to be excluded.
  WITH g AS (
    SELECT t.id,
           (SELECT count(*) * t.starting_chips
                   + COALESCE(sum(GREATEST(COALESCE(tp.rebuys, 0), 0)), 0)
                     * COALESCE(NULLIF(t.rebuy_chips, 0), t.starting_chips)
                   + (count(*) FILTER (WHERE COALESCE(tp.add_on, false)))
                     * COALESCE(NULLIF(t.addon_chips, 0), t.starting_chips)
              FROM public.tournament_players tp
             WHERE tp.tournament_id = t.id) AS expected,
           (SELECT COALESCE(sum(tp.chips), 0) FROM public.tournament_players tp
             WHERE tp.tournament_id = t.id) AS actual
      FROM public.tournaments t
     WHERE t.status = 'COMPLETED'
       AND t.variant IN ('spin', 'sng')
       AND COALESCE(t.starting_chips, 0) > 0
       AND t.ended_at >= v_since
  ), d AS (
    SELECT id, actual - expected AS delta FROM g
  )
  SELECT count(*),
         count(*) FILTER (WHERE delta > 0),
         count(*) FILTER (WHERE delta < 0),
         COALESCE(sum(delta) FILTER (WHERE delta > 0), 0),
         COALESCE(sum(-delta) FILTER (WHERE delta < 0), 0),
         COALESCE(max(abs(delta)), 0),
         COALESCE((array_agg(id ORDER BY abs(delta) DESC) FILTER (WHERE delta <> 0))[1:20],
                  ARRAY[]::uuid[])
    INTO v_checked, v_minted, v_destroy, v_minted_c, v_destroy_c, v_worst, v_ids
    FROM d;

  v_worst_id := v_ids[1];

  IF array_length(v_ids, 1) > 0 THEN
    WITH s AS (
      SELECT t.id,
             (SELECT count(*) * t.starting_chips
                     + COALESCE(sum(GREATEST(COALESCE(tp.rebuys, 0), 0)), 0)
                       * COALESCE(NULLIF(t.rebuy_chips, 0), t.starting_chips)
                     + (count(*) FILTER (WHERE COALESCE(tp.add_on, false)))
                       * COALESCE(NULLIF(t.addon_chips, 0), t.starting_chips)
                FROM public.tournament_players tp
               WHERE tp.tournament_id = t.id) AS expected,
             (SELECT COALESCE(sum(tp.chips), 0) FROM public.tournament_players tp
               WHERE tp.tournament_id = t.id) AS actual,
             (SELECT COALESCE(sum((p->>'stack')::numeric), 0)
                FROM public.hand_history h,
                     LATERAL jsonb_array_elements(h.players) p
               WHERE h.id = (SELECT h2.id FROM public.hand_history h2
                              WHERE h2.tournament_id = t.id
                              ORDER BY h2.hand_number DESC LIMIT 1)) AS last_hand
        FROM public.tournaments t
       WHERE t.id = ANY(v_ids)
    )
    SELECT count(*) FILTER (WHERE last_hand = expected AND last_hand <> actual),
           count(*) FILTER (WHERE last_hand = actual AND last_hand <> expected),
           count(*) FILTER (WHERE last_hand NOT IN (expected, actual))
      INTO v_lost_write, v_in_play, v_unclear
      FROM s;
  END IF;

  IF v_minted > 0 OR v_destroy > 0 THEN
    v_verdict  := CASE WHEN v_destroy > 0 THEN 'chips_destroyed' ELSE 'chips_minted' END;
    v_severity := 'critical';
    v_message  := format(
      'Chip conservation broken on %s of %s completed spin/sng game(s) in the '
      'last %sh: %s minted %s chips, %s destroyed %s chips. Worst single game '
      'off by %s. Of the %s sampled: %s lost the final write (the engine ended '
      'on the right total, the record did not), %s had chips move in play (the '
      'engine believed the wrong total too - the serious kind, see issue 2406), '
      '%s unclear. The prize does not depend on the chip count, but the WINNER '
      'does.',
      v_minted + v_destroy, v_checked, v_hours,
      v_minted, round(v_minted_c, 0), v_destroy, round(v_destroy_c, 0),
      round(v_worst, 0),
      COALESCE(array_length(v_ids, 1), 0), v_lost_write, v_in_play, v_unclear);
  END IF;

  /* WHO HOLDS THEM, NOT ONLY HOW MANY (2026-12-30). A game is over when one
     player has every chip. A deal may end one early, so those are left out, and
     a satellite stops when its last seat is won, so each seat winner keeps
     chips (47 such games in the 75 days to 2026-12-30). */
  SELECT count(*), COALESCE((array_agg(g.id ORDER BY g.ended_at DESC))[1:20], ARRAY[]::uuid[])
    INTO v_misplaced, v_misplaced_ids
    FROM public.tournaments g
   WHERE g.status = 'COMPLETED' AND g.variant IN ('spin', 'sng')
     AND COALESCE(g.starting_chips, 0) > 0 AND g.ended_at >= v_since
     AND EXISTS (SELECT 1 FROM public.tournament_players tp
                  WHERE tp.tournament_id = g.id AND tp.position IS DISTINCT FROM 1
                    AND COALESCE(tp.chips, 0) <> 0
                    AND NOT EXISTS (SELECT 1 FROM public.tournament_payouts w
                                     WHERE w.tournament_id = g.id AND w.user_id = tp.user_id
                                       AND w.source IN ('satellite_seat', 'satellite_ticket')))
     AND NOT EXISTS (SELECT 1 FROM public.tournament_payouts p
                      WHERE p.tournament_id = g.id AND p.source = 'final_table_deal');
  IF v_misplaced > 0 AND v_severity IS NULL THEN
    v_verdict  := 'chips_with_a_loser';
    v_severity := 'critical';
    v_message  := format(
      '%s of %s completed spin/sng game(s) in the last %sh ended with chips held by a player who did not win. '
      'The totals balance, so the chips or the finishing places belong to the wrong player.',
      v_misplaced, v_checked, v_hours);
  END IF;

  v_context := jsonb_build_object(
    'misplaced_games', v_misplaced,
    'misplaced_sample', to_jsonb(v_misplaced_ids),
    'window_hours',    v_hours,
    'variants',        jsonb_build_array('spin', 'sng'),
    'games_checked',   v_checked,
    'minted_games',    v_minted,
    'minted_chips',    round(v_minted_c, 2),
    'destroyed_games', v_destroy,
    'destroyed_chips', round(v_destroy_c, 2),
    'worst_abs_delta', round(v_worst, 2),
    'worst_game',      v_worst_id,
    'sample_games',    to_jsonb(v_ids),
    'sample_size',     COALESCE(array_length(v_ids, 1), 0),
    'lost_final_write', v_lost_write,
    'chips_moved_in_play', v_in_play,
    'classification_unclear', v_unclear,
    'verdict',         v_verdict,
    'detail',          'every completed spin/sng game in the window; rebuy/re-entry/'
                       'add-on grants are counted into the expected total (rebuys x '
                       'rebuy_chips, add_on x addon_chips, each defaulting to '
                       'starting_chips) rather than excluding the game; the '
                       'classification compares each sampled game against the stack '
                       'sum in its own last hand; no money was moved by this check');

  IF v_severity IS NOT NULL THEN
    INSERT INTO public.financial_alerts (severity, source, message, context)
    SELECT v_severity, 'fn_spin_chip_conservation_check', v_message, v_context
     WHERE NOT EXISTS (
       SELECT 1 FROM public.financial_alerts fa
        WHERE fa.source = 'fn_spin_chip_conservation_check'
          AND fa.resolved IS NOT TRUE
          AND fa.context->>'verdict' = v_verdict);
    IF FOUND THEN v_alerts := 1; END IF;
  END IF;

  RETURN v_context || jsonb_build_object('ok', true, 'alerts_raised', v_alerts);
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_spin_chip_conservation_check(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_spin_chip_conservation_check(integer) TO service_role;
-- @probe-for: public.fn_spin_chip_conservation_check
DO $probe$
BEGIN
  PERFORM public.fn_spin_chip_conservation_check(1);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
COMMIT;
