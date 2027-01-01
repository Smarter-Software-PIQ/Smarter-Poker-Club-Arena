-- 20270101101312_a_finish_writes_only_the_prizes_that_change.sql
--
-- A FINISH WRITES ONLY THE PRIZES THAT CHANGE (2027-01-01, alerts 467018 and 467130)
--
-- WHY. When a tournament finishes, fn_settle_tournament_places restates tournament_players.prize,
-- the amount shown beside each player. It set every player of the event to 0 and then wrote each
-- paid place again. Since 2026-10-21 a paid place is stamped the moment the player busts, so nearly
-- every one of those values was already right. Each write still runs every row guard of the roster
-- and queues one more check for COMMIT, while the finish holds rows in clubs, player_stats and
-- profiles that other players are waiting for.
--
-- MEASURED on production, from tournament_obligation_events.observed_at (clock time), between the
-- payment of first place and the next debt. Three finishes of 26 hours have both marks:
--   Midnight Free Buy, Jan 1 09:24Z   545 players + 181 paid = 726 writes   2.13 s
--   Midday Free Buy,  Dec 31 21:25Z   542 players + 170 paid = 712 writes   2.25 s
--   Midnight Free Buy, Dec 31 09:20Z  429 players + 127 paid = 556 writes   1.73 s
-- About 3 ms a write each time.
--
-- WHAT. The same final values, written only where they differ. A player outside the ladder is set to
-- 0 when he is not at 0; a paid place is set to its amount when it is not that amount. The refusal
-- when a place has no player, or more than one, is kept and now counts the players of the place.
-- No amount, rank, debt, payment or grant changes. The bubble line and the proof that every cached
-- prize equals the ladder, later in the same function, are untouched.
--
-- No row is written by this file.
-- Proof on PostgreSQL, before and after: tests/a-finish-writes-only-the-prizes-that-change.pg.law.test.ts
--
-- @replaces-md5: public.fn_settle_tournament_places(uuid,uuid)=4459254ef9159070fd6bc9a69d4bcd5d
-- @live-proof: md5(pg_get_functiondef('public.fn_settle_tournament_places(uuid,uuid)'::regprocedure)) = 'bd36baebccc72e7f268dffa0b46e21b3'
-- @live-proof: NOT has_function_privilege('anon','public.fn_settle_tournament_places(uuid,uuid)','EXECUTE') AND NOT has_function_privilege('authenticated','public.fn_settle_tournament_places(uuid,uuid)','EXECUTE') AND has_function_privilege('service_role','public.fn_settle_tournament_places(uuid,uuid)','EXECUTE')
-- @probe-exempt: public.fn_settle_tournament_places pays a live event's prizes; the changed block is executed before and after in tests/a-finish-writes-only-the-prizes-that-change.pg.law.test.ts
BEGIN;

SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $edit$
DECLARE
  v_def text := pg_get_functiondef('public.fn_settle_tournament_places(uuid,uuid)'::regprocedure);
  c_old constant text := $t$    UPDATE public.tournament_players SET prize = 0
     WHERE tournament_id = p_tournament_id;
    FOR v_row IN SELECT (a->>'place')::integer AS place,
                         (a->>'amount')::numeric AS amount
                   FROM jsonb_array_elements(v_ladder) a
    LOOP
      UPDATE public.tournament_players SET prize = v_row.amount
       WHERE tournament_id = p_tournament_id AND position = v_row.place;
      GET DIAGNOSTICS v_rows = ROW_COUNT;
$t$;
  c_new constant text := $t$    -- A prize that is already the settled one is never written again: every
    -- write runs each row guard of the roster while other players wait.
    UPDATE public.tournament_players tp SET prize = 0
     WHERE tp.tournament_id = p_tournament_id
       AND tp.prize IS DISTINCT FROM 0
       AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_ladder) a
                        WHERE (a->>'place')::integer = tp.position);
    FOR v_row IN SELECT (a->>'place')::integer AS place,
                         (a->>'amount')::numeric AS amount
                   FROM jsonb_array_elements(v_ladder) a
    LOOP
      UPDATE public.tournament_players SET prize = v_row.amount
       WHERE tournament_id = p_tournament_id AND position = v_row.place
         AND prize IS DISTINCT FROM v_row.amount;
      SELECT count(*) INTO v_rows FROM public.tournament_players
       WHERE tournament_id = p_tournament_id AND position = v_row.place;
$t$;
BEGIN
  IF md5(v_def) IS DISTINCT FROM '4459254ef9159070fd6bc9a69d4bcd5d' THEN
    RAISE EXCEPTION 'FINISH_PRIZES_PREIMAGE_MISMATCH: fn_settle_tournament_places';
  END IF;
  v_def := replace(v_def, c_old, c_new);
  EXECUTE v_def;
  IF md5(pg_get_functiondef('public.fn_settle_tournament_places(uuid,uuid)'::regprocedure))
     IS DISTINCT FROM 'bd36baebccc72e7f268dffa0b46e21b3' THEN
    RAISE EXCEPTION 'FINISH_PRIZES_POSTIMAGE_MISMATCH: fn_settle_tournament_places';
  END IF;
END
$edit$;

COMMIT;
