CREATE OR REPLACE FUNCTION public.ca_fixture_changed_rows() RETURNS trigger LANGUAGE plpgsql AS $f$
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO public.ca_fixture_days (day, total) SELECT n.day, n.amount FROM new_rows n;
  ELSIF TG_OP = 'DELETE' THEN
    INSERT INTO public.ca_fixture_days (day, total) SELECT o.day, -o.amount FROM old_rows o;
  ELSE
    INSERT INTO public.ca_fixture_days (day, total) SELECT n.day, n.amount - o.amount FROM new_rows n JOIN old_rows o USING (id);
  END IF;
  RETURN NULL;
END $f$;
