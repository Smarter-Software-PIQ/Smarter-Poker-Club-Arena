#!/usr/bin/env bash
# Native PostgreSQL proof for 20261212010840 (owner wallet claim settlement
# survives the live-session gate, claims 100% of wallet chips regardless of
# promo locks, and reports structured pending reasons).
#
# Proves against a real PostgreSQL cluster with real promo custody tables,
# conservation triggers, and deferred chip_ledger exit guards:
#   1. BEFORE 20261212010840 (exact 20261206045003 functions + 20261211015845
#      live-session gate + production promo exit triggers):
#      - pre-image MD5s match production exactly;
#      - settle_due_owner_wallet_claims fails with SESSION_REVOKED and leaves
#        the owner's queued claim stuck at collected = 0;
#      - a direct owner claim cannot collect Donkey's 12.79 promo-locked chips.
#   2. INSTALL 20261212010840: pre-image assertions, post-image MD5 assertions
#      and both install probes pass.
#   3. AFTER 20261212010840 (every case committed with SET CONSTRAINTS ALL IMMEDIATE):
#      - settle_due_owner_wallet_claims recovers Claim #1 (12.79 unrestricted,
#        leaving promo locks untouched) and Claim #2 collects 100% of Donkey's
#        remaining 12.79 promo-locked chips (5.23 principal + 7.56 promo profit)
#        into the owner's agent_wallet, passing all deferred exit & conservation
#        triggers with Donkey balance = 0.00 and restricted = 0.00;
#      - stepped partial & full owner claims on a mixed wallet (unrestricted +
#        promo principal + promo profit + integrity hold + profit/integrity
#        overlap) conserve every custody & overlap invariant to the penny;
#      - partial release on a multi-place grant (player_wallet + table_stack)
#        keeps table_stack custody and open grant.remaining conserved;
#      - union owner claim (player_wallet -> union_bank via collect_union_owner_claim)
#        and club owner agent_wallet claim both collect 100% of promo-locked chips;
#      - non-owner / player / agent exits of promo-locked chips are STILL refused
#        by fn_ca_promo_play_through_on_exit (principal, winnings & integrity holds);
#      - earlier_claim_queued, platform_frozen, insufficient_balance diagnostics,
#        zz_freeze_guard enforcement, dead-session 28000 refusal, and private ACLs
#        all pass.
set -euo pipefail

HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=$(cd "$HERE/../../.." && pwd)
MIGRATION="$ROOT/supabase/migrations/20261212010840_owner_wallet_claim_settlement_survives_session_gate_and_expl.sql"
ORIG_MIGRATION="$ROOT/supabase/migrations/20261206045003_owner_wallet_claims_settle_available_chips.sql"

if [ -n "${PG_BIN:-}" ]; then
  BIN="$PG_BIN"
else
  BIN=$(dirname "$(command -v initdb)")
fi

BASE_TMP="${TMPDIR:-/tmp}"
WORK=$(mktemp -d "${BASE_TMP%/}/owner-claim-session-proof.XXXXXX")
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

# 1. Build real-PostgreSQL fixture with exact promo custody tables, constraints,
#    conservation triggers, deferred chip_ledger exit triggers, and session gate.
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

CREATE TABLE public.test_flags (
  frozen boolean NOT NULL DEFAULT false
);
INSERT INTO public.test_flags VALUES (false);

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

-- Real promo custody tables & constraints matching production exactly.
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

-- Production conservation & finality triggers on promo tables.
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

CREATE FUNCTION public.fn_ca_promo_closed_grant_is_terminal() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  IF OLD.closed_at IS NOT NULL AND
    ROW(NEW.id,NEW.club_id,NEW.user_id,NEW.amount,NEW.remaining,NEW.multiplier,NEW.source_kind,NEW.source_ref,
        NEW.source_ledger_id,NEW.funded_from_type,NEW.funded_from_id,NEW.cycle_started_at,NEW.granted_at,NEW.expires_at,NEW.closed_at,NEW.close_reason)
    IS DISTINCT FROM
    ROW(OLD.id,OLD.club_id,OLD.user_id,OLD.amount,OLD.remaining,OLD.multiplier,OLD.source_kind,OLD.source_ref,
        OLD.source_ledger_id,OLD.funded_from_type,OLD.funded_from_id,OLD.cycle_started_at,OLD.granted_at,OLD.expires_at,OLD.closed_at,OLD.close_reason) THEN
    RAISE EXCEPTION 'promo_closed_grant_is_terminal' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER ca_promo_closed_grant_is_terminal
  BEFORE UPDATE ON public.ca_promo_play_through_grants
  FOR EACH ROW EXECUTE FUNCTION public.fn_ca_promo_closed_grant_is_terminal();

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

CREATE FUNCTION public.fn_ca_promo_profit_phase_is_final() RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  IF TG_OP='UPDATE' AND ROW(NEW.id,NEW.grant_id,NEW.source_kind,NEW.source_id,NEW.activated_at) IS NOT DISTINCT FROM ROW(OLD.id,OLD.grant_id,OLD.source_kind,OLD.source_id,OLD.activated_at)
   AND OLD.closed_at IS NULL AND NEW.closed_at IS NOT NULL AND isfinite(NEW.closed_at) AND NEW.closed_at>=OLD.activated_at THEN RETURN NEW; END IF;
  RAISE EXCEPTION 'original_winnings_fee_phase_is_final' USING ERRCODE='23514';
END $$;
CREATE TRIGGER ca_promo_profit_phase_final
  BEFORE DELETE OR UPDATE ON public.ca_promo_profit_fee_phases
  FOR EACH ROW EXECUTE FUNCTION public.fn_ca_promo_profit_phase_is_final();

CREATE FUNCTION public.fn_ca_promo_integrity_is_conserved() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE original numeric; held numeric;
BEGIN
  SELECT amount INTO original FROM public.ca_promo_integrity_cases WHERE id=NEW.case_id;
  SELECT COALESCE(sum(amount),0) INTO held FROM public.ca_promo_integrity_custody WHERE case_id=NEW.case_id;
  IF original IS NULL OR held>original THEN RAISE EXCEPTION 'integrity_principal_is_not_conserved' USING ERRCODE='23514'; END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER integrity_principal_conserved
  AFTER INSERT OR UPDATE ON public.ca_promo_integrity_custody
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.fn_ca_promo_integrity_is_conserved();

