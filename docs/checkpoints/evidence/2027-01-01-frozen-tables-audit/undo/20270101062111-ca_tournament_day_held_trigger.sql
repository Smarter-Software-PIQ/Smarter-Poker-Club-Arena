CREATE OR REPLACE FUNCTION smarter_private.ca_tournament_day_held_trigger()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $fn$
BEGIN
  BEGIN
    PERFORM smarter_private.ca_tournament_day_held_signal(NEW.kind, NEW.id, NEW.tournament_id, NEW.stage_no, NEW.facts);
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE IN ('40P01', '40001', '55P03', '57014', '53300') THEN
      RAISE;
    END IF;
    -- The receipt is the truth; a lost alert never undoes it.
    RAISE WARNING 'ca_tournament_day_held_trigger failed for %: %', NEW.id, SQLERRM;
  END;
  RETURN NULL;
END
$fn$;
