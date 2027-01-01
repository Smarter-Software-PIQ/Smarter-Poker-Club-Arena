-- Verify query for migration 20261226151434 (new hands are cleared before kept
-- ones are reread). Run it against the schema-only rehearsal copy, never
-- production (the block refuses a database that holds hands):
--
--   bash scripts/dev/rehearse-migration.sh scripts/dev/rehearsals/20261226151434_new_hands_are_cleared_before_kept_ones_are_reread.verify.sql --wait
--
-- WHAT IT PROVES, through the real sp_prune_hand_history and its guards:
--   A. a first pass clears the due hands and keeps a guarded one;
--   B. a hand that falls due later is cleared by the very next run, although an
--      older guarded hand is still there to reread;
--   C. a run with nothing newly due rereads the kept hands and clears one whose
--      guard has released, without moving the forward position back;
--   D. a hand inside the eight days and a hand with a person are never cleared.
DO $verify$
DECLARE
  v_kept uuid := gen_random_uuid(); v_due uuid := gen_random_uuid(); v_later uuid := gen_random_uuid();
  v_young uuid := gen_random_uuid(); v_person uuid := gen_random_uuid();
  v_at timestamptz; v_n integer;
BEGIN
  IF EXISTS (SELECT 1 FROM public.hand_history) THEN
    RAISE NOTICE 'VERIFY COULD NOT RUN: this database holds hands';
    RETURN;
  END IF;
  BEGIN
    SET LOCAL session_replication_role = replica;
    DELETE FROM smarter_private.hand_history_prune_cursor;
    INSERT INTO public.hand_history (id, table_id, hand_number, players, has_human, created_at) VALUES
      (v_kept, gen_random_uuid(), 1, '[]', false, now() - interval '30 days'),
      (v_due, NULL, 2, '[]', false, now() - interval '12 days'),
      (v_person, NULL, 3, '[]', true, now() - interval '12 days'),
      (v_young, NULL, 4, '[]', false, now() - interval '2 days');
    SET LOCAL session_replication_role = origin;

    PERFORM public.sp_prune_hand_history(2500);
    IF EXISTS (SELECT 1 FROM public.hand_history WHERE id = v_due)
       OR NOT EXISTS (SELECT 1 FROM public.hand_history WHERE id = v_kept) THEN
      RAISE EXCEPTION 'VERIFY FAILED: A the first pass did not clear the due hand and keep the guarded one';
    END IF;

    SET LOCAL session_replication_role = replica;
    INSERT INTO public.hand_history (id, table_id, hand_number, players, has_human, created_at)
      VALUES (v_later, NULL, 5, '[]', false, now() - interval '9 days');
    SET LOCAL session_replication_role = origin;
    v_n := public.sp_prune_hand_history(2500);
    IF v_n <> 1 OR EXISTS (SELECT 1 FROM public.hand_history WHERE id = v_later) THEN
      RAISE EXCEPTION 'VERIFY FAILED: B a newly due hand waited behind a kept one (cleared %)', v_n;
    END IF;
    SELECT resume_after INTO v_at FROM smarter_private.hand_history_prune_cursor;

    SET LOCAL session_replication_role = replica;
    UPDATE public.hand_history SET table_id = NULL WHERE id = v_kept;
    SET LOCAL session_replication_role = origin;
    v_n := public.sp_prune_hand_history(2500);
    IF v_n <> 1 OR EXISTS (SELECT 1 FROM public.hand_history WHERE id = v_kept) THEN
      RAISE EXCEPTION 'VERIFY FAILED: C a released hand was not cleared on the reread (cleared %)', v_n;
    END IF;
    IF (SELECT resume_after FROM smarter_private.hand_history_prune_cursor) IS DISTINCT FROM v_at THEN
      RAISE EXCEPTION 'VERIFY FAILED: C the reread moved the forward position';
    END IF;

    PERFORM public.sp_prune_hand_history(2500);
    PERFORM public.sp_prune_hand_history(2500);
    IF (SELECT count(*) FROM public.hand_history WHERE id IN (v_young, v_person)) <> 2 THEN
      RAISE EXCEPTION 'VERIFY FAILED: D a young hand or a hand with a person was cleared';
    END IF;
    RAISE EXCEPTION 'VERIFY PASSED: new hands are cleared first, kept ones are reread after (nothing was kept)';
  END;
EXCEPTION WHEN OTHERS THEN
  IF SQLERRM LIKE 'VERIFY %' THEN RAISE NOTICE '%', SQLERRM;
  ELSE RAISE NOTICE 'VERIFY ERROR: % (%)', SQLERRM, SQLSTATE; END IF;
END
$verify$;
