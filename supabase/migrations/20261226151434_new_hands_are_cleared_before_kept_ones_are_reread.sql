-- 20261226151434_new_hands_are_cleared_before_kept_ones_are_reread
--
-- @replaces-md5: public.sp_prune_hand_history(integer)=407866ce178d490aaadb7d64eac3f628
-- @live-proof: SELECT md5(pg_get_functiondef('public.sp_prune_hand_history(integer)'::regprocedure)) = '19abfbfc497385b8f3f9457a508846f7'
-- @probe-exempt: public.sp_prune_hand_history background pg_cron hand_history retention worker locking hand_history_prune_cursor; only the order it reads hands in changes, proven in the schema-only copy by scripts/dev/rehearsals/20261226151434_new_hands_are_cleared_before_kept_ones_are_reread.verify.sql
--
-- WHAT WAS WRONG. When the cleanup reached the eight-day boundary it started over from
-- the oldest hand. Everything behind it is there on purpose: Horse cash hands whose
-- accounting cannot be fully certified are kept (horse_cash_retention_accounting_ready),
-- about 1.5 million of them on 2026-12-26 (planner estimate). A run reads at most 100
-- hands, so reading them all again takes about ten days, and in that time not one newly
-- due hand is cleared. A pass that restarted on December 7 is why the cleanup was three
-- weeks behind; 20261226143514 runs it often enough to catch up, and would then have
-- stalled the same way. PR #11259 found this on November 18.
--
-- WHAT THIS CHANGES. Order only. The cursor now only moves forward, so a newly due hand
-- is always read first. The kept hands are read again from a second position, only in a
-- run that has nothing newly due, so one whose guard has since released is still
-- cleared. Which hands may be deleted, every guard, the batch and the disposals are
-- unchanged.

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

ALTER TABLE smarter_private.hand_history_prune_cursor
  ADD COLUMN recheck_after timestamptz,
  ADD COLUMN recheck_id uuid;

DO $order$
DECLARE
  v_def text := pg_get_functiondef('public.sp_prune_hand_history(integer)'::regprocedure);
  v_old text;
  v_new text;
BEGIN
  IF md5(v_def) <> '407866ce178d490aaadb7d64eac3f628'
     -- The eight days stay the owner's config row, read by the function itself.
     OR position('coalesce(horse_retention_days,8)' IN v_def) = 0 THEN
    RAISE EXCEPTION 'sp_prune_hand_history is not the body this migration read' USING ERRCODE = '55000';
  END IF;
  v_old := $q$  v_pass_length constant interval := interval '60 minutes';
$q$;
  v_new := $q$  v_recheck boolean;
  v_recheck_after timestamptz;
  v_recheck_id uuid;
$q$;
  IF length(v_def) - length(replace(v_def, v_old, '')) <> length(v_old) THEN
    RAISE EXCEPTION 'PRUNER_ANCHOR_NOT_UNIQUE 1' USING ERRCODE = '55000';
  END IF;
  v_def := replace(v_def, v_old, v_new);

  v_old := $q$SELECT c.resume_after,c.pass_started_at,c.resume_id INTO v_resume_after,v_pass_started,v_resume_id FROM$q$;
  v_new := $q$SELECT c.resume_after,c.pass_started_at,c.resume_id,c.recheck_after,c.recheck_id INTO v_resume_after,v_pass_started,v_resume_id,v_recheck_after,v_recheck_id FROM$q$;
  IF length(v_def) - length(replace(v_def, v_old, '')) <> length(v_old) THEN
    RAISE EXCEPTION 'PRUNER_ANCHOR_NOT_UNIQUE 2' USING ERRCODE = '55000';
  END IF;
  v_def := replace(v_def, v_old, v_new);

  v_old := $q$  IF v_pass_started IS NULL OR (v_resume_after IS NOT NULL AND v_resume_id IS NULL AND v_pass_started<clock_timestamp()-v_pass_length) THEN v_resume_after := NULL;
    v_resume_id := NULL;
    v_pass_started := clock_timestamp();
  END IF;
$q$;
  v_new := $q$  v_pass_started := COALESCE(v_pass_started,clock_timestamp());
  -- NEW HANDS FIRST (2026-12-26). resume_after only moves forward. The hands kept behind it are
  -- read again, from recheck_after, only in a run that has no newly due hand to read.
  v_recheck := v_resume_after IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.hand_history hh WHERE hh.has_human IS FALSE AND hh.created_at<now()-v_window AND hh.created_at>=v_resume_after
       AND (v_resume_id IS NULL OR (hh.created_at,hh.id)>(v_resume_after,v_resume_id)));
  IF v_recheck THEN v_resume_after := v_recheck_after;
    v_resume_id := v_recheck_id;
  END IF;
$q$;
  IF length(v_def) - length(replace(v_def, v_old, '')) <> length(v_old) THEN
    RAISE EXCEPTION 'PRUNER_ANCHOR_NOT_UNIQUE 3' USING ERRCODE = '55000';
  END IF;
  v_def := replace(v_def, v_old, v_new);

  v_old := $q$  IF v_reached IS NULL THEN v_resume_after := now()-v_window;
$q$;
  v_new := $q$  IF v_reached IS NULL THEN v_resume_after := CASE WHEN v_recheck THEN NULL ELSE now()-v_window END;
$q$;
  IF length(v_def) - length(replace(v_def, v_old, '')) <> length(v_old) THEN
    RAISE EXCEPTION 'PRUNER_ANCHOR_NOT_UNIQUE 4' USING ERRCODE = '55000';
  END IF;
  v_def := replace(v_def, v_old, v_new);

  v_old := $q$SET resume_after=v_resume_after,resume_id=v_resume_id,pass_started_at=v_pass_started,updated_at=clock_timestamp() WHERE singleton;$q$;
  v_new := $q$SET resume_after=CASE WHEN v_recheck THEN resume_after ELSE v_resume_after END,resume_id=CASE WHEN v_recheck THEN resume_id ELSE v_resume_id END,
         recheck_after=CASE WHEN v_recheck THEN v_resume_after ELSE recheck_after END,recheck_id=CASE WHEN v_recheck THEN v_resume_id ELSE recheck_id END,
         pass_started_at=v_pass_started,updated_at=clock_timestamp() WHERE singleton;$q$;
  IF length(v_def) - length(replace(v_def, v_old, '')) <> length(v_old) THEN
    RAISE EXCEPTION 'PRUNER_ANCHOR_NOT_UNIQUE 5' USING ERRCODE = '55000';
  END IF;
  v_def := replace(v_def, v_old, v_new);
  EXECUTE v_def;
  IF md5(pg_get_functiondef('public.sp_prune_hand_history(integer)'::regprocedure)) <> '19abfbfc497385b8f3f9457a508846f7' THEN
    RAISE EXCEPTION 'sp_prune_hand_history did not become the expected body' USING ERRCODE = '55000';
  END IF;
END;
$order$;

COMMIT;
