CREATE OR REPLACE FUNCTION public.ca_fixture_row_written() RETURNS trigger LANGUAGE plpgsql AS $f$
BEGIN
  INSERT INTO public.ca_fixture_days (day, total) VALUES (NEW.day, NEW.amount);
  RETURN NULL;
END $f$;
