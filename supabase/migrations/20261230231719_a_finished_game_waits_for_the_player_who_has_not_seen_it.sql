-- A finished Sit & Go or Spin waits for the player who has not seen it (Dan 2026-12-30).
--
-- The result card lived only in the browser tab that finished the game. A
-- player who closed the app before or while it was up never saw where they
-- finished and was never asked to play again. This keeps one receipt per
-- player, game and step, which answers two questions with the same rows:
--   1. which finish has this player not acknowledged yet (the card comes back);
--   2. how many cards were shown, how many tapped Play Again, and how many of
--      those were seated (the daily digest warns when a step goes dark).
-- Display and counting only: no chips, seats, entries or results are touched.
--
-- @live-proof: to_regclass('smarter_private.result_card_receipts') IS NOT NULL AND (SELECT relrowsecurity FROM pg_class WHERE oid='smarter_private.result_card_receipts'::regclass)
-- @live-proof: has_function_privilege('authenticated','public.ca_result_card_step(uuid,text)','EXECUTE') AND NOT has_function_privilege('anon','public.ca_result_card_step(uuid,text)','EXECUTE')
-- @live-proof: has_function_privilege('authenticated','public.ca_my_unseen_finish()','EXECUTE') AND NOT has_function_privilege('anon','public.ca_my_unseen_finish()','EXECUTE')
-- @live-proof: position('fn_sp_digest_result_cards(p_day)' IN pg_get_functiondef('public.fn_sp_digest_attention(date,jsonb)'::regprocedure)) > 0

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

-- No foreign key to the hot tournament or profile tables: the step door checks
-- the caller's own entry, and a receipt outliving a deleted game harms nothing.
CREATE TABLE smarter_private.result_card_receipts (
  tournament_id uuid NOT NULL,
  user_id uuid NOT NULL,
  step text NOT NULL CHECK (step IN ('shown', 'play_again', 'dismissed')),
  happened_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, tournament_id, step)
);
CREATE INDEX result_card_receipts_day ON smarter_private.result_card_receipts (happened_at, step);
ALTER TABLE smarter_private.result_card_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON smarter_private.result_card_receipts FROM PUBLIC, anon, authenticated, service_role;

