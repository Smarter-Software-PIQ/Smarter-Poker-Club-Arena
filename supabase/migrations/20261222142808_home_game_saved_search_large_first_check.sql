-- TIER:         1
-- AUTHOR:       Home Games (audit of 2026-12-22).
-- AFFECTS:      public.hg_finish_saved_search_alert: one optional argument.
-- IRREVERSIBLE: no.
-- @live-proof: to_regprocedure('public.hg_finish_saved_search_alert(uuid,uuid,jsonb,boolean)') IS NOT NULL AND to_regprocedure('public.hg_finish_saved_search_alert(uuid,uuid,jsonb)') IS NULL
--
-- WHY: the first check after a player turns alerts on is silent and records
-- what already matches. One check carries at most 100 games, and it was marked
-- complete regardless, so a search matching more than 100 announced the rest,
-- games listed all along, as new ones.
--
-- HOW: the sweep says when it left matches out (p_more). While it did, the
-- silent first check goes on: the games it carried are recorded and the next
-- check carries the next hundred. It ends when nothing is left out, when a
-- check recorded nothing new, or when the search holds the 500 marks a saved
-- search keeps, so it always ends. The installed body is edited in place; the
-- edit must match exactly once or the file is refused. The argument has a
-- default, so the deployed caller still works.
--
-- ROLLBACK: a new migration that drops the argument; the caller must stop
-- sending it first.
BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='10s';
DO $migration$
DECLARE
 body text := pg_get_functiondef('public.hg_finish_saved_search_alert(uuid,uuid,jsonb)'::regprocedure);
 args_ constant text := 'p_fresh jsonb)';
 mark_ constant text := E'SET claim = NULL, baselined = true,\n     seen = smarter_private.hg_saved_search_merge(marks_, seen)';
BEGIN
 IF (length(body)-length(replace(body,args_,'')))/length(args_) <> 1
  OR (length(body)-length(replace(body,mark_,'')))/length(mark_) <> 1 THEN
  RAISE EXCEPTION 'HOME_GAMES_PREIMAGE_CHANGED: hg_finish_saved_search_alert' USING ERRCODE='55000'; END IF;
 DROP FUNCTION public.hg_finish_saved_search_alert(uuid,uuid,jsonb);
 EXECUTE replace(replace(body,args_,'p_fresh jsonb, p_more boolean DEFAULT false)'),mark_,
  E'SET claim = NULL,\n     baselined = NOT (p_more IS TRUE AND cardinality(smarter_private.hg_saved_search_merge(marks_, seen)) < 500),\n     seen = smarter_private.hg_saved_search_merge(marks_, seen)');
END $migration$;
REVOKE ALL ON FUNCTION public.hg_finish_saved_search_alert(uuid,uuid,jsonb,boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.hg_finish_saved_search_alert(uuid,uuid,jsonb,boolean) TO service_role;

-- @probe-for: public.hg_finish_saved_search_alert
DO $probe$
BEGIN
  PERFORM public.hg_finish_saved_search_alert(gen_random_uuid(), gen_random_uuid(), '[]'::jsonb, true);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
COMMIT;
