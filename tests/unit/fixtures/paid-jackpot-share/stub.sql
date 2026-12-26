DO $r$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role; END IF;
END $r$;
CREATE SCHEMA smarter_private;
CREATE TABLE public.financial_alerts (id uuid PRIMARY KEY, source text, severity text DEFAULT 'warning', message text DEFAULT '', context jsonb, resolved boolean DEFAULT false, resolved_at timestamptz, resolution text, created_at timestamptz DEFAULT now());
CREATE TABLE public.union_accounting_runs (scope_kind text, scope_id uuid, period_start timestamptz, period_end timestamptz, status text, result jsonb, finished_at timestamptz, attempts integer);
CREATE TABLE public.lightning_instance (cluster_id uuid, state text, deadline_at timestamptz);
CREATE TABLE public.cash_games (id uuid, cluster_mode text);
CREATE TABLE public.cash_cluster_events (game_id uuid, at timestamptz, kind text);
CREATE FUNCTION public.fn_lightning_config(uuid) RETURNS jsonb LANGUAGE sql AS $$ SELECT '{}'::jsonb $$;
CREATE TABLE public.bbj_payouts (id uuid PRIMARY KEY, table_id uuid, hand_number bigint, kind text, total_amount numeric, created_at timestamptz DEFAULT now());
CREATE TABLE public.bbj_payout_recipients (payout_id uuid, user_id uuid, amount numeric, UNIQUE (payout_id, user_id));
CREATE TABLE public.bbj_unclaimed_shares (id uuid DEFAULT gen_random_uuid(), payout_id uuid, table_id uuid, user_id uuid, amount numeric(14,2), paid_at timestamptz);
CREATE TABLE public.pending_fee_distributions (kind text, table_id uuid, hand_number bigint, resolved_at timestamptz);
CREATE TABLE smarter_private.hand_submission_dispositions (table_id uuid, hand_number bigint, permit_id uuid, disposition text, submission_id uuid, PRIMARY KEY (table_id, hand_number));
CREATE TABLE public.hand_history (id uuid DEFAULT gen_random_uuid(), table_id uuid, hand_number bigint);
