-- What the safety net counter read touches, cut to the columns it uses.
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE SCHEMA smarter_private; CREATE SCHEMA extensions;
CREATE TABLE public.financial_alerts (source text, created_at timestamptz);
-- The engine's /metrics answer, as the table watch fetches it.
CREATE TABLE public.test_engine_answer (status integer, content text);
CREATE FUNCTION extensions.http_list_curlopt() RETURNS TABLE (curlopt text, value text) LANGUAGE sql AS $$ SELECT NULL::text, NULL::text WHERE false $$;
CREATE FUNCTION extensions.http_set_curlopt(text, text) RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
CREATE FUNCTION extensions.http_reset_curlopt() RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
CREATE FUNCTION extensions.http_get(text) RETURNS TABLE (status integer, content text) LANGUAGE sql AS $$ SELECT a.status, a.content FROM public.test_engine_answer a $$;
CREATE FUNCTION public.fn_platform_frozen() RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
CREATE TABLE public.engine_maintenance_break (enforce_freeze boolean, phase text, break_started_at timestamptz, break_ends_at timestamptz);
CREATE TABLE public.engine_maintenance_thaws (contract_version integer, shifted jsonb, freeze_started_at timestamptz, release_target_at timestamptz);
CREATE FUNCTION public.fn_ca_table_stall_watch_failed(timestamptz, text, integer) RETURNS jsonb LANGUAGE sql AS $$ SELECT jsonb_build_object('error', $2) $$;
CREATE FUNCTION public.fn_ca_table_stall_watch_ingest(text, timestamptz, bigint) RETURNS jsonb LANGUAGE sql AS $$ SELECT '{"table_watch":"ran"}'::jsonb /* tournament finished; it will not deal again */ $$;
CREATE TABLE smarter_private.reliability_alert_classes (id serial PRIMARY KEY, priority integer, source_pattern text, alertname_pattern text, severity_pattern text DEFAULT '%', incident_class text, default_severity text, escalate_immediately boolean, is_incident boolean, note text);
