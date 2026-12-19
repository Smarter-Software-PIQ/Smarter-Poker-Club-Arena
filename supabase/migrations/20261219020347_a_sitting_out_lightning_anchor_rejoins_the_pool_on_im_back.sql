-- @live-proof: strpos(pg_get_functiondef('public.fn_cash_seat_sitout(uuid,uuid,uuid,boolean)'::regprocedure), 'pool_id := public.fn_lightning_pool_enter(seat.id);') > 0 AND strpos(pg_get_functiondef('public.fn_cash_seat_sitout(uuid,uuid,uuid,boolean)'::regprocedure), E'IF pool_id IS NULL THEN RAISE EXCEPTION ''SESSION_CHANGED'' USING ERRCODE=''P2S02''; END IF;\n    IF (public.fn_rg_require_not_excluded') = 0
-- 20261219020347_a_sitting_out_lightning_anchor_rejoins_the_pool_on_im_back
--
-- (First reserved as 20261219002107; production already records that version
-- as "scheduled_job_watch", installed outside the repo in the same second, so
-- the installer would have skipped this file as ALREADY-APPLIED. Moved here.)
--
-- I'M BACK ON A LIGHTNING ANCHOR WITH NO POOL SESSION ENTERS THE POOL
-- (2026-12-18).
--
-- WHAT BROKE. LIGHTNING_STRANDED_ANCHOR_SEAT, NLH 1.00/2.00 Lightning
-- (563279fc), 4:20 PM warning, 4:45 PM critical, 5:02 PM cleared, all
-- America/Chicago. Seat 08ed8b12 of horse be61d864 sat on table d90b1d6a,
-- sitting out with no pool session, from the conversion at 4:14:51 PM until
-- the seat was cashed out at 5:02:00 PM (ca_seat_stack_exits 709405).
--
--   3:50:05 PM  the horse buys into NLH table d90b1d6a (400.00).
--   4:13:35 PM  last NLH hand it is dealt (#62826833); from #62826846
--               (4:14:02 PM) the table deals without it: HorseSessionRotator
--               sent it on a step-away (HorseSitOutChoice, 30 s to 3 min,
--               engine.sitOut(true), deferred to the hand end).
--   4:14:06 PM  lightning_pending_on; 4:14:51 PM lightning_on, epoch 69,
--               16 pool sessions. fn_cash_cluster_commit_lightning enters
--               only seats that are not sitting out: the horse was, so it got
--               no pool session (correct: a sitting-out seat is not dealt).
--   ~4:15-4:18  the step-away ends: engine.sitOut(false) -> this function
--               with p_sitting_out = false. The Cluster is Lightning and the
--               seat has no open pool session, so the first line of the
--               I'm Back branch raised SESSION_CHANGED (P2S02). The row
--               stayed sitting out, and nothing could ever sit it back in:
--               every later I'm Back hit the same line.
--
-- The trigger that enters a seat into the pool when it stops sitting out
-- (fn_table_seats_lightning_pool_follows_seat) never ran, because the UPDATE
-- that would have fired it was refused first. One step-away that straddles
-- a conversion was enough. (The engine also kept the seat as playing in
-- memory after the refusal, so its parked five-minute clock never stood it
-- up; that half is fixed in ServerTableEngineBase in the same change.)
--
-- THE FIX. I'm Back on a Lightning anchor that is sitting out and has no
-- open pool session clears the sit-out and enters the pool through the pool
-- door itself, fn_lightning_pool_enter (responsible gaming, cash
-- restrictions, closed joins, the open cash session, live eligibility), in
-- this same transaction. If the door refuses, SESSION_CHANGED is raised as
-- before and the whole transition rolls back: the seat is never left playing
-- without a pool. A seat barred from the game (fn_cash_game_barred_seconds,
-- the same bar fn_lightning_rejoin_seated applies) is refused as before.
-- A seat that is NOT sitting out and has no pool is refused as before. With
-- an open pool session nothing changes: the stop is withdrawn exactly as
-- today.
--
-- Edits only fn_cash_seat_sitout, by three exact text replacements of the
-- production definition (pre-image md5 pinned, post-image checked equal to
-- the declared replacement, owner/ACL/security/settings unchanged).
-- No table, no trigger, no cron, no data write. periodic-work: none added.

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '10s';

DO $sitback$
DECLARE
  fn constant regprocedure := 'public.fn_cash_seat_sitout(uuid,uuid,uuid,boolean)'::regprocedure;
  -- md5(pg_get_functiondef) as production holds it (2026-12-18, read-only).
  old_hash constant text := 'd95782478bbc68e0ddbe7bef14202714';
  -- md5(pg_get_functiondef) after this file, measured on the schema-only copy.
  new_hash constant text := 'f2f73b973249e0b1d5744cf71086f8c6';
  -- fn_lightning_pool_enter, the door this now calls, as production holds it.
  door_hash constant text := '06e7a46998d41e36792f61bcf4b5066a';

  a_old constant text :=
       E'  IF cluster IS NOT NULL AND NOT p_sitting_out THEN\n'
    || E'    IF pool_id IS NULL THEN RAISE EXCEPTION ''SESSION_CHANGED'' USING ERRCODE=''P2S02''; END IF;\n';
  a_new constant text :=
       E'  IF cluster IS NOT NULL AND NOT p_sitting_out THEN\n'
    || E'    -- 20261219020347: a sitting-out anchor with no open pool session (it sat\n'
    || E'    -- out before the conversion, which enters only seats that are playing)\n'
    || E'    -- is entered below through fn_lightning_pool_enter. Refused as before:\n'
    || E'    -- a seat that is not sitting out, or one barred from this game.\n'
    || E'    IF pool_id IS NULL AND (NOT coalesce(seat.is_sitting_out, false)\n'
    || E'        OR public.fn_cash_game_barred_seconds(cluster, p_user_id) IS NOT NULL) THEN\n'
    || E'      RAISE EXCEPTION ''SESSION_CHANGED'' USING ERRCODE=''P2S02'';\n'
    || E'    END IF;\n';

  b_old constant text :=
       E'    UPDATE public.lightning_pool_session SET stop_requested_at=NULL,updated_at=clock_timestamp()\n'
    || E'      WHERE id=pool_id AND player_id=p_user_id AND exited_at IS NULL;\n'
    || E'    IF NOT FOUND THEN RAISE EXCEPTION ''SESSION_CHANGED'' USING ERRCODE=''P2S02''; END IF;\n'
    || E'  END IF;\n';
  b_new constant text :=
       E'    IF pool_id IS NOT NULL THEN\n'
    || E'      UPDATE public.lightning_pool_session SET stop_requested_at=NULL,updated_at=clock_timestamp()\n'
    || E'        WHERE id=pool_id AND player_id=p_user_id AND exited_at IS NULL;\n'
    || E'      IF NOT FOUND THEN RAISE EXCEPTION ''SESSION_CHANGED'' USING ERRCODE=''P2S02''; END IF;\n'
    || E'    END IF;\n'
    || E'  END IF;\n';

  c_old constant text :=
       E'    SELECT ps.id INTO pool_id FROM public.lightning_pool_session ps\n'
    || E'      WHERE ps.cluster_id=cluster AND ps.anchor_seat_id=seat.id AND ps.player_id=p_user_id\n'
    || E'        AND ps.exited_at IS NULL;\n'
    || E'    -- Responsible gaming';
  c_new constant text :=
       E'    SELECT ps.id INTO pool_id FROM public.lightning_pool_session ps\n'
    || E'      WHERE ps.cluster_id=cluster AND ps.anchor_seat_id=seat.id AND ps.player_id=p_user_id\n'
    || E'        AND ps.exited_at IS NULL;\n'
    || E'    -- 20261219020347: I''m Back with no open pool session enters the pool here,\n'
    || E'    -- through the pool door and its every gate. Refused: SESSION_CHANGED, and\n'
    || E'    -- the sit-back above rolls back with it (never playing without a pool).\n'
    || E'    IF NOT p_sitting_out AND pool_id IS NULL THEN\n'
    || E'      pool_id := public.fn_lightning_pool_enter(seat.id);\n'
    || E'      IF pool_id IS NULL THEN RAISE EXCEPTION ''SESSION_CHANGED'' USING ERRCODE=''P2S02''; END IF;\n'
    || E'    END IF;\n'
    || E'    -- Responsible gaming';

  meta jsonb;
  def text;
  replacement text;
BEGIN
  IF md5(pg_get_functiondef(fn)) IS DISTINCT FROM old_hash THEN
    RAISE EXCEPTION 'sitback_pool_preimage_changed' USING ERRCODE = '55000';
  END IF;
  -- The door is read by name (it has one overload), not by a signature
  -- literal: this file reads it, it does not rewrite it.
  IF (SELECT count(*) <> 1 OR bool_or(md5(pg_get_functiondef(p.oid)) IS DISTINCT FROM door_hash)
        FROM pg_proc p
       WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'fn_lightning_pool_enter') THEN
    RAISE EXCEPTION 'sitback_pool_door_changed' USING ERRCODE = '55000';
  END IF;
  SELECT to_jsonb(p) - 'prosrc' INTO meta FROM pg_proc p WHERE p.oid = fn;

  def := pg_get_functiondef(fn);
  IF (length(def) - length(replace(def, a_old, ''))) / length(a_old) <> 1
     OR (length(def) - length(replace(def, b_old, ''))) / length(b_old) <> 1
     OR (length(def) - length(replace(def, c_old, ''))) / length(c_old) <> 1
     OR strpos(def, 'fn_lightning_pool_enter') > 0 THEN
    RAISE EXCEPTION 'sitback_pool_shape_changed' USING ERRCODE = '55000';
  END IF;

  replacement := replace(replace(replace(def, a_old, a_new), b_old, b_new), c_old, c_new);
  EXECUTE replacement;

  -- Declared post-image: exactly the three replacements, nothing else.
  IF pg_get_functiondef(fn) IS DISTINCT FROM replacement
     OR md5(pg_get_functiondef(fn)) IS DISTINCT FROM new_hash THEN
    RAISE EXCEPTION 'sitback_pool_postimage_changed' USING ERRCODE = '55000';
  END IF;
  IF (SELECT to_jsonb(p) - 'prosrc' FROM pg_proc p WHERE p.oid = fn) IS DISTINCT FROM meta THEN
    RAISE EXCEPTION 'sitback_pool_authority_moved' USING ERRCODE = '55000';
  END IF;
END $sitback$;

-- CREATE OR REPLACE keeps the grants (checked above); restated so the file
-- says who may call this SECURITY DEFINER function.
REVOKE ALL ON FUNCTION public.fn_cash_seat_sitout(uuid, uuid, uuid, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_cash_seat_sitout(uuid, uuid, uuid, boolean) TO service_role;

COMMIT;