-- Production promo state, lock query, custody movement, and exit-guard functions.
CREATE FUNCTION public.fn_ca_promo_play_through_state(p_club_id uuid, p_user_id uuid)
RETURNS TABLE(grant_id uuid, amount numeric, remaining numeric, fee_target numeric, cum_target numeric,
              cycle_started_at timestamptz, cycle_fees numeric, granted_at timestamptz, expires_at timestamptz, state text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
  SELECT g.id, g.amount, g.remaining, g.fee_target, g.fee_target, g.cycle_started_at, 0::numeric,
         g.granted_at, g.expires_at,
         CASE WHEN g.expires_at IS NOT NULL AND g.expires_at <= clock_timestamp() THEN 'expired_pending' ELSE 'locked' END
    FROM public.ca_promo_play_through_grants g
   WHERE g.club_id = p_club_id AND g.user_id = p_user_id AND g.closed_at IS NULL
   ORDER BY g.granted_at, g.id;
$$;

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
RETURNS numeric LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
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
RETURNS numeric LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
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
  IF p_amount IS NULL OR p_amount<0 OR p_amount::text IN('NaN','Infinity','-Infinity')
   OR p_reason NOT IN('spent','returned','expired','left_club') THEN RAISE EXCEPTION 'invalid_promo_custody_move'; END IF;
  IF p_to=p_from AND p_to_id=p_from_id THEN RETURN 0; END IF;
  FOR r IN SELECT c.grant_id, c.amount FROM public.ca_promo_principal_custody c
   JOIN public.ca_promo_play_through_grants g ON g.id=c.grant_id
   WHERE g.club_id=p_club AND g.user_id=p_user AND g.closed_at IS NULL
     AND c.kind=p_from AND c.entity_id=p_from_id AND c.amount>0
     AND g.id=ANY(p_grants)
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
  IF p_amount IS NULL OR p_amount<0 OR p_amount<>round(p_amount,2) OR p_amount::text IN('NaN','Infinity','-Infinity')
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
  IF overlap>p_case_before THEN RAISE EXCEPTION 'original_winnings_integrity_overlap_exceeds_case'; END IF;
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
  IF p_amount IS NULL OR p_amount<0 OR p_amount::text IN('NaN','Infinity','-Infinity')
   OR (p_to IS NULL) IS DISTINCT FROM (p_to_id IS NULL) THEN RAISE EXCEPTION 'invalid_integrity_position_movement'; END IF;
  IF p_to=p_from AND p_to_id=p_from_id AND COALESCE(p_to_club,p_club)=p_club AND COALESCE(p_to_user,p_user)=p_user THEN RETURN 0; END IF;
  PERFORM 1 FROM public.ca_promo_integrity_cases k WHERE k.id IN (
    SELECT c.case_id FROM public.ca_promo_integrity_custody c WHERE c.club_id=p_club AND c.user_id=p_user
     AND c.kind=p_from AND c.entity_id=p_from_id AND c.amount>0) ORDER BY k.id FOR UPDATE;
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

-- Production deferred exit-guard functions & chip_ledger constraint triggers (100% UNCHANGED).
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

-- Mirror zz_freeze_guard's service_role bypass check on club_members.
CREATE FUNCTION public.fn_refuse_while_frozen_fixture() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_claims text;
BEGIN
  BEGIN
    v_claims := current_setting('request.jwt.claims', TRUE);
    IF v_claims IS NOT NULL AND v_claims <> ''
       AND (v_claims::jsonb ->> 'role') = 'service_role' THEN
      RETURN NEW;
    END IF;
  EXCEPTION WHEN OTHERS THEN NULL; END;
  IF public.fn_platform_frozen() THEN
    RAISE EXCEPTION 'PLATFORM_FROZEN' USING ERRCODE = '55006';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER zz_freeze_guard
  BEFORE UPDATE ON public.club_members
  FOR EACH ROW EXECUTE FUNCTION public.fn_refuse_while_frozen_fixture();

CREATE FUNCTION public.fn_cashier_exact_intent_finish(p_operation uuid, p_receipt jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  IF coalesce((p_receipt ->> 'success')::boolean, false) THEN
    UPDATE public.cashier_rpc_operation_intents
       SET receipt = p_receipt, completed_at = clock_timestamp()
     WHERE operation_id = p_operation AND actor_user_id = auth.uid();
    IF NOT FOUND THEN
      RAISE EXCEPTION 'cashier_operation_owner_changed' USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN p_receipt;
END;
$$;

-- fn_club_wallet_claim_back carrying 20261211015845's live-session guard AND
-- posting a real chip_ledger row so zz_ca_promo_play_through_exit fires!
CREATE FUNCTION public.fn_club_wallet_claim_back(
  p_club_id uuid, p_from_user_id uuid, p_amount numeric, p_source text,
  p_destination text, p_reason text, p_op_id uuid, p_transaction_id uuid DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  tx_id uuid;
  after_holder numeric;
  after_dest numeric;
  dest_pool text;
  dest_entity uuid;
BEGIN
  IF NOT public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'SESSION_REVOKED: this session is signed out - sign in again' USING ERRCODE = '28000';
  END IF;
  IF p_source = 'player_wallet' THEN
    UPDATE public.club_members SET chip_balance = chip_balance - p_amount
     WHERE club_id = p_club_id AND user_id = p_from_user_id AND chip_balance >= p_amount
    RETURNING chip_balance INTO after_holder;
  ELSIF p_source = 'agent_wallet' THEN
    UPDATE public.agents SET agent_wallet_balance = agent_wallet_balance - p_amount
     WHERE club_id = p_club_id AND user_id = p_from_user_id AND agent_wallet_balance >= p_amount
    RETURNING agent_wallet_balance INTO after_holder;
  ELSE
    RETURN jsonb_build_object('success', false, 'error', 'Unsupported Source');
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
    UPDATE public.clubs SET chip_treasury = chip_treasury + p_amount
     WHERE id = p_club_id
    RETURNING chip_treasury INTO after_dest;
    dest_pool := 'club_treasury'; dest_entity := p_club_id;
  ELSE
    UPDATE public.club_members SET chip_balance = chip_balance + p_amount
     WHERE club_id = p_club_id AND user_id = auth.uid()
    RETURNING chip_balance INTO after_dest;
    dest_pool := 'player_wallet'; dest_entity := auth.uid();
  END IF;
  INSERT INTO public.chip_ledger(performed_by, from_type, from_entity_id, to_type, to_entity_id, amount, category, club_id, idempotency_key)
  VALUES (auth.uid(), p_source, p_from_user_id, dest_pool, dest_entity, p_amount, 'club_bank_claim', p_club_id, 'club_wallet_claim:' || p_op_id::text);
  INSERT INTO public.chip_transactions(club_id, transaction_type, from_user_id, to_user_id, amount)
  VALUES (p_club_id, 'club_bank_claim', p_from_user_id, auth.uid(), p_amount)
  RETURNING id INTO tx_id;
  RETURN jsonb_build_object(
    'success', true, 'replayed', false, 'transaction_id', tx_id, 'op_id', p_op_id,
    'amount', p_amount, 'source', p_source, 'destination', p_destination,
    'holder_balance_after', after_holder, 'destination_balance_after', after_dest
  );
END;
$$;

-- Union claim helper keeping production's exact `before_source - restricted < p_amount` check!
CREATE FUNCTION smarter_private.collect_union_owner_claim(
  p_club uuid, p_user uuid, p_source text, p_destination text, p_amount numeric,
  p_reason text, p_op uuid, p_actor uuid, p_union uuid
) RETURNS jsonb LANGUAGE plpgsql SET search_path TO 'pg_catalog' AS $$
DECLARE
  before_source numeric;
  after_source numeric;
  after_dest numeric;
  restricted numeric := 0;
  tx_id uuid;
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
END;
$$;
SQL

# Extract exact table + helper definitions from 20261206045003 (lines 6-68, 253-342, 395-443)
python3 - "$ORIG_MIGRATION" <<'PY' | "${PSQL[@]}"
import sys
lines = open(sys.argv[1]).read().splitlines()
def sl(a, b): return "\n".join(lines[a-1:b])
print(sl(6, 68))
print(sl(253, 342))
print(sl(395, 443))
PY

# Verify exact pre-image MD5s match production before patching!
"${PSQL[@]}" <<'SQL'
DO $$
DECLARE
  s_md5 text := md5(pg_get_functiondef('smarter_private.settle_due_owner_wallet_claims(integer)'::regprocedure));
  c_md5 text := md5(pg_get_functiondef('smarter_private.collect_owner_wallet_claim(uuid)'::regprocedure));
BEGIN
  IF s_md5 IS DISTINCT FROM 'fc56fd57243031e761399b195245c360' THEN
    RAISE EXCEPTION 'Fixture pre-image mismatch for settle: %', s_md5;
  END IF;
  IF c_md5 IS DISTINCT FROM '0033f071f1923352b9df90d2ba0b261b' THEN
    RAISE EXCEPTION 'Fixture pre-image mismatch for collect: %', c_md5;
  END IF;
END $$;
SQL
echo "pre-images: verified exact match with production"

# Seed the exact Donkey / Kings Club scenario (25.58 = 12.79 unrestricted + 5.23 promo principal + 7.56 promo profit).
"${PSQL[@]}" <<'SQL'
BEGIN;
INSERT INTO public.clubs (id, owner_id, asset, chip_treasury)
VALUES ('a41434bb-8d0c-400a-8f0d-e8b3d65afed4', '47965354-0e56-43ef-931c-ddaab82af765', 'chips', 1000.00);
INSERT INTO public.unions (id, owner_id)
VALUES ('fade0000-0000-0000-0000-000000000001', '99999999-0000-4000-8000-000000000001');
INSERT INTO public.union_clubs (union_id, club_id)
VALUES ('fade0000-0000-0000-0000-000000000001', 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4');
INSERT INTO public.union_wallets (union_id, chip_balance)
VALUES ('fade0000-0000-0000-0000-000000000001', 5000.00);

INSERT INTO public.agents (club_id, user_id, agent_wallet_balance)
VALUES ('a41434bb-8d0c-400a-8f0d-e8b3d65afed4', '47965354-0e56-43ef-931c-ddaab82af765', 100.00);
INSERT INTO public.club_members (club_id, user_id, chip_balance)
VALUES ('a41434bb-8d0c-400a-8f0d-e8b3d65afed4', '16c2d21e-393e-456f-8072-cabd7ee371d6', 25.58);

-- Exact 6 Donkey promo grants (5.23 total principal) + 2 promo profit lots (3.31 + 4.25 = 7.56).
INSERT INTO public.ca_promo_play_through_grants (id, club_id, user_id, amount, remaining, fee_target, source_ref, granted_at) VALUES
  ('75faa5fb-3fab-4b4f-b4d1-2462564b1fa9','a41434bb-8d0c-400a-8f0d-e8b3d65afed4','16c2d21e-393e-456f-8072-cabd7ee371d6',1.05,1.05,4.20,'donkey:1','2026-11-27 08:56:33+00'),
  ('88271086-f627-4b65-9c52-14356f93ab8b','a41434bb-8d0c-400a-8f0d-e8b3d65afed4','16c2d21e-393e-456f-8072-cabd7ee371d6',1.43,1.43,5.72,'donkey:2','2026-11-29 16:08:25+00'),
  ('cb48283d-5224-4296-87f0-9ce028d29c99','a41434bb-8d0c-400a-8f0d-e8b3d65afed4','16c2d21e-393e-456f-8072-cabd7ee371d6',1.00,1.00,4.00,'donkey:3','2026-11-30 19:27:36+00'),
  ('95dddfae-7396-4d2c-8689-8422424501f6','a41434bb-8d0c-400a-8f0d-e8b3d65afed4','16c2d21e-393e-456f-8072-cabd7ee371d6',0.66,0.66,2.64,'donkey:4','2026-12-04 02:27:04+00'),
  ('f337bd11-7ffd-495e-b5fc-2ef2da76b3bf','a41434bb-8d0c-400a-8f0d-e8b3d65afed4','16c2d21e-393e-456f-8072-cabd7ee371d6',0.09,0.09,0.36,'donkey:5','2026-12-09 00:40:16+00'),
  ('bc94f7b9-77ed-4b3f-ae44-8bebda584348','a41434bb-8d0c-400a-8f0d-e8b3d65afed4','16c2d21e-393e-456f-8072-cabd7ee371d6',1.00,1.00,4.00,'donkey:6','2026-12-10 18:32:54+00');

INSERT INTO public.ca_promo_principal_custody (grant_id, kind, entity_id, amount)
SELECT id, 'player_wallet', user_id, remaining FROM public.ca_promo_play_through_grants;

INSERT INTO public.ca_promo_profit_gates (grant_id) SELECT id FROM public.ca_promo_play_through_grants;
INSERT INTO public.ca_promo_profit_fee_phases (grant_id, activated_at)
SELECT id, granted_at FROM public.ca_promo_play_through_grants;

INSERT INTO public.ca_promo_profit_custody (grant_id, club_id, user_id, kind, entity_id, amount) VALUES
  ('cb48283d-5224-4296-87f0-9ce028d29c99','a41434bb-8d0c-400a-8f0d-e8b3d65afed4','16c2d21e-393e-456f-8072-cabd7ee371d6','player_wallet','16c2d21e-393e-456f-8072-cabd7ee371d6',3.31),
  ('bc94f7b9-77ed-4b3f-ae44-8bebda584348','a41434bb-8d0c-400a-8f0d-e8b3d65afed4','16c2d21e-393e-456f-8072-cabd7ee371d6','player_wallet','16c2d21e-393e-456f-8072-cabd7ee371d6',4.25);

INSERT INTO public.cashier_rpc_operation_intents (operation_id, actor_user_id, action, club_id, operation_intent, receipt) VALUES
(
  '26372465-baf5-44a1-bb86-198e7835d4e0',
  '47965354-0e56-43ef-931c-ddaab82af765',
  'owner_wallet_claim',
  'a41434bb-8d0c-400a-8f0d-e8b3d65afed4',
  jsonb_build_object(
    'action','owner_wallet_claim','actor','47965354-0e56-43ef-931c-ddaab82af765',
    'club','a41434bb-8d0c-400a-8f0d-e8b3d65afed4','source_user','16c2d21e-393e-456f-8072-cabd7ee371d6',
    'amount',12.79,'source','player_wallet','destination','agent_wallet','reason','Cashier Claim Back','union_id',NULL
  ),
  jsonb_build_object('success',true,'op_id','26372465-baf5-44a1-bb86-198e7835d4e0','requested_amount',12.79)
),
(
  '0f599d88-f179-42ab-abe2-24a4c230d908',
  '47965354-0e56-43ef-931c-ddaab82af765',
  'owner_wallet_claim',
  'a41434bb-8d0c-400a-8f0d-e8b3d65afed4',
  jsonb_build_object(
    'action','owner_wallet_claim','actor','47965354-0e56-43ef-931c-ddaab82af765',
    'club','a41434bb-8d0c-400a-8f0d-e8b3d65afed4','source_user','16c2d21e-393e-456f-8072-cabd7ee371d6',
    'amount',25.58,'source','player_wallet','destination','agent_wallet','reason','Cashier Claim Back','union_id',NULL
  ),
  jsonb_build_object('success',true,'op_id','0f599d88-f179-42ab-abe2-24a4c230d908','requested_amount',25.58)
);

INSERT INTO smarter_private.owner_wallet_claims
  (op_id, club_id, actor_id, holder_id, source_wallet, destination, reason, requested, opened_at, next_attempt) VALUES
(
  '26372465-baf5-44a1-bb86-198e7835d4e0',
  'a41434bb-8d0c-400a-8f0d-e8b3d65afed4','47965354-0e56-43ef-931c-ddaab82af765','16c2d21e-393e-456f-8072-cabd7ee371d6',
  'player_wallet', 'agent_wallet', 'Cashier Claim Back', 12.79, '2026-12-12 00:52:18+00', '-infinity'
),
(
  '0f599d88-f179-42ab-abe2-24a4c230d908',
  'a41434bb-8d0c-400a-8f0d-e8b3d65afed4','47965354-0e56-43ef-931c-ddaab82af765','16c2d21e-393e-456f-8072-cabd7ee371d6',
  'player_wallet', 'agent_wallet', 'Cashier Claim Back', 25.58, '2026-12-12 00:52:45+00', '2099-01-01 00:00:00+00'
);
SET CONSTRAINTS ALL IMMEDIATE;
COMMIT;

-- 1. BEFORE: settle_due_owner_wallet_claims fails with SESSION_REVOKED and collects 0!
SELECT smarter_private.settle_due_owner_wallet_claims(10);
DO $$
DECLARE
  c smarter_private.owner_wallet_claims%ROWTYPE;
BEGIN
  SELECT * INTO STRICT c FROM smarter_private.owner_wallet_claims WHERE op_id = '26372465-baf5-44a1-bb86-198e7835d4e0';
  IF c.collected <> 0 OR coalesce(c.last_error, '') NOT LIKE 'SESSION_REVOKED%' THEN
    RAISE EXCEPTION 'BEFORE expected SESSION_REVOKED failure, got collected=%, last_error=%', c.collected, c.last_error;
  END IF;
  IF public.fn_ca_promo_restricted_at('a41434bb-8d0c-400a-8f0d-e8b3d65afed4','16c2d21e-393e-456f-8072-cabd7ee371d6','player_wallet','16c2d21e-393e-456f-8072-cabd7ee371d6') <> 12.79 THEN
    RAISE EXCEPTION 'BEFORE expected Donkey restricted=12.79';
  END IF;
END $$;
SQL
echo "before: confirmed SESSION_REVOKED deadlock on queued claim settlement"

if [ "${PRINT_POST_MD5:-0}" = "1" ]; then
  sed -e "s/IS DISTINCT FROM '2c2cf6dacfbd05c5ca7efa5bea58d434'/IS NULL/g" \
      -e "s/IS DISTINCT FROM '__PENDING_POST_COLLECT_MD5__'/IS NULL/g" "$MIGRATION" | "${PSQL[@]}"
  "${PSQL[@]}" -Atc "SELECT 'POST_SETTLE_MD5=' || md5(pg_get_functiondef('smarter_private.settle_due_owner_wallet_claims(integer)'::regprocedure));"
  "${PSQL[@]}" -Atc "SELECT 'POST_COLLECT_MD5=' || md5(pg_get_functiondef('smarter_private.collect_owner_wallet_claim(uuid)'::regprocedure));"
  exit 0
fi

# 2. Install the exact migration.
"${PSQL[@]}" -f "$MIGRATION"
echo "install: migration installed with pre-image, post-image and probes passing"

# 3. AFTER: Donkey 100% recovery (Claim #1 12.79 unrestricted + Claim #2 12.79 promo-locked = 25.58 total!).
"${PSQL[@]}" <<'SQL'
BEGIN;
UPDATE smarter_private.owner_wallet_claims SET next_attempt = '-infinity'
 WHERE op_id IN ('26372465-baf5-44a1-bb86-198e7835d4e0', '0f599d88-f179-42ab-abe2-24a4c230d908');
SELECT smarter_private.settle_due_owner_wallet_claims(10);
SET CONSTRAINTS ALL IMMEDIATE;
COMMIT;

DO $$
DECLARE
  c1 smarter_private.owner_wallet_claims%ROWTYPE;
  c2 smarter_private.owner_wallet_claims%ROWTYPE;
  bal numeric;
  agent_bal numeric;
  rest numeric;
  open_grants integer;
  open_phases integer;
BEGIN
  SELECT * INTO STRICT c1 FROM smarter_private.owner_wallet_claims WHERE op_id = '26372465-baf5-44a1-bb86-198e7835d4e0';
  SELECT * INTO STRICT c2 FROM smarter_private.owner_wallet_claims WHERE op_id = '0f599d88-f179-42ab-abe2-24a4c230d908';
  SELECT chip_balance INTO STRICT bal FROM public.club_members WHERE user_id = '16c2d21e-393e-456f-8072-cabd7ee371d6';
  SELECT agent_wallet_balance INTO STRICT agent_bal FROM public.agents WHERE user_id = '47965354-0e56-43ef-931c-ddaab82af765';
  rest := public.fn_ca_promo_restricted_at('a41434bb-8d0c-400a-8f0d-e8b3d65afed4','16c2d21e-393e-456f-8072-cabd7ee371d6','player_wallet','16c2d21e-393e-456f-8072-cabd7ee371d6');
  SELECT count(*) INTO open_grants FROM public.ca_promo_play_through_grants WHERE user_id='16c2d21e-393e-456f-8072-cabd7ee371d6' AND closed_at IS NULL;
  SELECT count(*) INTO open_phases FROM public.ca_promo_profit_fee_phases p JOIN public.ca_promo_play_through_grants g ON g.id=p.grant_id WHERE g.user_id='16c2d21e-393e-456f-8072-cabd7ee371d6' AND p.closed_at IS NULL;

  IF c1.collected <> 12.79 OR c1.last_error IS NOT NULL OR (c1.last_receipt ? 'pending_reason') OR (c1.last_receipt ? 'promo_locks_released') THEN
    RAISE EXCEPTION 'Claim #1 (unrestricted) mismatch: collected=%, err=%, receipt=%', c1.collected, c1.last_error, c1.last_receipt;
  END IF;
  IF c2.collected <> 12.79 OR c2.last_error IS NOT NULL OR (c2.last_receipt->>'promo_locks_released')::numeric IS DISTINCT FROM 12.79
     OR c2.last_receipt->>'pending_reason' IS DISTINCT FROM 'insufficient_balance' THEN
    RAISE EXCEPTION 'Claim #2 (100%% promo-locked) mismatch: collected=%, err=%, receipt=%', c2.collected, c2.last_error, c2.last_receipt;
  END IF;
  IF bal <> 0.00 OR agent_bal <> 125.58 OR rest <> 0.00 OR open_grants <> 0 OR open_phases <> 0 THEN
    RAISE EXCEPTION 'Donkey 100%% recovery invariant failed: bal=%, agent=%, rest=%, open_grants=%, open_phases=%',
      bal, agent_bal, rest, open_grants, open_phases;
  END IF;
END $$;
SQL
echo "after-donkey: 100% of 25.58 collected (12.79 unrestricted + 12.79 promo-locked), all grants & phases closed & conserved"

# 4. AFTER: Stepped partial + full owner claim on a complex mixed wallet with
#    unrestricted + principal + profit + integrity hold + profit/integrity overlap!
"${PSQL[@]}" <<'SQL'
BEGIN;
INSERT INTO public.club_members (club_id, user_id, chip_balance)
VALUES ('a41434bb-8d0c-400a-8f0d-e8b3d65afed4', '22222222-2222-4222-8222-222222222201', 100.00);

INSERT INTO public.ca_promo_play_through_grants (id, club_id, user_id, amount, remaining, fee_target, source_ref, granted_at) VALUES
  ('33333333-0001-4000-8000-000000000001','a41434bb-8d0c-400a-8f0d-e8b3d65afed4','22222222-2222-4222-8222-222222222201',10.00,10.00,40.00,'mix:g1','2026-12-01 00:00:00+00'),
  ('33333333-0002-4000-8000-000000000002','a41434bb-8d0c-400a-8f0d-e8b3d65afed4','22222222-2222-4222-8222-222222222201',20.00,20.00,80.00,'mix:g2','2026-12-02 00:00:00+00');
INSERT INTO public.ca_promo_principal_custody (grant_id, kind, entity_id, amount) VALUES
  ('33333333-0001-4000-8000-000000000001','player_wallet','22222222-2222-4222-8222-222222222201',10.00),
  ('33333333-0002-4000-8000-000000000002','player_wallet','22222222-2222-4222-8222-222222222201',20.00);
INSERT INTO public.ca_promo_profit_gates (grant_id) VALUES
  ('33333333-0001-4000-8000-000000000001'), ('33333333-0002-4000-8000-000000000002');
INSERT INTO public.ca_promo_profit_fee_phases (grant_id, activated_at) VALUES
  ('33333333-0001-4000-8000-000000000001','2026-12-01 00:00:00+00'),
  ('33333333-0002-4000-8000-000000000002','2026-12-02 00:00:00+00');
INSERT INTO public.ca_promo_profit_custody (grant_id, club_id, user_id, kind, entity_id, amount) VALUES
  ('33333333-0001-4000-8000-000000000001','a41434bb-8d0c-400a-8f0d-e8b3d65afed4','22222222-2222-4222-8222-222222222201','player_wallet','22222222-2222-4222-8222-222222222201',15.00),
  ('33333333-0002-4000-8000-000000000002','a41434bb-8d0c-400a-8f0d-e8b3d65afed4','22222222-2222-4222-8222-222222222201','player_wallet','22222222-2222-4222-8222-222222222201',10.00);
INSERT INTO public.ca_promo_integrity_cases (id, hand_id, source_club_id, source_user_id, club_id, recipient_id, amount) VALUES
  ('44444444-0001-4000-8000-000000000001', gen_random_uuid(),'a41434bb-8d0c-400a-8f0d-e8b3d65afed4',gen_random_uuid(),'a41434bb-8d0c-400a-8f0d-e8b3d65afed4','22222222-2222-4222-8222-222222222201',20.00),
  ('44444444-0002-4000-8000-000000000002', gen_random_uuid(),'a41434bb-8d0c-400a-8f0d-e8b3d65afed4',gen_random_uuid(),'a41434bb-8d0c-400a-8f0d-e8b3d65afed4','22222222-2222-4222-8222-222222222201',15.00);
INSERT INTO public.ca_promo_integrity_custody (case_id, club_id, user_id, kind, entity_id, amount) VALUES
  ('44444444-0001-4000-8000-000000000001','a41434bb-8d0c-400a-8f0d-e8b3d65afed4','22222222-2222-4222-8222-222222222201','player_wallet','22222222-2222-4222-8222-222222222201',20.00),
  ('44444444-0002-4000-8000-000000000002','a41434bb-8d0c-400a-8f0d-e8b3d65afed4','22222222-2222-4222-8222-222222222201','player_wallet','22222222-2222-4222-8222-222222222201',15.00);
INSERT INTO public.ca_promo_profit_integrity_overlap (grant_id, case_id, club_id, user_id, kind, entity_id, amount) VALUES
  ('33333333-0001-4000-8000-000000000001','44444444-0001-4000-8000-000000000001','a41434bb-8d0c-400a-8f0d-e8b3d65afed4','22222222-2222-4222-8222-222222222201','player_wallet','22222222-2222-4222-8222-222222222201',6.00),
  ('33333333-0002-4000-8000-000000000002','44444444-0001-4000-8000-000000000001','a41434bb-8d0c-400a-8f0d-e8b3d65afed4','22222222-2222-4222-8222-222222222201','player_wallet','22222222-2222-4222-8222-222222222201',4.00);
SET CONSTRAINTS ALL IMMEDIATE;
COMMIT;

-- Step 4a: Non-owner / player trying to transfer 25.00 (> 20.00 unrestricted) MUST STILL FAIL!
BEGIN;
DO $$
DECLARE caught boolean := false;
BEGIN
  UPDATE public.club_members SET chip_balance = chip_balance - 25.00
   WHERE club_id='a41434bb-8d0c-400a-8f0d-e8b3d65afed4' AND user_id='22222222-2222-4222-8222-222222222201';
  INSERT INTO public.chip_ledger(performed_by, from_type, from_entity_id, to_type, to_entity_id, amount, category, club_id, idempotency_key)
  VALUES ('22222222-2222-4222-8222-222222222201','player_wallet','22222222-2222-4222-8222-222222222201','agent_wallet','47965354-0e56-43ef-931c-ddaab82af765',25.00,'transfer','a41434bb-8d0c-400a-8f0d-e8b3d65afed4','non-owner-blocked-1');
  BEGIN
    SET CONSTRAINTS ALL IMMEDIATE;
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    caught := true;
  END;
  IF NOT caught THEN RAISE EXCEPTION 'Non-owner transfer bypassed promo exit guard!'; END IF;
END $$;
ROLLBACK;

-- Step 4b: Owner claims 30.00 (20 unrestricted + 10 non-overlapping profit) -> 70 left, 70 restricted!
BEGIN;
SELECT set_config('request.jwt.claims', jsonb_build_object('sub', '47965354-0e56-43ef-931c-ddaab82af765')::text, true);
SELECT set_config('request.jwt.claim.sub', '47965354-0e56-43ef-931c-ddaab82af765', true);
SELECT set_config('request.jwt.claim.role', '', true);
INSERT INTO smarter_private.owner_wallet_claims (op_id, club_id, actor_id, holder_id, source_wallet, destination, reason, requested)
VALUES ('55555555-0001-4000-8000-000000000001','a41434bb-8d0c-400a-8f0d-e8b3d65afed4','47965354-0e56-43ef-931c-ddaab82af765','22222222-2222-4222-8222-222222222201','player_wallet','agent_wallet','Step 1',30.00);
DO $$
DECLARE r jsonb;
BEGIN
  r := smarter_private.collect_owner_wallet_claim('55555555-0001-4000-8000-000000000001');
  IF (r->>'collected_amount')::numeric <> 30.00 OR (r->>'promo_locks_released')::numeric <> 10.00 THEN
    RAISE EXCEPTION 'Step 4b receipt mismatch: %', r;
  END IF;
  IF public.fn_ca_promo_restricted_at('a41434bb-8d0c-400a-8f0d-e8b3d65afed4','22222222-2222-4222-8222-222222222201','player_wallet','22222222-2222-4222-8222-222222222201') <> 70.00
     OR public.fn_ca_promo_locked_at('a41434bb-8d0c-400a-8f0d-e8b3d65afed4','22222222-2222-4222-8222-222222222201','player_wallet','22222222-2222-4222-8222-222222222201') <> 30.00
     OR public.fn_ca_promo_profit_locked_at('a41434bb-8d0c-400a-8f0d-e8b3d65afed4','22222222-2222-4222-8222-222222222201','player_wallet','22222222-2222-4222-8222-222222222201') <> 15.00
     OR public.fn_ca_promo_integrity_locked_at('a41434bb-8d0c-400a-8f0d-e8b3d65afed4','22222222-2222-4222-8222-222222222201','player_wallet','22222222-2222-4222-8222-222222222201') <> 35.00
     OR public.fn_ca_promo_profit_overlap_at('a41434bb-8d0c-400a-8f0d-e8b3d65afed4','22222222-2222-4222-8222-222222222201','player_wallet','22222222-2222-4222-8222-222222222201') <> 10.00 THEN
    RAISE EXCEPTION 'Step 4b custody conservation mismatch';
  END IF;
END $$;
SET CONSTRAINTS ALL IMMEDIATE;
COMMIT;

-- Step 4c: Owner claims 40.00 (5 non-overlap profit + 30 principal + 5 integrity) -> 30 left, 30 restricted!
BEGIN;
SELECT set_config('request.jwt.claims', jsonb_build_object('sub', '47965354-0e56-43ef-931c-ddaab82af765')::text, true);
SELECT set_config('request.jwt.claim.sub', '47965354-0e56-43ef-931c-ddaab82af765', true);
SELECT set_config('request.jwt.claim.role', '', true);
INSERT INTO smarter_private.owner_wallet_claims (op_id, club_id, actor_id, holder_id, source_wallet, destination, reason, requested)
VALUES ('55555555-0002-4000-8000-000000000002','a41434bb-8d0c-400a-8f0d-e8b3d65afed4','47965354-0e56-43ef-931c-ddaab82af765','22222222-2222-4222-8222-222222222201','player_wallet','club_bank','Step 2',40.00);
DO $$
DECLARE r jsonb;
BEGIN
  r := smarter_private.collect_owner_wallet_claim('55555555-0002-4000-8000-000000000002');
  IF (r->>'collected_amount')::numeric <> 40.00 OR (r->>'promo_locks_released')::numeric <> 40.00 THEN
    RAISE EXCEPTION 'Step 4c receipt mismatch: %', r;
  END IF;
  IF public.fn_ca_promo_restricted_at('a41434bb-8d0c-400a-8f0d-e8b3d65afed4','22222222-2222-4222-8222-222222222201','player_wallet','22222222-2222-4222-8222-222222222201') <> 30.00
     OR public.fn_ca_promo_locked_at('a41434bb-8d0c-400a-8f0d-e8b3d65afed4','22222222-2222-4222-8222-222222222201','player_wallet','22222222-2222-4222-8222-222222222201') <> 0.00
     OR public.fn_ca_promo_integrity_locked_at('a41434bb-8d0c-400a-8f0d-e8b3d65afed4','22222222-2222-4222-8222-222222222201','player_wallet','22222222-2222-4222-8222-222222222201') <> 30.00
     OR public.fn_ca_promo_profit_locked_at('a41434bb-8d0c-400a-8f0d-e8b3d65afed4','22222222-2222-4222-8222-222222222201','player_wallet','22222222-2222-4222-8222-222222222201') <> 10.00
     OR public.fn_ca_promo_profit_overlap_at('a41434bb-8d0c-400a-8f0d-e8b3d65afed4','22222222-2222-4222-8222-222222222201','player_wallet','22222222-2222-4222-8222-222222222201') <> 10.00 THEN
    RAISE EXCEPTION 'Step 4c custody conservation mismatch';
  END IF;
END $$;
SET CONSTRAINTS ALL IMMEDIATE;
COMMIT;

-- Step 4d: Owner claims final 30.00 (integrity + overlapped profit) -> 0 balance, 0 restricted!
BEGIN;
SELECT set_config('request.jwt.claims', jsonb_build_object('sub', '47965354-0e56-43ef-931c-ddaab82af765')::text, true);
SELECT set_config('request.jwt.claim.sub', '47965354-0e56-43ef-931c-ddaab82af765', true);
SELECT set_config('request.jwt.claim.role', '', true);
INSERT INTO smarter_private.owner_wallet_claims (op_id, club_id, actor_id, holder_id, source_wallet, destination, reason, requested)
VALUES ('55555555-0003-4000-8000-000000000003','a41434bb-8d0c-400a-8f0d-e8b3d65afed4','47965354-0e56-43ef-931c-ddaab82af765','22222222-2222-4222-8222-222222222201','player_wallet','agent_wallet','Step 3',30.00);
DO $$
DECLARE r jsonb;
BEGIN
  r := smarter_private.collect_owner_wallet_claim('55555555-0003-4000-8000-000000000003');
  IF (r->>'collected_amount')::numeric <> 30.00 OR (r->>'promo_locks_released')::numeric <> 30.00 THEN
    RAISE EXCEPTION 'Step 4d receipt mismatch: %', r;
  END IF;
  IF public.fn_ca_promo_restricted_at('a41434bb-8d0c-400a-8f0d-e8b3d65afed4','22222222-2222-4222-8222-222222222201','player_wallet','22222222-2222-4222-8222-222222222201') <> 0.00
     OR public.fn_ca_promo_profit_locked_at('a41434bb-8d0c-400a-8f0d-e8b3d65afed4','22222222-2222-4222-8222-222222222201','player_wallet','22222222-2222-4222-8222-222222222201') <> 0.00
     OR public.fn_ca_promo_integrity_locked_at('a41434bb-8d0c-400a-8f0d-e8b3d65afed4','22222222-2222-4222-8222-222222222201','player_wallet','22222222-2222-4222-8222-222222222201') <> 0.00
     OR public.fn_ca_promo_profit_overlap_at('a41434bb-8d0c-400a-8f0d-e8b3d65afed4','22222222-2222-4222-8222-222222222201','player_wallet','22222222-2222-4222-8222-222222222201') <> 0.00 THEN
    RAISE EXCEPTION 'Step 4d left orphaned custody!';
  END IF;
END $$;
SET CONSTRAINTS ALL IMMEDIATE;
COMMIT;
SQL
echo "after-mixed: principal + profit + integrity + overlap stepped conservation & non-owner refusal PASS"

# 5. AFTER: Multi-place grant (player_wallet + table_stack), union owner claim, and agent_wallet claim.
"${PSQL[@]}" <<'SQL'
BEGIN;
INSERT INTO public.club_members (club_id, user_id, chip_balance)
VALUES ('a41434bb-8d0c-400a-8f0d-e8b3d65afed4', '22222222-2222-4222-8222-222222222202', 12.00);
INSERT INTO public.agents (club_id, user_id, agent_wallet_balance)
VALUES ('a41434bb-8d0c-400a-8f0d-e8b3d65afed4', '22222222-2222-4222-8222-222222222202', 15.00);

INSERT INTO public.ca_promo_play_through_grants (id, club_id, user_id, amount, remaining, fee_target, source_ref) VALUES
  ('66666666-0001-4000-8000-000000000001','a41434bb-8d0c-400a-8f0d-e8b3d65afed4','22222222-2222-4222-8222-222222222202',20.00,20.00,80.00,'multi:1'),
  ('66666666-0002-4000-8000-000000000002','a41434bb-8d0c-400a-8f0d-e8b3d65afed4','22222222-2222-4222-8222-222222222202',15.00,15.00,60.00,'agent:1');
INSERT INTO public.ca_promo_principal_custody (grant_id, kind, entity_id, amount) VALUES
  ('66666666-0001-4000-8000-000000000001','player_wallet','22222222-2222-4222-8222-222222222202',12.00),
  ('66666666-0001-4000-8000-000000000001','table_stack','77777777-0001-4000-8000-000000000001',8.00),
  ('66666666-0002-4000-8000-000000000002','agent_wallet','22222222-2222-4222-8222-222222222202',15.00);
SET CONSTRAINTS ALL IMMEDIATE;
COMMIT;

-- 5a. Union owner claims 12.00 from player_wallet -> union_bank (table_stack 8.00 stays conserved!).
BEGIN;
SELECT set_config('request.jwt.claims', jsonb_build_object('sub', '99999999-0000-4000-8000-000000000001')::text, true);
SELECT set_config('request.jwt.claim.sub', '99999999-0000-4000-8000-000000000001', true);
SELECT set_config('request.jwt.claim.role', '', true);
INSERT INTO smarter_private.owner_wallet_claims (op_id, club_id, union_id, actor_id, holder_id, source_wallet, destination, reason, requested)
VALUES ('88888888-0001-4000-8000-000000000001','a41434bb-8d0c-400a-8f0d-e8b3d65afed4','fade0000-0000-0000-0000-000000000001','99999999-0000-4000-8000-000000000001','22222222-2222-4222-8222-222222222202','player_wallet','union_bank','Union promo claim',12.00);
DO $$
DECLARE r jsonb; rem numeric; closed timestamptz;
BEGIN
  r := smarter_private.collect_owner_wallet_claim('88888888-0001-4000-8000-000000000001');
  SELECT remaining, closed_at INTO STRICT rem, closed FROM public.ca_promo_play_through_grants WHERE id='66666666-0001-4000-8000-000000000001';
  IF (r->>'collected_amount')::numeric <> 12.00 OR rem <> 8.00 OR closed IS NOT NULL THEN
    RAISE EXCEPTION 'Step 5a union multi-place claim mismatch: r=%, rem=%, closed=%', r, rem, closed;
  END IF;
END $$;
SET CONSTRAINTS ALL IMMEDIATE;
COMMIT;

-- 5b. Club owner claims 15.00 promo-locked chips from agent_wallet -> club_bank.
BEGIN;
SELECT set_config('request.jwt.claims', jsonb_build_object('sub', '47965354-0e56-43ef-931c-ddaab82af765')::text, true);
SELECT set_config('request.jwt.claim.sub', '47965354-0e56-43ef-931c-ddaab82af765', true);
SELECT set_config('request.jwt.claim.role', '', true);
INSERT INTO smarter_private.owner_wallet_claims (op_id, club_id, actor_id, holder_id, source_wallet, destination, reason, requested)
VALUES ('88888888-0002-4000-8000-000000000002','a41434bb-8d0c-400a-8f0d-e8b3d65afed4','47965354-0e56-43ef-931c-ddaab82af765','22222222-2222-4222-8222-222222222202','agent_wallet','club_bank','Agent promo claim',15.00);
DO $$
DECLARE r jsonb;
BEGIN
  r := smarter_private.collect_owner_wallet_claim('88888888-0002-4000-8000-000000000002');
  IF (r->>'collected_amount')::numeric <> 15.00 OR (r->>'promo_locks_released')::numeric <> 15.00 THEN
    RAISE EXCEPTION 'Step 5b agent_wallet claim mismatch: %', r;
  END IF;
END $$;
SET CONSTRAINTS ALL IMMEDIATE;
COMMIT;
SQL
echo "after-union-and-agent: union_bank & agent_wallet 100% promo claims + multi-place table_stack conservation PASS"

# 6. AFTER: diagnostics (earlier_claim_queued, platform_frozen, insufficient_balance),
#    zz_freeze_guard, dead browser session 28000, and private ACLs.
"${PSQL[@]}" <<'SQL'
DO $$
DECLARE r jsonb;
BEGIN
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', '47965354-0e56-43ef-931c-ddaab82af765')::text, true);
  PERFORM set_config('request.jwt.claim.sub', '47965354-0e56-43ef-931c-ddaab82af765', true);
  PERFORM set_config('request.jwt.claim.role', '', true);

  -- Give Donkey 5.00 so Claim #2 (12.79 outstanding) is ahead of Claim #3.
  UPDATE public.club_members SET chip_balance = 5.00 WHERE user_id = '16c2d21e-393e-456f-8072-cabd7ee371d6';
  INSERT INTO smarter_private.owner_wallet_claims (op_id, club_id, actor_id, holder_id, source_wallet, destination, reason, requested)
  VALUES ('11111111-1111-4111-8111-111111111111','a41434bb-8d0c-400a-8f0d-e8b3d65afed4','47965354-0e56-43ef-931c-ddaab82af765','16c2d21e-393e-456f-8072-cabd7ee371d6','player_wallet','agent_wallet','Queued behind Claim #2',20.00);
  r := smarter_private.collect_owner_wallet_claim('11111111-1111-4111-8111-111111111111');
  IF (r->>'collected_amount')::numeric <> 0 OR r->>'pending_reason' IS DISTINCT FROM 'earlier_claim_queued'
     OR (r->>'earlier_open_claims')::integer IS DISTINCT FROM 1 OR (r->>'earlier_open_outstanding')::numeric IS DISTINCT FROM 12.79 THEN
    RAISE EXCEPTION 'Expected earlier_claim_queued diagnostic, got: %', r;
  END IF;

  -- Platform freeze reports platform_frozen AND zz_freeze_guard still blocks balance updates!
  UPDATE public.test_flags SET frozen = true;
  r := smarter_private.collect_owner_wallet_claim('11111111-1111-4111-8111-111111111111');
  IF r->>'pending_reason' IS DISTINCT FROM 'platform_frozen' THEN
    RAISE EXCEPTION 'Expected platform_frozen diagnostic, got: %', r;
  END IF;
  BEGIN
    UPDATE public.club_members SET chip_balance = chip_balance - 1 WHERE user_id = '16c2d21e-393e-456f-8072-cabd7ee371d6';
    RAISE EXCEPTION 'zz_freeze_guard bypassed under sub-only JWT claims!';
  EXCEPTION WHEN SQLSTATE '55006' THEN NULL; END;
  UPDATE public.test_flags SET frozen = false;

  -- Empty wallet reports insufficient_balance.
  UPDATE public.club_members SET chip_balance = 0 WHERE user_id = '16c2d21e-393e-456f-8072-cabd7ee371d6';
  r := smarter_private.collect_owner_wallet_claim('11111111-1111-4111-8111-111111111111');
  IF r->>'pending_reason' IS DISTINCT FROM 'insufficient_balance' THEN
    RAISE EXCEPTION 'Expected insufficient_balance diagnostic, got: %', r;
  END IF;

  -- Dead browser session is STILL refused with 28000.
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', '47965354-0e56-43ef-931c-ddaab82af765', 'role', 'authenticated', 'session_id', gen_random_uuid())::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  BEGIN
    PERFORM public.fn_club_wallet_claim_back('a41434bb-8d0c-400a-8f0d-e8b3d65afed4','16c2d21e-393e-456f-8072-cabd7ee371d6',1,'player_wallet','agent_wallet','dead session',gen_random_uuid(),NULL);
    RAISE EXCEPTION 'Dead browser session accepted';
  EXCEPTION WHEN SQLSTATE '28000' THEN NULL; END;

  -- Private ACLs stay revoked.
  IF has_function_privilege('authenticated', 'smarter_private.settle_due_owner_wallet_claims(integer)', 'EXECUTE')
     OR has_function_privilege('service_role', 'smarter_private.settle_due_owner_wallet_claims(integer)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'smarter_private.collect_owner_wallet_claim(uuid)', 'EXECUTE')
     OR has_function_privilege('service_role', 'smarter_private.collect_owner_wallet_claim(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'Private owner claim functions leaked EXECUTE privileges';
  END IF;
END $$;
SQL
echo "after: diagnostics, freeze guard, live-session gate and ACLs all PASS"
