#!/usr/bin/env bash
# Native PostgreSQL 17 before/after regression proof for 20261212061157
# (at most one active open owner wallet claim per (club_id, holder_id, source_wallet)).
#
# Proves against a real PostgreSQL cluster with the exact production pre-image of
# public.fn_owner_wallet_claim_back (20261206045003 + 20261211015845 + 20261211030036):
#   1. BEFORE 20261212061157 (reproducing the exact 2026-12-11 Donkey incident):
#      - pre-image MD5 of fn_owner_wallet_claim_back matches production exactly
#        (df9628a3bbaed05a9d362930f0b33e8d);
#      - 6 owner claim retries (12.79 + 5 x 25.58 = 140.69) with distinct op_ids
#        ALL succeed and silently stack 6 open claims on Donkey's player_wallet;
#      - when Donkey stands up with 256.65, settle_due_owner_wallet_claims drains
#        all 140.69 across the 6 stacked claims leaving Donkey at 115.96.
#   2. INSTALL 20261212061157:
#      - $pre$ refuses installation if duplicate open claims exist (fail-closed!);
#      - after clearing the pre-existing duplicates, 20261212061157 installs cleanly,
#        its $pre$, $post_images$ (raw 1251c7c021b7f836c098ca0ca1c33635 and
#        2FA-stripped 893d28d8793761c886c0a42066d10f0f), and @probe-for all PASS.
#   3. AFTER 20261212061157:
#      - exact op_id replay returns replayed = true and creates 0 extra rows;
#      - 2nd claim on same (club, holder, source_wallet) with a new op_id is REFUSED
#        fail-closed with success = false, code = 'open_claim_exists',
#        existing_op_id = claim1, existing_outstanding_amount = 25.58,
#        existing_actor_is_caller = true, existing_same_scope = true, 0 extra rows;
#      - direct SQL INSERT of a 2nd open claim on the same wallet fails with 23505
#        on owner_claims_one_open_per_wallet;
#      - dual-scope owner (club + union) receives exact cross-scope guidance;
#      - different authorized owner (union vs club) receives open_claim_exists with
#        existing_actor_is_caller = false and no leaked op_id;
#      - claims on a DIFFERENT source_wallet (agent_wallet) or DIFFERENT holder
#        succeed concurrently without interference;
#      - releasing (fn_cancel_owner_wallet_claim) OR fully settling Claim 1 unlocks
#        a new claim on the same wallet immediately;
#      - transferring club ownership auto-cancels the old owner's orphaned open claim
#        (and updates its operation intent receipt) so the new owner is never wedged;
#      - 2FA guard (P0428), dead-session guard (28000), and ACLs (authenticated only)
#        remain strictly enforced.
set -euo pipefail

HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=$(cd "$HERE/../../.." && pwd)
MIGRATION="$ROOT/supabase/migrations/20261212061157_owner_wallet_claim_single_open_per_wallet.sql"

if [ -n "${PG_BIN:-}" ]; then
  BIN="$PG_BIN"
else
  BIN=$(dirname "$(command -v initdb)")
fi

BASE_TMP="${TMPDIR:-/tmp}"
WORK=$(mktemp -d "${BASE_TMP%/}/owner-claim-single-open-proof.XXXXXX")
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

# 1. Seed minimal faithful schema + exact production pre-image of fn_owner_wallet_claim_back.
"${PSQL[@]}" <<'SQL'
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN;
CREATE SCHEMA auth;
CREATE SCHEMA smarter_private;

CREATE TABLE public.test_flags (
  require_2fa boolean NOT NULL DEFAULT false,
  live_session_id uuid
);
INSERT INTO public.test_flags VALUES (false, '99999999-9999-4999-8999-999999999999');

CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT nullif(coalesce(
    (nullif(current_setting('request.jwt.claims', true), '')::jsonb)->>'sub',
    current_setting('request.jwt.claim.sub', true)
  ), '')::uuid;
$$;

CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$
  SELECT nullif(coalesce(
    (nullif(current_setting('request.jwt.claims', true), '')::jsonb)->>'role',
    current_setting('request.jwt.claim.role', true)
  ), '');
$$;

CREATE FUNCTION public.fn_caller_is_engine() RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT auth.role() IS NULL OR auth.role() = 'service_role';
$$;

CREATE FUNCTION public.fn_caller_has_aal2() RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT coalesce((nullif(current_setting('request.jwt.claims', true), '')::jsonb)->>'aal', '') = 'aal2';
$$;

CREATE FUNCTION public.fn_ca_require_second_factor() RETURNS void LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, auth AS $$
BEGIN
  IF NOT public.fn_caller_is_engine()
     AND (SELECT require_2fa FROM public.test_flags LIMIT 1)
     AND NOT public.fn_caller_has_aal2() THEN
    RAISE EXCEPTION 'SECOND_FACTOR_REQUIRED: confirm your authenticator code before this staff action' USING ERRCODE = 'P0428';
  END IF;
END;
$$;

CREATE FUNCTION public.fn_caller_session_is_live() RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, auth AS $$
DECLARE
  v_sid text;
BEGIN
  IF public.fn_caller_is_engine() THEN RETURN true; END IF;
  v_sid := (nullif(current_setting('request.jwt.claims', true), '')::jsonb)->>'session_id';
  RETURN v_sid IS NOT NULL AND v_sid::uuid = (SELECT live_session_id FROM public.test_flags LIMIT 1);
END;
$$;

