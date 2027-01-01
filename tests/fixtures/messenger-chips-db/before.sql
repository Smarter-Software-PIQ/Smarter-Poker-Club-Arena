-- What production's cashier doors need around them, on top of union-crossing-db's tables.
-- Nothing here reaches production. Stand-ins are for rules other suites prove: promo play-through,
-- weekly payout rounds, horse club assignment and the second factor.
CREATE TABLE auth.sessions (id uuid PRIMARY KEY, not_after timestamptz);
CREATE TABLE public.cashier_rpc_operation_intents (
  operation_id uuid PRIMARY KEY, actor_user_id uuid, action text, club_id uuid, operation_intent jsonb,
  intent_fingerprint text, receipt jsonb, created_at timestamptz DEFAULT clock_timestamp(), completed_at timestamptz);
CREATE TABLE public.chip_requests (id uuid DEFAULT gen_random_uuid() PRIMARY KEY, club_id uuid, op_id uuid);
CREATE TABLE public.engine_maintenance_break (
  id boolean DEFAULT true PRIMARY KEY, phase text, announced_at timestamptz DEFAULT now(), break_started_at timestamptz,
  break_ends_at timestamptz, reason text, declared_by text, updated_at timestamptz DEFAULT now(),
  enforce_freeze boolean DEFAULT false, ownership_token uuid);
CREATE TABLE public.ca_launch_accounting_boundaries (scope_kind text, scope_id uuid, cutoff_at timestamptz, undone_at timestamptz);
DROP FUNCTION public.fn_ca_launch_accounting_cutoff(text, uuid);
CREATE FUNCTION public.fn_active_maintenance_release_boundary() RETURNS timestamptz LANGUAGE sql AS $$ SELECT NULL::timestamptz $$;
CREATE FUNCTION public.fn_ca_emergency_money_freeze_active() RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
CREATE FUNCTION public.fn_ca_second_factor_required() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT false $$;
CREATE FUNCTION public.fn_ca_horse_club_refusal(uuid, uuid, uuid, boolean) RETURNS text LANGUAGE sql AS $$ SELECT NULL::text $$;
CREATE FUNCTION public.fn_ca_promo_move_owned_wallet(uuid, numeric) RETURNS void LANGUAGE sql AS $$ SELECT $$;
CREATE FUNCTION smarter_private.agent_transferable(p_club uuid, p_user uuid, p_balance numeric, p_leg uuid DEFAULT NULL)
  RETURNS numeric LANGUAGE sql AS $$ SELECT p_balance $$;
CREATE FUNCTION smarter_private.retired_club_owns_final_round(uuid, timestamptz, integer[]) RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
CREATE FUNCTION smarter_private.weekly_payout_owned_money_write(text) RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
-- The ledger's own vocabulary and amount rules, as production has them. fn_ca_declare_ledger reads the first two.
ALTER TABLE public.chip_ledger
  ADD CONSTRAINT chip_ledger_category_check CHECK (category = ANY (ARRAY['buyin'::text, 'cashout'::text, 'rake'::text, 'commission'::text, 'transfer'::text, 'player_funding'::text, 'agent_funding'::text, 'mint'::text, 'burn'::text, 'legacy_seed_reconcile'::text, 'rakeback'::text, 'settlement'::text, 'tournament_buyin'::text, 'tournament_prize'::text, 'bounty'::text, 'adjustment'::text, 'refund'::text, 'addon'::text, 'rebuy'::text, 'table_cashout'::text, 'tournament_refund'::text, 'bbj_contribution'::text, 'bbj_payout'::text, 'promo'::text, 'promo_release'::text, 'promo_send'::text, 'credit_draw'::text, 'credit_repayment'::text, 'insurance'::text, 'spin_entry'::text, 'spin_prize'::text, 'overlay'::text, 'correction'::text, 'reversal'::text, 'escrow_hold'::text, 'escrow_release'::text, 'treasury_transfer'::text, 'horse_funding'::text, 'fee'::text, 'eco'::text, 'pnl_settlement'::text, 'union_send'::text, 'cashier_send'::text, 'cashier_claim_back'::text, 'ticket_issue'::text, 'ticket_redeem'::text, 'club_opening_allocation'::text, 'leaderboard_payout'::text, 'club_bank_send'::text, 'club_bank_claim'::text, 'agent_send'::text, 'agent_claim'::text, 'union_settlement'::text, 'wheel_prize'::text, 'plinko_prize'::text, 'crash_prize'::text, 'crossing_prize'::text, 'mines_prize'::text])),
  ADD CONSTRAINT chip_ledger_from_type_check CHECK (from_type = ANY (ARRAY['player_wallet'::text, 'club_treasury'::text, 'union_bank'::text, 'agent_wallet'::text, 'system_mint'::text, 'system_burn'::text, 'table_stack'::text, 'promo_wallet'::text, 'club_wallet'::text, 'union_wallet'::text, 'bbj_pool'::text, 'spin_reserve'::text, 'insurance_bank'::text, 'escrow'::text, 'prize_liability'::text, 'bounty_liability'::text, 'rakeback_payable'::text, 'refund_payable'::text, 'settlement_suspense'::text, 'issuance_reserve'::text, 'chip_retirement'::text, 'credit_facility'::text, 'credit_receivable'::text, 'opening_setup'::text, 'leaderboard_round'::text])),
  ADD CONSTRAINT chip_ledger_exact_scale CHECK (amount = round(amount, 2));
