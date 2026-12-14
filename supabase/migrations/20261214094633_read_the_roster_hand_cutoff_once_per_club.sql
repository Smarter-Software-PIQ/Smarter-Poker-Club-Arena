-- The roster reads many daily facts for the same club. A bare STABLE call
-- in the row filter still executes for each fact. An uncorrelated scalar
-- subquery gives PostgreSQL an InitPlan for this statement's club cutoff.
-- Retain the exact reader, access checks, grants and null-safe comparison.
-- @live-proof: position('r.accounting_cutoff IS NOT DISTINCT FROM (SELECT public.fn_ca_launch_accounting_cutoff(''club'',p_club_id))' IN pg_get_functiondef('public.ca_club_roster_rows(uuid)'::regprocedure)) > 0
BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

DO $roster$
DECLARE
  original text := pg_get_functiondef('public.ca_club_roster_rows(uuid)'::regprocedure);
  predicate constant text := 'r.accounting_cutoff IS NOT DISTINCT FROM ';
  cutoff constant text := 'public.fn_ca_launch_accounting_cutoff(''club'',p_club_id)';
  previous constant text := predicate || cutoff;
  replacement constant text := predicate || '(SELECT ' || cutoff || ')';
BEGIN
  IF (SELECT provolatile FROM pg_proc WHERE oid =
      'public.fn_ca_launch_accounting_cutoff(text,uuid)'::regprocedure) IS DISTINCT FROM 's'
     OR position('public.ca_stats_member_record_daily_facts r' IN original) = 0
     OR array_length(string_to_array(original, previous), 1) IS DISTINCT FROM 2
     OR position(replacement IN original) > 0 THEN
    RAISE EXCEPTION 'ROSTER_HAND_CUTOFF_SOURCE_CHANGED';
  END IF;
  EXECUTE replace(original, previous, replacement);
END;
$roster$;
-- Exercise the actual Kings report reader inside the install transaction.
-- No roster fields are returned or logged.
-- @probe-for: public.ca_club_roster_rows
DO $probe$
BEGIN
  PERFORM public.ca_club_roster_rows('a41434bb-8d0c-400a-8f0d-e8b3d65afed4'::uuid);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
COMMIT;
