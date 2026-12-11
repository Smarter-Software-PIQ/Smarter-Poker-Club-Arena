-- Fixture for the native proof of 20261211200557 (run.sh). Runs as the
-- cluster superuser (supabase_admin), as on Supabase; postgres owns the
-- functions. auth.sessions carries the columns the list reads;
-- fn_ca_audit_append_only is production's definition (read 2026-12-11).
CREATE ROLE postgres LOGIN;
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN;
GRANT anon, authenticated, service_role TO postgres;
GRANT CREATE, USAGE ON SCHEMA public TO postgres;
GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
GRANT TEMPORARY ON DATABASE postgres TO postgres;

CREATE SCHEMA auth AUTHORIZATION supabase_admin;
GRANT USAGE ON SCHEMA auth TO postgres, anon, authenticated, service_role;
CREATE TABLE auth.sessions (id uuid PRIMARY KEY, user_id uuid NOT NULL, not_after timestamptz);
GRANT SELECT, INSERT, DELETE ON auth.sessions TO postgres;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''),
                  (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub'))::uuid $$;
GRANT EXECUTE ON FUNCTION auth.uid() TO PUBLIC;

SET ROLE postgres;
CREATE TABLE public.ca_audit_erasure_log (id bigserial PRIMARY KEY, erased_by text, source_table text, operation text, old_row jsonb, at timestamptz DEFAULT now());
CREATE FUNCTION public.fn_ca_audit_append_only()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_erasure text := NULLIF(current_setting('app.audit_erasure', true), '');
BEGIN
  IF TG_OP = 'TRUNCATE' THEN
    RAISE EXCEPTION 'TRUNCATE on % is forbidden: sensitive-action audit tables are append-only', TG_TABLE_NAME
      USING ERRCODE = 'P0403';
  END IF;
  IF pg_trigger_depth() > 1 THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  IF v_erasure IS NOT NULL THEN
    INSERT INTO public.ca_audit_erasure_log (erased_by, source_table, operation, old_row)
    VALUES (v_erasure, TG_TABLE_NAME, TG_OP, to_jsonb(OLD));
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  RAISE EXCEPTION '% on % is forbidden: sensitive-action audit tables are append-only. Record a correction as a new row.', TG_OP, TG_TABLE_NAME
    USING ERRCODE = 'P0403';
END;
$function$;
RESET ROLE;
