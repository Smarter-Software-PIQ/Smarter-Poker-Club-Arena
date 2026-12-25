-- The spending count and the report that reads it, as production held them on 2026-12-23. Loaded by
-- test-diamond-activity-cap-postgres.mjs before the budget line migration installs.
CREATE OR REPLACE FUNCTION public.fn_ca_diamond_engine_spent(p_period text, p_engine text)
 RETURNS bigint
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  -- The frozen baseline plus everything appended since. One number, one definition, read by the
  -- rule and by the report alike.
  SELECT COALESCE((SELECT b.spent_diamonds FROM public.diamond_reward_budgets b
                    WHERE b.period = p_period AND b.engine = p_engine), 0)
       + COALESCE((SELECT SUM(s.amount) FROM public.ca_diamond_engine_spend s
                    WHERE s.period = p_period AND s.engine = p_engine), 0);
$function$;
CREATE OR REPLACE FUNCTION public.fn_ca_diamond_budget_reality(p_period text DEFAULT NULL::text)
 RETURNS TABLE(period text, engine text, budgeted bigint, actual numeric, ratio numeric, verdict text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_now text := to_char((now() AT TIME ZONE 'America/Chicago'), 'YYYY-MM');
BEGIN
  IF COALESCE(auth.role(), 'service_role') <> 'service_role' THEN
    RAISE EXCEPTION 'service_role required';
  END IF;

  RETURN QUERY
  WITH ref AS (
    -- What each engine ACTUALLY issued in the most recent complete-enough month we have, which is
    -- the only honest thing to judge a plan against.
    SELECT b.period AS per, b.engine AS eng,
           public.fn_ca_diamond_engine_spent(b.period, b.engine)::numeric AS act,
           b.budget_diamonds AS bud
      FROM public.diamond_reward_budgets b
     WHERE p_period IS NULL OR b.period = p_period)
  SELECT r.per, r.eng, r.bud, r.act,
         CASE WHEN r.bud IS NULL OR r.bud = 0 THEN NULL
              ELSE round(r.act / r.bud, 2) END,
         CASE
           WHEN r.bud IS NULL THEN
             'NO PLAN SET. Refuses nobody either way (ruling 21); this is simply unstated.'
           WHEN r.act = 0 AND r.bud = 0 THEN 'Nothing budgeted, nothing issued.'
           WHEN r.bud = 0 AND r.act > 0 THEN
             'BUDGETED ZERO, ISSUED ' || r.act || '. The plan says this engine does not exist.'
           WHEN r.act > r.bud THEN
             'ALREADY OVER: issued ' || r.act || ' against a plan of ' || r.bud || ' ('
             || round(r.act / NULLIF(r.bud, 0), 1) || 'x). The plan is fiction.'
           WHEN r.per > v_now AND r.bud > 0 AND EXISTS (
                  SELECT 1 FROM public.diamond_reward_budgets q
                   WHERE q.engine = r.eng AND q.period < r.per
                     AND public.fn_ca_diamond_engine_spent(q.period, q.engine) > r.bud * 2)
             THEN 'FUTURE PLAN BELOW PAST ACTUAL. A previous month issued more than twice this '
                  || 'plan, so it will read as over on the day it starts.'
           ELSE 'Plausible: issued ' || r.act || ' against a plan of ' || r.bud || '.'
         END
    FROM ref r
   ORDER BY r.per DESC, (CASE WHEN r.bud IS NULL THEN 0 ELSE r.act / NULLIF(r.bud, 0) END) DESC NULLS LAST;
END $function$;
