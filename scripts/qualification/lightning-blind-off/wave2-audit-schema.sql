-- Minimal isolated schema extensions and deterministic test stubs for the
-- Wave 2 Lightning Audit hardening qualification (migrations 20261213111138 and
-- 20261213111353). Applied to the throwaway PG 17 database after the Wave 1
-- (20261213053925) qualification suite finishes, right before loading the
-- remaining exact live production pre-images of all 17 functions under test.

ALTER TABLE public.cash_games
  ADD COLUMN IF NOT EXISTS union_id uuid,
  ADD COLUMN IF NOT EXISTS closed_at timestamptz,
  ADD COLUMN IF NOT EXISTS lightning_off_condition_since timestamptz,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz DEFAULT now();

ALTER TABLE public.clubs
  ADD COLUMN IF NOT EXISTS asset text NOT NULL DEFAULT 'chips',
  ADD COLUMN IF NOT EXISTS is_union boolean DEFAULT false,
  ADD COLUMN IF NOT EXISTS union_id uuid,
  ADD COLUMN IF NOT EXISTS owner_id uuid;

ALTER TABLE public.tables
  ADD COLUMN IF NOT EXISTS current_players integer DEFAULT 0,
  ADD COLUMN IF NOT EXISTS dealing_halted_at timestamptz,
  ADD COLUMN IF NOT EXISTS dealing_halted_reason text,
  ADD COLUMN IF NOT EXISTS dealing_halt_observed_at timestamptz,
  ADD COLUMN IF NOT EXISTS live_at timestamptz,
  ADD COLUMN IF NOT EXISTS small_blind numeric DEFAULT 1,
  ADD COLUMN IF NOT EXISTS big_blind numeric DEFAULT 2,
  ADD COLUMN IF NOT EXISTS game_variant text DEFAULT 'nlh';

ALTER TABLE public.table_seats
  ADD COLUMN IF NOT EXISTS sit_out_at timestamptz,
  ADD COLUMN IF NOT EXISTS time_bank_uses_remaining integer DEFAULT 4,
  ADD COLUMN IF NOT EXISTS time_bank_remaining integer DEFAULT 30;

ALTER TABLE public.lightning_pool_session
  ADD COLUMN IF NOT EXISTS hands integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS fast_folds integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS normal_folds integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS fold_and_watch integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS showdowns integer NOT NULL DEFAULT 0;

ALTER TABLE public.lightning_pool_slot
  ADD COLUMN IF NOT EXISTS hands integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS fast_folds integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS normal_folds integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS fold_and_watch integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS showdowns integer NOT NULL DEFAULT 0;

ALTER TABLE public.lightning_instance
  ADD COLUMN IF NOT EXISTS abandon_reason text,
  ADD COLUMN IF NOT EXISTS completed_at timestamptz;

ALTER TABLE public.lightning_hand
  ADD COLUMN IF NOT EXISTS hand_number bigint,
  ADD COLUMN IF NOT EXISTS host_table_id uuid,
  ADD COLUMN IF NOT EXISTS settle_request_id uuid,
  ADD COLUMN IF NOT EXISTS settle_request_hash text,
  ADD COLUMN IF NOT EXISTS settle_receipt jsonb,
  ADD COLUMN IF NOT EXISTS hand_history_id uuid;

ALTER TABLE public.lightning_hand_player
  ADD COLUMN IF NOT EXISTS stack_after numeric,
  ADD COLUMN IF NOT EXISTS net_result numeric,
  ADD COLUMN IF NOT EXISTS showed boolean,
  ADD COLUMN IF NOT EXISTS folded_at timestamptz,
  ADD COLUMN IF NOT EXISTS committed_at_fold numeric;

ALTER TABLE public.cash_cluster_conversion
  ADD COLUMN IF NOT EXISTS conversion_request_id uuid,
  ADD COLUMN IF NOT EXISTS epoch_after integer,
  ADD COLUMN IF NOT EXISTS abort_reason text,
  ADD COLUMN IF NOT EXISTS closed_at timestamptz,
  ADD COLUMN IF NOT EXISTS chips_at_commit numeric;

