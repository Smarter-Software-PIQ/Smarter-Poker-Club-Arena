-- @live-proof: (SELECT md5(pg_get_functiondef('public.fn_publish_member_record_context()'::regprocedure)) = 'e4ae5d9b185d3341d51454b0d593a205')
-- 20261223025218_a_blind_level_is_not_a_player_record_change.sql
--
-- A BLIND LEVEL IS NOT A PLAYER RECORD CHANGE (2026-12-23 UTC).
--
-- 20261018195412 tells the open player record pages when a seated player's table
-- changes, and counted the table's stakes. A tournament's stakes are its blinds, so
-- every level change published the record and the wallet of every seated player and
-- of each one's upline, table by table.
--
-- WHAT IT DID. fn_publish_tournament_blind_level holds the event's settlement lock
-- while it updates the tables, and every hand of the event needs that lock to save.
-- The publish keeps the names it already sent in one JSON setting and reads the whole
-- setting again for each name, so its cost grows with the square of the field. On
-- 2026-12-23 at 02:22 UTC Nightly 35K reached the 8 s statement limit six times in a
-- row: no hand of the event could save for a minute and 27 tables were rebuilt. Of the
-- 12 level changes that reached the limit in 24 hours, 10 were inside this publish.
--
-- WHAT CHANGES. On a tournament table the stakes alone no longer publish. A status,
-- club, name, tournament or deletion change still does, and a cash table is unchanged.
-- No player record page shows the blinds of a running tournament. Chips, seats, the
-- lock, the level and its receipt are untouched.
--
-- UNDO: a new migration with the previous comparison.
-- Native proof: scripts/ci/test-a-blind-level-is-not-a-player-record-change-postgres.py.

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '5s';

DO $edit$
DECLARE
  v_sig constant regprocedure := 'public.fn_publish_member_record_context()'::regprocedure;
  v_def text := pg_get_functiondef(v_sig);
  v_before text;
  v_after text;
  o1 constant text := $o1$   IF ROW(NEW.status,NEW.club_id,NEW.name,NEW.stakes,NEW.tournament_id,NEW.is_deleted) IS NOT DISTINCT FROM ROW(OLD.status,OLD.club_id,OLD.name,OLD.stakes,OLD.tournament_id,OLD.is_deleted) THEN RETURN NULL; END IF;
$o1$;
  n1 constant text := $n1$   /* A BLIND LEVEL IS NOT A PLAYER RECORD CHANGE (20261223025218). A tournament
      table's stakes are its blinds. They change on every table at once, under the
      event's settlement lock, and no record page shows them. */
   IF ROW(NEW.status,NEW.club_id,NEW.name,NEW.tournament_id,NEW.is_deleted) IS NOT DISTINCT FROM ROW(OLD.status,OLD.club_id,OLD.name,OLD.tournament_id,OLD.is_deleted)
      AND (NEW.tournament_id IS NOT NULL OR NEW.stakes IS NOT DISTINCT FROM OLD.stakes) THEN RETURN NULL; END IF;
$n1$;
BEGIN
  IF md5(v_def) = 'e4ae5d9b185d3341d51454b0d593a205' THEN RETURN; END IF;
  IF md5(v_def) <> '0705c55c836ed5a95491891070fa66dd' THEN
    RAISE EXCEPTION 'fn_publish_member_record_context is not the version this file was written against';
  END IF;
  SELECT concat_ws('|', proowner, proacl, prosecdef, provolatile, proconfig) INTO v_before FROM pg_proc WHERE oid = v_sig;
  EXECUTE replace(v_def, o1, n1);
  SELECT concat_ws('|', proowner, proacl, prosecdef, provolatile, proconfig) INTO v_after FROM pg_proc WHERE oid = v_sig;
  IF v_after IS DISTINCT FROM v_before THEN
    RAISE EXCEPTION 'the edit changed the owner, grants or settings of fn_publish_member_record_context';
  END IF;
  IF md5(pg_get_functiondef(v_sig)) <> 'e4ae5d9b185d3341d51454b0d593a205' THEN
    RAISE EXCEPTION 'fn_publish_member_record_context did not become the expected version';
  END IF;
END
$edit$;

COMMIT;
