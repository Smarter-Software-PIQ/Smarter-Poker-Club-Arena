-- 20261231041759_a_refused_scheduled_event_tells_its_manager_why.sql
--
-- Version reserved by scripts/new-migration.mjs.
--
-- A REFUSED SCHEDULED EVENT TELLS ITS MANAGER WHY (2026-12-31)
--
-- On 2026-12-30 a standalone club's owner saved a second daily event whose
-- insert was refused every minute for hours, and nobody in the club was told.
-- 20261231005323 fixed that one cause. Every other refusal still reached only
-- the server log and, inside the last hour, the staff alert table.
--
-- One row per refused occurrence, written by the engine when the reason
-- changes and removed when the occurrence is created. The table is separate
-- from tournament_schedules because every signed-in player may read that table,
-- and from financial_alerts because that is the staff page and holds only
-- occurrences due within the hour.
--
-- Only a manager of the schedule (fn_can_manage_tournament_schedule) can read
-- it, through one function. It returns a short machine code; the client owns
-- the sentence. A row stops being shown, with no write, when the schedule is
-- edited (updated_at moves), switched off or deleted, and when the occurrence
-- exists.
--
-- Safe with the engine that is running now: it neither reads nor writes this
-- table, so the function answers with no rows until the next engine release.
--
-- Regression: tests/unit/aRefusedScheduleTellsItsManager.pg.test.ts.
--
-- @live-proof: to_regclass('public.tournament_schedule_refusals') IS NOT NULL AND to_regprocedure('public.fn_ca_tournament_schedule_refusals(uuid,uuid)') IS NOT NULL AND NOT has_table_privilege('authenticated','public.tournament_schedule_refusals','SELECT')

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

CREATE TABLE public.tournament_schedule_refusals (
  occurrence_key text PRIMARY KEY,
  schedule_id uuid NOT NULL REFERENCES public.tournament_schedules(id) ON DELETE CASCADE,
  occurrence_start timestamptz,
  reason text NOT NULL CHECK (reason ~ '^[a-z0-9_]{1,64}$'),
  schedule_updated_at timestamptz,
  refused_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX tournament_schedule_refusals_schedule
  ON public.tournament_schedule_refusals (schedule_id);

COMMENT ON TABLE public.tournament_schedule_refusals IS
  '2026-12-31: scheduled tournament occurrences the engine could not create, with a machine code. Written by the engine only; read by the schedule''s managers through fn_ca_tournament_schedule_refusals.';

ALTER TABLE public.tournament_schedule_refusals ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.tournament_schedule_refusals FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.tournament_schedule_refusals TO service_role;

-- One row per schedule: its next refused start, or the last one missed in the
-- past week when nothing later was refused. A caller who does not manage a
-- schedule gets no row for it.
CREATE FUNCTION public.fn_ca_tournament_schedule_refusals(p_club_id uuid, p_union_id uuid)
RETURNS TABLE (
  schedule_id uuid,
  schedule_name text,
  reason text,
  occurrence_start timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
  SELECT DISTINCT ON (s.id) s.id, s.name, r.reason, r.occurrence_start
    FROM public.tournament_schedules s
    JOIN public.tournament_schedule_refusals r ON r.schedule_id = s.id
   WHERE (CASE WHEN p_union_id IS NULL THEN s.club_id = p_club_id ELSE s.union_id = p_union_id END)
     AND s.active
     AND r.schedule_updated_at IS NOT DISTINCT FROM s.updated_at
     AND (r.occurrence_start IS NULL OR r.occurrence_start > now() - interval '7 days')
     AND NOT EXISTS (
       SELECT 1 FROM public.tournament_schedule_spawns p
        WHERE p.tournament_id IS NOT NULL
          AND (p.spawn_key = r.occurrence_key
               OR (r.occurrence_start IS NULL AND p.schedule_id = s.id
                   AND p.created_at > r.refused_at)))
     AND public.fn_can_manage_tournament_schedule(s.union_id, s.club_id, auth.uid())
   ORDER BY s.id, (r.occurrence_start < now()) NULLS FIRST,
            abs(extract(epoch FROM r.occurrence_start - now()))
$function$;

COMMENT ON FUNCTION public.fn_ca_tournament_schedule_refusals(uuid, uuid) IS
  '2026-12-31: why a club''s (or union''s) recurring schedules could not put an event on the board. Answers only the schedule''s own managers.';

REVOKE ALL ON FUNCTION public.fn_ca_tournament_schedule_refusals(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_tournament_schedule_refusals(uuid, uuid) TO authenticated, service_role;

DO $post$
BEGIN
  -- Nobody is signed in here, so nobody manages anything.
  IF EXISTS (SELECT 1 FROM public.tournament_schedules s,
       LATERAL public.fn_ca_tournament_schedule_refusals(s.club_id, s.union_id)) THEN
    RAISE EXCEPTION 'a refusal was shown to a caller who manages nothing';
  END IF;
  IF has_table_privilege('authenticated', 'public.tournament_schedule_refusals', 'SELECT')
     OR has_table_privilege('anon', 'public.tournament_schedule_refusals', 'SELECT')
     OR has_function_privilege('anon', 'public.fn_ca_tournament_schedule_refusals(uuid,uuid)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.fn_ca_tournament_schedule_refusals(uuid,uuid)', 'EXECUTE')
     OR NOT has_table_privilege('service_role', 'public.tournament_schedule_refusals', 'SELECT')
     OR NOT has_table_privilege('service_role', 'public.tournament_schedule_refusals', 'INSERT')
     OR NOT has_table_privilege('service_role', 'public.tournament_schedule_refusals', 'UPDATE')
     OR NOT has_table_privilege('service_role', 'public.tournament_schedule_refusals', 'DELETE')
     OR has_table_privilege('service_role', 'public.tournament_schedule_refusals', 'TRUNCATE') THEN
    RAISE EXCEPTION 'the refusal grants are wrong';
  END IF;
END $post$;

COMMIT;
