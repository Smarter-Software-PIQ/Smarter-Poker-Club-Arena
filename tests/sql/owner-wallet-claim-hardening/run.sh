#!/usr/bin/env bash
# Native PostgreSQL proof for 20261212052543 (owner wallet claim hardening:
# cache-free promo upper-bound check before live release, cumulative
# promo_locks_released across installments, strict FIFO settlement ordering,
# and live-session + 2FA + clean diagnostic cancellation on
# public.fn_cancel_owner_wallet_claim).
set -euo pipefail

HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=$(cd "$HERE/../../.." && pwd)
ORIG_MIGRATION="$ROOT/supabase/migrations/20261206045003_owner_wallet_claims_settle_available_chips.sql"
PREV_MIGRATION="$ROOT/supabase/migrations/20261212010840_owner_wallet_claim_settlement_survives_session_gate_and_expl.sql"
MIGRATION="$ROOT/supabase/migrations/20261212052543_owner_wallet_claim_live_promo_check_and_strict_fifo_settleme.sql"

if [ -n "${PG_BIN:-}" ]; then
  BIN="$PG_BIN"
else
  BIN=$(dirname "$(command -v initdb)")
fi

BASE_TMP="${TMPDIR:-/tmp}"
WORK=$(mktemp -d "${BASE_TMP%/}/owner-claim-hardening-proof.XXXXXX")
chmod 755 "$WORK"
AS=()
if [ "$(id -u)" = 0 ]; then
  chown postgres "$WORK" 2>/dev/null || true
  AS=(runuser -u postgres --)
fi
cleanup() {
  "${AS[@]}" "$BIN/pg_ctl" -D "$WORK/data" -m immediate stop >/dev/null 2>&1 || true
  rm -rf "$WORK"
}
trap cleanup EXIT

PGPORT=$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1]); s.close()')
"${AS[@]}" "$BIN/initdb" -D "$WORK/data" -A trust -U postgres >/dev/null
"${AS[@]}" "$BIN/pg_ctl" -D "$WORK/data" -o "-c listen_addresses=127.0.0.1 -p $PGPORT -c unix_socket_directories='' -c fsync=off" -l "$WORK/pg.log" -w start >/dev/null

PSQL=("$BIN/psql" -h 127.0.0.1 -p "$PGPORT" -U postgres -d postgres -v ON_ERROR_STOP=1 -q)

# 1. Build real-PostgreSQL fixture matching production promo custody, cache,
#    exit triggers, second-factor gate, live-session gate, and own-wallet move.
"${PSQL[@]}" <<'SQL'
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN;
CREATE SCHEMA auth;
CREATE SCHEMA smarter_private;

CREATE TABLE auth.sessions (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL,
  not_after timestamptz
);

CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT coalesce(
    nullif(current_setting('request.jwt.claim.sub', true), ''),
    (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')
  )::uuid
$$;

CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$
  SELECT coalesce(
    nullif(current_setting('request.jwt.claim.role', true), ''),
    (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role')
  )::text
$$;

CREATE FUNCTION public.fn_caller_is_engine() RETURNS boolean LANGUAGE sql STABLE
SET search_path TO 'pg_catalog', 'public', 'auth' AS $$
  SELECT COALESCE(auth.role(), 'service_role') = 'service_role';
$$;

CREATE TABLE public.test_flags (
  frozen boolean NOT NULL DEFAULT false,
  require_2fa boolean NOT NULL DEFAULT false,
  fee_state_calls integer NOT NULL DEFAULT 0
);
INSERT INTO public.test_flags VALUES (false, false, 0);

CREATE FUNCTION public.fn_ca_require_second_factor() RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'auth' AS $$
DECLARE req boolean;
BEGIN
  IF public.fn_caller_is_engine() THEN RETURN; END IF;
  SELECT require_2fa INTO req FROM public.test_flags LIMIT 1;
  IF coalesce(req, false) THEN
    RAISE EXCEPTION 'SECOND_FACTOR_REQUIRED: enter your authenticator code' USING ERRCODE = 'P0428';
  END IF;
END;
$$;

CREATE FUNCTION public.fn_caller_session_is_live() RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'auth' AS $$
DECLARE
  v_claims jsonb;
  v_sid uuid;
BEGIN
  IF public.fn_caller_is_engine() THEN RETURN true; END IF;
  BEGIN
    v_claims := current_setting('request.jwt.claims', true)::jsonb;
  EXCEPTION WHEN others THEN RETURN false; END;
  IF v_claims IS NULL THEN RETURN false; END IF;
  BEGIN
    v_sid := (v_claims ->> 'session_id')::uuid;
  EXCEPTION WHEN others THEN RETURN false; END;
  IF v_sid IS NULL THEN RETURN false; END IF;
  RETURN EXISTS (
    SELECT 1 FROM auth.sessions s
     WHERE s.id = v_sid AND (s.not_after IS NULL OR s.not_after > now())
  );
END;
$$;

CREATE FUNCTION public.fn_platform_frozen() RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT frozen FROM public.test_flags LIMIT 1;
$$;

CREATE TABLE public.clubs (
  id uuid PRIMARY KEY,
  owner_id uuid NOT NULL,
  asset text NOT NULL DEFAULT 'chips',
  chip_treasury numeric(20,2) NOT NULL DEFAULT 0,
  promo_balance numeric(20,2) NOT NULL DEFAULT 0
);
CREATE TABLE public.unions (id uuid PRIMARY KEY, owner_id uuid NOT NULL);
CREATE TABLE public.union_clubs (union_id uuid NOT NULL, club_id uuid NOT NULL);
CREATE TABLE public.union_wallets (union_id uuid PRIMARY KEY, chip_balance numeric(20,2) NOT NULL DEFAULT 0, promo_wallet numeric(20,2) NOT NULL DEFAULT 0);
CREATE TABLE public.club_members (
  club_id uuid NOT NULL,
  user_id uuid NOT NULL,
  chip_balance numeric(20,2) NOT NULL DEFAULT 0,
  promo_balance numeric(20,2) NOT NULL DEFAULT 0,
  PRIMARY KEY (club_id, user_id)
);
CREATE TABLE public.agents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  club_id uuid NOT NULL,
  user_id uuid NOT NULL,
  agent_wallet_balance numeric(20,2) NOT NULL DEFAULT 0,
  promo_wallet_balance numeric(20,2) NOT NULL DEFAULT 0
);
CREATE TABLE public.chip_transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  club_id uuid NOT NULL,
  transaction_type text NOT NULL,
  from_user_id uuid,
  to_user_id uuid,
  amount numeric(20,2) NOT NULL,
  notes text,
  metadata jsonb DEFAULT '{}'::jsonb,
  balance_after numeric(20,2)
);
CREATE TABLE public.chip_ledger (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  performed_by uuid,
  from_type text NOT NULL,
  from_entity_id uuid,
  from_label text,
  to_type text NOT NULL,
  to_entity_id uuid,
  to_label text,
  amount numeric(20,2) NOT NULL,
  category text NOT NULL,
  club_id uuid,
  union_id uuid,
  status text NOT NULL DEFAULT 'posted',
  idempotency_key text
);
CREATE TABLE public.cashier_rpc_operation_intents (
  operation_id uuid PRIMARY KEY,
  actor_user_id uuid NOT NULL,
  action text NOT NULL,
  club_id uuid NOT NULL,
  operation_intent jsonb NOT NULL,
  receipt jsonb,
  completed_at timestamptz
);

CREATE TABLE public.ca_promo_play_through_grants (
  id uuid PRIMARY KEY,
  club_id uuid NOT NULL,
  user_id uuid NOT NULL,
  amount numeric NOT NULL CHECK (amount > 0),
  remaining numeric NOT NULL CHECK (remaining >= 0 AND remaining <= amount),
  multiplier numeric NOT NULL DEFAULT 4 CHECK (multiplier > 0 AND multiplier <= 100),
  fee_target numeric NOT NULL DEFAULT 0,
  source_kind text NOT NULL DEFAULT 'wheel_prize',
  source_ref text NOT NULL UNIQUE,
  source_ledger_id uuid,
  funded_from_type text DEFAULT 'union_wallet',
  funded_from_id uuid,
  cycle_started_at timestamptz NOT NULL DEFAULT now(),
  granted_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz,
  closed_at timestamptz,
  close_reason text CHECK (close_reason IN ('met','expired','returned','override','spent','left_club')),
  closed_by uuid,
  close_note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((closed_at IS NULL) = (close_reason IS NULL))
);

-- Real fee-state cache modeling stale 'met_pending' entries when app.ca_promo_fee_state <> 'live'.
CREATE TABLE public.ca_promo_fee_state_cache (
  club_id uuid NOT NULL,
  user_id uuid NOT NULL,
  cached_state text NOT NULL,
  PRIMARY KEY (club_id, user_id)
);

CREATE TABLE public.ca_promo_principal_custody (
  grant_id uuid NOT NULL REFERENCES public.ca_promo_play_through_grants(id),
  kind text NOT NULL CHECK (kind IN ('player_wallet','agent_wallet','table_stack','pending_addon','ticket','event')),
  entity_id uuid NOT NULL,
  amount numeric NOT NULL CHECK (amount >= 0),
  PRIMARY KEY (grant_id, kind, entity_id)
);