CREATE TABLE public.clubs (
  id uuid PRIMARY KEY,
  owner_id uuid NOT NULL,
  asset text NOT NULL DEFAULT 'chips',
  chip_treasury numeric(20,2) NOT NULL DEFAULT 0,
  promo_balance numeric(20,2) NOT NULL DEFAULT 0
);

CREATE TABLE public.unions (
  id uuid PRIMARY KEY,
  owner_id uuid NOT NULL
);

CREATE TABLE public.union_clubs (
  union_id uuid NOT NULL REFERENCES public.unions(id),
  club_id uuid NOT NULL REFERENCES public.clubs(id),
  PRIMARY KEY (union_id, club_id)
);

CREATE TABLE public.union_wallets (
  union_id uuid PRIMARY KEY REFERENCES public.unions(id),
  chip_balance numeric(20,2) NOT NULL DEFAULT 0,
  promo_balance numeric(20,2) NOT NULL DEFAULT 0
);

CREATE TABLE public.club_members (
  club_id uuid NOT NULL REFERENCES public.clubs(id),
  user_id uuid NOT NULL,
  chip_balance numeric(20,2) NOT NULL DEFAULT 0,
  promo_balance numeric(20,2) NOT NULL DEFAULT 0,
  PRIMARY KEY (club_id, user_id)
);

CREATE TABLE public.agents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  club_id uuid NOT NULL REFERENCES public.clubs(id),
  user_id uuid NOT NULL,
  agent_wallet_balance numeric(20,2) NOT NULL DEFAULT 0,
  promo_wallet_balance numeric(20,2) NOT NULL DEFAULT 0,
  UNIQUE (club_id, user_id)
);

CREATE TABLE public.cashier_rpc_operation_intents (
  operation_id uuid PRIMARY KEY,
  actor_user_id uuid NOT NULL,
  action text NOT NULL,
  club_id uuid NOT NULL,
  operation_intent jsonb NOT NULL,
  intent_fingerprint text NOT NULL,
  receipt jsonb,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  completed_at timestamptz
);

CREATE TABLE smarter_private.owner_wallet_claims (
  op_id uuid PRIMARY KEY,
  club_id uuid NOT NULL,
  union_id uuid,
  actor_id uuid NOT NULL,
  holder_id uuid NOT NULL,
  source_wallet text NOT NULL CHECK (source_wallet IN ('player_wallet','agent_wallet','promo_wallet','member_promo_wallet','club_bank','club_promo_wallet')),
  destination text NOT NULL CHECK (destination IN ('club_bank','club_promo_wallet','player_wallet','agent_wallet','promo_wallet','union_bank','union_promo_wallet')),
  reason text NOT NULL,
  requested numeric(20,2) NOT NULL CHECK (requested > 0),
  collected numeric(20,2) NOT NULL DEFAULT 0 CHECK (collected >= 0 AND collected <= requested),
  cancelled_at timestamptz,
  opened_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  next_attempt timestamptz NOT NULL DEFAULT clock_timestamp(),
  last_error text,
  last_receipt jsonb NOT NULL DEFAULT '{}'::jsonb,
  CHECK ((destination IN ('union_bank','union_promo_wallet')) = (union_id IS NOT NULL))
);
CREATE INDEX owner_claims_source ON smarter_private.owner_wallet_claims(club_id, holder_id, source_wallet, opened_at)
  WHERE collected < requested AND cancelled_at IS NULL;

CREATE FUNCTION smarter_private.owner_claim_authorized(p_club uuid, p_union uuid, p_actor uuid)
RETURNS boolean LANGUAGE sql STABLE SET search_path = pg_catalog AS $f$
  SELECT p_actor IS NOT NULL AND CASE WHEN p_union IS NULL THEN
    EXISTS (SELECT FROM public.clubs c WHERE c.id=p_club AND c.owner_id=p_actor AND c.asset='chips')
  ELSE
    EXISTS (SELECT FROM public.union_clubs uc JOIN public.unions u ON u.id=uc.union_id
            JOIN public.clubs c ON c.id=uc.club_id AND c.asset='chips'
            WHERE uc.club_id=p_club AND uc.union_id=p_union AND u.owner_id=p_actor)
  END
$f$;

CREATE FUNCTION smarter_private.owner_claim_receipt(p_claim smarter_private.owner_wallet_claims)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = pg_catalog AS $f$
  SELECT p_claim.last_receipt || jsonb_build_object(
     'success',true,'op_id',p_claim.op_id,'amount',p_claim.collected,
     'source',p_claim.source_wallet,'destination',p_claim.destination,
     'holder_id',p_claim.holder_id,'club_id',p_claim.club_id,'union_id',p_claim.union_id,'opened_at',p_claim.opened_at,
     'requested_amount',p_claim.requested,'collected_amount',p_claim.collected,
     'requested_amount_text',p_claim.requested::text,'collected_amount_text',p_claim.collected::text,
     'outstanding_amount_text',(CASE WHEN p_claim.cancelled_at IS NULL THEN p_claim.requested-p_claim.collected ELSE 0 END)::text,
     'cancelled_amount_text',(CASE WHEN p_claim.cancelled_at IS NULL THEN 0 ELSE p_claim.requested-p_claim.collected END)::text,
     'outstanding_amount',CASE WHEN p_claim.cancelled_at IS NULL THEN p_claim.requested-p_claim.collected ELSE 0 END,
     'cancelled_amount',CASE WHEN p_claim.cancelled_at IS NULL THEN 0 ELSE p_claim.requested-p_claim.collected END,
     'status', CASE WHEN p_claim.cancelled_at IS NOT NULL THEN 'cancelled' WHEN p_claim.collected=p_claim.requested THEN 'collected'
                    WHEN p_claim.last_error IS NOT NULL THEN 'pending_review'
                    WHEN p_claim.collected>0 THEN 'partially_collected' ELSE 'queued' END,
     'last_error',p_claim.last_error)
