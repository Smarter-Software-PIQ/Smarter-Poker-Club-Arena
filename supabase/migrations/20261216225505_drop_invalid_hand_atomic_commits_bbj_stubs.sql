-- @install-window: daily-maintenance
-- @locks: public.hand_atomic_commits
-- @live-proof: to_regclass('public.ca_club_bbj_only_commit_receipt_span') IS NULL AND to_regclass('public.ca_club_bbj_only_commit_span') IS NULL AND to_regclass('public.ca_club_bbj_only_commit_span_nov9') IS NULL AND to_regclass('public.ca_club_bbj_only_receipt_budget_span') IS NULL AND EXISTS (SELECT 1 FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relname = 'ca_club_bbj_only_receipt_measured_span' AND i.indisvalid AND i.indisready AND i.indislive)
--
-- 20261216225505_drop_invalid_hand_atomic_commits_bbj_stubs.sql
--
-- Reserved by scripts/reserve-migration-version.sh on 2026-12-16 22:55:05 UTC.
--
-- DROP FOUR LEGACY INVALID BBJ INDEX STUBS ON public.hand_atomic_commits
--
-- WHAT WAS OBSERVED (production catalog audit, 2026-12-16 22:30Z):
--   Four failed historical CREATE INDEX CONCURRENTLY attempts left INVALID
--   index stubs on public.hand_atomic_commits:
--     1. ca_club_bbj_only_commit_receipt_span (oid 393943925, indisvalid=false, indisready=false)
--     2. ca_club_bbj_only_commit_span         (oid 393552986, indisvalid=false, indisready=false)
--     3. ca_club_bbj_only_commit_span_nov9    (oid 393708610, indisvalid=false, indisready=false)
--     4. ca_club_bbj_only_receipt_budget_span (oid 394197985, indisvalid=false, indisready=true)
--
-- WHY THEY MUST LEAVE AND WHY NOTHING LOSES A PLAN:
--   1. Postgres maintains indisready = true indexes (ca_club_bbj_only_receipt_budget_span)
--      on every hand_atomic_commits write even though indisvalid = false prevents
--      the planner from ever scanning them.
--   2. public.hand_atomic_commits ALREADY has the valid, ready, live replacement
--      index public.ca_club_bbj_only_receipt_measured_span (indisvalid=true,
--      indisready=true, indislive=true) covering the exact same GiST span predicate.
--   3. DROP INDEX takes ACCESS EXCLUSIVE on public.hand_atomic_commits (metadata
--      unlink only, 8 kB per stub, zero table scan), so it installs exclusively
--      inside the 04:00 America/Chicago daily maintenance freeze.
--   4. Fail-closed guard: refuses if ca_club_bbj_only_receipt_measured_span is
--      missing or invalid, OR if any of the four target stubs is valid, unique,
--      primary, replica identity, or constraint-backed.

BEGIN;

SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '5s';

DO $verify_invalid_bbj_stubs$
DECLARE
  v_cover oid := to_regclass('public.ca_club_bbj_only_receipt_measured_span');
  v_stub_name text;
  v_stub oid;
  v_rec record;
BEGIN
  IF v_cover IS NULL OR NOT EXISTS (
    SELECT 1
      FROM pg_index i
     WHERE i.indexrelid = v_cover
       AND i.indrelid = 'public.hand_atomic_commits'::regclass
       AND i.indisvalid
       AND i.indisready
       AND i.indislive
  ) THEN
    RAISE EXCEPTION 'ca_club_bbj_only_receipt_measured_span_missing_or_invalid: refusing to drop stubs'
      USING ERRCODE = '55000';
  END IF;

  FOREACH v_stub_name IN ARRAY ARRAY[
    'public.ca_club_bbj_only_commit_receipt_span',
    'public.ca_club_bbj_only_commit_span',
    'public.ca_club_bbj_only_commit_span_nov9',
    'public.ca_club_bbj_only_receipt_budget_span'
  ] LOOP
    v_stub := to_regclass(v_stub_name);
    IF v_stub IS NOT NULL THEN
      SELECT i.indrelid, i.indisvalid, i.indisunique, i.indisprimary, i.indisreplident
        INTO v_rec
        FROM pg_index i
       WHERE i.indexrelid = v_stub;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'invalid_stub_not_an_index: % (oid %)', v_stub_name, v_stub
          USING ERRCODE = '55000';
      END IF;
      IF v_rec.indrelid <> 'public.hand_atomic_commits'::regclass THEN
        RAISE EXCEPTION 'invalid_stub_wrong_table: % on %', v_stub_name, v_rec.indrelid::regclass
          USING ERRCODE = '55000';
      END IF;
      IF v_rec.indisvalid THEN
        RAISE EXCEPTION 'refusing_to_drop_valid_index: % is valid', v_stub_name
          USING ERRCODE = '55000';
      END IF;
      IF v_rec.indisunique OR v_rec.indisprimary OR v_rec.indisreplident THEN
        RAISE EXCEPTION 'refusing_to_drop_constraint_or_identity_index: %', v_stub_name
          USING ERRCODE = '55000';
      END IF;
      IF EXISTS (SELECT 1 FROM pg_constraint WHERE conindid = v_stub) THEN
        RAISE EXCEPTION 'refusing_to_drop_constraint_backed_index: %', v_stub_name
          USING ERRCODE = '55000';
      END IF;
    END IF;
  END LOOP;
END $verify_invalid_bbj_stubs$;

DROP INDEX IF EXISTS public.ca_club_bbj_only_commit_receipt_span;
DROP INDEX IF EXISTS public.ca_club_bbj_only_commit_span;
DROP INDEX IF EXISTS public.ca_club_bbj_only_commit_span_nov9;
DROP INDEX IF EXISTS public.ca_club_bbj_only_receipt_budget_span;

COMMIT;