-- The caller's own finished entry only. Repeating a step changes nothing.
CREATE FUNCTION public.ca_result_card_step(p_tournament_id uuid, p_step text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'pg_temp'
SET statement_timeout TO '5s'
AS $fn$
DECLARE
  v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Sign in required' USING ERRCODE = '28000';
  END IF;
  IF p_step IS NULL OR p_step NOT IN ('shown', 'play_again', 'dismissed') THEN
    RAISE EXCEPTION 'Unknown result card step' USING ERRCODE = '22023';
  END IF;
  INSERT INTO smarter_private.result_card_receipts (tournament_id, user_id, step)
  SELECT t.id, v_uid, p_step
    FROM public.tournament_players tp
    JOIN public.tournaments t ON t.id = tp.tournament_id
   WHERE tp.tournament_id = p_tournament_id
     AND tp.user_id = v_uid
     AND t.format_contract IN ('sng-v1', 'spin-v1')
  ON CONFLICT DO NOTHING;
  RETURN FOUND;
END
$fn$;
REVOKE ALL ON FUNCTION public.ca_result_card_step(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ca_result_card_step(uuid, text) TO authenticated;

-- @probe-for: public.ca_result_card_step
DO $probe$
DECLARE v record;
BEGIN
  SELECT tp.user_id, tp.tournament_id INTO v
    FROM public.tournaments t JOIN public.tournament_players tp ON tp.tournament_id = t.id
   WHERE t.format_contract = 'sng-v1' LIMIT 1;
  PERFORM set_config('request.jwt.claims',
    jsonb_build_object('role', 'authenticated', 'sub', COALESCE(v.user_id, gen_random_uuid()))::text, true);
  IF public.ca_result_card_step(gen_random_uuid(), 'shown') THEN
    RAISE EXCEPTION 'A receipt was written for a game the caller never entered';
  END IF;
  IF v.tournament_id IS NOT NULL AND (
       NOT public.ca_result_card_step(v.tournament_id, 'shown')
       OR public.ca_result_card_step(v.tournament_id, 'shown')) THEN
    RAISE EXCEPTION 'A receipt must be written exactly once';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- The one finish still owed to this player, or null. Never a game they already
-- closed the card on, never one from before this shipped, and never once they
-- have entered another game since: their attention has moved on.
CREATE FUNCTION public.ca_my_unseen_finish()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'pg_temp'
SET statement_timeout TO '5s'
AS $fn$
DECLARE
  v_uid uuid := auth.uid();
  v_id uuid;
  v_ended timestamptz;
  v_table uuid;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Sign in required' USING ERRCODE = '28000';
  END IF;
  SELECT t.id, t.ended_at INTO v_id, v_ended
    FROM public.tournament_players tp
    JOIN public.tournaments t ON t.id = tp.tournament_id
   WHERE tp.user_id = v_uid
     AND tp.status IN ('eliminated', 'winner')
     AND tp.position IS NOT NULL
     AND t.status = 'COMPLETED'
     AND t.format_contract IN ('sng-v1', 'spin-v1')
     AND t.satellite_target_id IS NULL
     AND t.ended_at > GREATEST(now() - interval '12 hours', timestamptz '2026-12-31 04:00:00+00')
     -- A finish this fresh still belongs to the table that is closing.
     AND t.ended_at < now() - interval '1 minute'
   ORDER BY t.ended_at DESC
   LIMIT 1;
  IF v_id IS NULL THEN
    RETURN NULL;
  END IF;
  IF EXISTS (SELECT 1 FROM smarter_private.result_card_receipts r
              WHERE r.user_id = v_uid AND r.tournament_id = v_id
                AND r.step IN ('dismissed', 'play_again'))
     OR EXISTS (SELECT 1 FROM public.tournament_players later
                 WHERE later.user_id = v_uid AND later.tournament_id <> v_id
                   AND later.registered_at > v_ended) THEN
    RETURN NULL;
  END IF;
  SELECT tb.id INTO v_table
    FROM public.tables tb
   WHERE tb.tournament_id = v_id
   ORDER BY tb.created_at
   LIMIT 1;
  IF v_table IS NULL THEN
    RETURN NULL;
  END IF;
  RETURN jsonb_build_object('tournament_id', v_id, 'table_id', v_table);
END
$fn$;
REVOKE ALL ON FUNCTION public.ca_my_unseen_finish() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ca_my_unseen_finish() TO authenticated;

-- @probe-for: public.ca_my_unseen_finish
DO $probe$
DECLARE v_uid uuid;
BEGIN
  SELECT tp.user_id INTO v_uid
    FROM public.tournaments t JOIN public.tournament_players tp ON tp.tournament_id = t.id
   WHERE t.format_contract = 'sng-v1' LIMIT 1;
  PERFORM set_config('request.jwt.claims',
    jsonb_build_object('role', 'authenticated', 'sub', COALESCE(v_uid, gen_random_uuid()))::text, true);
  PERFORM public.ca_my_unseen_finish();
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- One Chicago day of real players: finishes, cards shown, Play Again taps, and
-- taps followed by a new game within five minutes. Horses have no card.
CREATE FUNCTION smarter_private.result_card_day(p_day date)
RETURNS TABLE (finishes integer, shown integer, play_again integer, seated integer)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'pg_temp'
AS $fn$
  WITH d AS (
    SELECT (p_day::timestamp AT TIME ZONE 'America/Chicago') AS s,
           ((p_day + 1)::timestamp AT TIME ZONE 'America/Chicago') AS e
  ), f AS MATERIALIZED (
    SELECT t.id, tp.user_id
      FROM d
      JOIN public.tournaments t ON t.ended_at >= d.s AND t.ended_at < d.e
       AND t.status = 'COMPLETED' AND t.format_contract IN ('sng-v1', 'spin-v1')
       AND t.satellite_target_id IS NULL
      JOIN public.tournament_players tp ON tp.tournament_id = t.id AND tp.position IS NOT NULL
      JOIN public.profiles p ON p.id = tp.user_id AND NOT COALESCE(p.is_horse, false)
     WHERE NOT public.fn_ca_reserved_certification_identity(tp.user_id)
  ), r AS (
    SELECT f.id, f.user_id, x.step, x.happened_at
      FROM f JOIN smarter_private.result_card_receipts x
        ON x.user_id = f.user_id AND x.tournament_id = f.id
  )
  SELECT (SELECT count(*) FROM f)::integer,
         count(*) FILTER (WHERE r.step = 'shown')::integer,
         count(*) FILTER (WHERE r.step = 'play_again')::integer,
         count(*) FILTER (WHERE r.step = 'play_again' AND EXISTS (
           SELECT 1 FROM public.tournament_players n
            WHERE n.user_id = r.user_id AND n.tournament_id <> r.id
              AND n.registered_at BETWEEN r.happened_at - interval '30 seconds'
                                      AND r.happened_at + interval '5 minutes'))::integer
    FROM r
$fn$;
REVOKE ALL ON FUNCTION smarter_private.result_card_day(date) FROM PUBLIC, anon, authenticated;

-- Quiet unless a step that worked in the last week stopped working for a whole
-- day. Low numbers alone are players' choices, never an alarm.
CREATE FUNCTION public.fn_sp_digest_result_cards(p_day date)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'pg_temp'
AS $fn$
DECLARE
  c record;
  v_title text;
BEGIN
  IF p_day IS NULL OR NOT EXISTS (
    SELECT 1 FROM smarter_private.result_card_receipts
     WHERE step = 'shown'
       AND happened_at >= ((p_day - 7)::timestamp AT TIME ZONE 'America/Chicago')
       AND happened_at < (p_day::timestamp AT TIME ZONE 'America/Chicago')) THEN
    RETURN '[]'::jsonb;
  END IF;
  SELECT * INTO c FROM smarter_private.result_card_day(p_day);
  IF c.finishes >= 10 AND c.shown = 0 THEN
    v_title := format('No result card was shown for %s Sit & Go and Spin finishes', c.finishes);
  ELSIF c.play_again >= 5 AND c.seated = 0 THEN
    v_title := format('Play Again was tapped %s times and seated nobody', c.play_again);
  ELSE
    RETURN '[]'::jsonb;
  END IF;
  RETURN jsonb_build_array(jsonb_build_object(
    'rule', 'result_card_went_dark', 'severity', 'warning', 'key', 'result_card_went_dark',
    'title', v_title,
    'detail', jsonb_build_object('day', p_day, 'finishes', c.finishes, 'shown', c.shown,
                                 'play_again', c.play_again, 'seated', c.seated)));
END
$fn$;
REVOKE ALL ON FUNCTION public.fn_sp_digest_result_cards(date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_sp_digest_result_cards(date) TO service_role;

-- @probe-for: public.fn_sp_digest_result_cards
DO $probe$
DECLARE v_day date := (now() AT TIME ZONE 'America/Chicago')::date - 1;
BEGIN
  IF public.fn_sp_digest_result_cards(v_day) <> '[]'::jsonb THEN
    RAISE EXCEPTION 'The digest warned before a single card was ever counted';
  END IF;
  INSERT INTO smarter_private.result_card_receipts (tournament_id, user_id, step, happened_at)
  VALUES (gen_random_uuid(), gen_random_uuid(), 'shown', now() - interval '3 days');
  PERFORM public.fn_sp_digest_result_cards(v_day);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

DO $wire$
DECLARE
  d text := pg_get_functiondef('public.fn_sp_digest_attention(date,jsonb)'::regprocedure);
  anchor constant text := 'a := public.fn_sp_digest_failed_production_checks(p_day) || a;';
BEGIN
  -- Only a line is added: the horse fleet's own measurement must already be in it.
  IF position('max_degraded_run' IN d) = 0 THEN
    RAISE EXCEPTION 'The daily digest lost its stuck horse run measurement; repair that first';
  END IF;
  IF (length(d) - length(replace(d, anchor, ''))) / length(anchor) <> 1 THEN
    RAISE EXCEPTION 'The daily digest changed: the failed production checks line is not there exactly once';
  END IF;
  EXECUTE replace(d, anchor,
    'a := public.fn_sp_digest_result_cards(p_day) || a;' || chr(10) || '  ' || anchor);
END
$wire$;

-- @probe-for: public.fn_sp_digest_attention
DO $probe$
BEGIN
  PERFORM public.fn_sp_digest_attention((now() AT TIME ZONE 'America/Chicago')::date - 1, '{}'::jsonb);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
