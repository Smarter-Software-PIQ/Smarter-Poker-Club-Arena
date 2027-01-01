CREATE OR REPLACE FUNCTION public.ca_fixture_row_written() RETURNS trigger LANGUAGE plpgsql AS $f$
BEGIN
  IF TG_TABLE_NAME = 'ca_fixture_rake' THEN
    INSERT INTO public.ca_fixture_days (day, total) VALUES (NEW.day, NEW.amount);
  ELSE
    INSERT INTO public.ca_fixture_days (day, total) VALUES (NEW.day, NEW.delta);
  END IF;
  RETURN NULL;
END $f$;