ALTER TABLE public.hand_state_snapshots
  ADD COLUMN IF NOT EXISTS updated_at timestamptz DEFAULT now();

ALTER TABLE public.financial_alerts
  ADD COLUMN IF NOT EXISTS resolved_by uuid;

CREATE TABLE IF NOT EXISTS public.tournaments (
  id uuid PRIMARY KEY
);

CREATE TABLE IF NOT EXISTS public.unions (
  id uuid PRIMARY KEY,
  owner_id uuid
);

CREATE TABLE IF NOT EXISTS public.union_admins (
  union_id uuid NOT NULL,
  user_id uuid NOT NULL,
  PRIMARY KEY (union_id, user_id)
);

CREATE TABLE IF NOT EXISTS public.union_clubs (
  union_id uuid NOT NULL,
  club_id uuid NOT NULL,
  PRIMARY KEY (union_id, club_id)
);

CREATE TABLE IF NOT EXISTS public.club_members (
  club_id uuid NOT NULL,
  user_id uuid NOT NULL,
  role text,
  status text,
  PRIMARY KEY (club_id, user_id)
);

CREATE TABLE IF NOT EXISTS public.engine_table_leases (
  table_id uuid PRIMARY KEY,
  instance_id text,
  lease_generation uuid,
  protocol_version integer,
  heartbeat_at timestamptz
);

CREATE TABLE IF NOT EXISTS public.lightning_cluster_drain (
  cluster_id uuid NOT NULL,
  completed_at timestamptz
);

CREATE TABLE IF NOT EXISTS public.lightning_settlement_marker (
  txid xid8,
  seat_id uuid,
  anchor_table_id uuid,
  player_id uuid,
  hand_id uuid,
  host_table_id uuid,
  hand_number bigint
);

CREATE TABLE IF NOT EXISTS public.hand_atomic_commits (
  hand_id uuid,
  table_id uuid,
  post_commit_payload jsonb
);

