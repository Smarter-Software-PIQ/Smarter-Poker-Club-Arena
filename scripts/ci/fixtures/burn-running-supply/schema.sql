-- Isolated PostgreSQL only: the tables and helpers public.fn_ca_burn touches.
CREATE SCHEMA auth;
CREATE SCHEMA smarter_private;
CREATE ROLE anon;
CREATE ROLE authenticated;
CREATE ROLE service_role;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT NULL::uuid $$;
CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql AS $$ SELECT 'service_role' $$;
GRANT USAGE ON SCHEMA auth TO service_role;
CREATE TABLE profiles (id uuid PRIMARY KEY, role text, username text, full_name text, diamonds numeric);
INSERT INTO profiles VALUES (md5('ann')::uuid, 'user', 'ann', NULL, 500), (md5('bob')::uuid, 'user', 'bob', NULL, 80);
CREATE TABLE clubs (id uuid PRIMARY KEY, name text, chip_treasury numeric);
INSERT INTO clubs VALUES (md5('club')::uuid, 'Club', 900);
CREATE TABLE unions (id uuid PRIMARY KEY, name text);
CREATE TABLE union_wallets (union_id uuid, chip_balance numeric, updated_at timestamptz);
CREATE TABLE diamond_purchase_lots (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, issued bigint, consumed bigint DEFAULT 0,
  refunded bigint DEFAULT 0, arena_reserved bigint DEFAULT 0, frozen_at timestamptz, created_at timestamptz DEFAULT now());
CREATE TABLE ca_diamond_house (id int PRIMARY KEY, balance numeric, updated_at timestamptz);
INSERT INTO ca_diamond_house VALUES (1, 100, now());
CREATE TABLE ca_op_claims (op_id text, fn_name text, claimed_by uuid, result jsonb, finalized_at timestamptz,
  PRIMARY KEY (op_id, fn_name));
CREATE TABLE diamond_transactions (id uuid DEFAULT gen_random_uuid(), user_id uuid, type text, transaction_type text,
  amount numeric, balance_after numeric, description text, source text, metadata jsonb, counterparty text,
  issuance_class text, reference_id text);
CREATE TABLE chip_ledger (id uuid DEFAULT gen_random_uuid(), idempotency_key text);
CREATE TABLE chip_transactions (club_id uuid, from_user_id uuid, to_user_id uuid, amount numeric,
  transaction_type text, notes text, balance_after numeric);
CREATE TABLE ca_mint_ledger (op_id text UNIQUE, action text, asset text, holder_type text, holder_id uuid,
  holder_label text, amount numeric, balance_before numeric, balance_after numeric, supply_after numeric, reason text,
  performed_by uuid, performed_by_label text, chip_ledger_id uuid, diamond_tx_id uuid);
CREATE FUNCTION fn_ca_mint_supply(p_asset text) RETURNS numeric LANGUAGE sql STABLE AS $$
  SELECT COALESCE(SUM(CASE WHEN action = 'mint' THEN amount ELSE -amount END), 0)
    FROM public.ca_mint_ledger WHERE asset = p_asset $$;
-- Production's version also clears the claim; what the burn answers is the third argument.
CREATE FUNCTION fn_ca_release_claim(p_fn text, p_op text, p_answer jsonb) RETURNS jsonb LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM ca_op_claims WHERE op_id = p_op AND fn_name = p_fn;
  RETURN p_answer;
END $$;
-- Production writes this leg from the treasury trigger; the key is what the burn looks up.
CREATE FUNCTION fn_ca_declare_ledger(text, text, text, uuid, p_key text, text) RETURNS void LANGUAGE sql AS $$
  INSERT INTO chip_ledger (idempotency_key) VALUES (p_key) $$;
