-- Fixture for the native proof of 20261212000543 (run.sh). Runs as the
-- cluster superuser (supabase_admin), as on Supabase; postgres owns the
-- functions. pgcrypto lives in the extensions schema and smarter_private
-- exists, as in production. operational_alert_events and
-- fn_record_operational_alert are World Hub 20260913164000's definitions
-- (the Production Alerts inbox; its UNIQUE (source, event_key) included).
CREATE ROLE postgres LOGIN;
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN;
GRANT anon, authenticated, service_role TO postgres;
GRANT CREATE, USAGE ON SCHEMA public TO postgres;
GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
GRANT TEMPORARY ON DATABASE postgres TO postgres;

CREATE SCHEMA extensions;
CREATE EXTENSION pgcrypto WITH SCHEMA extensions;
GRANT USAGE ON SCHEMA extensions TO postgres, anon, authenticated, service_role;

CREATE SCHEMA smarter_private AUTHORIZATION postgres;

SET ROLE postgres;
CREATE TABLE public.operational_alert_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  source text NOT NULL CHECK (length(source) BETWEEN 1 AND 120),
  event_key text NOT NULL CHECK (length(event_key) BETWEEN 1 AND 512),
  alertname text NOT NULL CHECK (length(alertname) BETWEEN 1 AND 240),
  status text NOT NULL CHECK (status IN ('firing', 'resolved', 'info')),
  severity text NOT NULL CHECK (length(severity) BETWEEN 1 AND 40),
  payload jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object' AND octet_length(payload::text) <= 262144),
  received_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  last_received_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  delivery_count bigint NOT NULL DEFAULT 1,
  investigation_status text NOT NULL DEFAULT 'new',
  investigation jsonb NOT NULL DEFAULT '{}',
  UNIQUE (source, event_key)
);
REVOKE ALL ON public.operational_alert_events FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.operational_alert_events TO service_role;
CREATE FUNCTION public.fn_record_operational_alert(
  p_source text, p_event_key text, p_alertname text, p_status text,
  p_severity text, p_payload jsonb
) RETURNS bigint LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public AS $$
DECLARE v_id bigint;
BEGIN
  INSERT INTO public.operational_alert_events(source,event_key,alertname,status,severity,payload)
  VALUES(p_source,p_event_key,p_alertname,p_status,p_severity,p_payload)
  ON CONFLICT (source,event_key) DO UPDATE
  SET last_received_at=clock_timestamp(), delivery_count=operational_alert_events.delivery_count+1
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;
REVOKE ALL ON FUNCTION public.fn_record_operational_alert(text,text,text,text,text,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_record_operational_alert(text,text,text,text,text,jsonb) TO service_role;
RESET ROLE;