$f$;

CREATE FUNCTION public.fn_cashier_exact_intent_begin(p_action text, p_club uuid, p_operation uuid, p_intent jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_actor uuid := auth.uid();
  v_existing public.cashier_rpc_operation_intents%ROWTYPE;
BEGIN
  IF v_actor IS NULL THEN
    RETURN jsonb_build_object('state', 'return', 'response', jsonb_build_object('success', false, 'error', 'Not Authenticated'));
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('cashier-exact-intent:' || p_operation, 0));
  SELECT * INTO v_existing FROM public.cashier_rpc_operation_intents WHERE operation_id = p_operation FOR UPDATE;
  IF FOUND THEN
    IF v_existing.actor_user_id IS DISTINCT FROM v_actor
       OR v_existing.action IS DISTINCT FROM p_action
       OR v_existing.club_id IS DISTINCT FROM p_club
       OR v_existing.operation_intent IS DISTINCT FROM p_intent THEN
      RETURN jsonb_build_object('state', 'return', 'response', jsonb_build_object('success', false, 'error', 'That Retry Key Belongs To A Different Cashier Request'));
    END IF;
    IF v_existing.receipt IS NOT NULL THEN
      RETURN jsonb_build_object('state', 'return', 'response', v_existing.receipt || jsonb_build_object('replayed', true));
    END IF;
    RETURN jsonb_build_object('state', 'proceed');
  END IF;
  INSERT INTO public.cashier_rpc_operation_intents(operation_id, actor_user_id, action, club_id, operation_intent, intent_fingerprint)
  VALUES (p_operation, v_actor, p_action, p_club, p_intent, md5(p_intent::text));
  RETURN jsonb_build_object('state', 'proceed');
END;
$$;

