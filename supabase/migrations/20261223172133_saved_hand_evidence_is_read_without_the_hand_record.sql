-- @live-proof: (SELECT md5(pg_get_functiondef('public.ca_player_recorded_hand_coverage(uuid,jsonb,timestamptz,timestamptz)'::regprocedure)) = '536ccd0f9b27098076d341deec5f9a64')
-- @replaces-md5: public.ca_player_recorded_hand_coverage(uuid,jsonb,timestamptz,timestamptz)=dc9c55ae11440472ef2fee44431347bc
-- 20261223172133_saved_hand_evidence_is_read_without_the_hand_record.sql
--
-- SAVED HAND EVIDENCE IS READ WITHOUT THE HAND RECORD (2026-12-23).
--
-- WHAT WENT WRONG. A member with 6,357 recorded hands could not open their statistics:
-- six calls were cancelled at the 8 second limit on 2026-12-23 between 14:06 and 16:13
-- UTC, all inside ca_player_recorded_hand_coverage. Members with short histories were
-- answered in about 0.2 seconds.
--
-- WHY. For every hand this function needs a postflop pair and a start and end time. Both
-- are saved in narrow tables, ca_hand_postflop_aggression and ca_hand_stat_intervals, and
-- 98% of that member's hands have both. It joined the wide hand_history record for every
-- hand anyway, as the fallback for a hand that has neither.
--
-- WHAT CHANGES. The hand record is opened only when the saved pair or the saved times
-- are missing. Every other hand never used it, so the answer is the same. Both saved
-- tables declare every column NOT NULL, so a row that exists is complete. Measured
-- read-only on production for that member's 4,356 tournament hands: 3,642 ms with the
-- old join on partly cold storage, 102 ms with the new one straight after it;
-- hand_history pages 17,424 before and 384 after.
--
-- LOCKS: none on any table. No row is written and no chips move.
-- UNDO: a new migration that restores the one replaced line.
-- Native proof: scripts/dev/test-stats-saved-hand-evidence-postgres.sh.

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '10s';

DO $edit$
DECLARE
  v_sig constant regprocedure :=
    'public.ca_player_recorded_hand_coverage(uuid,jsonb,timestamptz,timestamptz)'::regprocedure;
  v_def text := pg_get_functiondef(v_sig);
  v_acl aclitem[];
  v_old constant text := $o$  LEFT JOIN public.hand_history h ON h.id=r.hand_id
$o$;
  v_new constant text := $n$  -- The hand record is wide and mostly cold, so it is opened only for a hand
  -- whose saved pair or saved times are missing. A NULL key reads nothing.
  LEFT JOIN public.hand_history h ON h.id=CASE WHEN pf.hand_id IS NULL OR i.hand_id IS NULL THEN r.hand_id END
$n$;
BEGIN
  IF md5(v_def) IS DISTINCT FROM 'dc9c55ae11440472ef2fee44431347bc' THEN
    RAISE EXCEPTION 'saved-hand-evidence-20261223: pre-image drift: %', md5(v_def);
  END IF;
  SELECT p.proacl INTO v_acl FROM pg_proc p WHERE p.oid = v_sig;
  EXECUTE replace(v_def, v_old, v_new);
  IF md5(pg_get_functiondef(v_sig)) IS DISTINCT FROM '536ccd0f9b27098076d341deec5f9a64' THEN
    RAISE EXCEPTION 'saved-hand-evidence-20261223: post-image mismatch: %', md5(pg_get_functiondef(v_sig));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = v_sig AND p.proacl IS NOT DISTINCT FROM v_acl) THEN
    RAISE EXCEPTION 'saved-hand-evidence-20261223: grants changed';
  END IF;
END $edit$;

COMMIT;
