CREATE OR REPLACE FUNCTION public.ca_fixture_changed_rows() RETURNS trigger LANGUAGE plpgsql AS $f$
BEGIN
  -- It says TG_OP here, and asks nothing: 'TG_OP'.
  INSERT INTO public.ca_fixture_days (day, total) SELECT n.day, n.amount FROM new_rows n;
  RETURN NULL;
END $f$;
