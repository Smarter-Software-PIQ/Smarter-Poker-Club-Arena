-- @live-proof: (SELECT count(*) = 1 FROM pg_catalog.pg_index x JOIN pg_catalog.pg_class i ON i.oid = x.indexrelid WHERE x.indisvalid AND x.indisready AND x.indislive AND i.relnamespace = 'public'::regnamespace AND i.relname = 'training_question_cache_solver_node_idx')
-- @large-table-index-ok: Concurrent build on public.training_question_cache (85,489 rows, 188 MB heap); one full read of the same three keys takes about one second on production.
--
-- A HAND AUDIT FINDS ITS SOLVER QUESTION BY INDEX (2027-01-01).
--
-- WHAT WAS WRONG. World Hub's hand audit (src/lib/training/handAuditEngine.js,
-- findQuestion) looks up one cached solver question for each decision a player
-- made, by street, hero position and hero hand inside question_data. Its comment
-- says that signature is indexed. No such index has ever existed, so every lookup
-- read the whole table and unpacked every question: 1,057 ms and 154,655 pages a
-- call on average over 3,673 calls. One audit sends six at a time, 366 in a minute
-- at 01:04Z on January 1.
--
-- WHAT CHANGES. The three keys the lookup filters on are indexed. The same rows
-- are returned. No row, grant or function is changed, and the poker engine does
-- not read this table.
--
-- Street and position come first so the practice drill (custom-drill.js), which
-- filters on those two alone, can use the index as well.
--
-- Regression: tests/a-hand-audit-finds-its-question-by-index.pg.law.test.ts.
CREATE INDEX CONCURRENTLY IF NOT EXISTS training_question_cache_solver_node_idx
  ON public.training_question_cache (
    (question_data -> 'scenario' ->> 'street'),
    (question_data -> 'scenario' ->> 'heroPosition'),
    (question_data -> 'scenario' ->> 'heroHand')
  );

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';
DO $verify$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_catalog.pg_index x
      JOIN pg_catalog.pg_class i ON i.oid = x.indexrelid
     WHERE x.indrelid = 'public.training_question_cache'::regclass
       AND x.indisvalid
       AND x.indisready
       AND x.indislive
       AND i.relname = 'training_question_cache_solver_node_idx'
  ) THEN
    RAISE EXCEPTION 'training_question_cache_solver_node_idx is missing or invalid';
  END IF;
END
$verify$;
COMMIT;
