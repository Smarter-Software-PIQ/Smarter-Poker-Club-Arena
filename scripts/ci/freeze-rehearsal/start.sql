-- When the event starts and with how many chips: well ahead before the engine
-- boots, and in a few seconds once it can deal. As
-- scripts/release/tournament-load/start.sql, the triggers are put back exactly as
-- they were: some are off in production, and one left on refuses every finish.
\set ON_ERROR_STOP on
CREATE TEMP TABLE trigger_modes AS
SELECT tgname, tgenabled FROM pg_trigger WHERE tgrelid = 'public.tournaments'::regclass AND NOT tgisinternal;
BEGIN;
ALTER TABLE public.tournaments DISABLE TRIGGER USER;
UPDATE public.tournaments
   SET start_time = now() + :'starts_in'::interval, starting_chips = coalesce(:starting_chips, starting_chips)
 WHERE id = :tournament;
SELECT format('ALTER TABLE public.tournaments %s TRIGGER %I',
              CASE tgenabled WHEN 'D' THEN 'DISABLE' WHEN 'O' THEN 'ENABLE'
                             WHEN 'R' THEN 'ENABLE REPLICA' ELSE 'ENABLE ALWAYS' END, tgname)
  FROM trigger_modes \gexec
COMMIT;
