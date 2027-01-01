-- It asks for the table, and the one statement after it is wrong for both: rake has
-- no delta and wallet has no amount. The two messages differ; the statement is one.
CREATE OR REPLACE FUNCTION public.ca_fixture_row_written() RETURNS trigger LANGUAGE plpgsql AS $f$
DECLARE v text;
BEGIN
  IF TG_TABLE_NAME = 'ca_fixture_rake' THEN
    v := 'rake';
  END IF;
  INSERT INTO public.ca_fixture_days (day, total) VALUES (NEW.day, NEW.amount + NEW.delta);
  RETURN NULL;
END $f$;
