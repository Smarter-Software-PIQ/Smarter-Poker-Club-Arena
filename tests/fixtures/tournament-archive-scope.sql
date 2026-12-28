-- Run only in a fresh, disposable PostgreSQL cluster with -v migration=/absolute/path.
\set ON_ERROR_STOP on
CREATE TABLE public.clubs (id uuid PRIMARY KEY);
CREATE TABLE public.tournaments (
  id uuid PRIMARY KEY, club_id uuid, union_id uuid, status text,
  variant text, is_xmtt boolean, ended_at timestamptz, is_private boolean DEFAULT false
);
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
GRANT USAGE ON SCHEMA public TO authenticated;
GRANT SELECT ON public.clubs, public.tournaments TO authenticated;
CREATE FUNCTION pg_temp.key(n int) RETURNS uuid LANGUAGE sql IMMUTABLE AS
  $$ SELECT lpad(n::text, 32, '0')::uuid $$;
CREATE FUNCTION public.fn_poker_can_read_games(uuid) RETURNS boolean LANGUAGE sql STABLE AS
  $$ SELECT $1 = ANY(current_setting('test.readable')::uuid[]) $$;
ALTER TABLE public.tournaments ENABLE ROW LEVEL SECURITY;
CREATE POLICY visible ON public.tournaments FOR SELECT TO authenticated USING (
  NOT is_private AND ((club_id IS NULL AND union_id IS NULL)
  OR public.fn_poker_can_read_games(coalesce(union_id, club_id)))
);
\i :migration
\i :filters
INSERT INTO public.clubs SELECT pg_temp.key(i) FROM generate_series(1,16) i;
-- A large unrelated history should yield nothing for a member of an empty club.
INSERT INTO public.tournaments (id, club_id, union_id, status, variant, is_xmtt, ended_at)
SELECT pg_temp.key(i), pg_temp.key(4 + i%13), CASE WHEN i%2=1 THEN pg_temp.key(4 + i%13) END, 'COMPLETED',
  -- A skewed history like production, dominated by Spin and Sit & Go.
  CASE WHEN i%997 = 0 THEN 'freezeout' WHEN i%401 = 0 THEN 'satellite'
       WHEN i%503 = 0 THEN 'bounty' WHEN i%607 = 0 THEN 'progressive_bounty'
       WHEN i%701 = 0 THEN 'mystery_bounty' WHEN i%887 = 0 THEN 'rebuy'
       WHEN i%5 < 2 THEN 'sng' ELSE 'spin' END, i%251 = 0, now()
FROM generate_series(10001,60000) i;
ANALYZE public.clubs;
ANALYZE public.tournaments;
SET ROLE anon;
DO $$
BEGIN
  PERFORM public.fn_ca_tournament_archive_page('all');
  RAISE EXCEPTION 'Anonymous archive read succeeded';
EXCEPTION WHEN insufficient_privilege THEN NULL;
END $$;
RESET ROLE;
SET ROLE authenticated;
SELECT set_config('test.readable', ARRAY[pg_temp.key(3)]::text, false);
DO $$
BEGIN
  IF has_function_privilege('anon', 'public.fn_ca_tournament_archive_page(text)', 'EXECUTE')
     OR (SELECT prosecdef FROM pg_proc WHERE oid='public.fn_ca_tournament_archive_page(text)'::regprocedure)
  THEN RAISE EXCEPTION 'Archive must be invoker-only and inaccessible to anon'; END IF;
  IF EXISTS (SELECT FROM public.fn_ca_tournament_archive_page('all'))
  THEN RAISE EXCEPTION 'Empty club leaked history'; END IF;
END $$;
-- SET search_path on the function prevents inlining. Inspect the actual query
-- as the caller so the planner must account for row security.
DO $$
DECLARE
  body text;
  plan json;
BEGIN
  SELECT prosrc INTO STRICT body FROM pg_proc
  WHERE oid = 'public.fn_ca_tournament_archive_page(text)'::regprocedure;
  EXECUTE 'EXPLAIN (FORMAT JSON) ' || replace(body,'p_type',quote_literal('all')) INTO plan;
  IF plan::text ~ '"Node Type": "Seq Scan",[^{]*"Relation Name": "tournaments"'
     OR plan::text !~ '"Index Cond": "[^"]*club_id = '
     OR plan::text !~ '"Index Cond": "[^"]*union_id = '
     OR plan::text !~ '"Index Cond": "[^"]*club_id IS NULL'
  THEN RAISE EXCEPTION 'Archive must seek club, union and global rows under RLS: %', plan; END IF;
END $$;
RESET ROLE;

