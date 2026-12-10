-- Disposable native PostgreSQL fixture only. No production rows or credentials.
-- The existing Phase1 parent already owns these cluster-wide roles. Standalone
-- native qualification creates the identical roles in its new private cluster.
DO $roles$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    CREATE ROLE anon NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    CREATE ROLE authenticated NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    CREATE ROLE service_role NOLOGIN BYPASSRLS;
  END IF;
END;
$roles$;
CREATE SCHEMA auth;
CREATE TABLE auth.users (id uuid PRIMARY KEY);
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid;
$$;
GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION auth.uid() TO anon, authenticated, service_role;

CREATE TABLE public.profiles (
  id uuid PRIMARY KEY REFERENCES auth.users(id),
  settings jsonb NOT NULL DEFAULT '{}'
);
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
CREATE POLICY profiles_own_read ON public.profiles FOR SELECT TO authenticated
  USING (id = auth.uid());
GRANT SELECT ON public.profiles TO authenticated;
CREATE TABLE public.cosmetic_catalog (
  category text NOT NULL,
  asset_id text NOT NULL,
  PRIMARY KEY (category, asset_id)
);
INSERT INTO public.cosmetic_catalog VALUES ('cards_id', 'classic_blue');

CREATE TABLE public.customization_settings_mutation_receipts (
  user_id uuid NOT NULL REFERENCES auth.users(id),
  mutation_id uuid NOT NULL,
  operation text NOT NULL CHECK (operation IN ('avatar_style', 'account_settings', 'appearance')),
  request jsonb NOT NULL CHECK (jsonb_typeof(request) = 'object'),
  result jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, mutation_id)
);
ALTER TABLE public.customization_settings_mutation_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.customization_settings_mutation_receipts FROM PUBLIC, anon, authenticated;

-- Counts committed real profile writes, independently of returned RPC receipts.
CREATE TABLE public.fixture_profile_writes (id uuid NOT NULL);
CREATE FUNCTION public.fixture_count_profile_write() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO public.fixture_profile_writes VALUES (NEW.id);
  RETURN NEW;
END;
$$;
CREATE TRIGGER fixture_profile_write AFTER UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.fixture_count_profile_write();

INSERT INTO auth.users VALUES
  ('00000000-0000-4000-8000-000000000001'),
  ('00000000-0000-4000-8000-000000000002'),
  ('00000000-0000-4000-8000-000000000003');
INSERT INTO public.profiles VALUES
  ('00000000-0000-4000-8000-000000000001', '{"unrelatedOwnerField":"keep"}'),
  ('00000000-0000-4000-8000-000000000002', '{"otherOwnerField":"keep"}');
