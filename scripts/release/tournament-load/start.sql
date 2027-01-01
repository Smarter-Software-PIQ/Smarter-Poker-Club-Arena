-- Set when the event starts: well ahead before the engine boots (the frozen copy
-- may be an hour old), and in a few seconds once it is live.
\set ON_ERROR_STOP on
\if :{?starts_in}
\else
\set starts_in '15 seconds'
\endif
-- The freeze rehearsal (scripts/ci/freeze-rehearsal) plays short and deep stacks.
\if :{?starting_chips}
\else
\set starting_chips NULL
\endif
CREATE TEMP TABLE trigger_modes AS
SELECT tgname, tgenabled FROM pg_trigger WHERE tgrelid = 'public.tournaments'::regclass AND NOT tgisinternal;
BEGIN;
ALTER TABLE public.tournaments DISABLE TRIGGER USER;
UPDATE public.tournaments SET start_time = now() + :'starts_in'::interval,
       starting_chips = coalesce(:starting_chips, starting_chips) WHERE id = :tournament;
SELECT format('ALTER TABLE public.tournaments %s TRIGGER %I',
              CASE tgenabled WHEN 'D' THEN 'DISABLE' WHEN 'O' THEN 'ENABLE'
                             WHEN 'R' THEN 'ENABLE REPLICA' ELSE 'ENABLE ALWAYS' END, tgname)
  FROM trigger_modes \gexec
COMMIT;
