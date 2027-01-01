-- One statement: NEW.amount and NEW.delta are both read for every row, whatever CASE
-- answers, so it fails on every write to either table.
CREATE OR REPLACE FUNCTION public.ca_fixture_row_written() RETURNS trigger LANGUAGE plpgsql AS $f$
DECLARE v numeric;
BEGIN
  v := CASE WHEN TG_TABLE_NAME = 'ca_fixture_rake' THEN NEW.amount ELSE NEW.delta END;
  INSERT INTO public.ca_fixture_days (day, total) VALUES (NEW.day, v);
  RETURN NULL;
END $f$;