CREATE TABLE public.ca_promo_profit_gates (
  grant_id uuid PRIMARY KEY REFERENCES public.ca_promo_play_through_grants(id),
  unlocked_at timestamptz
);
CREATE TABLE public.ca_promo_profit_overrides (
  grant_id uuid PRIMARY KEY REFERENCES public.ca_promo_profit_gates(grant_id),
  reviewed_by uuid NOT NULL,
  reason text NOT NULL,
  overridden_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.ca_promo_profit_custody (
  grant_id uuid NOT NULL REFERENCES public.ca_promo_profit_gates(grant_id),
  club_id uuid NOT NULL,
  user_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('player_wallet','agent_wallet','table_stack','pending_addon','event','ticket')),
  entity_id uuid NOT NULL,
  amount numeric NOT NULL CHECK (amount >= 0 AND amount = round(amount, 2)),
  PRIMARY KEY (grant_id, club_id, user_id, kind, entity_id)
);
CREATE TABLE public.ca_promo_profit_fee_phases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  grant_id uuid NOT NULL REFERENCES public.ca_promo_profit_gates(grant_id),
  source_kind text NOT NULL DEFAULT 'gift',
  source_id uuid NOT NULL DEFAULT gen_random_uuid(),
  activated_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz,
  CHECK (closed_at IS NULL OR closed_at >= activated_at)
);
CREATE TABLE public.ca_promo_integrity_cases (
  id uuid PRIMARY KEY,
  hand_id uuid NOT NULL,
  source_club_id uuid NOT NULL,
  source_user_id uuid NOT NULL,
  club_id uuid NOT NULL,
  recipient_id uuid NOT NULL,
  amount numeric NOT NULL CHECK (amount >= 0 AND amount = round(amount, 2)),
  evidence jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.ca_promo_integrity_custody (
  case_id uuid NOT NULL REFERENCES public.ca_promo_integrity_cases(id),
  club_id uuid NOT NULL,
  user_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('player_wallet','agent_wallet','table_stack','pending_addon','event','ticket')),
  entity_id uuid NOT NULL,
  amount numeric NOT NULL CHECK (amount >= 0 AND amount = round(amount, 2)),
  PRIMARY KEY (case_id, club_id, user_id, kind, entity_id)
);
CREATE TABLE public.ca_promo_integrity_releases (
  case_id uuid PRIMARY KEY REFERENCES public.ca_promo_integrity_cases(id),
  reviewed_by uuid NOT NULL,
  reason text NOT NULL,
  released_amount numeric NOT NULL CHECK (released_amount >= 0),
  reviewed_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.ca_promo_profit_integrity_overlap (
  grant_id uuid NOT NULL REFERENCES public.ca_promo_profit_gates(grant_id),
  case_id uuid NOT NULL REFERENCES public.ca_promo_integrity_cases(id),
  club_id uuid NOT NULL,
  user_id uuid NOT NULL,
  kind text NOT NULL,
  entity_id uuid NOT NULL,
  amount numeric NOT NULL CHECK (amount >= 0 AND amount = round(amount, 2)),
  PRIMARY KEY (grant_id, case_id, club_id, user_id, kind, entity_id)
);

CREATE FUNCTION public.fn_ca_promo_custody_is_conserved() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE gid uuid; held numeric; owed numeric;
BEGIN
  IF TG_TABLE_NAME='ca_promo_play_through_grants' THEN gid:=NEW.id; ELSE gid:=NEW.grant_id; END IF;
  SELECT remaining INTO owed FROM public.ca_promo_play_through_grants WHERE id=gid;
  SELECT COALESCE(sum(amount),0) INTO held FROM public.ca_promo_principal_custody WHERE grant_id=gid;
  IF held IS DISTINCT FROM owed THEN RAISE EXCEPTION 'promo_principal_custody_not_conserved' USING ERRCODE='23514'; END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER ca_promo_grant_custody_conserved
  AFTER INSERT OR UPDATE ON public.ca_promo_play_through_grants
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.fn_ca_promo_custody_is_conserved();
CREATE CONSTRAINT TRIGGER ca_promo_custody_conserved
  AFTER INSERT OR UPDATE ON public.ca_promo_principal_custody
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.fn_ca_promo_custody_is_conserved();

CREATE FUNCTION public.fn_ca_promo_profit_close_empty_phase(p_grant uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  IF EXISTS(SELECT 1 FROM public.ca_promo_play_through_grants g WHERE g.id=p_grant AND g.remaining>0 AND g.closed_at IS NULL)
   OR EXISTS(SELECT 1 FROM public.ca_promo_profit_custody c WHERE c.grant_id=p_grant AND c.amount>0) THEN RETURN; END IF;
  UPDATE public.ca_promo_profit_fee_phases SET closed_at=clock_timestamp() WHERE grant_id=p_grant AND closed_at IS NULL;
END $$;
CREATE FUNCTION public.fn_ca_promo_profit_after_principal_close() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN PERFORM public.fn_ca_promo_profit_close_empty_phase(NEW.id); RETURN NULL; END $$;
CREATE TRIGGER ca_promo_profit_principal_close
  AFTER UPDATE OF closed_at ON public.ca_promo_play_through_grants
  FOR EACH ROW WHEN (OLD.closed_at IS NULL AND NEW.closed_at IS NOT NULL)
  EXECUTE FUNCTION public.fn_ca_promo_profit_after_principal_close();

-- Cache-aware fee-state resolver matching production fn_ca_promo_shared_fee_state:
-- uses ca_promo_fee_state_cache when app.ca_promo_fee_state <> 'live'.
CREATE FUNCTION public.fn_ca_promo_play_through_state(p_club_id uuid, p_user_id uuid)
RETURNS TABLE(grant_id uuid, amount numeric, remaining numeric, fee_target numeric, cum_target numeric,
              cycle_started_at timestamptz, cycle_fees numeric, granted_at timestamptz, expires_at timestamptz, state text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  is_live boolean := coalesce(current_setting('app.ca_promo_fee_state', true), '') = 'live';
  c_state text;
BEGIN
  UPDATE public.test_flags SET fee_state_calls = fee_state_calls + 1;
  IF NOT is_live THEN
    SELECT cached_state INTO c_state FROM public.ca_promo_fee_state_cache
     WHERE club_id = p_club_id AND user_id = p_user_id;
  END IF;
  RETURN QUERY
    SELECT g.id, g.amount, g.remaining, g.fee_target, g.fee_target, g.cycle_started_at, 0::numeric,
           g.granted_at, g.expires_at,
           coalesce(c_state, CASE WHEN g.expires_at IS NOT NULL AND g.expires_at <= clock_timestamp() THEN 'expired_pending' ELSE 'locked' END)
      FROM public.ca_promo_play_through_grants g
     WHERE g.club_id = p_club_id AND g.user_id = p_user_id AND g.closed_at IS NULL
     ORDER BY g.granted_at, g.id;
END $$;

CREATE FUNCTION public.fn_ca_promo_play_through_settle(p_club_id uuid, p_user_id uuid)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  PERFORM 1 FROM public.club_members m WHERE m.club_id = p_club_id AND m.user_id = p_user_id FOR NO KEY UPDATE;
  RETURN 0;
END $$;

CREATE FUNCTION public.fn_ca_promo_profit_prelock_source(p_club uuid, p_user uuid, p_kind text, p_entity uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE scopes jsonb; r record;
BEGIN
  SELECT jsonb_agg(jsonb_build_object('club_id',s.club_id,'user_id',s.user_id) ORDER BY s.club_id,s.user_id) INTO scopes
  FROM (
    SELECT p_club club_id, p_user user_id
    UNION
    SELECT g.club_id, g.user_id FROM public.ca_promo_profit_custody c
    JOIN public.ca_promo_profit_gates w ON w.grant_id=c.grant_id AND w.unlocked_at IS NULL
    JOIN public.ca_promo_play_through_grants g ON g.id=c.grant_id
    WHERE c.user_id=p_user AND c.kind=p_kind AND c.entity_id=p_entity AND c.amount>0
      AND (c.club_id=p_club OR p_kind='table_stack')
      AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides z WHERE z.grant_id=c.grant_id)
  ) s;
  FOR r IN SELECT * FROM jsonb_to_recordset(scopes) x(club_id uuid, user_id uuid) ORDER BY club_id, user_id LOOP
    IF NOT pg_try_advisory_xact_lock(hashtextextended('ca_promo_play_through:'||r.club_id::text||':'||r.user_id::text,0)) THEN
      RAISE EXCEPTION 'original_promo_scope_busy' USING ERRCODE='55P03';
    END IF;
  END LOOP;
  PERFORM 1 FROM public.ca_promo_play_through_grants g
   WHERE EXISTS (SELECT 1 FROM jsonb_to_recordset(scopes) x(club_id uuid, user_id uuid) WHERE g.club_id=x.club_id AND g.user_id=x.user_id)
   ORDER BY g.granted_at, g.id FOR UPDATE OF g NOWAIT;
END $$;

CREATE FUNCTION public.fn_ca_promo_profit_settle(p_club uuid, p_user uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  PERFORM 1 FROM public.ca_promo_play_through_grants g WHERE g.club_id=p_club AND g.user_id=p_user ORDER BY g.granted_at,g.id FOR UPDATE;
END $$;

CREATE FUNCTION public.fn_ca_promo_locked_at(p_club uuid, p_user uuid, p_kind text, p_entity uuid)
RETURNS numeric LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.ca_promo_principal_custody c
    JOIN public.ca_promo_play_through_grants g ON g.id = c.grant_id
    WHERE g.club_id = p_club AND g.user_id = p_user AND g.closed_at IS NULL
      AND c.kind = p_kind AND c.entity_id = p_entity AND c.amount > 0
  ) THEN RETURN 0; END IF;
  RETURN (
    SELECT COALESCE(sum(c.amount), 0)
      FROM public.ca_promo_principal_custody c
      JOIN public.fn_ca_promo_play_through_state(p_club, p_user) s ON s.grant_id = c.grant_id
     WHERE c.kind = p_kind AND c.entity_id = p_entity AND s.state IN ('locked', 'expired_pending')
  );
END $$;

CREATE FUNCTION public.fn_ca_promo_profit_locked_at(p_club uuid, p_user uuid, p_kind text, p_entity uuid)
RETURNS numeric LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT COALESCE(sum(c.amount),0) FROM public.ca_promo_profit_custody c
  JOIN public.ca_promo_profit_gates g ON g.grant_id=c.grant_id AND g.unlocked_at IS NULL
  WHERE c.club_id=p_club AND c.user_id=p_user AND c.kind=p_kind AND c.entity_id=p_entity
    AND NOT EXISTS(SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id=c.grant_id);
$$;

CREATE FUNCTION public.fn_ca_promo_integrity_locked_at(p_club uuid, p_user uuid, p_kind text, p_entity uuid)
RETURNS numeric LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT COALESCE(sum(c.amount),0) FROM public.ca_promo_integrity_custody c
  WHERE c.club_id=p_club AND c.user_id=p_user AND c.kind=p_kind AND c.entity_id=p_entity AND c.amount>0
    AND NOT EXISTS(SELECT 1 FROM public.ca_promo_integrity_releases r WHERE r.case_id=c.case_id);
$$;

CREATE FUNCTION public.fn_ca_promo_profit_overlap_at(p_club uuid, p_user uuid, p_kind text, p_entity uuid)
RETURNS numeric LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT COALESCE(sum(o.amount),0) FROM public.ca_promo_profit_integrity_overlap o
  JOIN public.ca_promo_profit_gates g ON g.grant_id=o.grant_id AND g.unlocked_at IS NULL
  WHERE o.club_id=p_club AND o.user_id=p_user AND o.kind=p_kind AND o.entity_id=p_entity
    AND NOT EXISTS(SELECT 1 FROM public.ca_promo_integrity_releases r WHERE r.case_id=o.case_id)
    AND NOT EXISTS(SELECT 1 FROM public.ca_promo_profit_overrides z WHERE z.grant_id=o.grant_id);
$$;

CREATE FUNCTION public.fn_ca_promo_restricted_at(p_club uuid, p_user uuid, p_kind text, p_entity uuid)
RETURNS numeric LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE principal numeric; profit numeric; review numeric; overlap numeric;
BEGIN
  principal:=public.fn_ca_promo_locked_at(p_club,p_user,p_kind,p_entity);
  profit:=public.fn_ca_promo_profit_locked_at(p_club,p_user,p_kind,p_entity);
  review:=public.fn_ca_promo_integrity_locked_at(p_club,p_user,p_kind,p_entity);
  overlap:=public.fn_ca_promo_profit_overlap_at(p_club,p_user,p_kind,p_entity);
  IF overlap<0 OR overlap>LEAST(profit,review) THEN RAISE EXCEPTION 'winnings_review_intersection_not_conserved'; END IF;
  RETURN principal+profit+review-overlap;
END $$;

CREATE FUNCTION public.fn_ca_promo_play_through_summary(p_club_id uuid, p_user_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT jsonb_build_object('fee_remaining', 4.00);
$$;

CREATE FUNCTION public.fn_ca_promo_move_selected_custody(
  p_club uuid, p_user uuid, p_from text, p_from_id uuid, p_to text, p_to_id uuid,
  p_amount numeric, p_reason text, p_grants uuid[]
) RETURNS numeric LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE r record; take numeric; left_to_move numeric:=p_amount; moved numeric:=0;
BEGIN
  IF p_amount IS NULL OR p_amount<0 OR p_reason NOT IN('spent','returned','expired','left_club') THEN
    RAISE EXCEPTION 'invalid_promo_custody_move';
  END IF;
  IF p_to=p_from AND p_to_id=p_from_id THEN RETURN 0; END IF;
  FOR r IN SELECT c.grant_id, c.amount FROM public.ca_promo_principal_custody c
   JOIN public.ca_promo_play_through_grants g ON g.id=c.grant_id
   WHERE g.club_id=p_club AND g.user_id=p_user AND g.closed_at IS NULL
     AND c.kind=p_from AND c.entity_id=p_from_id AND c.amount>0 AND g.id=ANY(p_grants)
   ORDER BY g.granted_at, g.id FOR UPDATE OF g, c LOOP
    EXIT WHEN left_to_move<=0;
    take:=LEAST(r.amount,left_to_move);
    IF p_to IS NOT NULL THEN
      WITH departed AS (
        UPDATE public.ca_promo_principal_custody SET amount=amount-take
         WHERE grant_id=r.grant_id AND kind=p_from AND entity_id=p_from_id RETURNING grant_id
      ) INSERT INTO public.ca_promo_principal_custody(grant_id,kind,entity_id,amount)
        SELECT departed.grant_id,p_to,p_to_id,take FROM departed
        ON CONFLICT(grant_id,kind,entity_id) DO UPDATE SET amount=ca_promo_principal_custody.amount+EXCLUDED.amount;
    ELSE
      WITH departed AS (
        UPDATE public.ca_promo_principal_custody SET amount=amount-take
         WHERE grant_id=r.grant_id AND kind=p_from AND entity_id=p_from_id RETURNING grant_id
      ) UPDATE public.ca_promo_play_through_grants SET remaining=remaining-take,
        closed_at=CASE WHEN remaining=take THEN clock_timestamp() ELSE NULL END,
        close_reason=CASE WHEN remaining=take THEN p_reason ELSE NULL END
        WHERE id IN (SELECT grant_id FROM departed);
    END IF;
    moved:=moved+take; left_to_move:=left_to_move-take;
  END LOOP;
  RETURN moved;
END $$;

CREATE FUNCTION public.fn_ca_promo_move_custody(
  p_club uuid, p_user uuid, p_from text, p_from_id uuid, p_to text, p_to_id uuid,
  p_amount numeric, p_reason text DEFAULT 'spent'
) RETURNS numeric LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE ids uuid[];
BEGIN
  IF p_amount IS NULL OR p_amount <= 0 OR p_from_id IS NULL THEN RETURN 0; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.ca_promo_play_through_grants g
    JOIN public.ca_promo_principal_custody c ON c.grant_id = g.id
    WHERE g.club_id = p_club AND g.user_id = p_user AND g.closed_at IS NULL
      AND c.kind = p_from AND c.entity_id = p_from_id AND c.amount > 0
  ) THEN RETURN 0; END IF;
  SELECT array_agg(s.grant_id) INTO ids
    FROM public.fn_ca_promo_play_through_state(p_club, p_user) s
   WHERE s.state IN ('locked', 'expired_pending');
  RETURN public.fn_ca_promo_move_selected_custody(
    p_club, p_user, p_from, p_from_id, p_to, p_to_id, p_amount, p_reason, ids
  );
END $$;

CREATE FUNCTION public.fn_ca_promo_profit_move_grant(
  p_grant uuid, p_club uuid, p_user uuid, p_from text, p_from_id uuid, p_to text, p_to_id uuid,
  p_amount numeric, p_to_club uuid DEFAULT NULL, p_to_user uuid DEFAULT NULL
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  IF p_amount IS NULL OR p_amount<0 OR p_amount<>round(p_amount,2)
   OR (p_to IS NULL) IS DISTINCT FROM (p_to_id IS NULL) THEN RAISE EXCEPTION 'invalid_original_winnings_movement'; END IF;
  IF COALESCE(p_to_user,p_user)<>p_user THEN RAISE EXCEPTION 'winnings_cannot_transfer_to_another_player'; END IF;
  IF p_amount=0 OR (p_from=p_to AND p_from_id=p_to_id AND COALESCE(p_to_club,p_club)=p_club) THEN RETURN; END IF;
  PERFORM 1 FROM public.ca_promo_play_through_grants WHERE id=p_grant FOR UPDATE;
  UPDATE public.ca_promo_profit_custody SET amount=amount-p_amount
   WHERE grant_id=p_grant AND club_id=p_club AND user_id=p_user
     AND kind=p_from AND entity_id=p_from_id AND amount>=p_amount;
  IF NOT FOUND THEN RAISE EXCEPTION 'original_winnings_position_missing'; END IF;
  IF p_to IS NOT NULL THEN
    INSERT INTO public.ca_promo_profit_custody VALUES(p_grant,COALESCE(p_to_club,p_club),p_user,p_to,p_to_id,p_amount)
    ON CONFLICT(grant_id,club_id,user_id,kind,entity_id) DO UPDATE SET amount=public.ca_promo_profit_custody.amount+EXCLUDED.amount;
  ELSE
    PERFORM public.fn_ca_promo_profit_close_empty_phase(p_grant);
  END IF;
END $$;

CREATE FUNCTION public.fn_ca_promo_profit_follow_integrity(
  p_case uuid, p_club uuid, p_user uuid, p_from text, p_from_id uuid, p_to text, p_to_id uuid,
  p_to_club uuid, p_to_user uuid, p_case_before numeric, p_amount numeric
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE r record; overlap numeric; leftover numeric; n numeric; destination text; destination_id uuid;
BEGIN
  IF p_from=p_to AND p_from_id=p_to_id AND p_club=p_to_club AND p_user=p_to_user THEN RETURN; END IF;
  SELECT COALESCE(sum(o.amount),0) INTO overlap FROM public.ca_promo_profit_integrity_overlap o
  JOIN public.ca_promo_profit_gates g ON g.grant_id=o.grant_id AND g.unlocked_at IS NULL
  WHERE o.case_id=p_case AND o.club_id=p_club AND o.user_id=p_user AND o.kind=p_from AND o.entity_id=p_from_id
    AND NOT EXISTS(SELECT 1 FROM public.ca_promo_profit_overrides z WHERE z.grant_id=o.grant_id);
  leftover:=LEAST(overlap,GREATEST(p_amount-(p_case_before-overlap),0));
  IF p_to IS NOT NULL AND p_to_user=p_user THEN destination:=p_to; destination_id:=p_to_id; END IF;
  FOR r IN SELECT o.* FROM public.ca_promo_profit_integrity_overlap o
   JOIN public.ca_promo_profit_gates g ON g.grant_id=o.grant_id AND g.unlocked_at IS NULL
   JOIN public.ca_promo_play_through_grants original ON original.id=o.grant_id
   WHERE o.case_id=p_case AND o.club_id=p_club AND o.user_id=p_user AND o.kind=p_from AND o.entity_id=p_from_id
     AND o.amount>0 AND NOT EXISTS(SELECT 1 FROM public.ca_promo_profit_overrides z WHERE z.grant_id=o.grant_id)
   ORDER BY original.granted_at, original.id FOR UPDATE OF o LOOP
    EXIT WHEN leftover<=0; n:=LEAST(r.amount,leftover);
    UPDATE public.ca_promo_profit_integrity_overlap SET amount=amount-n
     WHERE grant_id=r.grant_id AND case_id=p_case AND club_id=p_club AND user_id=p_user AND kind=p_from AND entity_id=p_from_id;
    IF destination IS NOT NULL THEN
      INSERT INTO public.ca_promo_profit_integrity_overlap VALUES(r.grant_id,p_case,p_to_club,p_user,destination,destination_id,n)
      ON CONFLICT(grant_id,case_id,club_id,user_id,kind,entity_id) DO UPDATE SET amount=public.ca_promo_profit_integrity_overlap.amount+EXCLUDED.amount;
    END IF;
    PERFORM public.fn_ca_promo_profit_move_grant(r.grant_id,p_club,p_user,p_from,p_from_id,destination,destination_id,n,p_to_club,CASE WHEN destination IS NULL THEN p_user ELSE p_to_user END);
    leftover:=leftover-n;
  END LOOP;
END $$;

CREATE FUNCTION public.fn_ca_promo_integrity_move(
  p_club uuid, p_user uuid, p_from text, p_from_id uuid, p_to text, p_to_id uuid,
  p_amount numeric, p_to_club uuid DEFAULT NULL, p_to_user uuid DEFAULT NULL
) RETURNS numeric LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE r record; n numeric; leftover numeric:=p_amount; moved numeric:=0;
BEGIN
  IF p_amount IS NULL OR p_amount<0 OR (p_to IS NULL) IS DISTINCT FROM (p_to_id IS NULL) THEN
    RAISE EXCEPTION 'invalid_integrity_position_movement';
  END IF;
  IF p_to=p_from AND p_to_id=p_from_id AND COALESCE(p_to_club,p_club)=p_club AND COALESCE(p_to_user,p_user)=p_user THEN RETURN 0; END IF;
  FOR r IN SELECT c.* FROM public.ca_promo_integrity_custody c WHERE c.club_id=p_club AND c.user_id=p_user
    AND c.kind=p_from AND c.entity_id=p_from_id AND c.amount>0
    AND NOT EXISTS(SELECT 1 FROM public.ca_promo_integrity_releases x WHERE x.case_id=c.case_id)
    ORDER BY c.case_id LOOP
    EXIT WHEN leftover<=0; n:=LEAST(r.amount,leftover);
    PERFORM public.fn_ca_promo_profit_follow_integrity(r.case_id,p_club,p_user,p_from,p_from_id,p_to,p_to_id,COALESCE(p_to_club,p_club),COALESCE(p_to_user,p_user),r.amount,n);
    UPDATE public.ca_promo_integrity_custody SET amount=amount-n
     WHERE case_id=r.case_id AND club_id=p_club AND user_id=p_user AND kind=p_from AND entity_id=p_from_id;
    IF p_to IS NOT NULL THEN
      INSERT INTO public.ca_promo_integrity_custody VALUES(r.case_id,COALESCE(p_to_club,p_club),COALESCE(p_to_user,p_user),p_to,p_to_id,n)
      ON CONFLICT(case_id,club_id,user_id,kind,entity_id) DO UPDATE SET amount=public.ca_promo_integrity_custody.amount+EXCLUDED.amount;
    END IF;
    moved:=moved+n; leftover:=leftover-n;
  END LOOP;
  RETURN moved;
END $$;

-- Own-wallet custody move triggered by fn_club_wallet_claim_back on owner self-claims.
CREATE FUNCTION public.fn_ca_promo_move_owned_wallet(p_ledger uuid, p_before numeric)
RETURNS numeric LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE l public.chip_ledger%ROWTYPE; principal_before numeric; move_amt numeric;
BEGIN
  SELECT * INTO STRICT l FROM public.chip_ledger WHERE id=p_ledger;
  principal_before:=public.fn_ca_promo_locked_at(l.club_id,l.from_entity_id,l.from_type,l.from_entity_id);
  IF principal_before > p_before THEN
    RAISE EXCEPTION 'restricted_principal_exceeds_original_balance';
  END IF;
  move_amt:=LEAST(principal_before, GREATEST(l.amount - GREATEST(p_before - principal_before, 0), 0));
  IF move_amt > 0 THEN
    RETURN public.fn_ca_promo_move_custody(l.club_id,l.from_entity_id,l.from_type,l.from_entity_id,l.to_type,l.to_entity_id,move_amt,'spent');
  END IF;
  RETURN 0;
END $$;

CREATE FUNCTION public.fn_ca_promo_integrity_guard_exit(p_ledger uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE l public.chip_ledger%ROWTYPE; held numeric; promo numeric; balance numeric;
BEGIN
  SELECT * INTO STRICT l FROM public.chip_ledger WHERE id=p_ledger;
  IF l.from_type NOT IN('player_wallet','agent_wallet') THEN RETURN; END IF;
  held:=public.fn_ca_promo_integrity_locked_at(l.club_id,l.from_entity_id,l.from_type,l.from_entity_id);
  IF held<=0 THEN RETURN; END IF;
  promo:=public.fn_ca_promo_locked_at(l.club_id,l.from_entity_id,l.from_type,l.from_entity_id);
  IF l.from_type='agent_wallet' THEN
    SELECT agent_wallet_balance INTO balance FROM public.agents WHERE club_id=l.club_id AND user_id=l.from_entity_id;
  ELSE
    SELECT chip_balance INTO balance FROM public.club_members WHERE club_id=l.club_id AND user_id=l.from_entity_id;
  END IF;
  IF COALESCE(balance,0)<promo+held THEN
    RAISE EXCEPTION 'Integrity Review: % Chips Stay Held Until The Club Reviews Their Source.',trim(to_char(held,'FM999999999990.00'))
      USING ERRCODE='P0001',HINT='promo_integrity_review_hold';
  END IF;
END $$;

CREATE FUNCTION public.fn_ca_promo_profit_guard_exit(p_ledger uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE l public.chip_ledger%ROWTYPE; restricted numeric; balance numeric;
BEGIN
  SELECT * INTO STRICT l FROM public.chip_ledger WHERE id=p_ledger;
  IF l.from_type NOT IN('player_wallet','agent_wallet') OR public.fn_ca_promo_profit_locked_at(l.club_id,l.from_entity_id,l.from_type,l.from_entity_id)<=0 THEN RETURN; END IF;
  restricted:=public.fn_ca_promo_restricted_at(l.club_id,l.from_entity_id,l.from_type,l.from_entity_id);
  IF l.from_type='agent_wallet' THEN SELECT agent_wallet_balance INTO balance FROM public.agents WHERE club_id=l.club_id AND user_id=l.from_entity_id;
  ELSE SELECT chip_balance INTO balance FROM public.club_members WHERE club_id=l.club_id AND user_id=l.from_entity_id; END IF;
  IF COALESCE(balance,0)<restricted THEN
    RAISE EXCEPTION 'Promo Winnings Stay Locked Until Their Original Two-Times Fee Requirement Is Met.'
      USING ERRCODE='P0001',HINT='promo_winnings_play_through_locked';
  END IF;
END $$;

CREATE FUNCTION public.fn_ca_promo_play_through_on_exit() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE source record; locked numeric; balance numeric; s jsonb;
BEGIN
  PERFORM set_config('app.ca_promo_fee_state','live',true);
  IF EXISTS (
    SELECT 1 FROM public.ca_promo_profit_custody c
    JOIN public.ca_promo_profit_gates w ON w.grant_id=c.grant_id AND w.unlocked_at IS NULL
    WHERE c.club_id=NEW.club_id AND c.user_id=NEW.from_entity_id
      AND c.kind=NEW.from_type AND c.entity_id=NEW.from_entity_id AND c.amount>0
      AND NOT EXISTS(SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id=c.grant_id)
  ) THEN
    PERFORM public.fn_ca_promo_profit_prelock_source(NEW.club_id,NEW.from_entity_id,NEW.from_type,NEW.from_entity_id);
    FOR source IN
      SELECT DISTINCT g.club_id,g.user_id FROM public.ca_promo_profit_custody c
      JOIN public.ca_promo_profit_gates w ON w.grant_id=c.grant_id AND w.unlocked_at IS NULL
      JOIN public.ca_promo_play_through_grants g ON g.id=c.grant_id
      WHERE c.club_id=NEW.club_id AND c.user_id=NEW.from_entity_id
        AND c.kind=NEW.from_type AND c.entity_id=NEW.from_entity_id AND c.amount>0
        AND NOT EXISTS(SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id=c.grant_id)
      ORDER BY g.club_id,g.user_id
    LOOP
      PERFORM public.fn_ca_promo_profit_settle(source.club_id,source.user_id);
    END LOOP;
  END IF;
  PERFORM public.fn_ca_promo_integrity_guard_exit(NEW.id);
  PERFORM public.fn_ca_promo_profit_guard_exit(NEW.id);
  IF NOT EXISTS(SELECT 1 FROM public.ca_promo_play_through_grants WHERE club_id=NEW.club_id AND user_id=NEW.from_entity_id AND closed_at IS NULL) THEN RETURN NULL; END IF;
  PERFORM public.fn_ca_promo_play_through_settle(NEW.club_id,NEW.from_entity_id);
  locked:=public.fn_ca_promo_locked_at(NEW.club_id,NEW.from_entity_id,NEW.from_type,NEW.from_entity_id);
  IF locked<=0 THEN RETURN NULL; END IF;
  IF NEW.from_type='agent_wallet' THEN
    SELECT agent_wallet_balance INTO balance FROM public.agents WHERE club_id=NEW.club_id AND user_id=NEW.from_entity_id;
  ELSE
    SELECT chip_balance INTO balance FROM public.club_members WHERE club_id=NEW.club_id AND user_id=NEW.from_entity_id;
  END IF;
  IF COALESCE(balance,0)>=locked THEN RETURN NULL; END IF;
  IF NEW.to_type IN('club_treasury','union_wallet') OR (NEW.to_type='promo_wallet' AND (NEW.category='reversal' OR (NEW.category='club_bank_claim' AND NEW.to_entity_id=NEW.club_id))) THEN
    PERFORM public.fn_ca_promo_move_custody(NEW.club_id,NEW.from_entity_id,NEW.from_type,NEW.from_entity_id,
      NULL,NULL,locked-GREATEST(COALESCE(balance,0),0),'returned');
  ELSE
    s:=public.fn_ca_promo_play_through_summary(NEW.club_id,NEW.from_entity_id);
    RAISE EXCEPTION 'Promo Play Through: % Promo Chips Stay Locked Until % More Chips In Fees Are Paid.',
      trim(to_char(locked,'FM999999999990.00')),trim(to_char((s->>'fee_remaining')::numeric,'FM999999999990.00'))
      USING ERRCODE='P0001',HINT='promo_play_through_locked';
  END IF;
  RETURN NULL;
END $$;

CREATE CONSTRAINT TRIGGER zz_ca_promo_play_through_exit
  AFTER INSERT ON public.chip_ledger DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN (NEW.from_type='player_wallet' AND NEW.amount>0 AND NEW.club_id IS NOT NULL AND NEW.from_entity_id IS NOT NULL AND COALESCE(NEW.status,'posted')='posted'
    AND ((NEW.to_type='escrow' AND NEW.category='escrow_hold') OR NEW.to_type='agent_wallet'
      OR (NEW.to_type='player_wallet' AND NEW.category='transfer' AND NEW.to_entity_id IS DISTINCT FROM NEW.from_entity_id)
      OR NEW.to_type IN ('club_treasury','promo_wallet','union_wallet')))
  EXECUTE FUNCTION public.fn_ca_promo_play_through_on_exit();

CREATE CONSTRAINT TRIGGER zz_ca_agent_promo_exit
  AFTER INSERT ON public.chip_ledger DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN (NEW.from_type='agent_wallet' AND NEW.amount>0 AND NEW.club_id IS NOT NULL AND COALESCE(NEW.status,'posted')='posted'
    AND NEW.to_type IN ('player_wallet','agent_wallet','club_treasury','promo_wallet','union_wallet','escrow','credit_facility'))
  EXECUTE FUNCTION public.fn_ca_promo_play_through_on_exit();

CREATE FUNCTION public.fn_cashier_exact_intent_finish(p_operation uuid, p_receipt jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  IF coalesce((p_receipt ->> 'success')::boolean, false) THEN
    UPDATE public.cashier_rpc_operation_intents
       SET receipt = p_receipt, completed_at = clock_timestamp()
     WHERE operation_id = p_operation AND actor_user_id = auth.uid();
  END IF;
  RETURN p_receipt;
END $$;

CREATE FUNCTION public.fn_club_wallet_claim_back(
  p_club_id uuid, p_from_user_id uuid, p_amount numeric, p_source text,
  p_destination text, p_reason text, p_op_id uuid, p_transaction_id uuid DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  tx_id uuid;
  ledger_id uuid;
  before_holder numeric;
  after_holder numeric;
  after_dest numeric;
  dest_pool text;
  dest_entity uuid;
BEGIN
  IF NOT public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'SESSION_REVOKED: this session is signed out - sign in again' USING ERRCODE = '28000';
  END IF;
  IF p_source = 'player_wallet' THEN
    SELECT chip_balance INTO before_holder FROM public.club_members WHERE club_id = p_club_id AND user_id = p_from_user_id;
    UPDATE public.club_members SET chip_balance = chip_balance - p_amount
     WHERE club_id = p_club_id AND user_id = p_from_user_id AND chip_balance >= p_amount
    RETURNING chip_balance INTO after_holder;
  ELSE
    SELECT agent_wallet_balance INTO before_holder FROM public.agents WHERE club_id = p_club_id AND user_id = p_from_user_id;
    UPDATE public.agents SET agent_wallet_balance = agent_wallet_balance - p_amount
     WHERE club_id = p_club_id AND user_id = p_from_user_id AND agent_wallet_balance >= p_amount
    RETURNING agent_wallet_balance INTO after_holder;
  END IF;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Insufficient Chips');
  END IF;
  IF p_destination = 'agent_wallet' THEN
    UPDATE public.agents SET agent_wallet_balance = agent_wallet_balance + p_amount
     WHERE club_id = p_club_id AND user_id = auth.uid()
    RETURNING agent_wallet_balance INTO after_dest;
    dest_pool := 'agent_wallet'; dest_entity := auth.uid();
  ELSIF p_destination = 'club_bank' THEN
    UPDATE public.clubs SET chip_treasury = chip_treasury + p_amount WHERE id = p_club_id
    RETURNING chip_treasury INTO after_dest;
    dest_pool := 'club_treasury'; dest_entity := p_club_id;
  ELSE
    UPDATE public.club_members SET chip_balance = chip_balance + p_amount
     WHERE club_id = p_club_id AND user_id = auth.uid()
    RETURNING chip_balance INTO after_dest;
    dest_pool := 'player_wallet'; dest_entity := auth.uid();
  END IF;
  INSERT INTO public.chip_ledger(performed_by, from_type, from_entity_id, to_type, to_entity_id, amount, category, club_id, idempotency_key)
  VALUES (auth.uid(), p_source, p_from_user_id, dest_pool, dest_entity, p_amount, 'club_bank_claim', p_club_id, 'club_wallet_claim:' || p_op_id::text)
  RETURNING id INTO ledger_id;
  IF auth.uid() = p_from_user_id AND p_source IN ('player_wallet','agent_wallet')
     AND p_destination IN ('player_wallet','agent_wallet') AND p_source <> p_destination THEN
    PERFORM public.fn_ca_promo_move_owned_wallet(ledger_id, before_holder);
  END IF;
  INSERT INTO public.chip_transactions(club_id, transaction_type, from_user_id, to_user_id, amount)
  VALUES (p_club_id, 'club_bank_claim', p_from_user_id, auth.uid(), p_amount)
  RETURNING id INTO tx_id;
  RETURN jsonb_build_object(
    'success', true, 'replayed', false, 'transaction_id', tx_id, 'op_id', p_op_id,
    'amount', p_amount, 'source', p_source, 'destination', p_destination,
    'holder_balance_after', after_holder, 'destination_balance_after', after_dest
  );
END $$;

CREATE FUNCTION smarter_private.collect_union_owner_claim(
  p_club uuid, p_user uuid, p_source text, p_destination text, p_amount numeric,
  p_reason text, p_op uuid, p_actor uuid, p_union uuid
) RETURNS jsonb LANGUAGE plpgsql SET search_path TO 'pg_catalog' AS $$
DECLARE
  before_source numeric; after_source numeric; after_dest numeric; restricted numeric := 0; tx_id uuid;
BEGIN
  IF p_source = 'player_wallet' THEN
    SELECT chip_balance INTO before_source FROM public.club_members WHERE club_id=p_club AND user_id=p_user;
  ELSE
    SELECT agent_wallet_balance INTO before_source FROM public.agents WHERE club_id=p_club AND user_id=p_user;
  END IF;
  restricted := public.fn_ca_promo_restricted_at(p_club, p_user, p_source, p_user);
  IF before_source IS NULL OR restricted IS NULL OR before_source - restricted < p_amount THEN
    RAISE EXCEPTION 'Source has insufficient unrestricted chips';
  END IF;
  IF p_source = 'player_wallet' THEN
    UPDATE public.club_members SET chip_balance = chip_balance - p_amount WHERE club_id=p_club AND user_id=p_user RETURNING chip_balance INTO after_source;
  ELSE
    UPDATE public.agents SET agent_wallet_balance = agent_wallet_balance - p_amount WHERE club_id=p_club AND user_id=p_user RETURNING agent_wallet_balance INTO after_source;
  END IF;
  UPDATE public.union_wallets SET chip_balance = chip_balance + p_amount WHERE union_id=p_union RETURNING chip_balance INTO after_dest;
  INSERT INTO public.chip_ledger(performed_by, from_type, from_entity_id, to_type, to_entity_id, amount, category, club_id, union_id, idempotency_key)
  VALUES (p_actor, p_source, p_user, 'union_bank', p_union, p_amount, 'club_bank_claim', p_club, p_union, 'owner_wallet_installment:' || p_op::text);
  INSERT INTO public.chip_transactions(club_id, transaction_type, from_user_id, amount)
  VALUES (p_club, 'club_bank_claim', p_user, p_amount) RETURNING id INTO tx_id;
  RETURN jsonb_build_object('success', true, 'replayed', false, 'transaction_id', tx_id, 'op_id', p_op,
    'amount', p_amount, 'source', p_source, 'destination', p_destination,
    'holder_balance_after', after_source, 'destination_balance_after', after_dest);
END $$;
SQL

# Install exact 20261206045003 tables, helpers & fn_cancel_owner_wallet_claim,
# then install 20261212010840 so our starting baseline matches production byte-for-byte!
python3 - "$ORIG_MIGRATION" <<'PY' | "${PSQL[@]}"
import sys
lines = open(sys.argv[1]).read().splitlines()
def sl(a, b): return "\n".join(lines[a-1:b])
print(sl(6, 68))
print(sl(253, 342))
print(sl(395, 443))
print(sl(509, 526))
PY
"${PSQL[@]}" -f "$PREV_MIGRATION"

# Verify exact live production pre-images before testing!
"${PSQL[@]}" <<'SQL'
DO $$
DECLARE
  s_md5 text := md5(pg_get_functiondef('smarter_private.settle_due_owner_wallet_claims(integer)'::regprocedure));
  c_md5 text := md5(pg_get_functiondef('smarter_private.collect_owner_wallet_claim(uuid)'::regprocedure));
  x_md5 text := md5(pg_get_functiondef('public.fn_cancel_owner_wallet_claim(uuid)'::regprocedure));
BEGIN
  IF s_md5 IS DISTINCT FROM 'd342085a658d816a37ee4e966e669b2e' THEN RAISE EXCEPTION 'settle pre-image mismatch: %', s_md5; END IF;
  IF c_md5 IS DISTINCT FROM '5fca7f1d52b87452faecff73bf04d1a6' THEN RAISE EXCEPTION 'collect pre-image mismatch: %', c_md5; END IF;
  IF x_md5 IS DISTINCT FROM '442b3f33cba65cd523de02658013be87' THEN RAISE EXCEPTION 'cancel pre-image mismatch: %', x_md5; END IF;
END $$;
SQL
echo "pre-images: verified exact match with live production (settle, collect, cancel)"

# Seed clubs, union, owner, players.
"${PSQL[@]}" <<'SQL'
BEGIN;
INSERT INTO public.clubs (id, owner_id, asset, chip_treasury) VALUES
  ('10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', 'chips', 5000.00),
  ('10000000-0000-4000-8000-000000000002', '20000000-0000-4000-8000-000000000002', 'chips', 5000.00);
INSERT INTO public.unions (id, owner_id) VALUES
  ('30000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000009');
INSERT INTO public.union_clubs (union_id, club_id) VALUES
  ('30000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001');
INSERT INTO public.union_wallets (union_id, chip_balance) VALUES
  ('30000000-0000-4000-8000-000000000001', 1000.00);
INSERT INTO public.agents (club_id, user_id, agent_wallet_balance) VALUES
  ('10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', 100.00);
INSERT INTO public.club_members (club_id, user_id, chip_balance) VALUES
  ('10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', 25.00),
  ('10000000-0000-4000-8000-000000000001', '40000000-0000-4000-8000-000000000001', 10.00),
  ('10000000-0000-4000-8000-000000000001', '40000000-0000-4000-8000-000000000002', 20.00),
  ('10000000-0000-4000-8000-000000000001', '40000000-0000-4000-8000-000000000003', 5.00),
  ('10000000-0000-4000-8000-000000000001', '40000000-0000-4000-8000-000000000004', 15.00),
  ('10000000-0000-4000-8000-000000000001', '40000000-0000-4000-8000-000000000005', 30.00);
SET CONSTRAINTS ALL IMMEDIATE;
COMMIT;
SQL

# 2. BEFORE 20261212052543: reproduce all 4 real bugs on exact production functions!
"${PSQL[@]}" <<'SQL'
-- Bug 1 BEFORE: stale ca_promo_fee_state_cache = 'met_pending' while live is 'locked'
-- causes collect_owner_wallet_claim to skip promo release and ABORT with P0001 at commit!
BEGIN;
INSERT INTO public.ca_promo_play_through_grants (id, club_id, user_id, amount, remaining, fee_target, source_ref)
VALUES ('50000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001', '40000000-0000-4000-8000-000000000001', 10.00, 10.00, 40.00, 'stale:1');
INSERT INTO public.ca_promo_principal_custody (grant_id, kind, entity_id, amount)
VALUES ('50000000-0000-4000-8000-000000000001', 'player_wallet', '40000000-0000-4000-8000-000000000001', 10.00);
INSERT INTO public.ca_promo_fee_state_cache (club_id, user_id, cached_state)
VALUES ('10000000-0000-4000-8000-000000000001', '40000000-0000-4000-8000-000000000001', 'met_pending');
INSERT INTO smarter_private.owner_wallet_claims (op_id, club_id, actor_id, holder_id, source_wallet, destination, reason, requested)
VALUES ('60000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', '40000000-0000-4000-8000-000000000001', 'player_wallet', 'agent_wallet', 'Stale cache test', 10.00);
DO $$
DECLARE caught boolean := false;
BEGIN
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', '20000000-0000-4000-8000-000000000001')::text, true);
  PERFORM set_config('request.jwt.claim.sub', '20000000-0000-4000-8000-000000000001', true);
  PERFORM set_config('request.jwt.claim.role', '', true);
  PERFORM smarter_private.collect_owner_wallet_claim('60000000-0000-4000-8000-000000000001');
  BEGIN
    SET CONSTRAINTS ALL IMMEDIATE;
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    caught := true;
  END;
  IF NOT caught THEN
    RAISE EXCEPTION 'BEFORE expected P0001 abort under stale met_pending cache';
  END IF;
END $$;
ROLLBACK;

-- Bug 2 BEFORE: FIFO retry ordering inversion (Claim #2 has earlier next_attempt than Claim #1)
-- causes settle_due_owner_wallet_claims to visit Claim #2 first and fail to settle Claim #2 in the tick!
BEGIN;
INSERT INTO public.cashier_rpc_operation_intents (operation_id, actor_user_id, action, club_id, operation_intent, receipt) VALUES
  ('60000000-0000-4000-8000-000000000011', '20000000-0000-4000-8000-000000000001', 'owner_wallet_claim', '10000000-0000-4000-8000-000000000001',
   jsonb_build_object('action','owner_wallet_claim','actor','20000000-0000-4000-8000-000000000001','club','10000000-0000-4000-8000-000000000001','source_user','40000000-0000-4000-8000-000000000002','amount',10.00,'source','player_wallet','destination','agent_wallet','reason','FIFO 1','union_id',NULL),
   jsonb_build_object('success',true,'op_id','60000000-0000-4000-8000-000000000011','requested_amount',10.00)),
  ('60000000-0000-4000-8000-000000000012', '20000000-0000-4000-8000-000000000001', 'owner_wallet_claim', '10000000-0000-4000-8000-000000000001',
   jsonb_build_object('action','owner_wallet_claim','actor','20000000-0000-4000-8000-000000000001','club','10000000-0000-4000-8000-000000000001','source_user','40000000-0000-4000-8000-000000000002','amount',10.00,'source','player_wallet','destination','agent_wallet','reason','FIFO 2','union_id',NULL),
   jsonb_build_object('success',true,'op_id','60000000-0000-4000-8000-000000000012','requested_amount',10.00));
INSERT INTO smarter_private.owner_wallet_claims (op_id, club_id, actor_id, holder_id, source_wallet, destination, reason, requested, opened_at, next_attempt) VALUES
  ('60000000-0000-4000-8000-000000000011', '10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', '40000000-0000-4000-8000-000000000002', 'player_wallet', 'agent_wallet', 'FIFO 1', 10.00, now() - interval '5 minutes', now() - interval '1 second'),
  ('60000000-0000-4000-8000-000000000012', '10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', '40000000-0000-4000-8000-000000000002', 'player_wallet', 'agent_wallet', 'FIFO 2', 10.00, now() - interval '4 minutes', now() - interval '30 seconds');
SELECT smarter_private.settle_due_owner_wallet_claims(10);
DO $$
DECLARE c2 smarter_private.owner_wallet_claims%ROWTYPE;
BEGIN
  SELECT * INTO STRICT c2 FROM smarter_private.owner_wallet_claims WHERE op_id = '60000000-0000-4000-8000-000000000012';
  IF c2.collected <> 0 OR c2.last_receipt->>'pending_reason' IS DISTINCT FROM 'earlier_claim_queued' THEN
    RAISE EXCEPTION 'BEFORE expected FIFO inversion to strand Claim #2 at 0/earlier_claim_queued, got collected=%, receipt=%', c2.collected, c2.last_receipt;
  END IF;
END $$;
ROLLBACK;

-- Bug 3 BEFORE: second unrestricted installment wipes promo_locks_released from last_receipt!
BEGIN;
INSERT INTO public.ca_promo_play_through_grants (id, club_id, user_id, amount, remaining, fee_target, source_ref)
VALUES ('50000000-0000-4000-8000-000000000003', '10000000-0000-4000-8000-000000000001', '40000000-0000-4000-8000-000000000003', 5.00, 5.00, 20.00, 'cumul:1');
INSERT INTO public.ca_promo_principal_custody (grant_id, kind, entity_id, amount)
VALUES ('50000000-0000-4000-8000-000000000003', 'player_wallet', '40000000-0000-4000-8000-000000000003', 5.00);
INSERT INTO smarter_private.owner_wallet_claims (op_id, club_id, actor_id, holder_id, source_wallet, destination, reason, requested)
VALUES ('60000000-0000-4000-8000-000000000013', '10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', '40000000-0000-4000-8000-000000000003', 'player_wallet', 'agent_wallet', 'Cumulative test', 15.00);
DO $$
DECLARE r1 jsonb; r2 jsonb;
BEGIN
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', '20000000-0000-4000-8000-000000000001')::text, true);
  PERFORM set_config('request.jwt.claim.sub', '20000000-0000-4000-8000-000000000001', true);
  PERFORM set_config('request.jwt.claim.role', '', true);
  r1 := smarter_private.collect_owner_wallet_claim('60000000-0000-4000-8000-000000000013');
  UPDATE public.club_members SET chip_balance = 10.00 WHERE user_id = '40000000-0000-4000-8000-000000000003';
  r2 := smarter_private.collect_owner_wallet_claim('60000000-0000-4000-8000-000000000013');
  IF (r1->>'promo_locks_released')::numeric IS DISTINCT FROM 5.00 OR (r2 ? 'promo_locks_released') THEN
    RAISE EXCEPTION 'BEFORE expected second installment to erase promo_locks_released, got r1=%, r2=%', r1, r2;
  END IF;
END $$;
ROLLBACK;

-- Bug 4 BEFORE: signed-out browser JWT cancels active owner claim and leaves stale pending_reason!
BEGIN;
INSERT INTO smarter_private.owner_wallet_claims (op_id, club_id, actor_id, holder_id, source_wallet, destination, reason, requested, last_receipt)
VALUES ('60000000-0000-4000-8000-000000000014', '10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', '40000000-0000-4000-8000-000000000004', 'player_wallet', 'agent_wallet', 'Cancel gate test', 15.00, jsonb_build_object('pending_reason','insufficient_balance'));
DO $$
DECLARE r jsonb;
BEGIN
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', '20000000-0000-4000-8000-000000000001', 'role', 'authenticated', 'session_id', gen_random_uuid())::text, true);
  PERFORM set_config('request.jwt.claim.sub', '20000000-0000-4000-8000-000000000001', true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  r := public.fn_cancel_owner_wallet_claim('60000000-0000-4000-8000-000000000014');
  IF r->>'status' IS DISTINCT FROM 'cancelled' OR r->>'pending_reason' IS DISTINCT FROM 'insufficient_balance' THEN
    RAISE EXCEPTION 'BEFORE expected dead-session cancel to succeed with stale pending_reason, got %', r;
  END IF;
END $$;
ROLLBACK;
SQL
echo "before: reproduced all 4 bugs (stale cache P0001, FIFO inversion, cumulative promo_locks_released wipe, dead-session cancel)"

if [ "${PRINT_POST_MD5:-0}" = "1" ]; then
  sed -e "s/IS DISTINCT FROM '__PENDING_POST_SETTLE_MD5__'/IS NULL/g" \
      -e "s/IS DISTINCT FROM '__PENDING_POST_COLLECT_MD5__'/IS NULL/g" \
      -e "s/IS DISTINCT FROM '__PENDING_POST_CANCEL_MD5__'/IS NULL/g" "$MIGRATION" | "${PSQL[@]}"
  "${PSQL[@]}" -Atc "SELECT 'POST_SETTLE_MD5=' || md5(pg_get_functiondef('smarter_private.settle_due_owner_wallet_claims(integer)'::regprocedure));"
  "${PSQL[@]}" -Atc "SELECT 'POST_COLLECT_MD5=' || md5(pg_get_functiondef('smarter_private.collect_owner_wallet_claim(uuid)'::regprocedure));"
  "${PSQL[@]}" -Atc "SELECT 'POST_CANCEL_MD5=' || md5(pg_get_functiondef('public.fn_cancel_owner_wallet_claim(uuid)'::regprocedure));"
  exit 0
fi

# 3. Install 20261212052543.
"${PSQL[@]}" -f "$MIGRATION"
echo "install: 20261212052543 installed with pre-image, post-image and 3 probes passing"

# 4. AFTER: prove every single hardened invariant with SET CONSTRAINTS ALL IMMEDIATE!
"${PSQL[@]}" <<'SQL'
-- After 1: Stale met_pending cache on club owner claim AND union owner claim both succeed and restore app.ca_promo_fee_state!
BEGIN;
INSERT INTO public.ca_promo_play_through_grants (id, club_id, user_id, amount, remaining, fee_target, source_ref) VALUES
  ('50000000-0000-4000-8000-000000000101', '10000000-0000-4000-8000-000000000001', '40000000-0000-4000-8000-000000000001', 10.00, 10.00, 40.00, 'stale-after:1'),
  ('50000000-0000-4000-8000-000000000104', '10000000-0000-4000-8000-000000000001', '40000000-0000-4000-8000-000000000004', 15.00, 15.00, 60.00, 'stale-union:1');
INSERT INTO public.ca_promo_principal_custody (grant_id, kind, entity_id, amount) VALUES
  ('50000000-0000-4000-8000-000000000101', 'player_wallet', '40000000-0000-4000-8000-000000000001', 10.00),
  ('50000000-0000-4000-8000-000000000104', 'player_wallet', '40000000-0000-4000-8000-000000000004', 15.00);
INSERT INTO public.ca_promo_fee_state_cache (club_id, user_id, cached_state) VALUES
  ('10000000-0000-4000-8000-000000000001', '40000000-0000-4000-8000-000000000001', 'met_pending'),
  ('10000000-0000-4000-8000-000000000001', '40000000-0000-4000-8000-000000000004', 'met_pending');
INSERT INTO smarter_private.owner_wallet_claims (op_id, club_id, actor_id, holder_id, source_wallet, destination, reason, requested)
VALUES ('60000000-0000-4000-8000-000000000101', '10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', '40000000-0000-4000-8000-000000000001', 'player_wallet', 'agent_wallet', 'Stale cache club', 10.00);
INSERT INTO smarter_private.owner_wallet_claims (op_id, club_id, union_id, actor_id, holder_id, source_wallet, destination, reason, requested)
VALUES ('60000000-0000-4000-8000-000000000104', '10000000-0000-4000-8000-000000000001', '30000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000009', '40000000-0000-4000-8000-000000000004', 'player_wallet', 'union_bank', 'Stale cache union', 15.00);
DO $$
DECLARE r1 jsonb; r2 jsonb;
BEGIN
  PERFORM set_config('app.ca_promo_fee_state', 'cached', true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', '20000000-0000-4000-8000-000000000001')::text, true);
  PERFORM set_config('request.jwt.claim.sub', '20000000-0000-4000-8000-000000000001', true);
  PERFORM set_config('request.jwt.claim.role', '', true);
  r1 := smarter_private.collect_owner_wallet_claim('60000000-0000-4000-8000-000000000101');
  IF current_setting('app.ca_promo_fee_state', true) IS DISTINCT FROM 'cached' THEN
    RAISE EXCEPTION 'app.ca_promo_fee_state leaked after club claim: %', current_setting('app.ca_promo_fee_state', true);
  END IF;
  IF (r1->>'collected_amount')::numeric <> 10.00 OR (r1->>'promo_locks_released')::numeric <> 10.00 THEN
    RAISE EXCEPTION 'After 1 club stale cache mismatch: %', r1;
  END IF;

  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', '20000000-0000-4000-8000-000000000009')::text, true);
  PERFORM set_config('request.jwt.claim.sub', '20000000-0000-4000-8000-000000000009', true);
  r2 := smarter_private.collect_owner_wallet_claim('60000000-0000-4000-8000-000000000104');
  IF current_setting('app.ca_promo_fee_state', true) IS DISTINCT FROM 'cached' THEN
    RAISE EXCEPTION 'app.ca_promo_fee_state leaked after union claim: %', current_setting('app.ca_promo_fee_state', true);
  END IF;
  IF (r2->>'collected_amount')::numeric <> 15.00 OR (r2->>'promo_locks_released')::numeric <> 15.00 THEN
    RAISE EXCEPTION 'After 1 union stale cache mismatch: %', r2;
  END IF;
END $$;
SET CONSTRAINTS ALL IMMEDIATE;
COMMIT;

-- After 2: FIFO backoff inversion -> BOTH Claim #1 and Claim #2 settle in the SAME single tick!
BEGIN;
INSERT INTO public.cashier_rpc_operation_intents (operation_id, actor_user_id, action, club_id, operation_intent, receipt) VALUES
  ('60000000-0000-4000-8000-000000000211', '20000000-0000-4000-8000-000000000001', 'owner_wallet_claim', '10000000-0000-4000-8000-000000000001',
   jsonb_build_object('action','owner_wallet_claim','actor','20000000-0000-4000-8000-000000000001','club','10000000-0000-4000-8000-000000000001','source_user','40000000-0000-4000-8000-000000000002','amount',10.00,'source','player_wallet','destination','agent_wallet','reason','FIFO 1','union_id',NULL),
   jsonb_build_object('success',true,'op_id','60000000-0000-4000-8000-000000000211','requested_amount',10.00)),
  ('60000000-0000-4000-8000-000000000212', '20000000-0000-4000-8000-000000000001', 'owner_wallet_claim', '10000000-0000-4000-8000-000000000001',
   jsonb_build_object('action','owner_wallet_claim','actor','20000000-0000-4000-8000-000000000001','club','10000000-0000-4000-8000-000000000001','source_user','40000000-0000-4000-8000-000000000002','amount',10.00,'source','player_wallet','destination','agent_wallet','reason','FIFO 2','union_id',NULL),
   jsonb_build_object('success',true,'op_id','60000000-0000-4000-8000-000000000212','requested_amount',10.00));
INSERT INTO smarter_private.owner_wallet_claims (op_id, club_id, actor_id, holder_id, source_wallet, destination, reason, requested, opened_at, next_attempt) VALUES
  ('60000000-0000-4000-8000-000000000211', '10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', '40000000-0000-4000-8000-000000000002', 'player_wallet', 'agent_wallet', 'FIFO 1', 10.00, now() - interval '5 minutes', now() - interval '1 second'),
  ('60000000-0000-4000-8000-000000000212', '10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', '40000000-0000-4000-8000-000000000002', 'player_wallet', 'agent_wallet', 'FIFO 2', 10.00, now() - interval '4 minutes', now() - interval '30 seconds');
SELECT smarter_private.settle_due_owner_wallet_claims(10);
DO $$
DECLARE c1 smarter_private.owner_wallet_claims%ROWTYPE; c2 smarter_private.owner_wallet_claims%ROWTYPE;
BEGIN
  SELECT * INTO STRICT c1 FROM smarter_private.owner_wallet_claims WHERE op_id = '60000000-0000-4000-8000-000000000211';
  SELECT * INTO STRICT c2 FROM smarter_private.owner_wallet_claims WHERE op_id = '60000000-0000-4000-8000-000000000212';
  IF c1.collected <> 10.00 OR c2.collected <> 10.00 THEN
    RAISE EXCEPTION 'After 2 expected both FIFO claims settled in single tick, got c1=%, c2=%', c1.collected, c2.collected;
  END IF;
END $$;
SET CONSTRAINTS ALL IMMEDIATE;
COMMIT;

-- After 3: Cumulative promo_locks_released across 3 installments (5.00 promo -> 10.00 unrestricted -> 3.00 promo = 8.00 total)!
-- Also verifies unrestricted installment calls fn_ca_promo_play_through_state 0 times!
BEGIN;
INSERT INTO public.ca_promo_play_through_grants (id, club_id, user_id, amount, remaining, fee_target, source_ref)
VALUES ('50000000-0000-4000-8000-000000000301', '10000000-0000-4000-8000-000000000001', '40000000-0000-4000-8000-000000000003', 5.00, 5.00, 20.00, 'cumul-after:1');
INSERT INTO public.ca_promo_principal_custody (grant_id, kind, entity_id, amount)
VALUES ('50000000-0000-4000-8000-000000000301', 'player_wallet', '40000000-0000-4000-8000-000000000003', 5.00);
INSERT INTO smarter_private.owner_wallet_claims (op_id, club_id, actor_id, holder_id, source_wallet, destination, reason, requested)
VALUES ('60000000-0000-4000-8000-000000000301', '10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', '40000000-0000-4000-8000-000000000003', 'player_wallet', 'agent_wallet', 'Cumulative 3-step', 18.00);
DO $$
DECLARE r1 jsonb; r2 jsonb; r3 jsonb; calls_before integer; calls_after integer;
BEGIN
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', '20000000-0000-4000-8000-000000000001')::text, true);
  PERFORM set_config('request.jwt.claim.sub', '20000000-0000-4000-8000-000000000001', true);
  PERFORM set_config('request.jwt.claim.role', '', true);
  r1 := smarter_private.collect_owner_wallet_claim('60000000-0000-4000-8000-000000000301');
  IF (r1->>'promo_locks_released')::numeric IS DISTINCT FROM 5.00 THEN
    RAISE EXCEPTION 'Step 1 expected promo_locks_released=5.00, got %', r1;
  END IF;

  -- Installment 2: 10.00 unrestricted (0 open custody -> 0 fee-state calls!).
  UPDATE public.club_members SET chip_balance = 10.00 WHERE user_id = '40000000-0000-4000-8000-000000000003';
  SELECT fee_state_calls INTO calls_before FROM public.test_flags LIMIT 1;
  r2 := smarter_private.collect_owner_wallet_claim('60000000-0000-4000-8000-000000000301');
  SELECT fee_state_calls INTO calls_after FROM public.test_flags LIMIT 1;
  IF calls_after <> calls_before THEN
    RAISE EXCEPTION 'Unrestricted fast path unexpectedly invoked fee_state % times', calls_after - calls_before;
  END IF;
  IF (r2->>'promo_locks_released')::numeric IS DISTINCT FROM 5.00 THEN
    RAISE EXCEPTION 'Step 2 erased promo_locks_released, got %', r2;
  END IF;

  -- Installment 3: 3.00 promo-locked -> cumulative 5.00 + 3.00 = 8.00!
  UPDATE public.club_members SET chip_balance = 3.00 WHERE user_id = '40000000-0000-4000-8000-000000000003';
  INSERT INTO public.ca_promo_play_through_grants (id, club_id, user_id, amount, remaining, fee_target, source_ref)
  VALUES ('50000000-0000-4000-8000-000000000302', '10000000-0000-4000-8000-000000000001', '40000000-0000-4000-8000-000000000003', 3.00, 3.00, 12.00, 'cumul-after:2');
  INSERT INTO public.ca_promo_principal_custody (grant_id, kind, entity_id, amount)
  VALUES ('50000000-0000-4000-8000-000000000302', 'player_wallet', '40000000-0000-4000-8000-000000000003', 3.00);
  r3 := smarter_private.collect_owner_wallet_claim('60000000-0000-4000-8000-000000000301');
  IF (r3->>'collected_amount')::numeric <> 18.00 OR (r3->>'promo_locks_released')::numeric IS DISTINCT FROM 8.00 THEN
    RAISE EXCEPTION 'Step 3 expected cumulative promo_locks_released=8.00, got %', r3;
  END IF;
END $$;
SET CONSTRAINTS ALL IMMEDIATE;
COMMIT;

-- After 4: Cross-club promo winnings (grant originated in club 2, winnings held in club 1)
-- AND owner self-claim (actor = holder, player_wallet -> agent_wallet) triggering fn_ca_promo_move_owned_wallet!
BEGIN;
-- Cross-club winnings on player 5 in club 1 from grant in club 2.
INSERT INTO public.ca_promo_play_through_grants (id, club_id, user_id, amount, remaining, fee_target, source_ref)
VALUES ('50000000-0000-4000-8000-000000000401', '10000000-0000-4000-8000-000000000002', '40000000-0000-4000-8000-000000000005', 10.00, 0.00, 40.00, 'xclub:1');
UPDATE public.ca_promo_play_through_grants SET closed_at = now(), close_reason = 'spent' WHERE id = '50000000-0000-4000-8000-000000000401';
INSERT INTO public.ca_promo_profit_gates (grant_id) VALUES ('50000000-0000-4000-8000-000000000401');
INSERT INTO public.ca_promo_profit_fee_phases (grant_id) VALUES ('50000000-0000-4000-8000-000000000401');
INSERT INTO public.ca_promo_profit_custody (grant_id, club_id, user_id, kind, entity_id, amount)
VALUES ('50000000-0000-4000-8000-000000000401', '10000000-0000-4000-8000-000000000001', '40000000-0000-4000-8000-000000000005', 'player_wallet', '40000000-0000-4000-8000-000000000005', 30.00);

-- Owner self-claim (actor = holder = 20000000-...-0001, 25.00 promo-locked with stale met_pending cache!).
INSERT INTO public.ca_promo_play_through_grants (id, club_id, user_id, amount, remaining, fee_target, source_ref)
VALUES ('50000000-0000-4000-8000-000000000402', '10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', 25.00, 25.00, 100.00, 'selfclaim:1');
INSERT INTO public.ca_promo_principal_custody (grant_id, kind, entity_id, amount)
VALUES ('50000000-0000-4000-8000-000000000402', 'player_wallet', '20000000-0000-4000-8000-000000000001', 25.00);
INSERT INTO public.ca_promo_fee_state_cache (club_id, user_id, cached_state)
VALUES ('10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', 'met_pending');

INSERT INTO smarter_private.owner_wallet_claims (op_id, club_id, actor_id, holder_id, source_wallet, destination, reason, requested) VALUES
  ('60000000-0000-4000-8000-000000000401', '10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', '40000000-0000-4000-8000-000000000005', 'player_wallet', 'agent_wallet', 'Cross-club winnings claim', 30.00),
  ('60000000-0000-4000-8000-000000000402', '10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', 'player_wallet', 'agent_wallet', 'Self-claim partial', 10.00),
  ('60000000-0000-4000-8000-000000000403', '10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', 'player_wallet', 'agent_wallet', 'Self-claim final', 15.00);
DO $$
DECLARE rx jsonb; rs1 jsonb; rs2 jsonb;
BEGIN
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', '20000000-0000-4000-8000-000000000001')::text, true);
  PERFORM set_config('request.jwt.claim.sub', '20000000-0000-4000-8000-000000000001', true);
  PERFORM set_config('request.jwt.claim.role', '', true);
  rx := smarter_private.collect_owner_wallet_claim('60000000-0000-4000-8000-000000000401');
  IF (rx->>'collected_amount')::numeric <> 30.00 OR (rx->>'promo_locks_released')::numeric <> 30.00 THEN
    RAISE EXCEPTION 'Cross-club winnings claim mismatch: %', rx;
  END IF;
  rs1 := smarter_private.collect_owner_wallet_claim('60000000-0000-4000-8000-000000000402');
  IF (rs1->>'collected_amount')::numeric <> 10.00 OR (rs1->>'promo_locks_released')::numeric <> 10.00 THEN
    RAISE EXCEPTION 'Owner self-claim partial mismatch: %', rs1;
  END IF;
  rs2 := smarter_private.collect_owner_wallet_claim('60000000-0000-4000-8000-000000000403');
  IF (rs2->>'collected_amount')::numeric <> 15.00 OR (rs2->>'promo_locks_released')::numeric <> 15.00 THEN
    RAISE EXCEPTION 'Owner self-claim final mismatch: %', rs2;
  END IF;
END $$;
SET CONSTRAINTS ALL IMMEDIATE;
COMMIT;

-- After 5: fn_cancel_owner_wallet_claim enforces live-session (28000) & 2FA (P0428), strips stale diagnostics, and preserves ACLs!
BEGIN;
INSERT INTO auth.sessions (id, user_id) VALUES ('70000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001');
INSERT INTO smarter_private.owner_wallet_claims (op_id, club_id, actor_id, holder_id, source_wallet, destination, reason, requested, last_receipt)
VALUES ('60000000-0000-4000-8000-000000000501', '10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', '40000000-0000-4000-8000-000000000001', 'player_wallet', 'agent_wallet', 'Cancel hardening', 50.00,
  jsonb_build_object('pending_reason','earlier_claim_queued','earlier_open_claims',1,'earlier_open_outstanding',20,'promo_restricted_amount',0));
DO $$
DECLARE r jsonb;
BEGIN
  -- 5a. Dead browser session raises 28000.
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', '20000000-0000-4000-8000-000000000001', 'role', 'authenticated', 'session_id', gen_random_uuid())::text, true);
  PERFORM set_config('request.jwt.claim.sub', '20000000-0000-4000-8000-000000000001', true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  BEGIN
    PERFORM public.fn_cancel_owner_wallet_claim('60000000-0000-4000-8000-000000000501');
    RAISE EXCEPTION 'Dead session was allowed to cancel owner claim!';
  EXCEPTION WHEN SQLSTATE '28000' THEN NULL; END;

  -- 5b. 2FA requirement raises P0428 even with live session.
  UPDATE public.test_flags SET require_2fa = true;
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', '20000000-0000-4000-8000-000000000001', 'role', 'authenticated', 'session_id', '70000000-0000-4000-8000-000000000001')::text, true);
  BEGIN
    PERFORM public.fn_cancel_owner_wallet_claim('60000000-0000-4000-8000-000000000501');
    RAISE EXCEPTION 'Unstepped-up 2FA session was allowed to cancel owner claim!';
  EXCEPTION WHEN SQLSTATE 'P0428' THEN NULL; END;
  UPDATE public.test_flags SET require_2fa = false;

  -- 5c. Live session cancels cleanly and strips stale pending_reason keys!
  r := public.fn_cancel_owner_wallet_claim('60000000-0000-4000-8000-000000000501');
  IF r->>'status' IS DISTINCT FROM 'cancelled'
     OR (r ? 'pending_reason') OR (r ? 'earlier_open_claims')
     OR (r ? 'earlier_open_outstanding') OR (r ? 'promo_restricted_amount') THEN
    RAISE EXCEPTION 'Cancel left stale diagnostics: %', r;
  END IF;

  -- 5d. ACL invariants + cashier-release-contract.sql c_staff_2fa_guard hash invariance.
  IF has_function_privilege('authenticated', 'smarter_private.settle_due_owner_wallet_claims(integer)', 'EXECUTE')
     OR has_function_privilege('service_role', 'smarter_private.settle_due_owner_wallet_claims(integer)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'smarter_private.collect_owner_wallet_claim(uuid)', 'EXECUTE')
     OR has_function_privilege('service_role', 'smarter_private.collect_owner_wallet_claim(uuid)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.fn_cancel_owner_wallet_claim(uuid)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.fn_cancel_owner_wallet_claim(uuid)', 'EXECUTE')
     OR has_function_privilege('service_role', 'public.fn_cancel_owner_wallet_claim(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'ACL regression detected on owner claim functions';
  END IF;
  IF md5(replace(
       pg_get_functiondef('public.fn_cancel_owner_wallet_claim(uuid)'::regprocedure),
       E'\n  -- Staff action: second factor when its policy row says so (20261211030036).\n  PERFORM public.fn_ca_require_second_factor();',
       ''
     )) IS DISTINCT FROM '86a28d197c8f1abceaf16cdad5d01915' THEN
    RAISE EXCEPTION 'fn_cancel_owner_wallet_claim hash drifted under c_staff_2fa_guard strip';
  END IF;
END $$;
COMMIT;

-- After 6: Zero cross-tenant or single-wallet flood starvation!
-- Seed 60 older empty-wallet claims across 60 wallets + 50 older empty-wallet claims
-- stacked on 1 spam wallet + 1 newer funded wallet claim (25.00). In two ticks of
-- settle_due_owner_wallet_claims(50), the spam wallet consumes at most 1 slot in Tick 1
-- and the newer funded wallet in another club settles all 25.00 in Tick 2!
BEGIN;
DO $$
DECLARE
  i integer;
  spam_holder uuid := '40000000-0000-4000-8000-000000009999';
  h uuid;
  op uuid;
  newer_holder uuid := '40000000-0000-4000-8000-000000008888';
  newer_op uuid := '60000000-0000-4000-8000-000000008888';
  c_new smarter_private.owner_wallet_claims%ROWTYPE;
BEGIN
  -- Clear earlier test claims so only this scenario is open.
  UPDATE smarter_private.owner_wallet_claims SET cancelled_at = clock_timestamp() WHERE cancelled_at IS NULL AND collected < requested;

  INSERT INTO public.club_members (club_id, user_id, chip_balance) VALUES
    ('10000000-0000-4000-8000-000000000001', spam_holder, 0.00),
    ('10000000-0000-4000-8000-000000000002', newer_holder, 25.00);
  INSERT INTO public.agents (club_id, user_id, agent_wallet_balance) VALUES
    ('10000000-0000-4000-8000-000000000002', '20000000-0000-4000-8000-000000000002', 0.00);

  -- 50 stacked empty claims on 1 spam wallet (oldest timestamps!).
  FOR i IN 1..50 LOOP
    op := gen_random_uuid();
    INSERT INTO public.cashier_rpc_operation_intents (operation_id, actor_user_id, action, club_id, operation_intent, receipt)
    VALUES (op, '20000000-0000-4000-8000-000000000001', 'owner_wallet_claim', '10000000-0000-4000-8000-000000000001',
      jsonb_build_object('action','owner_wallet_claim','actor','20000000-0000-4000-8000-000000000001','club','10000000-0000-4000-8000-000000000001','source_user',spam_holder,'amount',10.00,'source','player_wallet','destination','agent_wallet','reason','Spam '||i,'union_id',NULL),
      jsonb_build_object('success',true,'op_id',op::text,'requested_amount',10.00));
    INSERT INTO smarter_private.owner_wallet_claims (op_id, club_id, actor_id, holder_id, source_wallet, destination, reason, requested, opened_at, next_attempt)
    VALUES (op, '10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', spam_holder, 'player_wallet', 'agent_wallet', 'Spam '||i, 10.00,
      now() - interval '30 minutes' + (i * interval '1 second'), now() - interval '5 minutes');
  END LOOP;

  -- 60 older empty claims across 60 distinct wallets in Club 1.
  FOR i IN 1..60 LOOP
    h := gen_random_uuid();
    op := gen_random_uuid();
    INSERT INTO public.club_members (club_id, user_id, chip_balance)
    VALUES ('10000000-0000-4000-8000-000000000001', h, 0.00);
    INSERT INTO public.cashier_rpc_operation_intents (operation_id, actor_user_id, action, club_id, operation_intent, receipt)
    VALUES (op, '20000000-0000-4000-8000-000000000001', 'owner_wallet_claim', '10000000-0000-4000-8000-000000000001',
      jsonb_build_object('action','owner_wallet_claim','actor','20000000-0000-4000-8000-000000000001','club','10000000-0000-4000-8000-000000000001','source_user',h,'amount',10.00,'source','player_wallet','destination','agent_wallet','reason','Empty '||i,'union_id',NULL),
      jsonb_build_object('success',true,'op_id',op::text,'requested_amount',10.00));
    INSERT INTO smarter_private.owner_wallet_claims (op_id, club_id, actor_id, holder_id, source_wallet, destination, reason, requested, opened_at, next_attempt)
    VALUES (op, '10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', h, 'player_wallet', 'agent_wallet', 'Empty '||i, 10.00,
      now() - interval '20 minutes' + (i * interval '1 second'), now() - interval '3 minutes');
  END LOOP;

  -- 1 newer funded claim in Club 2 (youngest opened_at AND latest next_attempt!).
  INSERT INTO public.cashier_rpc_operation_intents (operation_id, actor_user_id, action, club_id, operation_intent, receipt)
  VALUES (newer_op, '20000000-0000-4000-8000-000000000002', 'owner_wallet_claim', '10000000-0000-4000-8000-000000000002',
    jsonb_build_object('action','owner_wallet_claim','actor','20000000-0000-4000-8000-000000000002','club','10000000-0000-4000-8000-000000000002','source_user',newer_holder,'amount',25.00,'source','player_wallet','destination','agent_wallet','reason','Club 2 funded','union_id',NULL),
    jsonb_build_object('success',true,'op_id',newer_op::text,'requested_amount',25.00));
  INSERT INTO smarter_private.owner_wallet_claims (op_id, club_id, actor_id, holder_id, source_wallet, destination, reason, requested, opened_at, next_attempt)
  VALUES (newer_op, '10000000-0000-4000-8000-000000000002', '20000000-0000-4000-8000-000000000002', newer_holder, 'player_wallet', 'agent_wallet', 'Club 2 funded', 25.00,
    now() - interval '1 minute', now() - interval '10 seconds');

  -- Tick 1: visits 50 distinct wallets (1 spam head + 49 Club-1 empty wallets).
  PERFORM smarter_private.settle_due_owner_wallet_claims(50);
  -- Tick 2: visits remaining 11 Club-1 empty wallets + Club 2 funded wallet (NO starvation!).
  PERFORM smarter_private.settle_due_owner_wallet_claims(50);

  SELECT * INTO STRICT c_new FROM smarter_private.owner_wallet_claims WHERE op_id = newer_op;
  IF c_new.collected IS DISTINCT FROM 25.00 THEN
    RAISE EXCEPTION 'Cross-tenant starvation detected! Newer Club 2 claim collected=%, expected 25.00', c_new.collected;
  END IF;
END $$;
SET CONSTRAINTS ALL IMMEDIATE;
COMMIT;
SQL
echo "after: stale cache (club+union), strict per-wallet FIFO + cross-tenant fairness, cumulative promo_locks_released, fast-path 0-cache-calls, cross-club winnings, owner self-claim, live-session+2FA cancel & ACLs ALL PASS"