-- Club 1 and union 2 each have more than one page of interleaved finishes.
INSERT INTO public.tournaments (id, club_id, union_id, status, variant, is_xmtt, ended_at)
SELECT pg_temp.key(i), pg_temp.key(CASE WHEN i%2=0 THEN 1 ELSE 4 END),
       CASE WHEN i%2=1 THEN pg_temp.key(2) END, 'COMPLETED','mtt',false,
       '2026-01-01 UTC'::timestamptz + (i/4)*interval '1 minute'
FROM generate_series(1,240) i;
INSERT INTO public.tournaments VALUES
  (pg_temp.key(301), NULL, NULL, 'COMPLETED', 'spin', false, '2026-03-01 UTC', false),
  (pg_temp.key(302), pg_temp.key(4), pg_temp.key(2), 'COMPLETED', 'spin', true, '2025-01-01 UTC', false),
  (pg_temp.key(303), pg_temp.key(1), pg_temp.key(4), 'COMPLETED', 'spin', true, '2026-05-01 UTC', false),
  (pg_temp.key(304), pg_temp.key(1), NULL, 'COMPLETED', 'spin', true, '2026-06-01 UTC', true),
  (pg_temp.key(305), pg_temp.key(1), NULL, 'RUNNING', 'spin', true, '2026-07-01 UTC', false),
  (pg_temp.key(306), pg_temp.key(1), NULL, 'COMPLETED', 'mtt', true, '2025-02-01 UTC', false);

SET ROLE authenticated;
SELECT set_config('test.readable', ARRAY[pg_temp.key(1),pg_temp.key(2)]::text, false);
DO $$
BEGIN
  IF ARRAY(SELECT id FROM public.fn_ca_tournament_archive_page('all'))
     IS DISTINCT FROM ARRAY[pg_temp.key(301)] || ARRAY(SELECT pg_temp.key(i) FROM generate_series(240,142,-1) i)
  THEN RAISE EXCEPTION 'Expected global row and 99 most recent visible finishes, with ties by id'; END IF;
  IF ARRAY(SELECT id FROM public.fn_ca_tournament_archive_page('spin'))
     IS DISTINCT FROM ARRAY[pg_temp.key(301), pg_temp.key(302)]
  THEN RAISE EXCEPTION 'Spin visibility, union precedence or filter before limit failed'; END IF;
  IF ARRAY(SELECT id FROM public.fn_ca_tournament_archive_page('xmtt'))
     IS DISTINCT FROM ARRAY[pg_temp.key(306), pg_temp.key(302)]
  THEN RAISE EXCEPTION 'XMTT must use is_xmtt and include older qualifying events'; END IF;
END $$;
RESET ROLE;
-- Most events belong to a different type. A recent-first scan can visit
-- every one of them before finding an absent type. Check actual execution,
-- including a reused generic plan, rather than the names of idle branches.
SET plan_cache_mode = force_generic_plan;
SET ROLE authenticated;
SELECT set_config('test.readable', ARRAY[pg_temp.key(4)]::text, false);
DO $$
DECLARE
  body text;
  plan jsonb;
  mode text;
  active text[];
BEGIN
  SELECT prosrc INTO STRICT body FROM pg_proc
  WHERE oid = 'public.fn_ca_tournament_archive_page(text)'::regprocedure;
  EXECUTE 'PREPARE archive_filtered(text) AS ' || replace(body,'p_type','$1');
  FOREACH mode IN ARRAY ARRAY['freezeout','xmtt'] LOOP
    EXECUTE format('EXPLAIN (ANALYZE, FORMAT JSON, TIMING OFF) EXECUTE archive_filtered(%L)',mode) INTO plan;
    SELECT array_agg(node->>'Index Name') INTO active
    FROM jsonb_path_query(plan, 'strict $.** ? (@."Actual Loops" > 0)') AS node
    WHERE node->>'Index Name' LIKE 'idx_ca_completed_archive_%';
    IF active IS NULL OR NOT (active @> CASE WHEN mode='xmtt'
      THEN ARRAY['idx_ca_completed_archive_club_xmtt','idx_ca_completed_archive_union_xmtt']
      ELSE ARRAY['idx_ca_completed_archive_club_variant','idx_ca_completed_archive_union_variant'] END)
      OR active && ARRAY['idx_ca_completed_archive_club','idx_ca_completed_archive_union']
    THEN RAISE EXCEPTION 'Archive % read the wrong history, active indexes %', mode, active; END IF;
  END LOOP;
  DEALLOCATE archive_filtered;
END $$;
RESET ROLE;
RESET plan_cache_mode;