-- Synthetic mirror of trg_ca_financial_alert_incident (AFTER INSERT ONLY) so
-- our PG 17 proof verifies that escalating an open warning to critical fires
-- an INSERT of a fresh critical row and creates a Reliability incident.
CREATE TABLE IF NOT EXISTS public.sim_alert_incidents (
  id bigserial PRIMARY KEY,
  alert_id uuid NOT NULL,
  severity text NOT NULL,
  dedupe_key text,
  scope_id text,
  entity_id text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE OR REPLACE FUNCTION public.sim_trg_financial_alert_incident()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.severity = 'critical' AND NEW.resolved IS NOT TRUE THEN
    INSERT INTO public.sim_alert_incidents (alert_id, severity, dedupe_key, scope_id, entity_id)
    VALUES (
      NEW.id,
      NEW.severity,
      NEW.context ->> 'dedupe_key',
      NEW.context ->> 'scope_id',
      NEW.context ->> 'entity_id'
    );
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_sim_financial_alert_incident ON public.financial_alerts;
CREATE TRIGGER trg_sim_financial_alert_incident
  AFTER INSERT ON public.financial_alerts
  FOR EACH ROW EXECUTE FUNCTION public.sim_trg_financial_alert_incident();

-- Deterministic helper stubs for atomic_seat_cashout_locked,
-- fn_cash_cluster_commit_lightning, and fn_lightning_settle_hand.
CREATE OR REPLACE FUNCTION public.fn_poker_diamond_cashout(uuid, uuid, integer)
RETURNS jsonb LANGUAGE sql AS $$SELECT jsonb_build_object('ok', true, 'diamond', true)$$;

CREATE OR REPLACE FUNCTION public.atomic_credit_wallet_and_log(
  uuid, numeric, text, text, uuid, uuid, uuid, text
)
RETURNS void LANGUAGE sql AS $$SELECT$$;

-- Locks cash_player_session FOR UPDATE just like production fn_cash_session_close
-- so AUDIT_L4 tests the exact lock ordering of atomic_seat_cashout_locked vs
-- fn_lightning_reap_expired_disconnects.
CREATE OR REPLACE FUNCTION public.fn_cash_session_close(
  p_user_id uuid, p_table_id uuid, p_stack numeric, p_reason text
)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_id uuid;
BEGIN
  SELECT id INTO v_id
    FROM public.cash_player_session
   WHERE player_id = p_user_id
     AND scope_type = 'table'
     AND scope_id = p_table_id
     AND closed_at IS NULL
   ORDER BY opened_at DESC
   LIMIT 1
   FOR UPDATE;
  IF v_id IS NOT NULL THEN
    UPDATE public.cash_player_session
       SET closed_at = clock_timestamp()
     WHERE id = v_id;
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.fn_engine_lease_stale_seconds()
RETURNS integer LANGUAGE sql IMMUTABLE AS $$SELECT 60$$;

CREATE OR REPLACE FUNCTION public.fn_cash_cluster_abort_pending_on(
  p_game_id uuid, p_request_id uuid, p_reason text
)
RETURNS jsonb LANGUAGE plpgsql AS $$
BEGIN
  UPDATE public.cash_cluster_conversion
     SET status = 'aborted', abort_reason = p_reason, closed_at = clock_timestamp()
   WHERE cluster_id = p_game_id AND conversion_request_id = p_request_id;
  RETURN jsonb_build_object('aborted', true, 'reason', p_reason);
END;
$$;

CREATE OR REPLACE FUNCTION public.fn_cash_cluster_lightning_state(p_game_id uuid)
RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object(
    'mode', (SELECT cluster_mode FROM public.cash_games WHERE id = p_game_id),
    'verdict', jsonb_build_object(
      'would_turn_on', coalesce(nullif(current_setting('test.would_turn_on', true), ''), 'true')::boolean,
      'live_eligible', 6
    ),
    'thresholds', jsonb_build_object('on', 6, 'off', 4)
  )
$$;

CREATE OR REPLACE FUNCTION public.fn_lightning_settlement_freeze(
  uuid, integer, uuid, uuid, uuid, text, jsonb
)
RETURNS void LANGUAGE sql AS $$SELECT$$;

CREATE OR REPLACE FUNCTION public.fn_lightning_hand_stats_facts(
  jsonb, uuid, uuid, uuid
)
RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$SELECT '{}'::jsonb$$;

CREATE OR REPLACE FUNCTION public.fn_ca_commit_hand_settlement(
  uuid, bigint, jsonb, numeric, numeric, text, numeric, jsonb, jsonb, text, uuid, jsonb
)
RETURNS jsonb LANGUAGE sql AS $$SELECT jsonb_build_object('ok', true, 'hand_history_id', gen_random_uuid())$$;

CREATE OR REPLACE FUNCTION sim.wave2_reset(p_hero_stack numeric DEFAULT 40, p_played integer DEFAULT 3)
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('test.would_turn_on', 'true', false);
  TRUNCATE public.tournaments, public.unions, public.union_admins, public.union_clubs,
    public.club_members, public.engine_table_leases, public.lightning_cluster_drain,
    public.lightning_settlement_marker, public.hand_atomic_commits,
    public.sim_alert_incidents, public.seat_cashout_receipts;
  PERFORM sim.wave1_reset(p_hero_stack, p_played);
END;
$$;

-- Mirror live 20261028172153 service_role permissions so PG 17 proves
-- SECURITY INVOKER functions (notably fn_lightning_reap_expired_disconnects)
-- execute cleanly under SET LOCAL ROLE service_role while direct SELECT/UPDATE
-- on smarter_private.lightning_top_up_intents is revoked (42501).
GRANT USAGE ON SCHEMA public, smarter_private TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO service_role;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO service_role;
GRANT EXECUTE ON FUNCTION smarter_private.lightning_top_up_pending(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION smarter_private.lightning_top_up_finish(uuid, uuid, text) TO service_role;
REVOKE ALL ON TABLE smarter_private.lightning_top_up_intents FROM PUBLIC, anon, authenticated, service_role;
