-- A statement trigger that reads its transition tables, as
-- fn_ca_alert_resolution_reaches_the_incident does on financial_alerts.
CREATE TABLE public.ca_fixture_alert (id integer PRIMARY KEY, resolved boolean NOT NULL DEFAULT false);
CREATE TABLE public.ca_fixture_closed (alert_id integer);
CREATE FUNCTION public.ca_fixture_alerts_closed() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN RETURN NULL; END $f$;
CREATE TRIGGER ca_fixture_alerts_closed AFTER UPDATE ON public.ca_fixture_alert
  REFERENCING OLD TABLE AS ca_fixture_old NEW TABLE AS ca_fixture_new
  FOR EACH STATEMENT EXECUTE FUNCTION public.ca_fixture_alerts_closed();
