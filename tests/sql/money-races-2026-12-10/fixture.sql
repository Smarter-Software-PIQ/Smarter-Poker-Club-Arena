-- Scratch database for the 2026-12-10 money-race proof: the minimal surface
-- fn_promo_disburse touches. Columns are the ones the function reads/writes.
CREATE ROLE authenticator LOGIN NOINHERIT;
CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS;
GRANT anon, authenticated, service_role TO authenticator;
CREATE SCHEMA auth;
GRANT USAGE ON SCHEMA public, auth TO anon, authenticated, service_role;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $f$
  SELECT (NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid $f$;
CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $f$
  SELECT NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role' $f$;
GRANT EXECUTE ON FUNCTION auth.uid(), auth.role() TO PUBLIC;

CREATE TABLE public.unions (id uuid PRIMARY KEY, owner_id uuid);
CREATE TABLE public.union_wallets (union_id uuid PRIMARY KEY, promo_wallet numeric NOT NULL DEFAULT 0, updated_at timestamptz);
CREATE TABLE public.clubs (id uuid PRIMARY KEY, owner_id uuid, union_id uuid, is_union boolean DEFAULT false,
  promo_balance numeric DEFAULT 0, updated_at timestamptz);
CREATE TABLE public.union_clubs (union_id uuid, club_id uuid);
CREATE TABLE public.club_members (club_id uuid, user_id uuid, role text DEFAULT 'player', status text DEFAULT 'active',
  chip_balance numeric DEFAULT 0, updated_at timestamptz, PRIMARY KEY (club_id, user_id));
CREATE TABLE public.chip_transactions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), club_id uuid, from_user_id uuid,
  to_user_id uuid, amount numeric, transaction_type text, notes text, metadata jsonb, balance_after numeric,
  created_at timestamptz DEFAULT now());
CREATE TABLE public.chip_ledger (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), performed_by uuid, from_type text,
  from_entity_id uuid, from_label text, to_type text, to_entity_id uuid, to_label text, amount numeric, category text,
  club_id uuid, union_id uuid, description text, pre_from_balance numeric, post_from_balance numeric,
  pre_to_balance numeric, post_to_balance numeric);
CREATE TABLE public.union_wallet_transactions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), union_id uuid, club_id uuid,
  wallet text, direction text, amount numeric, balance_after numeric, tx_type text, notes text, created_by uuid);

-- The ledger declaration only sets session context; its vocabulary check is
-- outside this proof.
CREATE FUNCTION public.fn_ca_declare_ledger(p_category text, p_counterparty text, p_counterparty_entity uuid DEFAULT NULL,
  p_settlement_id uuid DEFAULT NULL, p_idempotency_key text DEFAULT NULL, p_autoskip_tables text[] DEFAULT NULL)
  RETURNS void LANGUAGE sql AS 'SELECT NULL::void';

-- The Midway-shaped union: owner O, two member clubs, one player in both.
INSERT INTO public.unions VALUES ('fade0000-0000-0000-0000-000000000001', '0a000000-0000-0000-0000-00000000000a');
INSERT INTO public.union_wallets VALUES ('fade0000-0000-0000-0000-000000000001', 1000, now());
INSERT INTO public.clubs (id, owner_id) VALUES
  ('c1000000-0000-0000-0000-000000000001', '0c000000-0000-0000-0000-00000000000c'),
  ('c2000000-0000-0000-0000-000000000002', '0c000000-0000-0000-0000-00000000000c');
INSERT INTO public.union_clubs VALUES
  ('fade0000-0000-0000-0000-000000000001', 'c1000000-0000-0000-0000-000000000001'),
  ('fade0000-0000-0000-0000-000000000001', 'c2000000-0000-0000-0000-000000000002');
INSERT INTO public.club_members (club_id, user_id) VALUES
  ('c1000000-0000-0000-0000-000000000001', 'b0000000-0000-0000-0000-00000000000b'),
  ('c2000000-0000-0000-0000-000000000002', 'b0000000-0000-0000-0000-00000000000b');

CREATE SCHEMA t;
CREATE TABLE t.results (phase text, name text, got text, want text, ok boolean);
CREATE FUNCTION t.expect(p_phase text, p_name text, p_got text, p_want text) RETURNS void LANGUAGE sql AS
  $f$ INSERT INTO t.results VALUES (p_phase, p_name, p_got, p_want, p_got IS NOT DISTINCT FROM p_want) $f$;
