CREATE OR REPLACE FUNCTION public.ca_fixture_row_written() RETURNS trigger LANGUAGE plpgsql AS $f$
DECLARE v numeric;
BEGIN
  IF TG_TABLE_NAME = 'ca_fixture_rake' THEN v := NEW.amuont; ELSE v := NEW.delta; END IF;
  INSERT INTO public.ca_fixture_days (day, total) VALUES (NEW.day, v);
  RETURN NULL;
END $f$;
