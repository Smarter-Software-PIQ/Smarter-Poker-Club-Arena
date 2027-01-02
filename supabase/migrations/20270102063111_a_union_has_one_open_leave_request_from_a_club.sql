-- 20270102063111_a_union_has_one_open_leave_request_from_a_club.sql
--
-- A UNION HAS ONE OPEN LEAVE REQUEST FROM A CLUB (2027-01-02).
--
-- Nothing stopped two: the World Hub looked first and then wrote, so two taps
-- wrote two rows and answering one left the other open. Answered requests stay as
-- history. 'withdrawn' is the owner taking his own request back.
-- 20270102063118 is the door that answers them. The table is empty in production.
-- No engine code uses it. MONEY: none.
--
-- @live-proof: EXISTS (SELECT 1 FROM pg_catalog.pg_index x JOIN pg_catalog.pg_class i ON i.oid = x.indexrelid WHERE i.relnamespace = 'public'::regnamespace AND i.relname = 'union_leave_requests_one_open' AND x.indisunique AND x.indisvalid AND x.indisready)
-- @live-proof: EXISTS (SELECT 1 FROM pg_catalog.pg_constraint WHERE conname = 'union_leave_requests_status_check' AND pg_get_constraintdef(oid) LIKE '%withdrawn%')

CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS union_leave_requests_one_open
  ON public.union_leave_requests (union_id, club_id) WHERE status = 'pending';

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

DO $pre$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_index x
       JOIN pg_catalog.pg_class i ON i.oid = x.indexrelid
      WHERE i.relnamespace = 'public'::regnamespace
        AND i.relname = 'union_leave_requests_one_open'
        AND x.indisunique AND x.indisvalid AND x.indisready AND x.indislive) THEN
    RAISE EXCEPTION 'union_leave_requests_one_open is missing or not valid';
  END IF;
END $pre$;

ALTER TABLE public.union_leave_requests DROP CONSTRAINT union_leave_requests_status_check;
ALTER TABLE public.union_leave_requests ADD CONSTRAINT union_leave_requests_status_check
  CHECK (status = ANY (ARRAY['pending'::text, 'approved'::text, 'denied'::text, 'withdrawn'::text])) NOT VALID;
ALTER TABLE public.union_leave_requests VALIDATE CONSTRAINT union_leave_requests_status_check;

COMMIT;
