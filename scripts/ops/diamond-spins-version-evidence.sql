-- READ-ONLY. The evidence behind scripts/ci/diamond-spins-version-register.json.
-- Run it against production before adding a Diamond Spins contract version or
-- dropping a versioned object (owner ruling 2026-12-22: clean up every dead
-- version after every update). It writes nothing and never reads chip_ledger.
--
-- 1. How many stored rounds each version of each game holds.
SELECT 'wheel' AS game,
       COALESCE(receipt_v2 ->> 'contract_version', segment_version::text) AS version,
       count(*) AS stored_rounds, min(created_at)::date AS first_round, max(created_at)::date AS last_round
  FROM public.wheel_spins GROUP BY 1, 2
UNION ALL
SELECT 'crash', COALESCE(payout_version::text, 'unversioned'), count(*), min(created_at)::date, max(created_at)::date
  FROM public.crash_rounds GROUP BY 1, 2
UNION ALL
SELECT 'choice', COALESCE(payout_version::text, 'unversioned'), count(*), min(created_at)::date, max(created_at)::date
  FROM public.diamond_choice_rounds GROUP BY 1, 2
UNION ALL
SELECT 'plinko', table_version::text, count(*), min(created_at)::date, max(created_at)::date
  FROM public.plinko_drops GROUP BY 1, 2
 ORDER BY 1, 2;

-- 2. Every versioned Diamond Spins function, the functions whose body names it
--    and the browser roles that can call it. No caller, no browser role and no
--    stored round under its version: it is dead, drop it.
WITH versioned AS (
  SELECT p.oid, p.proname
    FROM pg_proc p
   WHERE p.pronamespace = 'public'::regnamespace
     AND p.proname ~ '^(fn_wheel|fn_crash|fn_choice|fn_plinko|fn_diamond_bonus)_.*v[0-9]+(_|$)'
)
SELECT v.oid::regprocedure AS object,
       (SELECT string_agg(DISTINCT q.oid::regprocedure::text, ', ')
          FROM pg_proc q JOIN pg_namespace n ON n.oid = q.pronamespace
         WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
           AND q.oid <> v.oid
           AND q.prosrc ~ ('\m' || v.proname || '\M')) AS named_by,
       has_function_privilege('authenticated', v.oid, 'EXECUTE') AS authenticated_can_call,
       has_function_privilege('anon', v.oid, 'EXECUTE') AS anon_can_call
  FROM versioned v
 ORDER BY 1;

-- 3. Every stored round of every version still answers through its door.
SELECT 'wheel' AS game, COALESCE(s.receipt_v2 ->> 'contract_version', 'segment ' || s.segment_version) AS version,
       count(*) AS rounds,
       count(*) FILTER (WHERE COALESCE((public.fn_wheel_spin_result(s) ->> 'ok')::boolean, false)) AS answered
  FROM public.wheel_spins s GROUP BY 1, 2
UNION ALL
SELECT 'crash', COALESCE(r.payout_version::text, 'unversioned'), count(*),
       count(*) FILTER (WHERE COALESCE((public.fn_crash_round_result(r) ->> 'ok')::boolean, false)
                           OR public.fn_crash_round_result(r) ? 'pending_prize')
  FROM public.crash_rounds r GROUP BY 1, 2
UNION ALL
SELECT 'choice', COALESCE(r.payout_version::text, 'unversioned'), count(*),
       count(*) FILTER (WHERE COALESCE((public.fn_choice_result(r) ->> 'ok')::boolean, false))
  FROM public.diamond_choice_rounds r GROUP BY 1, 2
UNION ALL
SELECT 'plinko', d.table_version::text, count(*),
       count(*) FILTER (WHERE COALESCE((public.fn_plinko_drop_result(d) ->> 'ok')::boolean, false))
  FROM public.plinko_drops d GROUP BY 1, 2
 ORDER BY 1, 2;