CREATE FUNCTION public.fn_cashier_exact_intent_finish(p_operation uuid, p_receipt jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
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

CREATE FUNCTION smarter_private.collect_owner_wallet_claim(p_op uuid)
RETURNS jsonb LANGUAGE plpgsql SET search_path = pg_catalog AS $f$
DECLARE
  c smarter_private.owner_wallet_claims%ROWTYPE;
  avail numeric(20,2) := 0;
  take numeric(20,2) := 0;
BEGIN
  SELECT * INTO STRICT c FROM smarter_private.owner_wallet_claims WHERE op_id = p_op FOR UPDATE;
  IF c.collected = c.requested OR c.cancelled_at IS NOT NULL THEN
    RETURN smarter_private.owner_claim_receipt(c);
  END IF;
  -- Mirror production collect_owner_wallet_claim's exact canonical lock order
  -- so any lock-order inversion or FOR SHARE -> FOR UPDATE upgrade fails here too.
  PERFORM pg_advisory_xact_lock(hashtextextended('agent-agreement:' || c.club_id::text, 0));
  PERFORM pg_advisory_xact_lock(hashtextextended('cashier-hierarchy:' || c.club_id::text, 0));
  IF c.union_id IS NOT NULL THEN
    PERFORM 1 FROM public.unions WHERE id = c.union_id FOR SHARE;
    PERFORM 1 FROM public.union_clubs WHERE union_id = c.union_id AND club_id = c.club_id FOR SHARE;
    PERFORM 1 FROM public.union_wallets WHERE union_id = c.union_id FOR UPDATE;
  END IF;
  PERFORM 1 FROM public.clubs WHERE id = c.club_id FOR UPDATE;
  IF NOT smarter_private.owner_claim_authorized(c.club_id, c.union_id, c.actor_id) THEN
    RAISE EXCEPTION 'Claim authority has changed' USING ERRCODE = '42501';
  END IF;
  IF c.source_wallet = 'player_wallet' THEN
    SELECT chip_balance INTO avail FROM public.club_members WHERE club_id = c.club_id AND user_id = c.holder_id FOR UPDATE;
  ELSIF c.source_wallet = 'agent_wallet' THEN
    SELECT agent_wallet_balance INTO avail FROM public.agents WHERE club_id = c.club_id AND user_id = c.holder_id FOR UPDATE;
  END IF;
  take := least(c.requested - c.collected, greatest(0, coalesce(avail, 0)));
  IF take > 0 THEN
    IF c.source_wallet = 'player_wallet' THEN
      UPDATE public.club_members SET chip_balance = chip_balance - take WHERE club_id = c.club_id AND user_id = c.holder_id;
    ELSIF c.source_wallet = 'agent_wallet' THEN
      UPDATE public.agents SET agent_wallet_balance = agent_wallet_balance - take WHERE club_id = c.club_id AND user_id = c.holder_id;
    END IF;
    IF c.destination = 'agent_wallet' THEN
      UPDATE public.agents SET agent_wallet_balance = agent_wallet_balance + take WHERE club_id = c.club_id AND user_id = c.actor_id;
    ELSIF c.destination = 'club_bank' THEN
      UPDATE public.clubs SET chip_treasury = chip_treasury + take WHERE id = c.club_id;
    ELSIF c.destination = 'union_bank' THEN
      UPDATE public.union_wallets SET chip_balance = chip_balance + take WHERE union_id = c.union_id;
    END IF;
  END IF;
  UPDATE smarter_private.owner_wallet_claims
     SET collected = collected + take, next_attempt = clock_timestamp() + interval '1 minute'
   WHERE op_id = c.op_id
   RETURNING * INTO c;
  RETURN smarter_private.owner_claim_receipt(c);
END;
$f$;

CREATE FUNCTION public.fn_cancel_owner_wallet_claim(p_op_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $function$
DECLARE c smarter_private.owner_wallet_claims%ROWTYPE;
BEGIN
    SELECT * INTO c FROM smarter_private.owner_wallet_claims
      WHERE op_id=p_op_id AND actor_id=auth.uid() FOR UPDATE;
    IF NOT FOUND OR NOT smarter_private.owner_claim_authorized(c.club_id,c.union_id,auth.uid()) THEN
      RETURN jsonb_build_object('success',false,'error','Owner claim not found');
    END IF;
    IF c.cancelled_at IS NULL AND c.collected<c.requested THEN
      UPDATE smarter_private.owner_wallet_claims SET cancelled_at=clock_timestamp(),last_error=NULL
        WHERE op_id=c.op_id RETURNING * INTO c;
    END IF;
    RETURN public.fn_cashier_exact_intent_finish(c.op_id,smarter_private.owner_claim_receipt(c));
END
$function$;

-- Exact production pre-image of fn_owner_wallet_claim_back (md5 df9628a3bbaed05a9d362930f0b33e8d)
CREATE OR REPLACE FUNCTION public.fn_owner_wallet_claim_back(p_club_id uuid, p_from_user_id uuid, p_amount numeric, p_source text, p_destination text, p_reason text, p_op_id uuid, p_transaction_id uuid DEFAULT NULL::uuid, p_union_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog'
 SET lock_timeout TO '4s'
AS $function$
DECLARE
  actor uuid:=auth.uid();
  intent jsonb;
  gate jsonb;
  receipt jsonb;
  c smarter_private.owner_wallet_claims%ROWTYPE;
BEGIN
  -- Staff action: second factor when its policy row says so (20261211030036).
  PERFORM public.fn_ca_require_second_factor();
  -- A dead session moves no money and changes no role (20261211015845).
  IF NOT public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'SESSION_REVOKED: this session is signed out - sign in again' USING ERRCODE = '28000';
  END IF;
  IF NOT smarter_private.owner_claim_authorized(p_club_id,p_union_id,actor) THEN
    RETURN jsonb_build_object('success',false,'error','Only the owner of this club or selected union can claim these chips');
  END IF;
  IF p_op_id IS NULL OR p_op_id='00000000-0000-0000-0000-000000000000'::uuid
     OR p_transaction_id IS NOT NULL OR p_from_user_id IS NULL OR p_amount IS NULL
     OR p_amount<=0 OR p_amount>=1e18 OR p_amount<>round(p_amount,2)
     OR p_source IS NULL OR p_source NOT IN ('player_wallet','agent_wallet','promo_wallet','member_promo_wallet','club_bank','club_promo_wallet')
     OR p_destination IS NULL OR p_destination NOT IN ('club_bank','club_promo_wallet','player_wallet','agent_wallet','promo_wallet','union_bank','union_promo_wallet')
     OR (p_destination IN ('union_bank','union_promo_wallet')) <> (p_union_id IS NOT NULL)
     OR (p_source='promo_wallet' AND p_destination NOT IN ('promo_wallet','club_promo_wallet','union_promo_wallet'))
     OR (p_source='member_promo_wallet' AND p_destination NOT IN ('club_promo_wallet','union_promo_wallet'))
     OR (p_source IN ('club_bank','club_promo_wallet') AND (p_union_id IS NULL OR p_from_user_id<>p_club_id))
     OR (p_source='club_bank' AND p_destination<>'union_bank')
     OR (p_source='club_promo_wallet' AND p_destination<>'union_promo_wallet')
     OR (p_from_user_id=actor AND p_source=p_destination)
     OR length(coalesce(p_reason,''))>1000 THEN
    RETURN jsonb_build_object('success',false,'error','Choose a valid wallet and an exact positive chip amount');
  END IF;
  intent:=jsonb_build_object('action','owner_wallet_claim','actor',actor,'club',p_club_id,'source_user',p_from_user_id,
          'amount',p_amount,'source',p_source,'destination',p_destination,'reason',p_reason,'union_id',p_union_id);
  gate:=public.fn_cashier_exact_intent_begin('owner_wallet_claim',p_club_id,p_op_id,intent);
  IF gate->>'state'='return' THEN RETURN gate->'response'; END IF;
  IF (p_source NOT IN ('club_bank','club_promo_wallet') AND NOT EXISTS (SELECT FROM public.club_members WHERE club_id=p_club_id AND user_id=p_from_user_id))
     OR (p_source IN ('agent_wallet','promo_wallet') AND NOT EXISTS
         (SELECT FROM public.agents WHERE club_id=p_club_id AND user_id=p_from_user_id)) THEN
    RETURN jsonb_build_object('success',false,'error','That wallet does not exist in this club');
  END IF;
  INSERT INTO smarter_private.owner_wallet_claims
    (op_id,club_id,union_id,actor_id,holder_id,source_wallet,destination,reason,requested)
    VALUES(p_op_id,p_club_id,p_union_id,actor,p_from_user_id,p_source,p_destination,
           coalesce(nullif(btrim(p_reason),''),'Owner chip claim'),p_amount);
  receipt:=smarter_private.collect_owner_wallet_claim(p_op_id);
  RETURN public.fn_cashier_exact_intent_finish(p_op_id,receipt);
END
$function$;

REVOKE ALL ON FUNCTION public.fn_owner_wallet_claim_back(uuid,uuid,numeric,text,text,text,uuid,uuid,uuid) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.fn_owner_wallet_claim_back(uuid,uuid,numeric,text,text,text,uuid,uuid,uuid) TO authenticated;

-- Seed Kings Club, Union, KingFish (club owner), UnionBoss (union owner), Donkey, and Player2.
INSERT INTO public.clubs VALUES ('a41434bb-8d0c-400a-8f0d-e8b3d65afed4', '47965354-0e56-43ef-931c-ddaab82af765', 'chips', 10000, 0);
INSERT INTO public.unions VALUES ('fade0000-0000-0000-0000-000000000001', '77777777-7777-4777-8777-777777777777');
INSERT INTO public.union_clubs VALUES ('fade0000-0000-0000-0000-000000000001', 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4');
INSERT INTO public.union_wallets VALUES ('fade0000-0000-0000-0000-000000000001', 1000, 0);
INSERT INTO public.club_members VALUES
  ('a41434bb-8d0c-400a-8f0d-e8b3d65afed4', '47965354-0e56-43ef-931c-ddaab82af765', 0, 0),
  ('a41434bb-8d0c-400a-8f0d-e8b3d65afed4', '16c2d21e-393e-456f-8072-cabd7ee371d6', 0, 0),
  ('a41434bb-8d0c-400a-8f0d-e8b3d65afed4', '22222222-2222-4222-8222-222222222222', 0, 0);
INSERT INTO public.agents (club_id, user_id, agent_wallet_balance, promo_wallet_balance) VALUES
  ('a41434bb-8d0c-400a-8f0d-e8b3d65afed4', '47965354-0e56-43ef-931c-ddaab82af765', 171660.14, 0),
  ('a41434bb-8d0c-400a-8f0d-e8b3d65afed4', '16c2d21e-393e-456f-8072-cabd7ee371d6', 0, 0);
SQL

# 2. BEFORE: Reproduce the exact Donkey 6-claim stacking incident (12.79 + 5 x 25.58 = 140.69).
"${PSQL[@]}" <<'SQL'
DO $$
DECLARE
  v_club uuid := 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4';
  v_owner uuid := '47965354-0e56-43ef-931c-ddaab82af765';
  v_donkey uuid := '16c2d21e-393e-456f-8072-cabd7ee371d6';
  v_sid uuid := '99999999-9999-4999-8999-999999999999';
  r jsonb;
  v_open_count int;
  v_open_total numeric;
  v_bal numeric;
  v_c record;
BEGIN
  IF md5(pg_get_functiondef('public.fn_owner_wallet_claim_back(uuid,uuid,numeric,text,text,text,uuid,uuid,uuid)'::regprocedure))
       IS DISTINCT FROM 'df9628a3bbaed05a9d362930f0b33e8d' THEN
    RAISE EXCEPTION 'Pre-image MD5 mismatch in proof fixture';
  END IF;

  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_owner, 'role', 'authenticated', 'session_id', v_sid, 'aal', 'aal2')::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);

  -- Retry 1 (12.79) + 5 retries of 25.58 on Donkey's empty player_wallet:
  r := public.fn_owner_wallet_claim_back(v_club, v_donkey, 12.79, 'player_wallet', 'agent_wallet', 'Donkey retry 1', gen_random_uuid());
  IF r->>'success' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Before retry 1 failed: %', r; END IF;
  FOR i IN 2..6 LOOP
    r := public.fn_owner_wallet_claim_back(v_club, v_donkey, 25.58, 'player_wallet', 'agent_wallet', 'Donkey retry ' || i, gen_random_uuid());
    IF r->>'success' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Before retry % failed: %', i, r; END IF;
  END LOOP;

  SELECT count(*), sum(requested - collected) INTO v_open_count, v_open_total
    FROM smarter_private.owner_wallet_claims
   WHERE club_id = v_club AND holder_id = v_donkey AND source_wallet = 'player_wallet'
     AND collected < requested AND cancelled_at IS NULL;
  IF v_open_count <> 6 OR v_open_total <> 140.69 THEN
    RAISE EXCEPTION 'Expected before-bug reproduction of 6 stacked claims totaling 140.69, got % / %', v_open_count, v_open_total;
  END IF;

  -- Donkey stands up with 256.65; worker settles all 6 stacked claims leaving 115.96.
  UPDATE public.club_members SET chip_balance = 256.65 WHERE club_id = v_club AND user_id = v_donkey;
  FOR v_c IN SELECT op_id FROM smarter_private.owner_wallet_claims WHERE collected < requested AND cancelled_at IS NULL ORDER BY opened_at, op_id LOOP
    PERFORM smarter_private.collect_owner_wallet_claim(v_c.op_id);
  END LOOP;
  SELECT chip_balance INTO v_bal FROM public.club_members WHERE club_id = v_club AND user_id = v_donkey;
  IF v_bal <> 115.96 THEN
    RAISE EXCEPTION 'Expected before-bug Donkey post-drain balance 115.96, got %', v_bal;
  END IF;
END $$;
SQL
echo "before: reproduced Donkey 6-claim stack (140.69 drained, 256.65 -> 115.96) PASS"

# 3. INSTALL FAILURE CHECK: concurrent unique build MUST refuse installation if
# duplicate open claims exist, and an INVALID leftover from a failed build MUST
# ALSO be refused by $pre$ (IF NOT EXISTS must never accept an INVALID index).
"${PSQL[@]}" <<'SQL'
INSERT INTO smarter_private.owner_wallet_claims
  (op_id, club_id, actor_id, holder_id, source_wallet, destination, reason, requested)
VALUES
  (gen_random_uuid(), 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4', '47965354-0e56-43ef-931c-ddaab82af765', '16c2d21e-393e-456f-8072-cabd7ee371d6', 'player_wallet', 'agent_wallet', 'dup1', 10),
  (gen_random_uuid(), 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4', '47965354-0e56-43ef-931c-ddaab82af765', '16c2d21e-393e-456f-8072-cabd7ee371d6', 'player_wallet', 'agent_wallet', 'dup2', 10);
SQL
if "${PSQL[@]}" -f "$MIGRATION" >/dev/null 2>&1; then
  echo "FAIL: migration installed despite pre-existing duplicate open claims!" >&2
  exit 1
fi
echo "preimage-guard: migration refused install while duplicate open claims existed PASS"

# Clean fixture claims + reset Donkey balance to 0, leaving any INVALID leftover
# from the failed concurrent unique build, and verify $pre$ refuses that leftover!
"${PSQL[@]}" <<'SQL'
TRUNCATE smarter_private.owner_wallet_claims, public.cashier_rpc_operation_intents;
UPDATE public.club_members SET chip_balance = 0 WHERE user_id = '16c2d21e-393e-456f-8072-cabd7ee371d6';
SQL
if "${PSQL[@]}" -f "$MIGRATION" >/dev/null 2>&1; then
  echo "FAIL: migration accepted INVALID leftover index from failed concurrent build!" >&2
  exit 1
fi
echo "invalid-leftover-guard: migration refused INVALID leftover index PASS"

# Drop the fixture INVALID index, then install the migration cleanly.
"${PSQL[@]}" -c "DROP INDEX IF EXISTS smarter_private.owner_claims_one_open_per_wallet;"
"${PSQL[@]}" -f "$MIGRATION"
echo "install: 20261212061157 installed cleanly (concurrent unique index, pre-image, post-image MD5, and probe all PASS)"

# 4. AFTER: Verify all 8 post-fix invariants on real PostgreSQL 17.
"${PSQL[@]}" <<'SQL'
DO $$
DECLARE
  v_club uuid := 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4';
  v_union uuid := 'fade0000-0000-0000-0000-000000000001';
  v_owner uuid := '47965354-0e56-43ef-931c-ddaab82af765';
  v_union_boss uuid := '77777777-7777-4777-8777-777777777777';
  v_new_owner uuid := '88888888-8888-4888-8888-888888888888';
  v_donkey uuid := '16c2d21e-393e-456f-8072-cabd7ee371d6';
  v_player2 uuid := '22222222-2222-4222-8222-222222222222';
  v_sid uuid := '99999999-9999-4999-8999-999999999999';
  c_staff_2fa_guard constant text := E'\n  -- Staff action: second factor when its policy row says so (20261211030036).\n  PERFORM public.fn_ca_require_second_factor();';
  op1 uuid := gen_random_uuid();
  op2 uuid := gen_random_uuid();
  op_agent uuid := gen_random_uuid();
  op_p2 uuid := gen_random_uuid();
  op_after_release uuid := gen_random_uuid();
  op_after_settle uuid := gen_random_uuid();
  op_new_owner uuid := gen_random_uuid();
  op_union_orphan uuid := gen_random_uuid();
  op_new_union_owner uuid := gen_random_uuid();
  v_new_union_boss uuid := '66666666-6666-4666-8666-666666666666';
  r jsonb;
  v_cnt int;
  v_receipt jsonb;
BEGIN
  -- Verify exact 2FA-stripped hash matches cashier-release-contract.sql!
  IF md5(replace(
       pg_get_functiondef('public.fn_owner_wallet_claim_back(uuid,uuid,numeric,text,text,text,uuid,uuid,uuid)'::regprocedure),
       c_staff_2fa_guard, ''
     )) IS DISTINCT FROM '5aafbe8b5b8ce727e63aad99dcbd8237' THEN
    RAISE EXCEPTION '2FA-stripped post-image MD5 mismatch';
  END IF;

  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_owner, 'role', 'authenticated', 'session_id', v_sid, 'aal', 'aal2')::text, true);
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);

  -- Invariant A: Claim 1 opens cleanly on Donkey's player_wallet.
  r := public.fn_owner_wallet_claim_back(v_club, v_donkey, 25.58, 'player_wallet', 'agent_wallet', 'Claim 1', op1);
  IF r->>'success' IS DISTINCT FROM 'true' OR r->>'status' IS DISTINCT FROM 'queued'
     OR (r->>'outstanding_amount')::numeric IS DISTINCT FROM 25.58 THEN
    RAISE EXCEPTION 'Claim 1 failed: %', r;
  END IF;

  -- Invariant B: Exact op_id replay of Claim 1 STILL returns replayed = true!
  r := public.fn_owner_wallet_claim_back(v_club, v_donkey, 25.58, 'player_wallet', 'agent_wallet', 'Claim 1', op1);
  IF r->>'success' IS DISTINCT FROM 'true' OR r->>'replayed' IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'Exact op_id replay failed: %', r;
  END IF;

  -- Invariant C: 2nd claim on same (club, Donkey, player_wallet) with new op_id is REFUSED fail-closed!
  r := public.fn_owner_wallet_claim_back(v_club, v_donkey, 25.58, 'player_wallet', 'agent_wallet', 'Claim 2 retry', op2);
  IF r->>'success' IS DISTINCT FROM 'false'
     OR r->>'code' IS DISTINCT FROM 'open_claim_exists'
     OR r->>'existing_op_id' IS DISTINCT FROM op1::text
     OR (r->>'existing_outstanding_amount')::numeric IS DISTINCT FROM 25.58
     OR r->>'existing_actor_is_caller' IS DISTINCT FROM 'true'
     OR r->>'existing_same_scope' IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'Duplicate open claim was not properly refused: %', r;
  END IF;
  SELECT count(*) INTO v_cnt FROM smarter_private.owner_wallet_claims WHERE holder_id = v_donkey AND source_wallet = 'player_wallet' AND cancelled_at IS NULL AND collected < requested;
  IF v_cnt <> 1 THEN RAISE EXCEPTION 'Expected exactly 1 open claim, found %', v_cnt; END IF;

  -- Invariant D: Direct SQL bypass INSERT is ALSO rejected by partial unique index (23505)!
  BEGIN
    INSERT INTO smarter_private.owner_wallet_claims (op_id, club_id, actor_id, holder_id, source_wallet, destination, reason, requested)
    VALUES (gen_random_uuid(), v_club, v_owner, v_donkey, 'player_wallet', 'agent_wallet', 'Direct bypass', 10.00);
    RAISE EXCEPTION 'Partial unique index failed to reject direct duplicate INSERT!';
  EXCEPTION WHEN unique_violation THEN
    NULL;
  END;

  -- Invariant E: Another authorized owner (UnionBoss) is refused WITHOUT leaking Club Owner's op_id!
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_union_boss, 'role', 'authenticated', 'session_id', v_sid, 'aal', 'aal2')::text, true);
  r := public.fn_owner_wallet_claim_back(v_club, v_donkey, 25.58, 'player_wallet', 'union_bank', 'Union claim', gen_random_uuid(), NULL, v_union);
  IF r->>'success' IS DISTINCT FROM 'false'
     OR r->>'code' IS DISTINCT FROM 'open_claim_exists'
     OR r->>'existing_actor_is_caller' IS DISTINCT FROM 'false'
     OR r ? 'existing_op_id' THEN
    RAISE EXCEPTION 'Cross-actor refusal leaked op_id or failed: %', r;
  END IF;

  -- Invariant F: Dual club+union owner gets exact cross-scope guidance!
  UPDATE public.unions SET owner_id = v_owner WHERE id = v_union;
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_owner, 'role', 'authenticated', 'session_id', v_sid, 'aal', 'aal2')::text, true);
  r := public.fn_owner_wallet_claim_back(v_club, v_donkey, 25.58, 'player_wallet', 'union_bank', 'Dual owner union claim', gen_random_uuid(), NULL, v_union);
  IF r->>'success' IS DISTINCT FROM 'false'
     OR r->>'code' IS DISTINCT FROM 'open_claim_exists'
     OR r->>'existing_actor_is_caller' IS DISTINCT FROM 'true'
     OR r->>'existing_same_scope' IS DISTINCT FROM 'false'
     OR r->>'error' NOT LIKE '%Club Cashier%' THEN
    RAISE EXCEPTION 'Dual-scope refusal mismatch: %', r;
  END IF;
  UPDATE public.unions SET owner_id = v_union_boss WHERE id = v_union;

  -- Invariant G: Different source_wallet (agent_wallet) and different holder (Player2) succeed!
  r := public.fn_owner_wallet_claim_back(v_club, v_donkey, 10.00, 'agent_wallet', 'club_bank', 'Donkey agent wallet', op_agent);
  IF r->>'success' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Different source_wallet blocked: %', r; END IF;
  r := public.fn_owner_wallet_claim_back(v_club, v_player2, 10.00, 'player_wallet', 'club_bank', 'Player2 wallet', op_p2);
  IF r->>'success' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'Different holder blocked: %', r; END IF;

  -- Invariant H: Releasing Claim 1 unlocks the wallet immediately (including reusing op2!).
  r := public.fn_cancel_owner_wallet_claim(op1);
  IF r->>'status' IS DISTINCT FROM 'cancelled' THEN RAISE EXCEPTION 'Release failed: %', r; END IF;
  r := public.fn_owner_wallet_claim_back(v_club, v_donkey, 25.58, 'player_wallet', 'agent_wallet', 'Claim 2 retry', op2);
  IF r->>'success' IS DISTINCT FROM 'true' OR r->>'status' IS DISTINCT FROM 'queued' THEN
    RAISE EXCEPTION 'Reuse of previously refused op2 after release failed: %', r;
  END IF;

  -- Invariant I: Full settlement unlocks the wallet immediately.
  UPDATE public.club_members SET chip_balance = 25.58 WHERE club_id = v_club AND user_id = v_donkey;
  r := smarter_private.collect_owner_wallet_claim(op2);
  IF r->>'status' IS DISTINCT FROM 'collected' THEN RAISE EXCEPTION 'Settle op2 failed: %', r; END IF;
  r := public.fn_owner_wallet_claim_back(v_club, v_donkey, 5.00, 'player_wallet', 'agent_wallet', 'After full settle', op_after_settle);
  IF r->>'success' IS DISTINCT FROM 'true' OR r->>'status' IS DISTINCT FROM 'queued' THEN
    RAISE EXCEPTION 'Claim after full settlement failed: %', r;
  END IF;

  -- Invariant J: Ownership transfer auto-cancels the old owner's orphaned open claim
  -- AND collects immediately against a non-zero wallet balance using canonical lock order!
  UPDATE public.clubs SET owner_id = v_new_owner WHERE id = v_club;
  INSERT INTO public.club_members VALUES (v_club, v_new_owner, 0, 0);
  UPDATE public.club_members SET chip_balance = 3.00 WHERE club_id = v_club AND user_id = v_donkey;
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_new_owner, 'role', 'authenticated', 'session_id', v_sid, 'aal', 'aal2')::text, true);
  r := public.fn_owner_wallet_claim_back(v_club, v_donkey, 7.00, 'player_wallet', 'club_bank', 'New owner claim', op_new_owner);
  IF r->>'success' IS DISTINCT FROM 'true'
     OR r->>'status' IS DISTINCT FROM 'partially_collected'
     OR (r->>'collected_amount')::numeric IS DISTINCT FROM 3.00
     OR (r->>'outstanding_amount')::numeric IS DISTINCT FROM 4.00 THEN
    RAISE EXCEPTION 'New owner orphan cleanup + immediate collection failed: %', r;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM smarter_private.owner_wallet_claims WHERE op_id = op_after_settle AND cancelled_at IS NOT NULL) THEN
    RAISE EXCEPTION 'Orphaned old owner claim was not auto-cancelled';
  END IF;
  SELECT receipt INTO STRICT v_receipt FROM public.cashier_rpc_operation_intents WHERE operation_id = op_after_settle;
  IF v_receipt->>'status' IS DISTINCT FROM 'cancelled' THEN
    RAISE EXCEPTION 'Orphaned old owner intent receipt not updated to cancelled: %', v_receipt;
  END IF;

  -- Invariant J2: Union-scoped orphan claim is auto-cancelled after union ownership transfer
  -- and the new union owner can claim and collect immediately with canonical union lock order.
  PERFORM public.fn_cancel_owner_wallet_claim(op_new_owner);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_union_boss, 'role', 'authenticated', 'session_id', v_sid, 'aal', 'aal2')::text, true);
  r := public.fn_owner_wallet_claim_back(v_club, v_donkey, 10.00, 'player_wallet', 'union_bank', 'Old union owner claim', op_union_orphan, NULL, v_union);
  IF r->>'success' IS DISTINCT FROM 'true' OR r->>'status' IS DISTINCT FROM 'queued' THEN
    RAISE EXCEPTION 'Old union owner open claim failed: %', r;
  END IF;
  UPDATE public.unions SET owner_id = v_new_union_boss WHERE id = v_union;
  UPDATE public.club_members SET chip_balance = 4.00 WHERE club_id = v_club AND user_id = v_donkey;
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_new_union_boss, 'role', 'authenticated', 'session_id', v_sid, 'aal', 'aal2')::text, true);
  r := public.fn_owner_wallet_claim_back(v_club, v_donkey, 10.00, 'player_wallet', 'union_bank', 'New union owner claim', op_new_union_owner, NULL, v_union);
  IF r->>'success' IS DISTINCT FROM 'true'
     OR r->>'status' IS DISTINCT FROM 'partially_collected'
     OR (r->>'collected_amount')::numeric IS DISTINCT FROM 4.00
     OR (r->>'outstanding_amount')::numeric IS DISTINCT FROM 6.00 THEN
    RAISE EXCEPTION 'Union-scoped orphan cleanup + immediate collection failed: %', r;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM smarter_private.owner_wallet_claims WHERE op_id = op_union_orphan AND cancelled_at IS NOT NULL) THEN
    RAISE EXCEPTION 'Orphaned union claim was not auto-cancelled';
  END IF;

  -- Invariant K: 2FA guard (P0428), dead session guard (28000), and ACLs stay enforced.
  UPDATE public.test_flags SET require_2fa = true;
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_new_owner, 'role', 'authenticated', 'session_id', v_sid)::text, true);
  BEGIN
    PERFORM public.fn_owner_wallet_claim_back(v_club, v_donkey, 1.00, 'player_wallet', 'club_bank', 'No 2FA', gen_random_uuid());
    RAISE EXCEPTION 'Missing 2FA was accepted!';
  EXCEPTION WHEN SQLSTATE 'P0428' THEN NULL;
  END;
  UPDATE public.test_flags SET require_2fa = false;

  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_new_owner, 'role', 'authenticated', 'session_id', gen_random_uuid(), 'aal', 'aal2')::text, true);
  BEGIN
    PERFORM public.fn_owner_wallet_claim_back(v_club, v_donkey, 1.00, 'player_wallet', 'club_bank', 'Dead session', gen_random_uuid());
    RAISE EXCEPTION 'Dead session was accepted!';
  EXCEPTION WHEN SQLSTATE '28000' THEN NULL;
  END;

  IF NOT has_function_privilege('authenticated', 'public.fn_owner_wallet_claim_back(uuid,uuid,numeric,text,text,text,uuid,uuid,uuid)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.fn_owner_wallet_claim_back(uuid,uuid,numeric,text,text,text,uuid,uuid,uuid)', 'EXECUTE')
     OR has_function_privilege('service_role', 'public.fn_owner_wallet_claim_back(uuid,uuid,numeric,text,text,text,uuid,uuid,uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'fn_owner_wallet_claim_back ACL drift';
  END IF;
END $$;
SQL
echo "after: all 11 post-fix invariants (replay, refusal, index 23505, cross-actor, dual-scope, isolation, release, settle, orphan transfer, 2FA, session, ACL) PASS"
