-- One JSON row describing how the engine under test played the event.
-- The delay is production's own ruler (fn_ca_hand_gap_unintended_delay, the one
-- behind ca_hand_gap_watch_history), read for tournament hands. It grades by the
-- shape of the finished hand; typical and p95 are the shapes' own figures
-- weighted by their hands.
WITH graded AS (
  SELECT hands, unintended_p50_ms, unintended_p95_ms, unintended_max_ms, over_budget
    FROM public.fn_ca_hand_gap_unintended_delay(now(), 15)
   WHERE kind = 'tournament' AND graded
), event AS (
  SELECT *, addon_period_ends_at IS NOT NULL AND addon_period_ends_at < now() AS break_over
    FROM public.tournaments WHERE id = :tournament
), break AS (
  -- The Horses the break had to serve: alive when it opened. A Horse knocked
  -- out before it, or one without a chair, is not offered an add-on.
  SELECT count(*) AS eligible, count(*) FILTER (WHERE p.add_on) AS taken
    FROM public.tournament_players p, event e
   WHERE p.tournament_id = e.id AND e.break_over
     AND (p.eliminated_at IS NULL OR p.eliminated_at > e.addon_period_started_at)
     AND (p.add_on OR p.chips > 0)
), bought AS (
  SELECT extract(epoch FROM max(w.created_at) - min(e.addon_period_started_at)) AS seconds
    FROM public.wallet_transactions w, event e
   WHERE w.category = 'addon' AND e.break_over AND w.created_at >= e.addon_period_started_at
)
SELECT json_build_object(
  'status', (SELECT status FROM event),
  'players', (SELECT count(*) FROM public.tournament_players WHERE tournament_id = :tournament),
  'tables', (SELECT count(DISTINCT table_id) FROM public.hand_history WHERE tournament_id = :tournament),
  'handsGraded', (SELECT coalesce(sum(hands), 0) FROM graded),
  'typicalDelayMs', (SELECT round(sum(hands * unintended_p50_ms) / nullif(sum(hands), 0)) FROM graded),
  'p95DelayMs', (SELECT round(sum(hands * unintended_p95_ms) / nullif(sum(hands), 0)) FROM graded),
  'worstDelayMs', (SELECT max(unintended_max_ms) FROM graded),
  'lateHands', (SELECT coalesce(sum(over_budget), 0) FROM graded),
  'breakOver', (SELECT break_over FROM event),
  'addOnEligible', (SELECT eligible FROM break),
  'addOnTaken', (SELECT taken FROM break),
  'addOnUnserved', (SELECT eligible - taken FROM break),
  'addOnSeconds', (SELECT round(seconds::numeric, 1) FROM bought));
