-- The question is true for both tables, so the sum runs and fails for both.
CREATE OR REPLACE FUNCTION public.ca_fixture_row_written() RETURNS trigger LANGUAGE plpgsql AS $f$
DECLARE v numeric;
BEGIN
  IF TG_TABLE_NAME IS NOT NULL THEN v := NEW.amount + NEW.delta; END IF;
  INSERT INTO public.ca_fixture_days (day, total) VALUES (NEW.day, v);
  RETURN NULL;
END $f$;
