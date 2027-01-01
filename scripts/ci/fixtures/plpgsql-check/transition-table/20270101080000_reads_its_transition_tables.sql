CREATE OR REPLACE FUNCTION public.ca_fixture_alerts_closed() RETURNS trigger LANGUAGE plpgsql AS $f$
BEGIN
  INSERT INTO public.ca_fixture_closed (alert_id)
  SELECT n.id FROM ca_fixture_new n JOIN ca_fixture_old o ON o.id = n.id WHERE n.resolved AND NOT o.resolved;
  RETURN NULL;
END $f$;
