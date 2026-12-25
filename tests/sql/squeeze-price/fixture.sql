-- Added after the price migration: production's own deduct_diamonds and journal classifier in place
-- of the stand-in the earlier fixtures use, with the tables they touch, so a charge is read back
-- from the ledger and a short balance is really refused. Test fixture only.
\set ON_ERROR_STOP on
DROP FUNCTION public.deduct_diamonds(uuid, integer, text, text, text, text, jsonb, integer);
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS diamond_balance bigint,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz;
CREATE TABLE public.diamond_transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES public.profiles(id),
  type text NOT NULL, description text, reference_id text, created_at timestamptz DEFAULT now(),
  transaction_type text, source text, metadata jsonb DEFAULT '{}'::jsonb, counterparty text,
  issuance_class text, amount bigint NOT NULL, balance_after bigint);
CREATE UNIQUE INDEX idx_diamond_transactions_reference_id
  ON public.diamond_transactions (reference_id) WHERE reference_id IS NOT NULL;
CREATE TABLE public.diamond_bonus_spin_tickets (id uuid, user_id uuid, funded_at timestamptz);
CREATE TABLE public.ca_mint_ledger (
  op_id text, action text, asset text, holder_type text, holder_id uuid, amount numeric);
CREATE FUNCTION public.fn_ca_consume_purchase_lots(p_user_id uuid, p_amount bigint)
 RETURNS bigint LANGUAGE sql AS $$ SELECT p_amount $$;
-- Any call means a writer left the ledger class for the classifier to guess.
CREATE TABLE public.fixture_incidents (code text);
CREATE FUNCTION public.fn_ca_diamond_incident(
  p_code text, p_severity text, p_user uuid, p_amount numeric, p_writer text, p_detail jsonb)
 RETURNS void LANGUAGE sql AS $$ INSERT INTO public.fixture_incidents VALUES (p_code) $$;
