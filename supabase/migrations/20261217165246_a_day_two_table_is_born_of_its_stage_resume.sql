-- 20261217165246_a_day_two_table_is_born_of_its_stage_resume.sql
-- @install-window: daily-maintenance
-- @locks: public.tournament_table_origins
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- WHAT WAS WRONG. A multi-day event cannot start its next day. The engine's
-- resume (TournamentManagerBase.seatStageEntitlements, R5 engine 2026-09-24)
-- inserts the next day's tables while the event is still BAGGED, between
-- fn_begin_stage_resume and fn_complete_stage_resume, which is the only time
-- they can be made: the seats go onto them before the event is RUNNING
-- again. Every tournament table insert passes trg_lock_and_classify_tournament_table
-- (20260908043000), which knows three parents: RUNNING (a capacity table),
-- REGISTERING (a launch or prelaunch table) and anything else, which it
-- refuses with STALE_TOURNAMENT_LAUNCH_TABLE because the launch receipt is
-- complete. BAGGED is "anything else", so the first Day 2 table insert fails
-- and the resume cannot seat anybody. Found 2026-12-17 by the funded
-- settlement rehearsal (scripts/dev/rehearsals/20261217152718_*.verify.sql),
-- the first run that inserted a Day 2 table through production's triggers;
-- the R6 rehearsal and the harnesses wrote that table as a fixture row.
--
-- WHAT THIS CHANGES.
--   1. tournament_table_origins admits origin_kind 'stage_resume' (no launch
--      columns). The CHECK is replaced NOT VALID: every existing row satisfies
--      the old, narrower rule, and new rows are checked. Validating would scan
--      about 1.1 million rows for nothing, so it is not done here.
--   2. trg_lock_and_classify_tournament_table (md5-pinned, patched in place):
--      a table inserted for a BAGGED event that has an incomplete stage resume
--      receipt is recorded as 'stage_resume'. Every other branch is unchanged,
--      so a BAGGED event with no resume in progress still refuses a table.
--   3. trg_validate_tournament_table_origin (md5-pinned, patched in place): at
--      the insert's commit a 'stage_resume' table must belong to an event that
--      is BAGGED with an incomplete resume receipt, or RUNNING with a resume
--      receipt (the completion committed in the same transaction).
--
-- The tables row lock and the parents' launch-proof lock are taken exactly as
-- before. No seat, roster, wallet or tournament row is written. Horses and
-- humans are seated on these tables by the same entitlement draw.
--
-- WINDOW. ALTER TABLE takes ACCESS EXCLUSIVE on tournament_table_origins, which
-- every tournament table insert writes, so this file installs only inside the
-- daily window. Until it installs no multi-day event can exist anyway:
-- fn_capability_available('tournament.multi_day.single_flight') is false.
--
-- ROLLBACK: restore both function bodies from 20260908043000 (md5 pins below)
-- and the CHECK without 'stage_resume'. Safe only while no 'stage_resume' row
-- exists.
--
-- @live-proof: (SELECT pg_get_constraintdef(oid) LIKE '%stage_resume%' FROM pg_catalog.pg_constraint WHERE conrelid = 'public.tournament_table_origins'::regclass AND conname = 'tournament_table_origins_kind_check')
-- @live-proof: (SELECT prosrc LIKE '%upper(v_parent_status) = ''BAGGED''%' AND prosrc LIKE '%''stage_resume''%' FROM pg_catalog.pg_proc WHERE oid = 'public.trg_lock_and_classify_tournament_table()'::regprocedure)
-- @live-proof: (SELECT prosrc LIKE '%NEW.origin_kind = ''stage_resume''%' FROM pg_catalog.pg_proc WHERE oid = 'public.trg_validate_tournament_table_origin()'::regprocedure)

BEGIN;
SET LOCAL lock_timeout = '1s';

DO $pre$
BEGIN
  IF to_regclass('public.tournament_stage_resume_receipts') IS NULL THEN
    RAISE EXCEPTION 'MULTI_DAY_STAGE_FOUNDATION_MISSING' USING ERRCODE = '55000';
  END IF;
  IF (SELECT md5(prosrc) FROM pg_catalog.pg_proc
       WHERE oid = 'public.trg_lock_and_classify_tournament_table()'::regprocedure)
     IS DISTINCT FROM 'd6dee7feba0b911c6ade99ce7e4c2b72' THEN
    RAISE EXCEPTION 'TOURNAMENT_TABLE_CLASSIFIER_SOURCE_CHANGED' USING ERRCODE = '55000';
  END IF;
  IF (SELECT md5(prosrc) FROM pg_catalog.pg_proc
       WHERE oid = 'public.trg_validate_tournament_table_origin()'::regprocedure)
     IS DISTINCT FROM 'ea9869f2a0661038f2ad95572eb12433' THEN
    RAISE EXCEPTION 'TOURNAMENT_TABLE_ORIGIN_VALIDATOR_SOURCE_CHANGED' USING ERRCODE = '55000';
  END IF;
  IF (SELECT pg_get_constraintdef(oid) FROM pg_catalog.pg_constraint
       WHERE conrelid = 'public.tournament_table_origins'::regclass
         AND conname = 'tournament_table_origins_kind_check')
     IS DISTINCT FROM 'CHECK ((((origin_kind = ''launch''::text) AND (launch_id IS NOT NULL) AND (launch_lease_generation IS NOT NULL)) OR ((origin_kind = ANY (ARRAY[''prelaunch''::text, ''capacity''::text, ''legacy''::text])) AND (launch_id IS NULL) AND (launch_lease_generation IS NULL))))' THEN
    RAISE EXCEPTION 'TOURNAMENT_TABLE_ORIGIN_CHECK_CHANGED' USING ERRCODE = '55000';
  END IF;
