-- What stands around production's functions in this test: the login, and the parts of a buy-in and a cash-out that
-- have nothing to do with who a Horse is or whose chips it holds. Every balance, chair, ledger leg and guard is
-- production's own body (functions.sql, replaced.sql).
CREATE SCHEMA auth; CREATE SCHEMA smarter_private; CREATE SCHEMA extensions;
DO $$ DECLARE r text; BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN EXECUTE format('CREATE ROLE %I', r); END IF;
  END LOOP;
END $$;
GRANT USAGE ON SCHEMA public, auth, smarter_private TO anon, authenticated, service_role;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.role', true), '') $$;
CREATE TABLE public.the_break (frozen boolean NOT NULL); INSERT INTO public.the_break VALUES (false);
