-- Fixture for the club bank check proof (20261212001820): Supabase roles,
-- auth.uid() from PostgREST's claims, and the columns production's
-- fn_can_use_club_bank, fn_club_bank_role, fn_cashier_member_is_active and
-- fn_club_bank_ledger read. Club B is owned by OB; PB is a plain member; AD is
-- B's admin; S has no role in B.
CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN BYPASSRLS;
CREATE ROLE authenticator LOGIN NOINHERIT;
GRANT anon, authenticated, service_role TO authenticator;
CREATE SCHEMA auth; GRANT USAGE ON SCHEMA auth, public TO anon, authenticated, service_role;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claims', true)::jsonb->>'sub','')::uuid $$;
CREATE TABLE public.profiles (id uuid PRIMARY KEY, status text, alias text, username text, display_name text,
  first_name text, last_name text, full_name text);
CREATE TABLE public.clubs (id uuid PRIMARY KEY, owner_id uuid, name text);
CREATE TABLE public.club_members (club_id uuid, user_id uuid, role text, status text);
CREATE TABLE public.agents (club_id uuid, user_id uuid, status text);
CREATE TABLE public.chip_transactions (id uuid PRIMARY KEY, club_id uuid, amount numeric, transaction_type text,
  notes text, balance_after numeric, metadata jsonb, is_reversed boolean, reversible_until timestamptz,
  from_user_id uuid, to_user_id uuid, created_at timestamptz DEFAULT now());
INSERT INTO public.profiles (id, username) VALUES
  ('00000000-0000-0000-0000-0000000000b0','owner_b'), ('00000000-0000-0000-0000-0000000000b1','player_b'),
  ('00000000-0000-0000-0000-0000000000b2','admin_b'), ('00000000-0000-0000-0000-0000000000c5','stranger');
INSERT INTO public.clubs VALUES ('bbbbbbbb-0000-4000-8000-00000000000b','00000000-0000-0000-0000-0000000000b0','Club B');
INSERT INTO public.club_members VALUES
  ('bbbbbbbb-0000-4000-8000-00000000000b','00000000-0000-0000-0000-0000000000b0','owner','active'),
  ('bbbbbbbb-0000-4000-8000-00000000000b','00000000-0000-0000-0000-0000000000b1','player','active'),
  ('bbbbbbbb-0000-4000-8000-00000000000b','00000000-0000-0000-0000-0000000000b2','admin','active');
INSERT INTO public.chip_transactions (id, club_id, amount, transaction_type, notes, from_user_id, to_user_id) VALUES
  ('90000000-0000-0000-0000-000000000001','bbbbbbbb-0000-4000-8000-00000000000b',500,'mint','bank mint for B',
   '00000000-0000-0000-0000-0000000000b0','00000000-0000-0000-0000-0000000000b1');
