-- A CERTIFICATION CLUB WITH A CLOSED PRIVATE MATCH RETIRES (2026-12-31).
--
-- WHY. The live certificate of the private waiting page opens a private Spin and a private
-- Heads-Up in its own certification club and closes both. A closed match keeps its one entry, and
-- fn_ca_retire_heads_up_fixture counts every entry outside a finished game as unfinished play, so
-- the club the run opened could never be retired after it.
--
-- WHAT CHANGES. A private match that was cancelled before it started, and whose receipt returned
-- every buy-in and every seat, for every entry it has, is over like a finished game. The door still proves its escrow
-- holds nothing. Anything short of that refuses as before, and so does every club that is not a
-- reserved "Cert HU" fixture. The availability answer says the door can do this, so a run creates
-- nothing until this is installed. No balance, club or match is touched here.
--
-- @replaces-md5: public.fn_ca_retire_heads_up_fixture(uuid,text)=5317d7454ec70d954ee78f4db7da5eec
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_retire_heads_up_fixture(uuid,text)'::regprocedure)) = '9a61a1536deb8d1463339c56fca7d7ad'
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $fixture$
DECLARE
  v_def text := pg_get_functiondef('public.fn_ca_retire_heads_up_fixture(uuid,text)'::regprocedure);
  edit record;
BEGIN
  IF md5(v_def) IS DISTINCT FROM '5317d7454ec70d954ee78f4db7da5eec' THEN
    RAISE EXCEPTION 'pre-image drift on fn_ca_retire_heads_up_fixture(uuid,text): %', md5(v_def);
  END IF;
  FOR edit IN SELECT * FROM (VALUES
    ($o$   RETURN jsonb_build_object('available',true);$o$,
     $n$   RETURN jsonb_build_object('available',true,'private_matches',true);$n$),
    ($o$ SELECT ARRAY(SELECT id FROM public.tournaments WHERE club_id=c.id AND status='COMPLETED') INTO matches;$o$,
     $n$ -- 20261231: a private match cancelled before it started is over too, once its receipt
 -- returned every buy-in and every seat. Its entry stays as history, like a finished game's.
 SELECT ARRAY(SELECT t.id FROM public.tournaments t WHERE t.club_id=c.id AND (t.status='COMPLETED'
     OR (t.status='CANCELLED' AND t.started_at IS NULL
      AND EXISTS(SELECT FROM public.private_seat_first_matches m WHERE m.tournament_id=t.id)
      AND EXISTS(SELECT FROM public.tournament_escrow e WHERE e.tournament_id=t.id)
      AND EXISTS(SELECT FROM public.tournament_cancellation_receipts r WHERE r.tournament_id=t.id
        AND r.source_player_count>0 AND r.refunded_count=r.source_player_count
        AND r.source_player_count=(SELECT count(*) FROM public.tournament_players p WHERE p.tournament_id=t.id)
        AND r.total_refunded=r.source_player_count*(t.buy_in_amount+t.buy_in_fee)
        AND r.released_seat_count=r.source_seat_count)))) INTO matches;$n$),
    ($o$ IF EXISTS(SELECT FROM public.tournaments t WHERE t.id=ANY(matches) AND$o$,
     $n$ IF EXISTS(SELECT FROM public.tournaments t WHERE t.id=ANY(matches) AND t.status='COMPLETED' AND$n$)
  ) AS e(was, becomes) LOOP
    IF length(v_def) - length(replace(v_def, edit.was, '')) <> length(edit.was) THEN
      RAISE EXCEPTION 'the anchor was expected exactly once: %', edit.was;
    END IF;
    v_def := replace(v_def, edit.was, edit.becomes);
  END LOOP;
  EXECUTE v_def;
  IF md5(pg_get_functiondef('public.fn_ca_retire_heads_up_fixture(uuid,text)'::regprocedure)) IS DISTINCT FROM '9a61a1536deb8d1463339c56fca7d7ad' THEN
    RAISE EXCEPTION 'post-image mismatch on fn_ca_retire_heads_up_fixture(uuid,text): %',
      md5(pg_get_functiondef('public.fn_ca_retire_heads_up_fixture(uuid,text)'::regprocedure));
  END IF;
END $fixture$;

-- @probe-for: public.fn_ca_retire_heads_up_fixture
DO $probe$
BEGIN
  IF public.fn_ca_retire_heads_up_fixture(NULL, 'check availability')
       IS DISTINCT FROM '{"available":true,"private_matches":true}'::jsonb THEN
    RAISE EXCEPTION 'probe: the fixture door does not say it retires closed private matches';
  END IF;
  -- A club that does not exist reaches the lane and stops at the club read.
  BEGIN
    PERFORM public.fn_ca_retire_heads_up_fixture(gen_random_uuid(), 'migration probe');
  EXCEPTION WHEN no_data_found THEN NULL;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
