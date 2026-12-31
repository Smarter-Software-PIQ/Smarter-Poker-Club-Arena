-- 20261231050256_the_union_sweep_reads_its_own_clubs.sql
-- THE UNION SWEEP READS ITS OWN CLUBS (2026-12-30).
-- fn_union_integrity_sweep looks for player-to-player transfers in the union's
-- clubs over 24 hours. It named those clubs in two EXISTS joined by OR, which
-- the planner cannot turn into an index condition, so it walked every page of
-- idx_chip_tx_club_created (47,869 pages, 263 MB, every club since launch) and
-- threw the other clubs away. With the pages in memory the sweep took 1.0 s on
-- production; from disk, as the hourly run finds it, 24.3 s.
-- The clubs are now one array, so the index is entered at each club's own last
-- day: 14,650 pages for the same rows. The two alert closers asked the same
-- question the same way and change with it. No rule, threshold or limit changes.
-- Proof: scripts/ci/test-a-union-pair-is-two-people-postgres.py.
-- @replaces-md5: public.fn_union_integrity_sweep(uuid,integer)=9ae71ac1daaae002764253ae1c25aef7
-- @live-proof: (SELECT md5(pg_get_functiondef('public.fn_union_integrity_sweep(uuid,integer)'::regprocedure)) = '114ac85a03fc0b64377bd7bb38b02ee5')

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '60s';

DO $edit$
DECLARE
  v_sig constant regprocedure := 'public.fn_union_integrity_sweep(uuid,integer)'::regprocedure;
  v_def text := pg_get_functiondef(v_sig);
  v_before text;
BEGIN
  IF md5(v_def) IS DISTINCT FROM '9ae71ac1daaae002764253ae1c25aef7' THEN
    RAISE EXCEPTION 'union_sweep_predecessor_changed:%', md5(v_def);
  END IF;
  SELECT concat_ws('|', p.proowner::regrole, p.prosecdef, p.provolatile,
                   array_to_string(p.proconfig, ','), array_to_string(p.proacl, ','))
    INTO v_before FROM pg_proc p WHERE p.oid = v_sig;
  EXECUTE regexp_replace(v_def,
    '\(EXISTS \(SELECT 1 FROM public\.union_clubs uc\s+WHERE uc\.union_id=p_union_id AND uc\.club_id=ct\.club_id\)\s+OR EXISTS \(SELECT 1 FROM public\.clubs c\s+WHERE c\.id=p_union_id AND c\.is_union IS TRUE AND c\.id=ct\.club_id\)\)',
    'ct.club_id = ANY (ARRAY(SELECT uc.club_id FROM public.union_clubs uc WHERE uc.union_id=p_union_id
           UNION SELECT c.id FROM public.clubs c WHERE c.id=p_union_id AND c.is_union IS TRUE))', 'g');
  IF (SELECT concat_ws('|', p.proowner::regrole, p.prosecdef, p.provolatile,
                       array_to_string(p.proconfig, ','), array_to_string(p.proacl, ','))
        FROM pg_proc p WHERE p.oid = v_sig) IS DISTINCT FROM v_before THEN
    RAISE EXCEPTION 'union_sweep_security_changed';
  END IF;
  IF md5(pg_get_functiondef(v_sig)) IS DISTINCT FROM '114ac85a03fc0b64377bd7bb38b02ee5' THEN
    RAISE EXCEPTION 'union_sweep_postimage_refused:%', md5(pg_get_functiondef(v_sig));
  END IF;
END $edit$;

-- @probe-for: public.fn_union_integrity_sweep
DO $probe$
DECLARE t0 timestamptz := clock_timestamp(); u record;
BEGIN
  FOR u IN SELECT id FROM public.unions LOOP
    PERFORM public.fn_union_integrity_sweep(u.id, 24);
  END LOOP;
  IF clock_timestamp() - t0 > interval '50 seconds' THEN
    RAISE EXCEPTION 'the union sweep is not as fast as measured: %', clock_timestamp() - t0;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