END
$pre$;

-- 1. The vocabulary.
ALTER TABLE public.tournament_table_origins
  DROP CONSTRAINT tournament_table_origins_kind_check,
  ADD CONSTRAINT tournament_table_origins_kind_check CHECK (
    (origin_kind = 'launch' AND launch_id IS NOT NULL AND launch_lease_generation IS NOT NULL)
    OR (origin_kind IN ('prelaunch', 'capacity', 'legacy', 'stage_resume')
        AND launch_id IS NULL AND launch_lease_generation IS NULL)
  ) NOT VALID;

-- 2 and 3. The classifier and the validator, patched in place.
DO $install$
DECLARE
  definition text;
  cls_old constant text := $o$    ELSIF v_launch_id IS NULL THEN
      INSERT INTO public.tournament_table_origins (
        table_id, tournament_id, origin_kind
      ) VALUES (
        NEW.id, NEW.tournament_id, 'prelaunch'
      );$o$;
  cls_new constant text := $n$    ELSIF upper(v_parent_status) = 'BAGGED'
       AND EXISTS (
         SELECT 1
           FROM public.tournament_stage_resume_receipts rr
          WHERE rr.tournament_id = NEW.tournament_id
            AND rr.completed_at IS NULL
       ) THEN
      /* A multi-day event's next day (20261217165246): its tables are made
         between resume begin and resume complete, while the row is BAGGED. */
      INSERT INTO public.tournament_table_origins (
        table_id, tournament_id, origin_kind
      ) VALUES (
        NEW.id, NEW.tournament_id, 'stage_resume'
      );
    ELSIF v_launch_id IS NULL THEN
      INSERT INTO public.tournament_table_origins (
        table_id, tournament_id, origin_kind
      ) VALUES (
        NEW.id, NEW.tournament_id, 'prelaunch'
      );$n$;
  val_old constant text := $o$  ELSIF NEW.origin_kind = 'legacy' THEN$o$;
  val_new constant text := $n$  ELSIF NEW.origin_kind = 'stage_resume' THEN
    /* 20261217165246: made between resume begin and resume complete. */
    IF NOT (
         (upper(v_parent_status) = 'BAGGED' AND EXISTS (
            SELECT 1 FROM public.tournament_stage_resume_receipts rr
             WHERE rr.tournament_id = NEW.tournament_id AND rr.completed_at IS NULL))
      OR (upper(v_parent_status) = 'RUNNING' AND EXISTS (
            SELECT 1 FROM public.tournament_stage_resume_receipts rr
             WHERE rr.tournament_id = NEW.tournament_id))
    ) THEN
      RAISE EXCEPTION
        'STALE_TOURNAMENT_STAGE_TABLE: table % was not made by a stage resume in progress',
        NEW.table_id
        USING ERRCODE = '23514';
    END IF;
  ELSIF NEW.origin_kind = 'legacy' THEN$n$;
BEGIN
  definition := pg_get_functiondef('public.trg_lock_and_classify_tournament_table()'::regprocedure);
  IF (length(definition) - length(replace(definition, cls_old, ''))) / length(cls_old) <> 1 THEN
    RAISE EXCEPTION 'TOURNAMENT_TABLE_CLASSIFIER_ANCHOR_CHANGED' USING ERRCODE = '55000';
  END IF;
  EXECUTE replace(definition, cls_old, cls_new);

  definition := pg_get_functiondef('public.trg_validate_tournament_table_origin()'::regprocedure);
  IF (length(definition) - length(replace(definition, val_old, ''))) / length(val_old) <> 1 THEN
    RAISE EXCEPTION 'TOURNAMENT_TABLE_ORIGIN_VALIDATOR_ANCHOR_CHANGED' USING ERRCODE = '55000';
  END IF;
  EXECUTE replace(definition, val_old, val_new);
END
$install$;

-- Both are row triggers and cannot be called directly. They are fired through a
-- real Day 2 table insert on production's triggers by
-- scripts/dev/rehearsals/20261217213000_a_resumed_multi_day_event_settles_with_funded_entries.verify.sql,
-- and the plpgsql_check gate covers every branch of both bodies.
-- @probe-exempt: public.trg_lock_and_classify_tournament_table is a BEFORE INSERT row trigger on tournament tables; the funded multi-day settlement rehearsal fires it through a real Day 2 table insert for a BAGGED event with a resume in progress
-- @probe-exempt: public.trg_validate_tournament_table_origin is a deferred row trigger on tournament_table_origins; the funded multi-day settlement rehearsal fires it at the commit of a real Day 2 table insert

COMMIT;
