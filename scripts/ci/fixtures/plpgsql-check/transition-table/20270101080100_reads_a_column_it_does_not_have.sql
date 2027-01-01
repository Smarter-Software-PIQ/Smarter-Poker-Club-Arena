CREATE OR REPLACE FUNCTION public.ca_fixture_alerts_closed() RETURNS trigger LANGUAGE plpgsql AS $f$
BEGIN
  INSERT INTO public.ca_fixture_closed (alert_id)
  SELECT n.id FROM ca_fixture_new n WHERE n.resolved_by IS NOT NULL;
  RETURN NULL;
END $f$;
