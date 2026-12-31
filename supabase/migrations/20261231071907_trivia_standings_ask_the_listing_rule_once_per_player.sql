-- Trivia's monthly standings ask who is listed once per player, not once per result.
--
-- WHY. 20261230174418 put public.fn_ca_listed_player(e.participant_id) on the
-- join that reads one row per player per tournament. In December that is 13,824
-- rows for 1,036 players, at about a millisecond each: the call went from 155 ms
-- to over the 8 s statement limit. From 2026-12-30 19:32Z every call failed, and
-- so did trivia_championship_event_status_v1, which reads these standings: the
-- monthly championship page showed no standings to anybody.
-- trivia_championship_finalize_month_v1, which gives December's awards, reads
-- them too.
-- WHAT. The points are added up first. The rule is then asked from the top of the
-- table down, and only until the page is full. Who is listed, the order, the
-- ranks and every number stay as they are. Measured on production, read only:
-- 9,204 ms before, 185 ms after, the same 100 places.
-- @replaces-md5: public.trivia_monthly_championship_standings_v1(text,boolean,integer)=31aa38bceb045f8a4d0272d08c673400
-- @live-proof: md5(pg_get_functiondef('public.trivia_monthly_championship_standings_v1(text,boolean,integer)'::regprocedure)) = '6e295a242dbc0a89af0b0c5bfe20a5a5'
-- @live-proof: NOT has_function_privilege('anon','public.trivia_monthly_championship_standings_v1(text,boolean,integer)','EXECUTE') AND NOT has_function_privilege('authenticated','public.trivia_monthly_championship_standings_v1(text,boolean,integer)','EXECUTE') AND has_function_privilege('service_role','public.trivia_monthly_championship_standings_v1(text,boolean,integer)','EXECUTE')
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $migration$
DECLARE
  original text := pg_get_functiondef('public.trivia_monthly_championship_standings_v1(text,boolean,integer)'::regprocedure);
  per_row constant text := ' AND public.fn_ca_listed_player(e.participant_id)';
  ranked_all constant text := $needle$        SELECT
            row_number() OVER (
                ORDER BY a.points DESC, a.wins DESC, a.total_payout DESC, a.best_rank ASC, a.correct_total DESC, a.participant_id ASC
            )::integer AS standing_rank,
            a.*
        FROM aggregated a
        ORDER BY standing_rank ASC
        LIMIT v_limit
$needle$;
  ranked_listed constant text := $replacement$        SELECT
            row_number() OVER (
                ORDER BY l.points DESC, l.wins DESC, l.total_payout DESC, l.best_rank ASC, l.correct_total DESC, l.participant_id ASC
            )::integer AS standing_rank,
            l.*
        FROM (
            -- Asked in table order until the page is full, once per player. On
            -- the results join above it was asked 13,824 times and never finished.
            -- OFFSET 0 keeps the sort below the rule.
            SELECT o.*
            FROM (
                SELECT a.*
                FROM aggregated a
                ORDER BY a.points DESC, a.wins DESC, a.total_payout DESC, a.best_rank ASC, a.correct_total DESC, a.participant_id ASC
                OFFSET 0
            ) o
            WHERE public.fn_ca_listed_player(o.participant_id)
            LIMIT v_limit
        ) l
        ORDER BY standing_rank ASC
$replacement$;
BEGIN
  IF md5(original) <> '31aa38bceb045f8a4d0272d08c673400' THEN
    RAISE EXCEPTION 'TRIVIA_STANDINGS_PREIMAGE_MISMATCH';
  END IF;
  IF cardinality(string_to_array(original, per_row)) <> 2
     OR cardinality(string_to_array(original, ranked_all)) <> 2 THEN
    RAISE EXCEPTION 'TRIVIA_STANDINGS_NEEDLE_MISMATCH';
  END IF;
  EXECUTE replace(replace(original, per_row, ''), ranked_all, ranked_listed);
  IF md5(pg_get_functiondef('public.trivia_monthly_championship_standings_v1(text,boolean,integer)'::regprocedure))
       <> '6e295a242dbc0a89af0b0c5bfe20a5a5' THEN
    RAISE EXCEPTION 'TRIVIA_STANDINGS_POSTIMAGE_MISMATCH';
  END IF;
END
$migration$;

-- @probe-for: public.trivia_monthly_championship_standings_v1
DO $probe$
BEGIN
  PERFORM set_config('request.jwt.claims','{"role":"service_role"}',true);
  BEGIN
    PERFORM public.trivia_monthly_championship_standings_v1(to_char(CURRENT_DATE,'YYYY-MM'),false,10);
  EXCEPTION WHEN insufficient_privilege THEN
    -- Only a copy without the KINGS CLUB owner may be refused.
    IF (SELECT c.owner_id FROM public.clubs c WHERE c.id='a41434bb-8d0c-400a-8f0d-e8b3d65afed4') IS NOT NULL THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
